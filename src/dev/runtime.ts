/**
 * Run a compiled agent locally on @n8n/agents: our own config → runtime mapping (n8n does the same server-side).
 *
 * Real locally: model (your provider key), instructions, custom tools, skills, memory (in-process), reasoning,
 * max iterations, tool concurrency, MCP servers (auth from env), packaged sub-agents, tool approvals.
 * Mocked: node tools and workflow tools (or run on n8n with `remote`).
 * Not yet: vector stores, web search, guardrails, channels, observational/episodic memory.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { decodeBase64 } from '../core/content.js';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { tsImport } from 'tsx/esm/api';

import type { CompiledAgent } from '../builders/agent.js';
import { runRemoteWorkflow, type RemoteBridge } from './remote.js';
import { budgetRunOptions, configureMemory, setUpVectorStores, setUpWebSearch } from './capabilities.js';
import { loadSandboxedTool } from './sandbox.js';

// Loaded lazily so the builder/CLI work without @n8n/agents' runtime deps being touched.
export type AgentsModule = typeof import('@n8n/agents');
const loadAgents = () => import('@n8n/agents') as Promise<AgentsModule>;

/** Tool name → fake implementation. Return anything JSON-serialisable. */
export type Mocks = Record<string, (input: Record<string, unknown>) => unknown | Promise<unknown>>;
/** Type helper for `<agent>.mocks.ts`: `export default defineMocks({ send_email: async (i) => ({ sent: true }) })`. */
export const defineMocks = (mocks: Mocks) => mocks;

export type LocalAgentOptions = {
	/**
	 * Model to run with: an ID such as "openrouter/google/gemini-3.1-flash-lite" (default: N8N_AGENTS_DEV_MODEL, then
	 * the agent's own model), or an AI SDK LanguageModel object, e.g. a scripted mock for tests.
	 */
	model?: string | { modelId: string; specificationVersion: string };
	mocks?: Mocks;
	/** Where to write the skill files the runtime loads. */
	workDir: string;
	env?: NodeJS.ProcessEnv;
	/** Shared across reloads so a dev session keeps its conversation. */
	memory?: unknown;
	/** Run workflow tools on an n8n instance through the dev bridge (see dev/remote.ts) instead of mocking them. */
	remote?: RemoteBridge;
	/** Every agent in the package, so packaged sub-agents can run locally. */
	packageAgents?: CompiledAgent[];
	/** Run custom tools under n8n's sandbox rules (see dev/sandbox.ts) instead of plain Node. */
	sandbox?: boolean | { timeoutMs?: number };
	/** HTTP for model calls and the --remote bridge, e.g. a Cassette's fetch to record or replay them. */
	fetch?: typeof fetch;
	/** Replaying from a cassette: run without the provider's API key. */
	offline?: boolean;
	/** @internal sub-agent chain, to stop cycles */
	chain?: string[];
};

export type LocalAgent = {
	agent: InstanceType<AgentsModule['Agent']>;
	model: string;
	/** What runs for real, what is mocked, what is skipped. */
	notes: string[];
	/** Disconnect MCP servers (also for sub-agents). */
	close(): Promise<void>;
	/** Extra options for each run on a thread (e.g. the budget guardrail). */
	runOptions?: (threadId: string, onNotice?: (code: string) => void) => Record<string, unknown>;
};

const KEY_ENV: Record<string, string> = {
	openrouter: 'OPENROUTER_API_KEY',
	anthropic: 'ANTHROPIC_API_KEY',
	openai: 'OPENAI_API_KEY',
	google: 'GOOGLE_GENERATIVE_AI_API_KEY',
};
const keyEnvFor = (provider: string) => KEY_ENV[provider] ?? `${provider.toUpperCase().replace(/-/g, '_')}_API_KEY`;

