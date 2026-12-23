import type { AgentConfig, HumanReview, ModelGuardrail, ToolGuardrail, VectorStore } from '../schema/config.js';
import type { CustomToolBody, SkillBody, TaskBody } from '../schema/package.js';
import { DEFAULT_TARGET, getTarget, type Target } from '../targets.js';
import { alnum16 } from '../util/ids.js';
import type { ChannelBuilder } from './channel.js';
import { parsePackage, type AgentBase } from './from-package.js';
import { credentialIdsIn, workflowIdsIn } from '../validate.js';
import type { SourceFiles } from '../core/files.js';
import { getHost } from '../core/host.js';
import { BuildContext, type Content, type Issue } from './context.js';
import { credentialId, CredentialRef, type CredentialInput } from './credential.js';
import type { Mcp } from './mcp.js';
import type { Skill } from './skill.js';
import type { Task } from './task.js';
import type { ToolBuilder } from './tools.js';
import { AGENT_DECISION_TRIGGER, compileWorkflow, type CompiledWorkflow, type WorkflowSource } from './workflow.js';

export type WorkflowGuardrail = Extract<ToolGuardrail, { kind: 'workflow' }>;
/**
 * A tool guardrail. A `workflow` one may take `workflow` (built with @n8n/workflow-sdk, or workflow JSON) in place of
 * `workflowId`: it's then packaged with the agent, unpublished unless `publish: true`.
 */
export type GuardrailInput = ToolGuardrail | (Omit<WorkflowGuardrail, 'workflowId'> & { workflow: WorkflowSource; publish?: boolean; workflowId?: never });

export type WorkflowModelGuardrail = Extract<ModelGuardrail, { kind: 'workflow' }>;
/** A guardrail on model calls. A `workflow` one may take `workflow` in place of `workflowId`, as in `GuardrailInput`. */
export type ModelGuardrailInput = ModelGuardrail | (Omit<WorkflowModelGuardrail, 'workflowId'> & { workflow: WorkflowSource; publish?: boolean; workflowId?: never });

export type WorkflowReview = Extract<HumanReview, { method: 'workflow' }>;
export type ChannelReviewInput = Omit<Extract<HumanReview, { method: 'channel' }>, 'credentialId'> & { credential?: CredentialInput };
/** A human review: decided by a workflow (packaged, or one that exists), or by a message on a chat channel. */
export type HumanReviewInput = WorkflowReview | (Omit<WorkflowReview, 'workflowId'> & { workflow: WorkflowSource; publish?: boolean; workflowId?: never }) | ChannelReviewInput;

type RunConfig = NonNullable<AgentConfig['config']>;
type Memory = NonNullable<AgentConfig['memory']>;
/** A model and the credential to call it with (`AI_GATEWAY` on n8n Cloud). */
export type ModelRef = { model: string; credential: CredentialInput };

export type MemoryOptions = {
	enabled?: boolean;
	/** Observational memory: `true`, or its tuning options. */
	observational?: boolean | (Omit<NonNullable<Memory['observationalMemory']>, 'observerModel' | 'reflectorModel'> & { observerModel?: ModelRef; reflectorModel?: ModelRef });
	/** Episodic memory: needs a credential (`MANAGED` on Cloud). */
	episodic?:
		| false
		| { credential: CredentialInput; reflectorModel?: ModelRef; topK?: number; maxEntriesPerRun?: number; guidance?: { include?: string[]; exclude?: string[] } };
};

export type VectorStoreInput = Omit<VectorStore, 'credential' | 'embedding'> & {
	credential: CredentialInput;
	embedding: ModelRef;
};

type SubAgentRef = { agent: Agent | string; useWhen?: string; enabled?: boolean };

export type CompiledAgent = {
	id: string;
	name: string;
	availableInMCP: boolean;
	config: AgentConfig;
	tools: Record<string, CustomToolBody>;
	skills: Record<string, SkillBody>;
	tasks: Record<string, TaskBody>;
	credentials: Map<string, CredentialRef>;
	/** Workflows built with workflow-sdk that this agent's tools use; packaged alongside. */
	workflows: CompiledWorkflow[];
	/** Custom tool ID → source file (for running locally). Not packaged. */
	toolFiles: Record<string, string>;
};

