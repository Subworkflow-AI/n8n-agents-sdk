/**
 * Read an .n8np into what `Agent.fromPackage()` needs: each agent's config and bodies (tools, skills, tasks), its
 * credentials (pinned to their package IDs), and packaged workflows, all kept exactly as they are.
 */
import type { AgentConfig } from '../schema/config.js';
import type { CustomToolBody, SkillBody, TaskBody } from '../schema/package.js';
import { readPackage } from '../package.js';
import { DEFAULT_TARGET, getTarget, TARGETS, type Target } from '../targets.js';
import { workflowIdsIn } from '../validate.js';
import { CredentialRef } from './credential.js';
import type { CompiledWorkflow } from './workflow.js';
import { checkPackageFormat } from '../util/package-format.js';

export type AgentBase = {
	config: AgentConfig;
	tools: Record<string, CustomToolBody>;
	skills: Record<string, SkillBody>;
	tasks: Record<string, TaskBody>;
	credentials: Map<string, CredentialRef>;
	workflows: CompiledWorkflow[];
	availableInMCP: boolean;
};

export type ParsedPackage = { target: Target; rootId: string; agents: { id: string; name: string; base: AgentBase }[] };

type Json = Record<string, unknown>;
type Manifest = {
	sourceN8nVersion?: string;
	agents?: { id: string; name: string; target: string }[];
	workflows?: { id: string; target: string }[];
	credentials?: { id: string; target: string }[];
	requirements?: { credentials?: { id: string; name: string; type: string; usedBy?: { kind: string; id: string }[] }[] };
};

export function parsePackage(input: Uint8Array | ArrayBuffer | Record<string, unknown>, rootAgentId?: string): ParsedPackage {
	const files = input instanceof Uint8Array || input instanceof ArrayBuffer ? readPackage(input) : input;
	const manifest = (files['manifest.json'] ?? {}) as Manifest;
	checkPackageFormat(manifest as { packageFormatVersion?: unknown });
	if (!manifest.agents?.length) throw new Error('The package has no agents');
	const target: Target = manifest.sourceN8nVersion && `n8n@${manifest.sourceN8nVersion}` in TARGETS ? (`n8n@${manifest.sourceN8nVersion}` as Target) : DEFAULT_TARGET;
	// Validate before loading: packages can come from anywhere, and their paths and IDs end up in files and code.
	const { schema } = getTarget(target);
	const problems: string[] = [];
	const check = (r: { success: boolean; error?: { issues: { path: (string | number)[]; message: string }[] } }, what: string) => {
		if (!r.success) problems.push(...r.error!.issues.slice(0, 5).map((i) => `${what}: ${i.path.join('.')}: ${i.message}`));
	};
	for (const e of manifest.agents) check(schema.packageAgent.safeParse(files[`${e.target}/agent.json`]), `agent ${String(e.id)}`);
	for (const [p, body] of Object.entries(files)) {
		if (p.endsWith('/skill.json')) check(schema.skillEntry.safeParse(body), p);
		if (p.endsWith('/workflow.json')) check(schema.workflowFile.safeParse(body), p);
	}
	if (problems.length) throw new Error(`The package doesn't validate, so it won't be loaded:\n- ${problems.slice(0, 20).join('\n- ')}`);

	// Credentials: name + type from the requirements, values (expressions) from credential files.
	const credData = new Map<string, { data?: Record<string, unknown>; dataIsComplete?: boolean }>();
	for (const c of manifest.credentials ?? []) {
		const body = files[`${c.target}/credential.json`] as { data?: Record<string, unknown>; dataIsComplete?: boolean } | undefined;
		if (body?.data) credData.set(c.id, { data: body.data, dataIsComplete: body.dataIsComplete });
	}
	const credRefs = new Map<string, CredentialRef>();
	for (const c of manifest.requirements?.credentials ?? []) credRefs.set(c.id, new CredentialRef(c.name, c.type, { id: c.id, ...credData.get(c.id) }));

	// Skills: inside agent.json (3.0.1) or skills/<dir>/skill.json entries (3.2+).
	const skillEntries: Record<string, SkillBody> = Object.create(null);
	for (const [p, body] of Object.entries(files))
		if (p.endsWith('/skill.json')) {
			const e = body as { id: string; skill: SkillBody };
			skillEntries[e.id] = e.skill;
		}

	// Workflows, kept exactly (node IDs and version included).
	const workflows: CompiledWorkflow[] = (manifest.workflows ?? []).flatMap((w) => {
		const body = files[`${w.target}/workflow.json`] as CompiledWorkflow['body'] | undefined;
		if (!body) return [];
		const meta = (files[`${w.target}/workflow-metadata.json`] ?? {}) as { versionId?: string; publishedVersionId?: string | null };
		const credentials = new Map<string, CredentialRef>();
		for (const n of body.nodes) for (const c of Object.values(n.credentials ?? {})) if (c?.id && credRefs.has(c.id)) credentials.set(c.id, credRefs.get(c.id)!);
		const trigger = body.nodes.find((n) => n.type === 'n8n-nodes-base.executeWorkflowTrigger');
		const inputs = ((trigger?.parameters?.workflowInputs as { values?: { name?: string }[] } | undefined)?.values ?? []).map((v) => v.name).filter((n): n is string => !!n);
		return [{ id: body.id, name: body.name, body, versionId: meta.versionId ?? body.id, published: !!meta.publishedVersionId, credentials, inputs }];
	});

	const agents = manifest.agents.map((e) => {
		const a = files[`${e.target}/agent.json`] as { id: string; name: string; config: AgentConfig; availableInMCP?: boolean; tools?: Json; tasks?: Json; skills?: Json } | undefined;
		if (!a?.config) throw new Error(`agent ${e.id}: no agent.json with a config in the package`);
		const used = new Set((manifest.requirements?.credentials ?? []).filter((c) => !c.usedBy || c.usedBy.some((u) => u.kind === 'agent' && u.id === a.id)).map((c) => c.id));
		const skills: Record<string, SkillBody> = {};
		for (const s of a.config.skills ?? []) {
			const own = a.skills && Object.hasOwn(a.skills, s.id) ? (a.skills as Record<string, SkillBody>)[s.id] : undefined;
			const body = own ?? (Object.hasOwn(skillEntries, s.id) ? skillEntries[s.id] : undefined);
			if (body) skills[s.id] = body;
		}
		const usedWorkflows = new Set(workflowIdsIn(a.config));
		const base: AgentBase = {
			config: structuredClone(a.config),
			tools: structuredClone((a.tools ?? {}) as Record<string, CustomToolBody>),
			skills: structuredClone(skills),
			tasks: structuredClone((a.tasks ?? {}) as Record<string, TaskBody>),
			credentials: new Map([...credRefs].filter(([id]) => used.has(id))),
			workflows: workflows.filter((w) => usedWorkflows.has(w.id)),
			availableInMCP: a.availableInMCP ?? false,
		};
		return { id: a.id, name: a.name, base };
	});

	const delegated = new Set(agents.flatMap((a) => (a.base.config.subAgents?.agents ?? []).map((s) => s.agentId)));
	const root = agents.find((a) => a.id === rootAgentId) ?? agents.find((a) => !delegated.has(a.id)) ?? agents[0]!;
	if (rootAgentId && root.id !== rootAgentId) throw new Error(`agent ${rootAgentId} is not in the package`);
	return { target, rootId: root.id, agents };
}