export function resolveModel(configModel: string, options: { model?: string; env?: NodeJS.ProcessEnv; offline?: boolean }) {
	const env = options.env ?? process.env;
	const id = options.model ?? env.N8N_AGENTS_DEV_MODEL ?? configModel;
	if (!id) throw new Error('No model: the agent has none and N8N_AGENTS_DEV_MODEL / --model is not set');
	const provider = id.split('/')[0]!;
	const keyName = keyEnvFor(provider);
	// An empty variable counts as unset (CI passes `${{ secrets.X }}` as '' when the secret isn't configured).
	const apiKey = env[keyName] || (options.offline ? 'offline-replay' : undefined);
	if (!apiKey) {
		const hint = id === configModel ? ` (the agent's model; n8n's own credentials, such as the AI Gateway, are not available locally)` : '';
		throw new Error(`No ${keyName} for model "${id}"${hint}. Set ${keyName}, or pick another model with --model / N8N_AGENTS_DEV_MODEL, e.g. openrouter/google/gemini-3.1-flash-lite`);
	}
	return { id, apiKey };
}

export type JsonSchema = { type: 'object'; properties: Record<string, { type?: string; description?: string }>; required: string[]; additionalProperties?: false };

const FROM_AI = /\$fromAI\(\s*(['"`])((?:(?!\1).)+)\1(?:\s*,\s*(['"`])((?:(?!\3).)*)\3)?(?:\s*,\s*(['"`])((?:(?!\5).)*)\5)?/g;

/** Node tool input schema from the `$fromAI('key', 'description', 'type')` expressions in its parameters. */
export function fromAiSchema(parameters: unknown): JsonSchema {
	const schema: JsonSchema = { type: 'object', properties: {}, required: [] };
	const visit = (v: unknown) => {
		if (typeof v === 'string')
			for (const m of v.matchAll(FROM_AI)) {
				const [, , key, , description, , type] = m;
				const t = type && ['string', 'number', 'boolean', 'json'].includes(type) ? (type === 'json' ? 'object' : type) : 'string';
				schema.properties[key!] = { type: t, ...(description && { description }) };
				if (!schema.required.includes(key!)) schema.required.push(key!);
			}
		else if (Array.isArray(v)) v.forEach(visit);
		else if (v && typeof v === 'object') Object.values(v).forEach(visit);
	};
	visit(parameters);
	return schema;
}

const placeholder = (kind: string, name: string) => async (input: Record<string, unknown>) => ({
	mocked: true,
	note: `No mock for ${kind} "${name}": add one in <agent>.mocks.ts. Returning a placeholder.`,
	input,
});

export async function createLocalAgent(compiled: CompiledAgent, options: LocalAgentOptions): Promise<LocalAgent> {
	const agentsModule = await loadAgents();
	const { Agent, Memory, Tool, McpClient, wrapToolForApproval, createDelegateSubAgentTool, generateResultToDelegateSubAgentOutput, loadRuntimeSkillSourceFromDirectory, renderDelegateSubAgentPrompt } =
		await loadAgents();
	const closers: (() => Promise<void>)[] = [];
	type Approvable = { requireApproval(): unknown };
	const approval = <T extends Approvable>(tool: T, required: boolean | undefined) => (required ? (tool.requireApproval() as T) : tool);
	const config = compiled.config;
	const notes: string[] = [];
	const mocks = options.mocks ?? {};
	const model =
		options.model && typeof options.model === 'object'
			? { id: `mock/${options.model.modelId}`, languageModel: options.model }
			: resolveModel(config.model, { model: options.model, env: options.env, offline: options.offline });

	const agent = new Agent(compiled.name)
		.model(('languageModel' in model ? model.languageModel : model) as never)
		.instructions(config.instructions || ' ');
	if (options.fetch) agent.modelFetch(options.fetch);

	for (const ref of config.tools ?? []) {
		if (ref.enabled === false) continue;
		if (ref.type === 'custom') {
			const file = compiled.toolFiles[ref.id];
			if (!file) {
				notes.push(`custom tool ${ref.id}: no source file, skipped`);
				continue;
			}
			const mod = (await tsImport(pathToFileURL(file).href, import.meta.url)) as { default: Parameters<typeof agent.tool>[0] };
			if (mocks[ref.id]) {
				const d = compiled.tools[ref.id]!.descriptor;
				agent.tool(
					approval(
						new Tool(ref.id).description(d.description).input((d.inputSchema ?? { type: 'object', properties: {} }) as never).handler(async (i) => mocks[ref.id]!(i as Record<string, unknown>)),
						ref.requireApproval,
					),
				);
				notes.push(`custom tool ${ref.id}: mocked`);
			} else if (options.sandbox) {
				try {
					const built = await loadSandboxedTool(file, {
						modules: { '@n8n/agents': agentsModule, zod: await import('zod') },
						...(typeof options.sandbox === 'object' && { timeoutMs: options.sandbox.timeoutMs }),
						onConsole: (level, msg) => console.log(`  [${ref.id} console.${level}] ${msg} (n8n discards tool console output)`),
					});
					agent.tool((ref.requireApproval && !built.approval ? wrapToolForApproval(built as never, { requireApproval: true }) : built) as never);
					notes.push(`custom tool ${ref.id}: sandboxed like n8n (no network or Node APIs, 5 s per call)`);
				} catch (err) {
					notes.push(`custom tool ${ref.id}: fails in n8n's sandbox, skipped: ${err instanceof Error ? err.message : String(err)}`);
				}
			} else {
				agent.tool(approval(mod.default as unknown as Approvable, ref.requireApproval) as never);
				notes.push(`custom tool ${ref.id}: real (runs in Node, not n8n's sandbox)`);
			}
		} else if (ref.type === 'node') {
			const handler = mocks[ref.name] ?? placeholder('node tool', ref.name);
			agent.tool(approval(new Tool(ref.name)
					.description(ref.description ?? `Execute node ${ref.node.nodeType}`)
					.input(fromAiSchema(ref.node.nodeParameters) as never)
					.handler(async (i) => handler(i as Record<string, unknown>)), ref.requireApproval));
			notes.push(`node tool ${ref.name} (${ref.node.nodeType}): ${mocks[ref.name] ? 'mocked' : 'placeholder mock'}`);
		} else {
			const name = ref.name ?? ref.workflow;
			const schema: JsonSchema = { type: 'object', properties: {}, required: [], additionalProperties: false };
			for (const [key, input] of Object.entries(ref.inputs ?? {}))
				if (input.mode === 'ai') {
					schema.properties[key] = { type: 'string', ...(input.description && { description: input.description }) };
					schema.required.push(key);
				}
			const fixed = Object.fromEntries(
				Object.entries(ref.inputs ?? {}).flatMap(([k, v]) => (v.mode === 'fixed' ? [[k, v.value]] : [])),
			);
			const expressions = Object.entries(ref.inputs ?? {}).filter(([, v]) => v.mode === 'expression').map(([k]) => k);
			const remote = options.remote;
			const workflowId = ref.workflowId;
			let handler: (i: Record<string, unknown>) => unknown;
			let how: string;
			if (mocks[name]) {
				handler = mocks[name]!;
				how = 'mocked';
			} else if (remote && workflowId) {
				// Only the declared AI inputs come from the model, and fixed values always win.
				const aiKeys = new Set(Object.keys(schema.properties));
				handler = (i) => runRemoteWorkflow(remote, workflowId, { ...Object.fromEntries(Object.entries(i).filter(([k]) => aiKeys.has(k))), ...fixed }, options.fetch);
				how = `on n8n (${workflowId})${expressions.length ? `; expression inputs not set locally: ${expressions.join(', ')}` : ''}`;
			} else {
				handler = placeholder('workflow tool', name);
				how = remote ? 'placeholder mock (no workflowId to run it by)' : 'placeholder mock';
			}
			agent.tool(approval(new Tool(name).description(ref.description ?? `Execute the "${ref.workflow}" workflow`).input(schema as never).handler(async (i) => handler(i as Record<string, unknown>)), ref.requireApproval));
			notes.push(`workflow tool ${name}: ${how}`);
		}
	}

	// Skills: write SKILL.md (+ references) and load them the way the runtime loads a skill folder.
	const skills = Object.values(compiled.skills);
	if (skills.length) {
		const dir = path.join(options.workDir, 'skills', compiled.id);
		rmSync(dir, { recursive: true, force: true });
		for (const s of skills) {
			const sd = path.join(dir, s.name.replace(/[^A-Za-z0-9_-]+/g, '-') || 'skill');
			mkdirSync(sd, { recursive: true });
			writeFileSync(path.join(sd, 'SKILL.md'), `---\nname: ${JSON.stringify(s.name)}\ndescription: ${JSON.stringify(s.description)}\n---\n\n${s.instructions}\n`);
			for (const r of s.references ?? []) {
				// Never write outside the skill's folder, whatever the reference path says.
				const target = path.resolve(sd, r.path);
				if (!target.startsWith(path.resolve(sd) + path.sep) || target === path.resolve(sd, 'SKILL.md')) throw new Error(`skill ${s.name}: reference path leaves its folder: ${r.path}`);
				mkdirSync(path.dirname(target), { recursive: true });
				writeFileSync(target, r.isBinary ? decodeBase64(r.content) : r.content);
			}
		}
		agent.skills(loadRuntimeSkillSourceFromDirectory(dir));
		notes.push(`skills: ${skills.map((s) => s.name).join(', ')}`);
	}
	const external = (config.skills ?? []).filter((s) => !compiled.skills[s.id]);
	if (external.length) notes.push(`skills not packaged (exist only on n8n), skipped: ${external.map((s) => s.id).join(', ')}`);

	// MCP servers. n8n's credentials aren't available locally: auth comes from the environment.
	for (const server of config.mcpServers ?? []) {
		if (!server.url) {
			notes.push(`MCP ${server.name}: no url, skipped`);
			continue;
		}
		const auth = mcpAuthFromEnv(server.name, server.authentication, options.env ?? process.env);
		if ('missing' in auth) {
			notes.push(`MCP ${server.name}: skipped, ${auth.missing}`);
			continue;
		}
		const perms = server.toolPermissions;
		const client = new McpClient([
			{
				name: server.name,
				url: server.url,
				transport: server.transport ?? 'streamableHttp',
				...(auth.headers && { headers: auth.headers }),
				// Through the same fetch as the model, so cassettes record and replay MCP traffic too.
				...(options.fetch && { fetch: options.fetch }),
				...(server.connectionTimeoutMs && { connectionTimeoutMs: server.connectionTimeoutMs }),
				...(perms && {
					// n8n's read/write categories use the MCP readOnlyHint annotation; per-tool settings win.
					configureTools: (tools: { name: string; annotations?: { readOnlyHint?: boolean } }[]) => {
						const permission = (t: (typeof tools)[number]) => perms.tools?.[t.name] ?? (t.annotations?.readOnlyHint ? perms.categories.read : perms.categories.write);
						return {
							toolFilter: { mode: 'exclude' as const, tools: tools.filter((t) => permission(t) === 'blocked').map((t) => t.name) },
							requireApproval: tools.filter((t) => permission(t) === 'require_approval').map((t) => t.name),
						};
					},
				}),
			},
		] as never);
		agent.mcp(client);
		closers.push(() => client.close());
		notes.push(`MCP ${server.name}: ${server.url}${auth.how ? ` (${auth.how})` : ''}`);
	}

	// Packaged sub-agents run locally (same model, mocks and remote); others only exist on n8n.
	const subRefs = (config.subAgents?.agents ?? []).filter((s) => s.enabled !== false);
	if (subRefs.length) {
		const chain = [...(options.chain ?? []), compiled.id];
		const children = new Map<string, LocalAgent>();
		const available: { id: string; name: string; useWhen?: string }[] = [];
		for (const ref of subRefs) {
			const child = options.packageAgents?.find((a) => a.id === ref.agentId);
			if (!child) {
				notes.push(`sub-agent ${ref.agentId}: not in this package (exists only on n8n), skipped`);
				continue;
			}
			if (chain.includes(child.id)) {
				notes.push(`sub-agent ${child.name}: delegation cycle, skipped`);
				continue;
			}
			const local = await createLocalAgent(child, { ...options, memory: undefined, chain });
			closers.push(() => local.close());
			children.set(child.id, local);
			available.push({ id: child.id, name: child.name, ...(ref.useWhen && { useWhen: ref.useWhen }) });
			notes.push(`sub-agent ${child.name}: local${local.notes.length ? ` (${local.notes.join('; ')})` : ''}`);
		}
		// Delegation results go back to the model, so their IDs are counters, not clocks or UUIDs: runs stay
		// repeatable (and cassettes keep matching).
		let delegations = 0;
		if (available.length)
			agent.tool(
				createDelegateSubAgentTool({
					availableSubAgents: available,
					policy: { maxChildren: config.subAgents?.maxChildren ?? 10 },
					runSubAgent: async (request) => {
						const child = children.get(request.subAgentId);
						if (!child) throw new Error(`unknown sub-agent ${request.subAgentId}`);
						const n = ++delegations;
						const threadId = `sub-${request.subAgentId}-${n}`;
						const result = await child.agent.generate(renderDelegateSubAgentPrompt(request), {
							persistence: { resourceId: `dev-${request.subAgentId}`, threadId },
						});
						return { ...generateResultToDelegateSubAgentOutput(request.taskPath, result, threadId), runId: `sub-run-${request.subAgentId}-${n}` };
					},
				}),
			);
	}

	const env = options.env ?? process.env;
	const note = (t: string) => notes.push(t);
	await setUpWebSearch(agent, config, model.id, env, note, options.fetch);
	await setUpVectorStores(agent, config, env, mocks as never, note);
	const runOptions = await budgetRunOptions(config, compiled.id, note);

	agent.checkpoint('memory'); // needed to suspend for approvals
	const memory = (options.memory as InstanceType<typeof Memory> | undefined) ?? new Memory().storage('memory');
	// Memory workers (observer/reflector) use the run model, through the same fetch (so cassettes cover them).
	const workerModel = 'languageModel' in model ? model.languageModel : options.fetch ? agentsModule.createModel(model as never, options.fetch) : model;
	await configureMemory(memory, config, workerModel, env, note);
	agent.memory(memory as never);
	const run = config.config;
	if (run?.reasoning) agent.reasoning(run.reasoning);
	if (run?.toolCallConcurrency) agent.toolCallConcurrency(run.toolCallConcurrency);
	if (run?.maxIterations) agent.configuration({ maxIterations: run.maxIterations });

	if (config.tasks?.length) notes.push(`schedules: run one with "/task <name>"`);

	return {
		agent,
		model: model.id,
		notes,
		...(runOptions && { runOptions }),
		close: async () => {
			await Promise.allSettled(closers.map((c) => c()));
		},
	};
}