export type CompiledPackage = {
	target: Target;
	/** The root agent first, then its sub-agents. */
	agents: CompiledAgent[];
	/** Workflows packaged on their own (not used by an agent here), e.g. the dev bridge. */
	workflows?: CompiledWorkflow[];
	issues: Issue[];
};

export type BuildOptions = {
	/**
	 * Where file(), Skill.fromDir and customTool(path) read from: `memoryFiles({...})`, or `nodeFiles(dir)` in Node.
	 * Default in Node: the disk, relative to `baseDir`. Without one, only in-memory content can be used.
	 */
	files?: SourceFiles;
	/** Node: the directory relative paths resolve against (default: the current directory). */
	baseDir?: string;
};

/**
 * An n8n Agent, built fluently. Nothing is read or validated until `build()`.
 *
 *   export default new Agent('Support bot')
 *     .model('anthropic/claude-sonnet-4-5', credential('Anthropic', 'anthropicApi'))
 *     .instructions(file('./instructions.md'))
 *     .tool(customTool('./tools/lookup.ts'))
 *     .skill(skill('./skills/triage'))
 */
export class Agent {
	private agentId?: string;
	private targetName: Target = DEFAULT_TARGET;
	private desc?: string;
	private modelName = '';
	private modelCredential?: CredentialInput;
	private instructionsText: Content = '';
	private personalisation?: AgentConfig['personalisation'];
	private memoryOptions?: MemoryOptions;
	private toolList: ToolBuilder[] = [];
	private skillList: Skill[] = [];
	private taskList: Task[] = [];
	private mcpList: Mcp[] = [];
	private vectorStoreList: VectorStoreInput[] = [];
	private channelList: ChannelBuilder[] = [];
	private subAgentList: SubAgentRef[] = [];
	private subAgentOptions: { maxChildren?: number; modelsByDifficulty?: Partial<Record<'low' | 'medium' | 'high', ModelRef>> } = {};
	private runConfig: Omit<RunConfig, 'webSearch'> & { webSearch?: Omit<NonNullable<RunConfig['webSearch']>, 'credential'> & { credential?: CredentialInput } } = {};
	private guardrails: GuardrailInput[] = [];
	private modelGuardrails: ModelGuardrailInput[] = [];
	private reviewList: HumanReviewInput[] = [];
	private inMcp = false;
	private rawConfig: Partial<AgentConfig>[] = [];
	/** Set by fromPackage: the package's agent, which builder calls change on top of. */
	private base?: AgentBase;
	/** Other agents from the same package (sub-agents), built and packaged with this one. */
	private packagedWith: Agent[] = [];
	/** Which setters were called (on a loaded agent, only these replace the package's values). */
	private touched = new Set<string>();
	private removed = { tools: new Set<string>(), skills: new Set<string>(), tasks: new Set<string>(), channels: new Set<string>(), mcp: new Set<string>(), vectorStores: new Set<string>(), subAgents: new Set<string>() };

	constructor(private agentName: string) {}

	/**
	 * Load an agent from a package (.n8np bytes, or its files as read by `readPackage`) to change and rebuild it:
	 * `Agent.fromPackage(bytes).instructions('…').removeTool('send_email').build()`. Whatever isn't changed is kept
	 * exactly, including custom tool code (never run), skills, schedules, packaged workflows, credential IDs and the
	 * package's sub-agents. `rootAgentId` picks the agent to edit when the package holds several (default: the one no
	 * other agent delegates to).
	 */
	static fromPackage(input: Uint8Array | ArrayBuffer | Record<string, unknown>, options: { rootAgentId?: string } = {}): Agent {
		const parsed = parsePackage(input, options.rootAgentId);
		const byId = new Map(
			parsed.agents.map((a) => {
				const agent = new Agent(a.name).id(a.id).target(parsed.target);
				agent.base = a.base;
				return [a.id, agent] as const;
			}),
		);
		const root = byId.get(parsed.rootId)!;
		root.packagedWith = [...byId.values()].filter((a) => a !== root);
		return root;
	}

	/** Agents loaded from the same package (sub-agents), to change them too. */
	packageAgent(idOrName: string): Agent | undefined {
		return [this, ...this.packagedWith].find((a) => a.agentId === idOrName || a.agentName === idOrName);
	}

