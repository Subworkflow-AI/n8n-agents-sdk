/**
 * Agent builder config (the "Export JSON" / package `config` object), per n8n version.
 *
 * Written from observations of real n8n exports and imports, and from release notes. Not copied from n8n.
 * What differs between versions is a `Features` flag; `configSchemas(features)` builds the set for one version.
 *
 * Every object is `.strict()`: n8n drops some unknown keys silently and rejects others, and either way
 * an unknown key in source is almost always a typo, so we report it.
 */
import { z } from 'zod/v3';

export type Features = {
	/** `webhook` channel (3.2+). */
	webhookChannel: boolean;
	/** `config.guardrails.tools`: tool guardrails (3.2+). 3.0.1 strips the key silently. */
	toolGuardrails: boolean;
	/** Skill description max length: 512 in 3.0.1, 1024 in 3.2+. */
	skillDescriptionMax: number;
	/** Where skill bodies live in a package: inside agent.json (3.0.1) or as `skills/<dir>/skill.json` (3.2+). */
	skillsInPackage: 'agent-file' | 'skill-entries';
	/** Tool guardrail `stage` and `tools` may be left out: all stages, all tools (3.3+). */
	guardrailScopeOptional: boolean;
	/** `customRegex` and `customPrompt` tool guardrails (3.2 only; 3.4 rejects them with 400). */
	legacyGuardrailKinds: boolean;
	/** `memory.observationalMemory.windowShares.maxContextWindowTokens` (3.3+; 0 removes the 200k default cap). */
	observationalWindowShares: boolean;
	/** `workflow` tool guardrails: a check workflow run before a tool call (3.4.1+). */
	workflowGuardrail: boolean;
	/** `hitlConfigurations` and `approvalRoute` on tools and MCP servers: human review (3.4.1+, off by default in n8n). */
	humanReview: boolean;
	/** Skill references may be any file, binary ones included, with higher limits (3.4.1+). Before: Markdown under references/. */
	skillFiles: boolean;
	/** Tool guardrail `response` and `approvalConfigurationId` (3.5+). */
	guardrailResponse: boolean;
	/** `config.sandboxEgress`: internet access from the agent's sandbox (3.5+). */
	sandboxEgress: boolean;
	/** `config.responsesApiEnabled`: Microsoft Foundry deployments on the Responses API (3.6+). */
	responsesApi: boolean;
	/** `config.guardrails.main`: guardrails on model calls (3.7+). */
	modelGuardrails: boolean;
	/** Guardrail `stage: 'both'`, workflow guardrails after a call, and the `stage` a check workflow receives (3.7+). */
	guardrailStageBoth: boolean;
	/** Slack `chatAllowlist` (3.7+). */
	slackAllowlist: boolean;
	/** `find_tools` and `call_tool` are n8n's own tool names, refused for an agent's tools (3.7+). */
	reservedToolNames: boolean;
};

/** The union of every target's features, for types. Kinds removed later stay in, so old sources still type-check. */
export const LATEST_FEATURES: Features = {
	webhookChannel: true,
	toolGuardrails: true,
	skillDescriptionMax: 1024,
	skillsInPackage: 'skill-entries',
	guardrailScopeOptional: true,
	legacyGuardrailKinds: true,
	observationalWindowShares: true,
	workflowGuardrail: true,
	humanReview: true,
	skillFiles: true,
	guardrailResponse: true,
	sandboxEgress: true,
	responsesApi: true,
	modelGuardrails: true,
	guardrailStageBoth: true,
	slackAllowlist: true,
	reservedToolNames: true,
};

export const MODEL_REGEX = /^[a-z0-9-]+\/(?:[a-z0-9._:@-]+\/)*[a-z0-9._:@-]+$/i;
export const CUSTOM_TOOL_ID_REGEX = /^[A-Za-z0-9_]+$/;
export const REF_ID_REGEX = /^[A-Za-z0-9_-]+$/;
export const AGENT_ID_REGEX = /^[A-Za-z0-9]{16}$/;
export const AI_GATEWAY_CREDENTIAL = '__AI_GATEWAY_MANAGED__';

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be #RRGGBB');
const model = z.string().regex(MODEL_REGEX, 'must be "provider/model", e.g. "anthropic/claude-sonnet-4-5"');
const modelRef = z.object({ model, credential: z.string() }).strict();