const envName = (server: string) => server.toUpperCase().replace(/[^A-Z0-9]+/g, '_');

/**
 * MCP auth from the environment, by server name (e.g. "docs" → MCP_DOCS_*):
 *   bearerAuth: `MCP_<NAME>_TOKEN` · headerAuth / multipleHeadersAuth: `MCP_<NAME>_HEADERS` = JSON object of headers.
 */
export function mcpAuthFromEnv(server: string, authentication: string | undefined, env: NodeJS.ProcessEnv): { headers?: Record<string, string>; how?: string } | { missing: string } {
	const name = envName(server);
	if (!authentication || authentication === 'none') return {};
	if (authentication === 'bearerAuth') {
		const token = env[`MCP_${name}_TOKEN`];
		return token ? { headers: { Authorization: `Bearer ${token}` }, how: `token from MCP_${name}_TOKEN` } : { missing: `set MCP_${name}_TOKEN for its bearer token` };
	}
	if (authentication === 'headerAuth' || authentication === 'multipleHeadersAuth') {
		const raw = env[`MCP_${name}_HEADERS`];
		if (!raw) return { missing: `set MCP_${name}_HEADERS to a JSON object of headers` };
		try {
			return { headers: JSON.parse(raw) as Record<string, string>, how: `headers from MCP_${name}_HEADERS` };
		} catch {
			return { missing: `MCP_${name}_HEADERS is not valid JSON` };
		}
	}
	// OAuth: the flow isn't run locally; an access token obtained elsewhere works as a bearer token.
	const token = env[`MCP_${name}_TOKEN`];
	return token
		? { headers: { Authorization: `Bearer ${token}` }, how: `${authentication}: access token from MCP_${name}_TOKEN` }
		: { missing: `${authentication}: the OAuth flow isn't run locally; set MCP_${name}_TOKEN to an access token` };
}