	/** Change the agent's name (it stays the same agent: the ID doesn't change). */
	rename(name: string) {
		this.agentName = name;
		this.touched.add('name');
		return this;
	}
	/** Remove a tool by name (custom tool ID, node tool name, or workflow tool name). */
	removeTool(name: string) {
		this.removed.tools.add(name);
		return this;
	}
	/** Remove a skill by ID or name. */
	removeSkill(idOrName: string) {
		this.removed.skills.add(idOrName);
		return this;
	}
	/** Remove a schedule by ID or name. */
	removeTask(idOrName: string) {
		this.removed.tasks.add(idOrName);
		return this;
	}
	/** Remove channels of a type (e.g. "telegram"). */
	removeChannel(type: string) {
		this.removed.channels.add(type);
		return this;
	}
	removeMcp(name: string) {
		this.removed.mcp.add(name);
		return this;
	}
	removeVectorStore(name: string) {
		this.removed.vectorStores.add(name);
		return this;
	}
	removeSubAgent(agentId: string) {
		this.removed.subAgents.add(agentId);
		this.packagedWith = this.packagedWith.filter((a) => a.agentId !== agentId);
		return this;
	}

	get name() {
		return this.agentName;
	}

	/** The agent's ID on the target (16 letters/digits). Default: derived from the name, so renaming makes a new agent. */
	id(id: string) {
		this.agentId = id;
		return this;
	}
	/** n8n version to build for. */
	target(target: Target) {
		this.targetName = target;
		return this;
	}
	description(text: string) {
		this.desc = text;
		this.touched.add('description');
		return this;
	}
	/** "provider/model". Credential: a `credential(...)`, or `AI_GATEWAY` on n8n Cloud. */
	model(model: string, credential?: CredentialInput) {
		this.modelName = model;
		this.touched.add('model');
		this.modelCredential = credential;
		return this;
	}
	instructions(text: Content) {
		this.instructionsText = text;
		this.touched.add('instructions');
		return this;
	}
	icon(icon: string, gradient?: NonNullable<AgentConfig['personalisation']>['gradient']) {
		this.personalisation = { icon, ...(gradient && { gradient }) };
		this.touched.add('personalisation');
		return this;
	}
	memory(options: MemoryOptions = {}) {
		this.memoryOptions = options;
		this.touched.add('memory');
		return this;
	}
	tool(t: ToolBuilder | ToolBuilder[]) {
		this.toolList.push(...(Array.isArray(t) ? t : [t]));
		return this;
	}
	skill(s: Skill | Skill[]) {
		this.skillList.push(...(Array.isArray(s) ? s : [s]));
		return this;
	}
	task(t: Task | Task[]) {
		this.taskList.push(...(Array.isArray(t) ? t : [t]));
		return this;
	}
	mcp(server: Mcp) {
		this.mcpList.push(server);
		return this;
	}
	vectorStore(store: VectorStoreInput) {
		this.vectorStoreList.push(store);
		return this;
	}
	channel(c: ChannelBuilder) {
		this.channelList.push(c);
		return this;
	}
	/**
	 * Delegate to another agent. Pass an `Agent` to package it alongside (its ID is wired for you),
	 * or the ID of an agent that already exists on the target. Sub-agents must be published before
	 * the parent can delegate to them.
	 */
	subAgent(agent: Agent | string, options: { useWhen?: string; enabled?: boolean } = {}) {
		this.subAgentList.push({ agent, ...options });
		return this;
	}
	/** Max sub-agent runs in parallel (1–20, n8n default 10). */
	maxSubAgents(n: number) {
		this.subAgentOptions.maxChildren = n;
		return this;
	}
	subAgentModels(models: Partial<Record<'low' | 'medium' | 'high', ModelRef>>) {
		this.subAgentOptions.modelsByDifficulty = models;
		return this;
	}
	reasoning(level: 'low' | 'medium' | 'high' = 'medium') {
		this.runConfig.reasoning = level;
		return this;
	}
	promptCaching(config: boolean | NonNullable<RunConfig['promptCaching']> = true) {
		this.runConfig.promptCaching = typeof config === 'boolean' ? { enabled: config } : config;
		return this;
	}
	webSearch(config: boolean | { provider?: 'auto' | 'native' | 'brave' | 'searxng'; credential?: CredentialInput } = true) {
		this.runConfig.webSearch = typeof config === 'boolean' ? { enabled: config } : { enabled: true, ...config };
		return this;
	}
	toolCallConcurrency(n: number) {
		this.runConfig.toolCallConcurrency = n;
		return this;
	}
	maxIterations(n: number) {
		this.runConfig.maxIterations = n;
		return this;
	}
	/**
	 * n8n 3.5+: whether the agent's sandbox may reach the public internet. Left out, the instance's policy decides; an
	 * instance that turns egress off wins over `true`.
	 */
	sandboxEgress(enabled = true) {
		this.runConfig.sandboxEgress = enabled;
		return this;
	}
	/** n8n 3.6+: call a Microsoft Foundry (`azure-openai/…`) deployment on the Responses API instead of Chat Completions. */
	responsesApi(enabled = true) {
		this.runConfig.responsesApiEnabled = enabled;
		return this;
	}
	budget(budget: NonNullable<NonNullable<RunConfig['guardrails']>['budget']>) {
		this.runConfig.guardrails = { ...this.runConfig.guardrails, budget };
		return this;
	}
	/**
	 * A check before or after tool calls. For `kind: 'workflow'` (n8n 3.4.1+) pass `workflowId` of an existing check
	 * workflow, or `workflow` to package one with the agent. From n8n 3.5, `response` says what happens to a flagged
	 * call: `block`, `redact` (pattern checks only) or `approval`, which needs the `approvalConfigurationId` of a
	 * workflow `humanReview`.
	 */
	guardrail(g: GuardrailInput) {
		this.guardrails.push(g);
		return this;
	}
	/**
	 * n8n 3.7+: a check on what goes into the model (the last user message) or comes out of it. The same kinds as
	 * `guardrail`, without `tools`. Without `stage`, it runs both before and after the model call.
	 */
	modelGuardrail(g: ModelGuardrailInput) {
		this.modelGuardrails.push(g);
		return this;
	}
	/**
	 * n8n 3.4.1+: a review that tools can route approvals to with `approvalRoute`. n8n refuses it unless the instance
	 * has `human-review` in N8N_AGENTS_MODULES.
	 */
	humanReview(review: HumanReviewInput) {
		this.reviewList.push(review);
		return this;
	}
	availableInMCP(value = true) {
		this.inMcp = value;
		this.touched.add('availableInMCP');
		return this;
	}
	/** Escape hatch: merged over the generated config (shallow per key). For options the SDK doesn't cover yet. */
	raw(config: Partial<AgentConfig>) {
		this.rawConfig.push(config);
		return this;
	}

