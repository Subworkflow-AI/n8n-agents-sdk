/**
 * Local versions of the config options that need n8n's credentials or services: web search, vector stores, the
 * budget guardrail, and observational/episodic memory. Credentials come from the environment instead (see each
 * function), and anything that can't be set up is reported in the session notes rather than silently dropped.
 */
import { createRequire } from 'node:module';

import type { AgentConfig } from '../schema/config.js';

type AgentsModule = typeof import('@n8n/agents');
type AgentInstance = InstanceType<AgentsModule['Agent']>;
type Env = NodeJS.ProcessEnv;
type Note = (text: string) => void;

const envName = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]+/g, '_');
export const keyEnvFor = (provider: string) =>
	({ openrouter: 'OPENROUTER_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY' })[provider] ??
	`${envName(provider)}_API_KEY`;

/** @n8n/ai-utilities ships with @n8n/agents; resolve it from there so it works without hoisting. */
async function aiUtilities() {
	const req = createRequire(import.meta.resolve('@n8n/agents'));
	return req('@n8n/ai-utilities') as { braveSearch: (...a: unknown[]) => Promise<unknown>; searxngSearch: (...a: unknown[]) => Promise<unknown> };
}

// ---- web search ----

/** Provider-native search tools n8n uses for these providers (3.2.2: anthropic and openai). */
const NATIVE_SEARCH: Record<string, { name: `${string}.${string}`; args: Record<string, unknown> }> = {
	anthropic: { name: 'anthropic.web_search', args: { maxUses: 5 } },
	openai: { name: 'openai.web_search', args: { externalWebAccess: true, searchContextSize: 'medium' } },
};

const SEARCH_INSTRUCTION =
	'Before using web_search, pick the smallest search plan that answers the user: usually one broad query, a second only if the first is insufficient.';

/**
 * Like n8n: the model provider's own search when it has one and provider is auto/native; otherwise a `web_search`
 * tool backed by Brave (BRAVE_API_KEY) or SearXNG (SEARXNG_URL).
 */
export async function setUpWebSearch(agent: AgentInstance, config: AgentConfig, runModelId: string, env: Env, note: Note, fetchFn?: typeof fetch) {
	const ws = config.config?.webSearch;
	if (!ws?.enabled) return;
	const { Tool } = await import('@n8n/agents');
	const { z } = await import('zod/v3');
	const provider = runModelId.split('/')[0]!;
	const wantsNative = ws.provider === undefined || ws.provider === 'auto' || ws.provider === 'native';
	const native = NATIVE_SEARCH[provider];
	if (wantsNative && native) {
		agent.providerTool({ name: native.name, args: native.args } as never);
		return note(`web search: ${native.name} (the model provider's own)`);
	}
	const braveKey = env.BRAVE_API_KEY ?? env.BRAVE_SEARCH_API_KEY;
	const searxUrl = env.SEARXNG_URL;
	const use = ws.provider === 'brave' ? (braveKey ? 'brave' : undefined) : ws.provider === 'searxng' ? (searxUrl ? 'searxng' : undefined) : braveKey ? 'brave' : searxUrl ? 'searxng' : undefined;
	if (!use) {
		const need = ws.provider === 'searxng' ? 'SEARXNG_URL' : ws.provider === 'brave' ? 'BRAVE_API_KEY' : 'BRAVE_API_KEY or SEARXNG_URL';
		return note(`web search: skipped (${provider} has no native search locally; set ${need})`);
	}
	const { braveSearch, searxngSearch } = await aiUtilities();
	const input = z.object({
		query: z.string().min(1).describe('Search query'),
		maxResults: z.number().int().min(1).max(10).optional().describe('Maximum number of results'),
		includeDomains: z.array(z.string()).optional().describe('Only return results from these domains'),
		excludeDomains: z.array(z.string()).optional().describe('Exclude results from these domains'),
	});
	agent.tool(
		new Tool('web_search')
			.description('Search the web for current information.')
			.systemInstruction(SEARCH_INSTRUCTION)
			.input(input)
			.handler(async ({ query, ...opts }) =>
				use === 'brave' ? await braveSearch(braveKey, query, opts, fetchFn) : await searxngSearch(searxUrl, query, opts, fetchFn),
			),
	);
	note(`web search: web_search tool via ${use === 'brave' ? 'Brave (BRAVE_API_KEY)' : `SearXNG (${searxUrl})`}`);
}