const personalisation = z
	.object({
		icon: z.string().min(1).max(64),
		gradient: z
			.object({
				from: hexColor,
				to: hexColor,
				angle: z.number().int().min(0).max(359).optional(),
				fromStop: z.number().min(0).max(45).optional(),
				toStop: z.number().min(55).max(100).optional(),
			})
			.strict()
			.optional(),
	})
	.strict();

const posInt = z.number().int().min(1);

const memoryFor = (f: Pick<Features, 'observationalWindowShares'>) => z
	.object({
		enabled: z.boolean(),
		storage: z.literal('n8n'),
		observationalMemory: z
			.object({
				enabled: z.boolean().optional(),
				observerModel: modelRef.optional(),
				reflectorModel: modelRef.optional(),
				observerThresholdTokens: posInt.optional(),
				reflectorThresholdTokens: posInt.optional(),
				renderTokenBudget: posInt.optional(),
				observationLogTailLimit: posInt.optional(),
				lockTtlMs: z.number().int().min(0).optional(),
				...(f.observationalWindowShares && {
					windowShares: z.object({ maxContextWindowTokens: z.number().int().min(0).optional() }).strict().optional(),
				}),
			})
			.strict()
			.optional(),
		episodicMemory: z
			.union([
				z.object({ enabled: z.literal(false) }).strict(),
				z
					.object({
						enabled: z.literal(true),
						credential: z.string().min(1),
						reflectorModel: modelRef.optional(),
						topK: z.number().int().min(1).max(100).optional(),
						maxEntriesPerRun: z.number().int().min(1).max(50).optional(),
						guidance: z
							.object({
								include: z.array(z.string().max(100)).max(20).optional(),
								exclude: z.array(z.string().max(100)).max(20).optional(),
							})
							.strict()
							.optional(),
					})
					.strict(),
			])
			.optional(),
	})
	.strict();

const subAgents = z
	.object({
		maxChildren: z.number().int().min(1).max(20).optional(),
		agents: z
			.array(
				z
					.object({
						agentId: z.string().min(1),
						useWhen: z.string().max(512).optional(),
						enabled: z.boolean().optional(),
					})
					.strict(),
			)
			.optional(),
		modelsByDifficulty: z
			.object({ low: modelRef.optional(), medium: modelRef.optional(), high: modelRef.optional() })
			.strict()
			.optional(),
	})
	.strict();

// ---- human review (3.4.1+) ----
// Read from n8n 3.4.1's behaviour and source. Only `approvalRoute: { type: 'conversation' }` has round-tripped through a
// real instance: the review configurations need `human-review` in N8N_AGENTS_MODULES, which our test instance lacks.

const unrepeated = (ids: string[]) => new Set(ids).size === ids.length;

/** Who approves a tool call: the person in the conversation, or that person and then each listed review, in order. */
export const approvalRoute = z.discriminatedUnion('type', [
	z.object({ type: z.literal('conversation') }).strict(),
	z.object({ type: z.literal('configuration'), configurationIds: z.array(z.string().min(1)).min(1).refine(unrepeated, 'lists a review twice') }).strict(),
]);

const reviewCommon = {
	id: z.string().min(1),
	name: z.string().trim().min(1),
	nameOverridden: z.boolean().optional(),
	expirySeconds: z.union([z.literal(3600), z.literal(86400), z.literal(604800)]).optional(),
};

export const hitlConfiguration = z.discriminatedUnion('method', [
	z.object({ ...reviewCommon, method: z.literal('workflow'), workflowId: z.string().min(1) }).strict(),
	z
		.object({
			...reviewCommon,
			method: z.literal('channel'),
			channel: z.enum(['slack', 'telegram', 'discord']),
			credentialId: z.string(),
			recipient: z.object({ kind: z.enum(['channel', 'user']), id: z.string().min(1), name: z.string().optional() }).strict(),
			guildId: z.string().regex(/^\d+$/, 'must be a numeric Discord server ID').optional(),
		})
		.strict(),
]);

// ---- tools ----