	/** Compile this agent and its packaged sub-agents. Reads files and imports custom tools. */
	async build(options: BuildOptions = {}): Promise<CompiledPackage> {
		const files = options.files ?? getHost().defaultFiles?.(options.baseDir);
		const compiled = new Map<Agent, CompiledAgent>();
		const issues: Issue[] = [];
		const visit = async (agent: Agent, chain: Agent[]) => {
			if (compiled.has(agent)) return compiled.get(agent)!;
			if (chain.includes(agent)) throw new Error(`Sub-agent cycle: ${[...chain, agent].map((a) => a.name).join(' → ')}`);
			const subIds: string[] = [];
			for (const s of agent.subAgentList) if (s.agent instanceof Agent) subIds.push((await visit(s.agent, [...chain, agent])).id);
			const c = await agent.compileOne(files, issues, subIds, this.targetName);
			compiled.set(agent, c);
			for (const other of agent.packagedWith) await visit(other, []);
			return c;
		};
		await visit(this, []);
		const root = compiled.get(this)!;
		const agents = [root, ...[...compiled.values()].filter((a) => a !== root)];
		return { target: this.targetName, agents, issues };
	}

	/** The builder config only: what the agent builder's "Import JSON" accepts. */
	async toConfig(options?: BuildOptions) {
		return (await this.build(options)).agents[0]!.config;
	}