// ---- vector stores ----

/**
 * A vector store's search tool (`search_<name>`, described by its `useWhen`), with connection details from env by
 * store name ("kb" → VECTOR_KB_*): qdrant URL (+ API_KEY), pinecone API_KEY, supabase URL + API_KEY, postgres
 * CONNECTION_STRING. Embeddings use the store's embedding model with `<PROVIDER>_API_KEY`.
 */
export async function setUpVectorStores(agent: AgentInstance, config: AgentConfig, env: Env, mocks: Record<string, (i: Record<string, unknown>) => unknown>, note: Note) {
	const { Tool, VectorStore } = await import('@n8n/agents');
	const { z } = await import('zod/v3');
	for (const vs of config.vectorStores ?? []) {
		const toolName = `search_${vs.name}`.replace(/[^a-zA-Z0-9_-]+/g, '_');
		const mock = mocks[toolName];
		if (mock) {
			agent.tool(new Tool(toolName).description(vs.useWhen).input(z.object({ query: z.string().describe('What to search for') })).handler(async (i) => mock(i)));
			note(`vector store ${vs.name}: mocked (${toolName})`);
			continue;
		}
		const p = `VECTOR_${envName(vs.name)}_`;
		const v = (k: string) => env[`${p}${k}`];
		const embedProvider = vs.embedding.model.split('/')[0]!;
		const embedKey = env[keyEnvFor(embedProvider)];
		const missing: string[] = [];
		const need = (k: string) => (v(k) ? v(k)! : (missing.push(`${p}${k}`), ''));
		let backend: unknown;
		try {
			if (vs.provider === 'qdrant') {
				const { QdrantVectorStore } = await import('@n8n/agents/vector-stores/qdrant');
				const url = need('URL');
				if (!missing.length) backend = new QdrantVectorStore(vs.name, { url, apiKey: v('API_KEY'), collectionName: vs.collectionName });
			} else if (vs.provider === 'pinecone') {
				const { PineconeVectorStore } = await import('@n8n/agents/vector-stores/pinecone');
				const apiKey = need('API_KEY');
				if (!missing.length) backend = new PineconeVectorStore(vs.name, { apiKey, indexName: vs.indexName, ...(vs.namespace && { namespace: vs.namespace }) });
			} else if (vs.provider === 'supabase') {
				const { SupabaseVectorStore } = await import('@n8n/agents/vector-stores/supabase');
				const url = need('URL');
				const apiKey = need('API_KEY');
				if (!missing.length) backend = new SupabaseVectorStore(vs.name, { url, apiKey, tableName: vs.tableName, ...(vs.queryName && { queryName: vs.queryName }) });
			} else {
				const { PgVectorStore } = await import('@n8n/agents/vector-stores/postgres');
				const connectionString = need('CONNECTION_STRING');
				if (!missing.length) backend = new PgVectorStore(vs.name, { connectionString, tableName: vs.tableName });
			}
		} catch (err) {
			note(`vector store ${vs.name}: skipped, its client library isn't installed (${err instanceof Error ? err.message.split('\n')[0] : String(err)})`);
			continue;
		}
		if (!embedKey) missing.push(keyEnvFor(embedProvider));
		if (missing.length || !backend) {
			note(`vector store ${vs.name}: skipped, set ${missing.join(', ')} (or mock ${toolName})`);
			continue;
		}
		const store = new VectorStore(vs.name).store(backend as never).embeddingModel(vs.embedding.model, { apiKey: embedKey } as never);
		agent.tool(store.asTool({ description: vs.useWhen }) as never);
		note(`vector store ${vs.name}: ${vs.provider} (${toolName})`);
	}
}

// ---- budget guardrail ----

/** In-memory spend ledger for local runs (n8n keeps it in its database). */
export function memoryLedger() {
	const totals = new Map<string, number>();
	const seen = new Set<string>();
	return {
		async add(callId: string, entries: { key: string; usd: number }[]) {
			const out = entries.map((e) => {
				const previousUsd = totals.get(e.key) ?? 0;
				const totalUsd = seen.has(callId) ? previousUsd : previousUsd + e.usd;
				totals.set(e.key, totalUsd);
				return { key: e.key, totalUsd, previousUsd };
			});
			seen.add(callId);
			return out;
		},
		async read(key: string) {
			return totals.get(key) ?? 0;
		},
	};
}