function toolSchemas(f: Pick<Features, 'humanReview'>) {
const toolCommon = {
	enabled: z.boolean().optional(),
	requireApproval: z.boolean().optional(),
	...((f.humanReview ? { approvalRoute: approvalRoute.optional() } : {}) as { approvalRoute: z.ZodOptional<typeof approvalRoute> }),
};

const customToolRef = z
	.object({ type: z.literal('custom'), id: z.string().regex(CUSTOM_TOOL_ID_REGEX), ...toolCommon })
	.strict();

const workflowInput = z.union([
	z.object({ mode: z.literal('ai'), description: z.string().optional() }).strict(),
	z.object({ mode: z.literal('fixed'), value: z.unknown() }).strict(),
	z.object({ mode: z.literal('expression'), value: z.string().startsWith('=') }).strict(),
]);

const workflowToolRef = z
	.object({
		type: z.literal('workflow'),
		workflow: z.string().min(1),
		workflowId: z.string().min(1).optional(),
		name: z.string().optional(),
		description: z.string().optional(),
		allOutputs: z.boolean().optional(),
		inputs: z.record(z.string(), workflowInput).optional(),
		...toolCommon,
	})
	.strict();

const nodeCredential = z.union([
	z.object({ id: z.string(), name: z.string() }).strict(),
	z.object({ id: z.null(), name: z.string(), __aiGatewayManaged: z.literal(true) }).strict(),
]);

const nodeToolRef = z
	.object({
		type: z.literal('node'),
		name: z.string().min(1),
		description: z.string().optional(),
		node: z
			.object({
				nodeType: z.string().min(1),
				nodeTypeVersion: z.number(),
				nodeParameters: z.record(z.string(), z.unknown()).optional(),
				credentials: z.record(z.string(), nodeCredential).optional(),
			})
			.strict(),
		...toolCommon,
	})
	.strict();

const toolRef = z.discriminatedUnion('type', [customToolRef, workflowToolRef, nodeToolRef]);
return { toolRef };
}

// ---- MCP / vector stores ----

const permission = z.enum(['always_allow', 'require_approval', 'blocked']);

function mcpSchema(f: Pick<Features, 'humanReview'>) {
return z
	.object({
		...((f.humanReview ? { approvalRoute: approvalRoute.optional() } : {}) as { approvalRoute: z.ZodOptional<typeof approvalRoute> }),
		name: z.string().min(1).max(64),
		description: z.string().max(512).optional(),
		url: z.string(),
		transport: z.enum(['streamableHttp', 'sse']).optional(),
		authentication: z
			.union([
				z.enum(['none', 'bearerAuth', 'headerAuth', 'multipleHeadersAuth', 'mcpOAuth2Api']),
				z.string().regex(/OAuth2(Api)?$/),
			])
			.optional(),
		credential: z.string().optional(),
		metadata: z.object({ nodeTypeName: z.string().optional() }).strict().optional(),
		toolPermissions: z
			.object({
				categories: z.object({ read: permission, write: permission }).strict(),
				tools: z.record(z.string(), permission).optional(),
			})
			.strict()
			.optional(),
		connectionTimeoutMs: z.number().int().min(1).max(120000).optional(),
	})
	.strict();
}

const vectorCommon = {
	name: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
	credential: z.string(),
	useWhen: z.string().min(1).max(512),
	embedding: modelRef,
};

export const vectorStore = z.discriminatedUnion('provider', [
	z.object({ provider: z.literal('pinecone'), indexName: z.string().min(1), namespace: z.string().optional(), ...vectorCommon }).strict(),
	z.object({ provider: z.literal('qdrant'), collectionName: z.string().min(1), ...vectorCommon }).strict(),
	z.object({ provider: z.literal('supabase'), tableName: z.string().min(1), queryName: z.string().optional(), ...vectorCommon }).strict(),
	z.object({ provider: z.literal('postgres'), tableName: z.string().min(1), ...vectorCommon }).strict(),
]);

// ---- channels (integrations) ----

const idle = z.number().int().positive().nullable().optional();
const approval = z
	.union([
		z.object({ mode: z.literal('global') }).strict(),
		z.object({ mode: z.literal('selected'), tools: z.array(z.string()).min(1) }).strict(),
	])
	.optional();

const channel = <T extends string, S extends z.ZodRawShape>(type: T, settings: S) =>
	z
		.object({
			type: z.literal(type),
			credentialId: z.string(),
			settings: z.object(settings).strict().optional(),
			approval,
		})
		.strict();