	private async compileOne(files: SourceFiles | undefined, issues: Issue[], subAgentIds: string[], target: Target): Promise<CompiledAgent> {
		const id = this.agentId ?? alnum16('agent', this.agentName);
		if (this.base) return this.compileOnto(this.base, id, files, issues, subAgentIds, target);
		const ctx = new BuildContext(files, id, this.agentName, target);
		const cred = (c: CredentialInput | undefined) => credentialId(c, ctx);
		const modelRef = (m: ModelRef) => ({ model: m.model, credential: cred(m.credential)! });

		const config: AgentConfig = { name: this.agentName, model: this.modelName, instructions: ctx.text(this.instructionsText, 'instructions') };
		if (this.desc !== undefined) config.description = this.desc;
		if (this.modelCredential !== undefined) config.credential = cred(this.modelCredential);
		else if (this.modelName) ctx.issue('warning', 'model has no credential: pass credential(...) or AI_GATEWAY (n8n Cloud)', 'model');
		if (this.personalisation) config.personalisation = this.personalisation;

		if (this.memoryOptions) {
			const o = this.memoryOptions;
			const mem: Memory = { enabled: o.enabled ?? true, storage: 'n8n' };
			if (o.observational) {
				const { observerModel, reflectorModel, ...rest } = o.observational === true ? ({} as Exclude<MemoryOptions['observational'], boolean | undefined>) : o.observational;
				mem.observationalMemory = { enabled: true, ...rest, ...(observerModel && { observerModel: modelRef(observerModel) }), ...(reflectorModel && { reflectorModel: modelRef(reflectorModel) }) };
			}
			if (o.episodic === false) mem.episodicMemory = { enabled: false };
			else if (o.episodic) {
				const { credential, reflectorModel, ...rest } = o.episodic;
				mem.episodicMemory = { enabled: true, credential: cred(credential)!, ...rest, ...(reflectorModel && { reflectorModel: modelRef(reflectorModel) }) };
			}
			config.memory = mem;
		}

		const subAgents = [
			...this.subAgentList.map((s) => ({
				agentId: s.agent instanceof Agent ? subAgentIds.shift()! : s.agent,
				...(s.useWhen !== undefined && { useWhen: s.useWhen }),
				...(s.enabled !== undefined && { enabled: s.enabled }),
			})),
		];
		if (subAgents.length || this.subAgentOptions.maxChildren || this.subAgentOptions.modelsByDifficulty) {
			const md = this.subAgentOptions.modelsByDifficulty;
			config.subAgents = {
				...(this.subAgentOptions.maxChildren && { maxChildren: this.subAgentOptions.maxChildren }),
				...(subAgents.length && { agents: subAgents }),
				...(md && { modelsByDifficulty: Object.fromEntries(Object.entries(md).map(([k, v]) => [k, modelRef(v)])) }),
			};
		}

		const tools: Record<string, CustomToolBody> = {};
		const workflows: CompiledWorkflow[] = [];
		const toolFiles: Record<string, string> = {};
		config.tools = [];
		for (const t of this.toolList) {
			const { ref, body, workflow, file } = await t.compile(ctx);
			if (workflow) workflows.push(workflow);
			if (file && body) toolFiles[body.descriptor.name] = file;
			if (body) {
				if (tools[body.descriptor.name]) ctx.issue('error', `two custom tools are named "${body.descriptor.name}"`, 'tools');
				tools[body.descriptor.name] = body;
			}
			config.tools.push(ref);
		}

		const skills: Record<string, SkillBody> = {};
		const skillRefs = this.skillList.map((s) => {
			const c = s.compile(ctx);
			if (c.body) {
				if (skills[c.id]) ctx.issue('error', `two skills share the ID ${c.id} (same name?)`, 'skills');
				skills[c.id] = c.body;
			}
			return { type: 'skill' as const, id: c.id };
		});
		if (skillRefs.length) config.skills = skillRefs;

		const tasks: Record<string, TaskBody> = {};
		if (this.taskList.length)
			config.tasks = this.taskList.map((t) => {
				const c = t.compile(ctx);
				if (tasks[c.id]) ctx.issue('error', `two schedules share the ID ${c.id} (same name?)`, 'tasks');
				tasks[c.id] = c.body;
				return { type: 'task' as const, id: c.id, enabled: c.enabled };
			});

		if (this.channelList.length) config.integrations = this.channelList.map((c) => c.compile(ctx));
		if (this.mcpList.length) config.mcpServers = this.mcpList.map((m) => m.compile(ctx));
		if (this.vectorStoreList.length)
			config.vectorStores = this.vectorStoreList.map((v) => ({ ...v, credential: cred(v.credential)!, embedding: modelRef(v.embedding) }) as VectorStore);

		const { webSearch, ...run } = this.runConfig;
		const runConfig: RunConfig = { ...run };
		if (webSearch) {
			const { credential, ...ws } = webSearch;
			runConfig.webSearch = { ...ws, ...(credential !== undefined && { credential: cred(credential) }) };
		}
		const packaged = (source: WorkflowSource, publish: boolean | undefined, trigger?: string) => {
			const compiled = compileWorkflow(source, ctx, { publish, trigger });
			// Always kept, even with an ID already packaged: validatePackage rejects two different bodies under one ID.
			// Dropping one would let another workflow stand in for a check or a review.
			workflows.push(compiled);
			return compiled;
		};
		const received = ['toolName', 'input', 'guardrailName', ...(getTarget(target).features.guardrailStageBoth ? ['stage'] : [])];
		const checked = <G extends ToolGuardrail | ModelGuardrail>(g: GuardrailInput | ModelGuardrailInput): G => {
			if (g.kind !== 'workflow' || !('workflow' in g)) return g as G;
			const { workflow, publish, workflowId: _, ...rest } = g;
			const compiled = packaged(workflow, publish);
			for (const field of compiled.inputs)
				if (!received.includes(field))
					ctx.issue('warning', `trigger field "${field}" is never filled: a check workflow receives ${received.join(', ')}`, `guardrails.${g.id}`);
			return { ...rest, workflowId: compiled.id } as G;
		};
		const guardrails = this.guardrails.map((g) => checked<ToolGuardrail>(g));
		const modelGuardrails = this.modelGuardrails.map((g) => checked<ModelGuardrail>(g));
		if (guardrails.length) runConfig.guardrails = { ...runConfig.guardrails, tools: guardrails };
		if (modelGuardrails.length) runConfig.guardrails = { ...runConfig.guardrails, main: modelGuardrails };
		if (this.reviewList.length)
			config.hitlConfigurations = this.reviewList.map((r): HumanReview => {
				if (r.method === 'workflow') {
					if (!('workflow' in r)) return r;
					const { workflow, publish, workflowId: _, ...rest } = r;
					return { ...rest, workflowId: packaged(workflow, publish, AGENT_DECISION_TRIGGER).id };
				}
				const { credential, credentialId: given, ...rest } = r as ChannelReviewInput & { credentialId?: string };
				return { ...rest, credentialId: credential !== undefined ? cred(credential)! : (given ?? '') };
			});
		if (Object.keys(runConfig).length) config.config = runConfig;

		if (!config.tools.length) delete config.tools;
		for (const r of this.rawConfig) Object.assign(config, r);

		issues.push(...ctx.issues);
		return { id, name: this.agentName, availableInMCP: this.inMcp, config, tools, skills, tasks, credentials: ctx.credentials, workflows, toolFiles };
	}

