import type { ZodError } from 'zod/v3';

import type { CompiledPackage } from './builders/agent.js';
import type { Issue } from './builders/context.js';
import type { AgentConfig } from './schema/config.js';
import { getTarget } from './targets.js';

const MANAGED_IDS = new Set(['', 'managed', '__AI_GATEWAY_MANAGED__']);

export function zodIssues(error: ZodError, agent: string, prefix = ''): Issue[] {
	return error.issues.map((i) => ({
		level: 'error' as const,
		agent,
		path: [prefix, ...i.path].filter((p) => p !== '').join('.'),
		message: i.code === 'unrecognized_keys' ? `unknown key(s) ${i.keys.map((k) => `"${k}"`).join(', ')}` : i.message,
	}));
}

/** Workflows a config depends on: workflow tools, check workflows of guardrails, and review decision workflows. */
export function workflowIdsIn(config: Partial<AgentConfig>): string[] {
	return [
		...(config.tools ?? []).flatMap((t) => (t.type === 'workflow' && t.workflowId ? [t.workflowId] : [])),
		...[...(config.config?.guardrails?.tools ?? []), ...(config.config?.guardrails?.main ?? [])].flatMap((g) => (g.kind === 'workflow' ? [g.workflowId] : [])),
		...(config.hitlConfigurations ?? []).flatMap((r) => (r.method === 'workflow' ? [r.workflowId] : [])),
	];
}

/** Collect credential ID strings in a config (model, MCP, vector stores, memory, channels, node tools…). */
export function credentialIdsIn(config: unknown): { id: string; path: string }[] {
	const out: { id: string; path: string }[] = [];
	const walk = (v: unknown, p: string[], parentKey = '') => {
		if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...p, String(i)]));
		else if (v && typeof v === 'object')
			for (const [k, x] of Object.entries(v)) {
				if ((k === 'credential' || k === 'credentialId') && typeof x === 'string' && !MANAGED_IDS.has(x)) out.push({ id: x, path: [...p, k].join('.') });
				else if (parentKey === 'credentials' && x && typeof x === 'object' && typeof (x as { id?: unknown }).id === 'string')
					out.push({ id: (x as { id: string }).id, path: [...p, k, 'id'].join('.') });
				walk(x, [...p, k], k);
			}
	};
	walk(config, []);
	return out;
}

/**
 * Schema-validate every agent in the package against its target, then run the checks n8n would only
 * fail on at import, publish or run time (or silently drop).
 */