/**
 * The budget guardrail as n8n applies it: per-run hooks that stop a run once the session (or this month) has spent
 * its cap. Costs are the provider-reported ones; replayed cassettes report none. Tool guardrails are listed only:
 * n8n 3.2.2 validates them but doesn't enforce them at runtime either.
 */
export async function budgetRunOptions(config: AgentConfig, agentId: string, note: Note) {
	const budget = config.config?.guardrails?.budget;
	const tools = config.config?.guardrails?.tools ?? [];
	if (tools.length) note(`tool guardrails (${tools.length}): not enforced locally`);
	const main = config.config?.guardrails?.main ?? [];
	if (main.length) note(`model guardrails (${main.length}): not enforced locally`);
	if (!budget?.enabled || (budget.sessionCostCapUsd === undefined && budget.monthlyBudgetUsd === undefined)) return undefined;
	const { createBudgetGuardrail } = await import('@n8n/agents');
	const ledger = memoryLedger();
	note(
		`budget: ${[budget.sessionCostCapUsd !== undefined && `$${budget.sessionCostCapUsd} per session`, budget.monthlyBudgetUsd !== undefined && `$${budget.monthlyBudgetUsd} per month (this process only)`].filter(Boolean).join(', ')}`,
	);
	return (threadId: string, onNotice?: (code: string) => void) => ({
		guardrails: {
			hooks: [
				createBudgetGuardrail({
					ledger,
					sessionId: threadId,
					agentId,
					...(budget.sessionCostCapUsd !== undefined && { sessionCostCapUsd: budget.sessionCostCapUsd }),
					...(budget.monthlyBudgetUsd !== undefined && { monthlyBudgetUsd: budget.monthlyBudgetUsd }),
					...(budget.alertThresholdPercent !== undefined && { alertThresholdPercent: budget.alertThresholdPercent }),
					onNotice: (n) => onNotice?.(n.code),
				}),
			],
		},
	});
}

// ---- memory ----

/**
 * Observational memory (on whenever memory is configured, unless disabled, like n8n) with the run model as observer
 * and reflector; episodic memory with an embedding model from N8N_AGENTS_DEV_EMBEDDING_MODEL (default
 * openai/text-embedding-3-small) and its provider key.
 */
export async function configureMemory(memory: InstanceType<AgentsModule['Memory']>, config: AgentConfig, workerModel: unknown, env: Env, note: Note) {
	const m = config.memory;
	if (!m) return;
	const { createObservationLogObserveFn, createObservationLogReflectFn } = await import('@n8n/agents');
	const om = m.observationalMemory;
	if (om?.enabled !== false) {
		memory.observationalMemory({
			observe: createObservationLogObserveFn(workerModel as never),
			reflect: createObservationLogReflectFn(workerModel as never),
			...(om?.observerThresholdTokens !== undefined && { observerThresholdTokens: om.observerThresholdTokens }),
			...(om?.reflectorThresholdTokens !== undefined && { reflectorThresholdTokens: om.reflectorThresholdTokens }),
			...(om?.renderTokenBudget !== undefined && { renderTokenBudget: om.renderTokenBudget }),
			...(om?.observationLogTailLimit !== undefined && { observationLogTailLimit: om.observationLogTailLimit }),
			...(om?.lockTtlMs !== undefined && { lockTtlMs: om.lockTtlMs }),
		});
		note('observational memory: on (observer and reflector use the run model)');
	}
	const em = m.episodicMemory;
	if (em?.enabled) {
		const model = env.N8N_AGENTS_DEV_EMBEDDING_MODEL ?? 'openai/text-embedding-3-small';
		const keyName = keyEnvFor(model.split('/')[0]!);
		const apiKey = env[keyName];
		if (!apiKey) return note(`episodic memory: skipped, set ${keyName} for ${model} (or N8N_AGENTS_DEV_EMBEDDING_MODEL)`);
		memory.episodicMemory({
			enabled: true,
			embeddingModel: model,
			embeddingProviderOptions: { apiKey } as never,
			...(em.topK !== undefined && { topK: em.topK }),
			...(em.maxEntriesPerRun !== undefined && { maxEntriesPerRun: em.maxEntriesPerRun }),
			...(em.guidance && { guidance: em.guidance as never }),
		});
		note(`episodic memory: on (${model}, in-process store)`);
	}
}