const integrationTypes = [
	channel('slack', {
		messagingExperience: z.enum(['assistant', 'agent']).optional(),
		onlyRespondWhenMentioned: z.boolean().optional(),
		// 3.7+: who may talk to the agent. Left out: everyone. Empty: no one.
		chatAllowlist: z
			.array(z.object({ kind: z.enum(['conversation', 'identity']), id: z.string().min(1).max(128), name: z.string().min(1).max(256) }).strict())
			.optional(),
		sessionIdleTimeoutMinutes: idle,
	}),
	channel('telegram', {
		accessMode: z.enum(['private', 'public']).optional(),
		allowedUsers: z.array(z.string()).optional(),
		sessionIdleTimeoutMinutes: idle,
	}),
	channel('linear', { sessionIdleTimeoutMinutes: idle }),
	channel('discord', { sessionIdleTimeoutMinutes: idle }),
	channel('whatsapp', {
		sessionIdleTimeoutMinutes: idle,
		typingIndicator: z.boolean().optional(),
		downloadMedia: z.boolean().optional(),
		mediaRetentionDays: z.number().int().min(1).max(365).optional(),
	}),
	channel('teams', {
		sessionIdleTimeoutMinutes: idle,
		displayName: z.string().max(30).optional(),
		description: z.string().max(80).optional(),
		teamChannels: z.boolean().optional(),
		groupChats: z.boolean().optional(),
		readAllChannelMessages: z.boolean().optional(),
		readAllGroupMessages: z.boolean().optional(),
	}),
	z.object({ type: z.literal('n8n_chat'), credentialId: z.literal('') }).strict(),
] as const;
// 3.2+: settings, when present, must say which authentication the webhook uses.
const webhookChannel = z
	.object({
		type: z.literal('webhook'),
		credentialId: z.string(),
		settings: z.object({ authentication: z.enum(['none', 'headerAuth', 'jwtAuth']) }).strict().optional(),
		approval,
	})
	.strict();

// ---- guardrails ----

const regexLiteral = z.string().refine((v) => {
	const m = v.match(/^\/(.*)\/([a-z]*)$/s);
	if (!m) return false;
	try {
		new RegExp(m[1]!, m[2]);
		return true;
	} catch {
		return false;
	}
}, 'must be a valid "/pattern/flags" regular expression');

const guardrailTarget = z.union([
	z.object({ type: z.literal('workflow'), workflowId: z.string().min(1) }).strict(),
	z.object({ type: z.literal('node'), name: z.string().min(1) }).strict(),
]);
const guardrailCommon = {
	id: z.string().regex(REF_ID_REGEX),
	name: z.string().trim().min(1).optional(),
	stage: z.enum(['before', 'after', 'both']).optional(), // 'both': 3.7+
	tools: z.array(guardrailTarget).min(1).optional(),
	// 3.5+: the human review that `response: 'approval'` sends the flagged call to.
	approvalConfigurationId: z.string().min(1).optional(),
};
// 3.5+: what happens to a flagged call. Pattern checks can redact the match; checks that judge the whole text can't.
const redactable = z.enum(['block', 'redact', 'approval']).optional();
const blockable = z.enum(['block', 'approval']).optional();
const llmGuardrail = <T extends string>(kind: T) =>
	z.object({ kind: z.literal(kind), response: blockable, prompt: z.string().optional(), threshold: z.number().min(0).max(1).optional(), ...guardrailCommon }).strict();

/** Every tool guardrail kind any target accepts. Per-target rules (kinds, required scope) are in `configSchemas`. */
export const LEGACY_GUARDRAIL_KINDS = ['customRegex', 'customPrompt'] as const;

export const toolGuardrail = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('keywords'), response: redactable, keywords: z.array(z.string().min(1)).min(1), ...guardrailCommon }).strict(),
	z
		.object({
			kind: z.literal('pii'),
			response: redactable,
			type: z.enum(['all', 'selected']),
			// 36 entity codes in 3.0.1 (EMAIL_ADDRESS, UK_NHS, US_SSN, ...); only the shape is checked here.
			entities: z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/)).optional(),
			...guardrailCommon,
		})
		.strict(),
	z.object({ kind: z.literal('secretKeys'), response: redactable, permissiveness: z.enum(['strict', 'balanced', 'permissive']), ...guardrailCommon }).strict(),
	z
		.object({
			kind: z.literal('urls'),
			response: redactable,
			allowedUrls: z.array(z.string()).optional(),
			allowedSchemes: z.array(z.string()).optional(),
			blockUserinfo: z.boolean().optional(),
			allowSubdomains: z.boolean().optional(),
			...guardrailCommon,
		})
		.strict(),
	z
		.object({
			kind: z.literal('customRegex'),
			response: blockable,
			regex: z.array(z.object({ name: z.string(), value: regexLiteral }).strict()).min(1),
			...guardrailCommon,
		})
		.strict(),
	llmGuardrail('jailbreak'),
	llmGuardrail('nsfw'),
	llmGuardrail('topicalAlignment'),
	llmGuardrail('customPrompt'),
	// 3.4.1+: runs a check workflow before the call. It stops the call if any output item has `tripwireTriggered: true`,
	// or if the workflow fails or takes over 30 s.
	z.object({ kind: z.literal('workflow'), response: blockable, workflowId: z.string().min(1), ...guardrailCommon }).strict(),
]);

