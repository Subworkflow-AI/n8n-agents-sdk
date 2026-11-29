import type { CompiledPackage } from './builders/agent.js';
import type { CredentialRef } from './builders/credential.js';
import type { CompiledWorkflow } from './builders/workflow.js';
import { getTarget } from './targets.js';
import { agentSlug, credentialSlug, skillSlug } from './util/ids.js';
import { createTarGz, readTarGz, type TarEntry } from './util/tar.js';

const json = (v: unknown) => JSON.stringify(v, null, '\t');

/** The files of the .n8np, manifest first (n8n requires it to be the first tar entry). */
export function packageEntries(pkg: CompiledPackage): TarEntry[] {
	const { n8nVersion, features } = getTarget(pkg.target);
	const skillsAsEntries = features.skillsInPackage === 'skill-entries';
	const targetOf = (a: { id: string; name: string }) => `agents/${agentSlug(a.name)}-${a.id}`;

	type UsedBy = { kind: 'agent' | 'workflow'; id: string };
	const creds = new Map<string, { ref: CredentialRef; usedBy: UsedBy[] }>();
	const useCred = (ref: CredentialRef, by: UsedBy) => {
		const entry = creds.get(ref.id) ?? { ref, usedBy: [] };
		if (!entry.usedBy.some((u) => u.kind === by.kind && u.id === by.id)) entry.usedBy.push(by);
		creds.set(ref.id, entry);
	};
	for (const a of pkg.agents) for (const ref of a.credentials.values()) useCred(ref, { kind: 'agent', id: a.id });

	// Workflows from workflow-sdk, once each, with the agents that use them.
	const workflows = new Map<string, { wf: CompiledWorkflow; usedBy: UsedBy[] }>();
	for (const a of pkg.agents)
		for (const wf of a.workflows) {
			const entry = workflows.get(wf.id) ?? { wf, usedBy: [] };
			// The same workflow used twice is published if any use asks for it.
			if (wf.published && !entry.wf.published) entry.wf = { ...entry.wf, published: true };
			if (!entry.usedBy.some((u) => u.id === a.id)) entry.usedBy.push({ kind: 'agent', id: a.id });
			workflows.set(wf.id, entry);
			for (const ref of wf.credentials.values()) useCred(ref, { kind: 'workflow', id: wf.id });
		}
	for (const wf of pkg.workflows ?? []) {
		if (!workflows.has(wf.id)) workflows.set(wf.id, { wf, usedBy: [] });
		for (const ref of wf.credentials.values()) useCred(ref, { kind: 'workflow', id: wf.id });
	}
	const wfTarget = (wf: CompiledWorkflow) => `workflows/${agentSlug(wf.name)}-${wf.id}`;

	// Node types used by packaged workflows and by agent node tools (n8n lists both).
	const nodeTypes = new Map<string, { type: string; typeVersion: number; usedBy: UsedBy[] }>();
	const useNodeType = (type: string, typeVersion: number, by: UsedBy) => {
		const key = `${type}@${typeVersion}`;
		const entry = nodeTypes.get(key) ?? { type, typeVersion, usedBy: [] };
		if (!entry.usedBy.some((u) => u.kind === by.kind && u.id === by.id)) entry.usedBy.push(by);
		nodeTypes.set(key, entry);
	};
	for (const a of pkg.agents)
		for (const t of a.config.tools ?? []) if (t.type === 'node') useNodeType(t.node.nodeType, t.node.nodeTypeVersion, { kind: 'agent', id: a.id });
	for (const { wf } of workflows.values()) for (const n of wf.body.nodes) useNodeType(n.type, n.typeVersion, { kind: 'workflow', id: wf.id });
	const withData = [...creds.values()].filter((c) => c.ref.options.data);
	const credTarget = (r: CredentialRef) => `credentials/${credentialSlug(r.name)}-${r.id}`;

	// 3.2+: skills are project-level package entries, listed in manifest.skills.
	const skillEntries = skillsAsEntries
		? pkg.agents.flatMap((a) => Object.entries(a.skills).map(([id, skill]) => ({ id, skill, target: `skills/${skillSlug(skill.name)}-${id}` })))
		: [];

	const manifest = {
		packageFormatVersion: '1',
		sourceN8nVersion: n8nVersion,
		sourceId: 'subworkflow-n8n-agents-sdk',
		...(workflows.size && { workflows: [...workflows.values()].map(({ wf }) => ({ id: wf.id, name: wf.name, target: wfTarget(wf), isArchived: false })) }),
		...(pkg.agents.length && { agents: pkg.agents.map((a) => ({ id: a.id, name: a.name, target: targetOf(a) })) }),
		...(skillEntries.length && { skills: skillEntries.map((e) => ({ id: e.id, name: e.skill.name, target: e.target })) }),
		...(withData.length && { credentials: withData.map(({ ref }) => ({ id: ref.id, name: ref.name, target: credTarget(ref) })) }),
		...((creds.size || workflows.size || nodeTypes.size) && {
			requirements: {
				...(creds.size && { credentials: [...creds.values()].map(({ ref, usedBy }) => ({ id: ref.id, name: ref.name, type: ref.type, usedBy })) }),
				...([...workflows.values()].some((w) => w.usedBy.length) && {
					workflows: [...workflows.values()].filter((w) => w.usedBy.length).map(({ wf, usedBy }) => ({ id: wf.id, name: wf.name, usedBy })),
				}),
				...(nodeTypes.size && { nodeTypes: [...nodeTypes.values()] }),
			},
		}),
	};

	const entries: TarEntry[] = [{ path: 'manifest.json', content: json(manifest) }];
	for (const a of pkg.agents) {
		// Key order as in n8n's own export.
		const body = skillsAsEntries
			? { id: a.id, name: a.name, config: a.config, availableInMCP: a.availableInMCP, tools: a.tools, tasks: a.tasks }
			: { id: a.id, name: a.name, config: a.config, availableInMCP: a.availableInMCP, skills: a.skills, tools: a.tools, tasks: a.tasks };
		entries.push({ path: `${targetOf(a)}/agent.json`, content: json(body) });
		entries.push({ path: `${targetOf(a)}/agent-metadata.json`, content: json({ versionId: null, publishedVersionId: null }) });
	}
	for (const { wf } of workflows.values()) {
		entries.push({ path: `${wfTarget(wf)}/workflow.json`, content: json(wf.body) });
		entries.push({ path: `${wfTarget(wf)}/workflow-metadata.json`, content: json({ versionId: wf.versionId, publishedVersionId: wf.published ? wf.versionId : null }) });
	}
	for (const e of skillEntries)
		entries.push({ path: `${e.target}/skill.json`, content: json({ id: e.id, scope: 'project', skill: e.skill, frontmatter: null }) });
	for (const { ref } of withData)
		entries.push({
			path: `${credTarget(ref)}/credential.json`,
			content: json({ id: ref.id, name: ref.name, type: ref.type, data: ref.options.data, dataIsComplete: ref.options.dataIsComplete ?? false }),
		});
	return entries;
}

/** Build the .n8np (gzipped tar) bytes. */
export const createPackage = (pkg: CompiledPackage) => createTarGz(packageEntries(pkg));

/** Read a .n8np into its JSON files. */
export function readPackage(buf: Uint8Array | ArrayBuffer): Record<string, unknown> {
	const dec = new TextDecoder();
	return Object.fromEntries(readTarGz(buf).map((e) => [e.path, JSON.parse(typeof e.content === 'string' ? e.content : dec.decode(e.content))]));
}