export function validatePackage(pkg: CompiledPackage): Issue[] {
	const { schema, features } = getTarget(pkg.target);
	const issues: Issue[] = [...pkg.issues];
	const ids = new Set<string>();

	for (const a of pkg.agents) {
		if (ids.has(a.id)) issues.push({ level: 'error', agent: a.name, message: `agent ID ${a.id} is used twice in the package` });
		ids.add(a.id);

		const asEntries = features.skillsInPackage === 'skill-entries';
		const parsed = schema.packageAgent.safeParse({
			id: a.id,
			name: a.name,
			config: a.config,
			availableInMCP: a.availableInMCP,
			...(!asEntries && { skills: a.skills }),
			tools: a.tools,
			tasks: a.tasks,
		});
		if (!parsed.success) issues.push(...zodIssues(parsed.error, a.name));
		if (asEntries)
			for (const [id, skill] of Object.entries(a.skills)) {
				const r = schema.skillEntry.safeParse({ id, scope: 'project', skill, frontmatter: null });
				if (!r.success) issues.push(...zodIssues(r.error, a.name, `skills.${skill.name}`));
			}

		for (const { id, path } of credentialIdsIn(a.config))
			if (!a.credentials.has(id))
				issues.push({
					level: 'error',
					agent: a.name,
					path,
					message: `credential "${id}" is a raw ID: use credential(name, type) so it is declared in the package (n8n rejects undeclared credentials with 422)`,
				});
		for (const c of a.credentials.values())
			if (c.options.data) {
				const r = schema.credentialFile.safeParse({ id: c.id, name: c.name, type: c.type, data: c.options.data, dataIsComplete: c.options.dataIsComplete });
				if (!r.success) issues.push(...zodIssues(r.error, a.name, `credentials.${c.name}`));
			}

		for (const t of a.config.tools ?? [])
			if (t.type === 'custom' && !a.tools[t.id]) issues.push({ level: 'error', agent: a.name, path: 'tools', message: `custom tool "${t.id}" has no code in the package (n8n drops the ref silently)` });
		for (const t of a.config.tasks ?? [])
			if (!a.tasks[t.id]) issues.push({ level: 'error', agent: a.name, path: 'tasks', message: `schedule "${t.id}" has no body in the package (n8n drops the ref silently)` });
		for (const s of a.config.skills ?? [])
			if (!a.skills[s.id]) issues.push({ level: 'info', agent: a.name, path: 'skills', message: `skill "${s.id}" is not packaged: it must already exist on the target in this project or the instance` });
		const packagedWorkflows = new Set(a.workflows.map((w) => w.id));
		for (const list of ['tools', 'main'] as const)
			for (const g of a.config.config?.guardrails?.[list] ?? [])
				if (g.kind === 'workflow' && !packagedWorkflows.has(g.workflowId))
					issues.push({ level: 'info', agent: a.name, path: `config.guardrails.${list}`, message: `check workflow ${g.workflowId} is not packaged: it must already exist (published) on the target` });
		const routed = [...(a.config.tools ?? []), ...(a.config.mcpServers ?? [])];
		if (a.config.hitlConfigurations?.length || routed.some((x) => x.approvalRoute?.type === 'configuration'))
			issues.push({ level: 'warning', agent: a.name, path: 'hitlConfigurations', message: 'human review is off by default in n8n (N8N_AGENTS_MODULES=human-review): without it the import fails with 422' });
		if (a.config.config?.responsesApiEnabled && !a.config.model.startsWith('azure-openai/'))
			issues.push({ level: 'warning', agent: a.name, path: 'config.responsesApiEnabled', message: 'only applies to azure-openai models: n8n ignores it for this one' });
		for (const t of a.config.tools ?? [])
			if (t.approvalRoute && !t.requireApproval)
				issues.push({ level: 'warning', agent: a.name, path: 'tools', message: 'approvalRoute has no effect without requireApproval: true' });
		if (a.config.integrations?.some((i) => i.type !== 'n8n_chat'))
			issues.push({ level: 'info', agent: a.name, path: 'integrations', message: 'channels are never connected by an import: connect them once in the n8n UI, later new-version imports reuse them' });
	}

	const workflowBodies = new Map<string, string>();
	for (const a of pkg.agents)
		for (const wf of a.workflows) {
			const body = JSON.stringify(wf.body);
			const seen = workflowBodies.get(wf.id);
			if (seen !== undefined && seen !== body)
				issues.push({ level: 'error', agent: a.name, path: `workflows.${wf.name}`, message: `two different workflows get the ID ${wf.id}: give them different workflow-sdk ids` });
			workflowBodies.set(wf.id, body);
			const r = schema.workflowFile.safeParse(wf.body);
			if (!r.success) issues.push(...zodIssues(r.error, a.name, `workflows.${wf.name}`));
			if (!wf.published)
				issues.push({ level: 'info', agent: a.name, path: `workflows.${wf.name}`, message: 'packaged workflow is imported unpublished: publish it (or use publish: true) before publishing the agent' });
		}

	for (const a of pkg.agents)
		for (const s of a.config.subAgents?.agents ?? [])
			if (!ids.has(s.agentId))
				issues.push({ level: 'info', agent: a.name, path: 'subAgents', message: `sub-agent ${s.agentId} is not in this package: it must already exist (published) on the target` });
	if (pkg.agents.length > 1)
		issues.push({ level: 'info', message: 'packaged sub-agents are imported unpublished: publish them before the parent can delegate to them' });

	return issues;
}

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.level === 'error');

export function formatIssues(issues: Issue[]) {
	const icon = { error: '✖', warning: '▲', info: 'ℹ' } as const;
	return issues.map((i) => `${icon[i.level]} ${i.level}${i.agent ? ` [${i.agent}]` : ''}${i.path ? ` ${i.path}` : ''}: ${i.message}`).join('\n');
}