/** 3.7+: a check on what goes into or comes out of the model. The tool guardrail kinds, without `tools`. */
export type ModelGuardrail = ToolGuardrail extends infer G ? (G extends { kind: 'customRegex' | 'customPrompt' } ? never : Omit<G, 'tools'>) : never;
export const modelGuardrail = z.discriminatedUnion(
	'kind',
	toolGuardrail.options
		.filter((o) => !(LEGACY_GUARDRAIL_KINDS as readonly string[]).includes(o.shape.kind.value))
		.map((o) => (o as z.AnyZodObject).omit({ tools: true })) as never,
) as unknown as z.ZodType<ModelGuardrail>;

const RESERVED_TOOL_NAMES = ['find_tools', 'call_tool'];

const budget = z
	.object({
		enabled: z.boolean(),
		monthlyBudgetUsd: z.number().positive().optional(),
		alertThresholdPercent: z.number().min(1).max(100).optional(),
		sessionCostCapUsd: z.number().positive().optional(),
	})
	.strict();

const unique = <T>(items: T[] | undefined, key: (t: T) => string) => {
	const seen = new Set<string>();
	for (const item of items ?? []) {
		const k = key(item);
		if (seen.has(k)) return k;
		seen.add(k);
	}
	return undefined;
};

/** The config schemas for one n8n version. */
export function configSchemas(f: Features) {
	const { toolRef } = toolSchemas(f);
	const mcpServer = mcpSchema(f);
	const integration = z.discriminatedUnion('type', f.webhookChannel ? [...integrationTypes, webhookChannel] : [...integrationTypes]);
	const memory = memoryFor(f);

	const runConfig = z
		.object({
			reasoning: z.enum(['low', 'medium', 'high']).optional(),
			promptCaching: z
				.object({ enabled: z.boolean(), anthropic: z.object({ ttl: z.enum(['5m', '1h']).optional() }).strict().optional() })
				.strict()
				.optional(),
			webSearch: z
				.object({
					enabled: z.boolean(),
					provider: z.enum(['auto', 'native', 'brave', 'searxng']).optional(),
					credential: z.string().optional(),
				})
				.strict()
				.optional(),
			toolCallConcurrency: z.number().int().min(1).max(100).optional(),
			maxIterations: z.number().int().min(1).max(200).optional(),
			...((f.sandboxEgress ? { sandboxEgress: z.boolean().optional() } : {}) as { sandboxEgress: z.ZodOptional<z.ZodBoolean> }),
			...((f.responsesApi ? { responsesApiEnabled: z.boolean().optional() } : {}) as { responsesApiEnabled: z.ZodOptional<z.ZodBoolean> }),
			guardrails: z
				.object({
					budget: budget.optional(),
					tools: (f.toolGuardrails ? z.array(toolGuardrail) : z.array(toolGuardrail).max(0, 'tool guardrails need n8n 3.2 or later')).optional(),
					...((f.modelGuardrails ? { main: z.array(modelGuardrail).optional() } : {}) as { main: z.ZodOptional<z.ZodArray<typeof modelGuardrail>> }),
				})
				.strict()
				.optional(),
		})
		.strict();

	// ---- the config ----

	const agentConfig = z
		.object({
			name: z.string().min(1).max(128),
			description: z.string().max(512).optional(),
			model: z.union([z.literal(''), model]),
			credential: z.string().optional(),
			instructions: z.string(),
			personalisation: personalisation.optional(),
			memory: memory.optional(),
			subAgents: subAgents.optional(),
			tools: z.array(toolRef).optional(),
			skills: z
				.array(z.object({ type: z.literal('skill'), id: z.string().regex(REF_ID_REGEX), versionId: z.string().uuid().optional() }).strict())
				.optional(),
			tasks: z.array(z.object({ type: z.literal('task'), id: z.string().regex(REF_ID_REGEX), enabled: z.boolean() }).strict()).optional(),
			providerTools: z.record(z.string(), z.record(z.string(), z.unknown())).optional(),
			integrations: z.array(integration).optional(),
			mcpServers: z.array(mcpServer).max(20).optional(),
			vectorStores: z.array(vectorStore).max(20).optional(),
			config: runConfig.optional(),
			// The cast keeps the key's type: a conditionally spread key would be inferred as `{}`.
			...((f.humanReview ? { hitlConfigurations: z.array(hitlConfiguration).optional() } : {}) as { hitlConfigurations: z.ZodOptional<z.ZodArray<typeof hitlConfiguration>> }),
		})
		.strict()
		.superRefine((c, ctx) => {
			const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
			if (c.model === '' && c.credential) issue(['credential'], 'must be empty while model is ""');
			const dupTool = unique(c.tools?.filter((t) => t.type === 'custom'), (t) => (t as { id: string }).id);
			if (dupTool) issue(['tools'], `custom tool "${dupTool}" is listed twice`);
			const dupSkill = unique(c.skills, (s) => s.id);
			if (dupSkill) issue(['skills'], `skill "${dupSkill}" is listed twice`);
			const dupMcp = unique(c.mcpServers, (m) => m.name);
			if (dupMcp) issue(['mcpServers'], `MCP server name "${dupMcp}" is used twice`);
			const dupVs = unique(c.vectorStores, (v) => v.name.replace(/-/g, '_'));
			if (dupVs) issue(['vectorStores'], `vector store names clash after "-" → "_": "${dupVs}"`);
			if ((c.integrations?.filter((i) => i.type === 'n8n_chat').length ?? 0) > 1) issue(['integrations'], 'at most one n8n_chat channel');
			c.integrations?.forEach((i, n) => {
				if (i.type === 'slack' && i.settings?.chatAllowlist && !f.slackAllowlist)
					issue(['integrations', n, 'settings', 'chatAllowlist'], 'needs n8n 3.7 or later');
				if (i.type === 'telegram' && i.settings?.accessMode === 'private' && !i.settings.allowedUsers?.length)
					issue(['integrations', n, 'settings', 'allowedUsers'], 'a private Telegram channel needs at least one allowed user');
				if (i.type === 'teams' && i.settings?.readAllChannelMessages && !i.settings.teamChannels)
					issue(['integrations', n, 'settings', 'readAllChannelMessages'], 'needs teamChannels: true');
				if (i.type === 'teams' && i.settings?.readAllGroupMessages && !i.settings.groupChats)
					issue(['integrations', n, 'settings', 'readAllGroupMessages'], 'needs groupChats: true');
			});
			const b = c.config?.guardrails?.budget;
			if (b?.alertThresholdPercent !== undefined && b.monthlyBudgetUsd === undefined)
				issue(['config', 'guardrails', 'budget', 'alertThresholdPercent'], 'needs monthlyBudgetUsd');
			if (f.reservedToolNames)
				c.tools?.forEach((t, n) => {
					if (t.enabled === false) return;
					// The name the model sees. n8n replaces other characters in a node tool's name with "_".
					const name = t.type === 'custom' ? t.id : t.type === 'workflow' ? (t.name ?? t.workflow) : t.name.replace(/[^a-zA-Z0-9_-]+/g, '_');
					if (RESERVED_TOOL_NAMES.includes(name)) issue(['tools', n], `"${name}" is a tool name n8n 3.7 and later keep for themselves: rename the tool`);
				});
			for (const list of ['tools', 'main'] as const) {
			const guards: (ToolGuardrail | ModelGuardrail)[] = c.config?.guardrails?.[list] ?? [];
			const dupGuard = unique(guards, (g) => g.id);
			if (dupGuard) issue(['config', 'guardrails', list], `guardrail id "${dupGuard}" is used twice`);
			guards.forEach((g, n) => {
				const at = ['config', 'guardrails', list, n];
				if (g.stage === 'both' && !f.guardrailStageBoth) issue([...at, 'stage'], '"both" needs n8n 3.7 or later: leave it out, or use "before" or "after"');
				if (!f.legacyGuardrailKinds && (LEGACY_GUARDRAIL_KINDS as readonly string[]).includes(g.kind))
					issue([...at, 'kind'], `"${g.kind}" tool guardrails were removed in n8n 3.4 (import fails with 400)`);
				if (!f.guardrailScopeOptional) {
					if (g.stage === undefined) issue([...at, 'stage'], 'required before n8n 3.3 ("before" or "after")');
					if (!('tools' in g) || g.tools === undefined) issue([...at, 'tools'], 'required before n8n 3.3 (at least one tool)');
				}
				if (g.kind === 'workflow') {
					if (!f.workflowGuardrail) issue([...at, 'kind'], '"workflow" tool guardrails need n8n 3.4.1 or later');
					if (g.stage === 'after' && !f.guardrailStageBoth) issue([...at, 'stage'], 'a workflow guardrail only runs before the tool call until n8n 3.7');
				}
				if (g.kind === 'pii' && g.type === 'selected' && !g.entities?.length)
					issue([...at, 'entities'], 'required when type is "selected"');
				if (!f.guardrailResponse) {
					if (g.response !== undefined) issue([...at, 'response'], 'needs n8n 3.5 or later');
					if (g.approvalConfigurationId !== undefined) issue([...at, 'approvalConfigurationId'], 'needs n8n 3.5 or later');
				} else if (g.response === 'approval') {
					const review = c.hitlConfigurations?.find((r) => r.id === g.approvalConfigurationId);
					if (g.approvalConfigurationId === undefined) issue([...at, 'approvalConfigurationId'], 'required when response is "approval"');
					else if (!review) issue([...at, 'approvalConfigurationId'], `no human review "${g.approvalConfigurationId}" in hitlConfigurations`);
					else if (review.method === 'channel') issue([...at, 'approvalConfigurationId'], 'must be a workflow review: a channel review cannot receive guardrail flags');
				} else if (g.approvalConfigurationId !== undefined) issue([...at, 'approvalConfigurationId'], 'only applies when response is "approval"');
			});
			}
			const reviews = c.hitlConfigurations ?? [];
			const dupReview = unique(reviews, (r) => r.id);
			if (dupReview) issue(['hitlConfigurations'], `human review id "${dupReview}" is used twice`);
			reviews.forEach((r, n) => {
				if (r.method !== 'channel') return;
				const at = ['hitlConfigurations', n, 'recipient'];
				if (r.channel === 'telegram' && (r.recipient.kind !== 'user' || !/^\d+$/.test(r.recipient.id))) issue(at, 'Telegram needs a user with a numeric ID');
				if (r.channel === 'discord' && (!r.guildId || !/^\d+$/.test(r.recipient.id))) issue(at, 'Discord needs guildId and a numeric recipient ID');
			});
			const known = new Set(reviews.map((r) => r.id));
			for (const [key, list] of [['tools', c.tools], ['mcpServers', c.mcpServers]] as const)
				list?.forEach((entry, n) => {
					const route = (entry as { approvalRoute?: ApprovalRoute }).approvalRoute;
					if (route?.type !== 'configuration') return;
					for (const id of route.configurationIds) if (!known.has(id)) issue([key, n, 'approvalRoute'], `no human review "${id}" in hitlConfigurations`);
				});
		});
		return { agentConfig, integration, mcpServer, vectorStore, toolRef, toolGuardrail, modelGuardrail };
}

// Types are the union over all versions (the latest feature set); per-version checks happen at validation.
const latest = configSchemas(LATEST_FEATURES);
export type AgentConfig = z.infer<typeof latest.agentConfig>;
export type ToolRef = z.infer<typeof latest.toolRef>;
export type McpServer = z.infer<typeof latest.mcpServer>;
// Written out so the API reference can show them.
export type ApprovalRoute = { type: 'conversation' } | { type: 'configuration'; configurationIds: string[] };
export type ReviewCommon = { id: string; name: string; nameOverridden?: boolean; expirySeconds?: 3600 | 86400 | 604800 };
export type HumanReview =
	| (ReviewCommon & { method: 'workflow'; workflowId: string })
	| (ReviewCommon & {
			method: 'channel';
			channel: 'slack' | 'telegram' | 'discord';
			credentialId: string;
			recipient: { kind: 'channel' | 'user'; id: string; name?: string };
			guildId?: string;
	  });
export type VectorStore = z.infer<typeof vectorStore>;
export type Integration = z.infer<typeof latest.integration>;
export type ToolGuardrail = z.infer<typeof toolGuardrail>;