	/** A loaded agent: start from the package's agent, apply what the builder changed, added and removed. */
	private async compileOnto(base: AgentBase, id: string, files: SourceFiles | undefined, issues: Issue[], subAgentIds: string[], target: Target): Promise<CompiledAgent> {
		// What the builder itself adds (lists) and sets (touched fields), compiled as for a new agent.
		const saved = this.base;
		this.base = undefined;
		const fresh = await this.compileOne(files, issues, subAgentIds, target);
		this.base = saved;
		const f = fresh.config;
		const c = structuredClone(base.config);
		const r = this.removed;
		const keep = <T,>(list: T[] | undefined, gone: (item: T) => boolean) => (list ?? []).filter((x) => !gone(x));
		const set = <K extends keyof AgentConfig>(k: K, v: AgentConfig[K] | undefined) => (v === undefined ? delete c[k] : (c[k] = v));

		if (this.touched.has('name')) c.name = this.agentName;
		if (this.touched.has('description')) set('description', f.description);
		if (this.touched.has('model')) {
			c.model = f.model;
			if (f.credential !== undefined) c.credential = f.credential;
		}
		if (this.touched.has('instructions')) c.instructions = f.instructions;
		if (this.touched.has('personalisation')) set('personalisation', f.personalisation);
		if (this.touched.has('memory')) set('memory', f.memory);

		const toolName = (t: NonNullable<AgentConfig['tools']>[number]) => (t.type === 'custom' ? t.id : t.type === 'node' ? t.name : (t.name ?? t.workflow));
		const skillGone = (s: { id: string }) => r.skills.has(s.id) || (Object.hasOwn(base.skills, s.id) && r.skills.has(base.skills[s.id]!.name));
		const taskGone = (t: { id: string }) => r.tasks.has(t.id) || (Object.hasOwn(base.tasks, t.id) && r.tasks.has(base.tasks[t.id]!.name));
		const lists = {
			tools: [...keep(c.tools, (t) => r.tools.has(toolName(t))), ...(f.tools ?? [])],
			skills: [...keep(c.skills, skillGone), ...(f.skills ?? [])],
			tasks: [...keep(c.tasks, taskGone), ...(f.tasks ?? [])],
			integrations: [...keep(c.integrations, (i) => r.channels.has(i.type)), ...(f.integrations ?? [])],
			mcpServers: [...keep(c.mcpServers, (m) => r.mcp.has(m.name)), ...(f.mcpServers ?? [])],
			vectorStores: [...keep(c.vectorStores, (v) => r.vectorStores.has(v.name)), ...(f.vectorStores ?? [])],
		};
		for (const [k, v] of Object.entries(lists) as [keyof typeof lists, unknown[]][])
			if (v.length || (base.config[k] as unknown[] | undefined)?.length) (c as Record<string, unknown>)[k] = v;

		if (c.subAgents || f.subAgents) {
			const agents = [...keep(c.subAgents?.agents, (s) => r.subAgents.has(s.agentId)), ...(f.subAgents?.agents ?? [])];
			c.subAgents = { ...c.subAgents, ...f.subAgents, ...(agents.length ? { agents } : {}) };
			if (!agents.length) delete c.subAgents.agents;
		}
		if (f.config) {
			const { guardrails, ...run } = f.config;
			c.config = { ...c.config, ...run };
			if (guardrails)
				c.config.guardrails = {
					...c.config.guardrails,
					...(guardrails.budget && { budget: guardrails.budget }),
					...(guardrails.tools && { tools: [...(c.config.guardrails?.tools ?? []), ...guardrails.tools] }),
					...(guardrails.main && { main: [...(c.config.guardrails?.main ?? []), ...guardrails.main] }),
				};
		}
		for (const raw of this.rawConfig) Object.assign(c, raw);

		// Bodies and credentials that are still referenced.
		const pick = <T,>(bodies: Record<string, T>, ids: Set<string>) => Object.fromEntries(Object.entries(bodies).filter(([k]) => ids.has(k)));
		const toolIds = new Set((c.tools ?? []).flatMap((t) => (t.type === 'custom' ? [t.id] : [])));
		const skillIds = new Set((c.skills ?? []).map((s) => s.id));
		const taskIds = new Set((c.tasks ?? []).map((t) => t.id));
		// A newly added workflow must not take over the ID of a different one that a kept tool, check or review uses.
		const keptRefs = new Set(workflowIdsIn({ tools: keep(base.config.tools, (t) => r.tools.has(toolName(t))), config: base.config.config, hitlConfigurations: base.config.hitlConfigurations }));
		for (const n of fresh.workflows)
			if (keptRefs.has(n.id) && base.workflows.some((w) => w.id === n.id && JSON.stringify(w.body) !== JSON.stringify(n.body)))
				issues.push({ level: 'error', agent: c.name, path: `workflows.${n.name}`, message: `this would replace a different workflow with the same ID ${n.id}, which the agent still uses: give it a different workflow-sdk id` });
		if (f.hitlConfigurations) c.hitlConfigurations = [...(c.hitlConfigurations ?? []), ...f.hitlConfigurations];
		const workflowIds = new Set(workflowIdsIn(c));
		const usedCreds = new Set(credentialIdsIn(c).map((x) => x.id));
		const credentials = new Map([...base.credentials, ...fresh.credentials].filter(([cid]) => usedCreds.has(cid)));
		const workflows = [...base.workflows.filter((w) => workflowIds.has(w.id) && !fresh.workflows.some((n) => n.id === w.id)), ...fresh.workflows];

		return {
			id,
			name: c.name,
			availableInMCP: this.touched.has('availableInMCP') ? this.inMcp : base.availableInMCP,
			config: c,
			tools: { ...pick(base.tools, toolIds), ...fresh.tools },
			skills: { ...pick(base.skills, skillIds), ...fresh.skills },
			tasks: { ...pick(base.tasks, taskIds), ...fresh.tasks },
			credentials,
			workflows,
			toolFiles: fresh.toolFiles,
		};
	}
}

export { CredentialRef };
