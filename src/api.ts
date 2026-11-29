/**
 * n8n public API client.
 * - Packages: POST /api/v1/n8n-packages/import | export (scopes `agent:import` / `agent:export`).
 * - Agents (n8n 3.4+; 3.3 has all but PUT): /api/v1/agents (scopes `agent:list`, `agent:read`, `agent:create`,
 *   `agent:update`, `agent:delete`). An API key keeps the scopes it was created with, so a key made before the
 *   upgrade lacks `agent:list` (403).
 */

export type Instance = { apiUrl: string; apiKey: string };

export type ImportOptions = {
	/** Project to import into. Default: the API key owner's personal project. */
	projectId?: string;
	folderId?: string;
	/** What to do when the agent ID already exists. `new-version` replaces its draft. */
	conflictPolicy: 'fail' | 'skip' | 'new-version';
	publishingPolicy?: 'preserve-published-state' | 'match-source' | 'publish-all' | 'unpublish-all';
	credentialMatchingMode?: 'id-only' | 'name-and-type' | 'type-only';
	credentialMissingMode?: 'create-stub' | 'must-preexist' | 'create-with-values';
	credentialConflictPolicy?: 'keep-existing' | 'fail' | 'overwrite';
	/** `{ "<package credential ID>": "<target credential ID>" }` */
	credentialBindings?: Record<string, string>;
};

export type ExportOptions = {
	agentIds: string[];
	dependencyPolicy?: 'fail' | 'reference-only' | 'include-in-package';
	versionPolicy?: 'latest' | 'published-strict' | 'prefer-published' | 'ignore-unpublished';
	credentialExportPolicy?: 'expression-values-only' | 'no-values';
};

export class N8nApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
	) {
		super(`n8n API ${status}: ${typeof body === 'object' && body && 'message' in body ? (body as { message: string }).message : JSON.stringify(body)}`);
	}
}

/** Read `N8N_API_URL` / `N8N_API_KEY`, or `N8N_API_URL_<NAME>` / `N8N_API_KEY_<NAME>` for a named instance. */
export function instanceFromEnv(name?: string, env: Record<string, string | undefined> = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {}): Instance {
	const suffix = name ? `_${name.toUpperCase()}` : '';
	const apiUrl = env[`N8N_API_URL${suffix}`];
	const apiKey = env[`N8N_API_KEY${suffix}`];
	if (!apiUrl || !apiKey) throw new Error(`Set N8N_API_URL${suffix} (ending in /api/v1) and N8N_API_KEY${suffix}`);
	return { apiUrl: apiUrl.replace(/\/+$/, ''), apiKey };
}

async function parse(res: Response) {
	const text = await res.text();
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

function headers(instance: Instance, json = false): Record<string, string> {
	return { 'X-N8N-API-KEY': instance.apiKey, ...(json && { 'content-type': 'application/json' }) };
}

async function call<T>(instance: Instance, method: string, route: string, body?: unknown): Promise<T> {
	const res = await fetch(`${instance.apiUrl}${route}`, {
		method,
		headers: headers(instance, body !== undefined),
		...(body !== undefined && { body: JSON.stringify(body) }),
	});
	const parsed = await parse(res);
	if (!res.ok) throw new N8nApiError(res.status, parsed);
	return parsed as T;
}

/** An agent as `GET /agents/:id` returns it. `config` is what `updateAgent` writes back. */
export type RemoteAgent = {
	id: string;
	name: string;
	projectId: string;
	availableInMCP: boolean;
	isArchived: boolean;
	versionId: string | null;
	/** Set when the agent is published. */
	activeVersionId: string | null;
	createdAt: string;
	updatedAt: string;
	config: Record<string, unknown> | null;
	/** Pass back to `updateAgent`; a stale one gets 409. */
	configHash: string | null;
	tools: Record<string, { code: string; descriptor: { name: string } }>;
	[key: string]: unknown;
};

/** A row of `GET /agents`: no `config` or `tools`. */
export type RemoteAgentSummary = Pick<RemoteAgent, 'id' | 'name' | 'projectId' | 'availableInMCP' | 'isArchived' | 'versionId' | 'activeVersionId' | 'createdAt' | 'updatedAt'>;

/** All agents the key's owner can see (following every cursor), optionally in one project. */
export async function listAgents(instance: Instance, options: { projectId?: string; pageSize?: number } = {}): Promise<RemoteAgentSummary[]> {
	const all: RemoteAgentSummary[] = [];
	let cursor: string | null = null;
	do {
		const q = new URLSearchParams();
		if (options.projectId) q.set('projectId', options.projectId);
		if (options.pageSize) q.set('limit', String(options.pageSize));
		if (cursor) q.set('cursor', cursor);
		let page: { data: RemoteAgentSummary[]; nextCursor: string | null };
		try {
			page = await call(instance, 'GET', `/agents${q.size ? `?${q}` : ''}`);
		} catch (e) {
			// The collection route always exists from 3.3 on, so a 404 here means an older n8n.
			if (e instanceof N8nApiError && e.status === 404) throw new N8nApiError(404, { message: 'this instance has no agents API (it needs n8n 3.3 or later)' });
			throw e;
		}
		all.push(...page.data);
		cursor = page.nextCursor;
	} while (cursor);
	return all;
}

/** The agent, or `undefined` if it doesn't exist or the key can't see it. Before n8n 3.3 every ID looks missing. */
export async function getAgent(instance: Instance, agentId: string): Promise<RemoteAgent | undefined> {
	try {
		return await call<RemoteAgent>(instance, 'GET', `/agents/${encodeURIComponent(agentId)}`);
	} catch (e) {
		if (e instanceof N8nApiError && e.status === 404) return undefined;
		throw e;
	}
}

/**
 * Create an agent from a builder config. n8n picks the ID, and there is no way to send skills, schedules or tags:
 * use `importPackage` (what `push` does) for a full agent with a stable ID.
 */
export async function createAgent(
	instance: Instance,
	agent: { name: string; projectId?: string; config?: Record<string, unknown>; tools?: RemoteAgent['tools']; availableInMCP?: boolean },
): Promise<RemoteAgent> {
	return await call<RemoteAgent>(instance, 'POST', '/agents', agent);
}

/**
 * Replace an agent's config (n8n 3.4+). `configHash` is the one `getAgent` returned; if the agent changed since,
 * n8n answers 409. Only the config changes: not tools, skills, schedules or the published version.
 */
export async function updateAgent(instance: Instance, agentId: string, config: Record<string, unknown>, configHash: string | null): Promise<RemoteAgent> {
	return await call<RemoteAgent>(instance, 'PUT', `/agents/${encodeURIComponent(agentId)}`, { config, baseConfigHash: configHash });
}

/**
 * Delete an agent right away, published or not. Returns the deleted agent's metadata, or `undefined` if there was
 * no such agent (before n8n 3.3, every ID). Skills it used may stay behind in the project.
 */
export async function deleteAgent(instance: Instance, agentId: string): Promise<RemoteAgentSummary | undefined> {
	try {
		return await call<RemoteAgentSummary>(instance, 'DELETE', `/agents/${encodeURIComponent(agentId)}`);
	} catch (e) {
		if (e instanceof N8nApiError && e.status === 404) return undefined;
		throw e;
	}
}

const lifecycle = async (instance: Instance, agentId: string, action: string, body?: unknown) =>
	await call<RemoteAgent>(instance, 'POST', `/agents/${encodeURIComponent(agentId)}/${action}`, body);

/**
 * Publish the current draft, or a saved `versionId` (n8n 3.4.1+, scope `agent:publish`). n8n answers 422 with the
 * reason if the agent can't be published, e.g. a workflow it uses isn't published.
 */
export async function publishAgent(instance: Instance, agentId: string, options: { versionId?: string } = {}) {
	return await lifecycle(instance, agentId, 'publish', options);
}
/** Stop the published version and disconnect its live channels (n8n 3.4.1+, scope `agent:unpublish`). */
export async function unpublishAgent(instance: Instance, agentId: string) {
	return await lifecycle(instance, agentId, 'unpublish');
}
/** Archive an agent (n8n 3.4.1+, scope `agent:delete`). */
export async function archiveAgent(instance: Instance, agentId: string) {
	return await lifecycle(instance, agentId, 'archive');
}
/** Restore an archived agent (n8n 3.4.1+, scope `agent:delete`). It stays unpublished. */
export async function unarchiveAgent(instance: Instance, agentId: string) {
	return await lifecycle(instance, agentId, 'unarchive');
}

export async function importPackage(instance: Instance, pkg: Uint8Array, options: ImportOptions) {
	const form = new FormData();
	form.append('package', new Blob([new Uint8Array(pkg)], { type: 'application/gzip' }), 'package.n8np');
	const { credentialBindings, ...fields } = options;
	for (const [k, v] of Object.entries(fields)) if (v !== undefined) form.append(k, String(v));
	if (credentialBindings) form.append('bindings', JSON.stringify({ credentials: credentialBindings }));
	const res = await fetch(`${instance.apiUrl}/n8n-packages/import`, { method: 'POST', headers: { 'X-N8N-API-KEY': instance.apiKey }, body: form });
	const body = await parse(res);
	if (!res.ok) throw new N8nApiError(res.status, body);
	return body as ImportResult;
}

export async function exportPackage(instance: Instance, options: ExportOptions) {
	const res = await fetch(`${instance.apiUrl}/n8n-packages/export`, {
		method: 'POST',
		headers: { 'X-N8N-API-KEY': instance.apiKey, 'content-type': 'application/json' },
		body: JSON.stringify({ dependencyPolicy: 'reference-only', ...options }),
	});
	if (!res.ok) throw new N8nApiError(res.status, await parse(res));
	return new Uint8Array(await res.arrayBuffer());
}

/** The parts of the import response we read; the rest is passed through. */
export type ImportResult = {
	agents?: {
		sourceAgentId: string;
		localId: string;
		name: string;
		projectId: string;
		status: 'created' | 'updated' | 'skipped' | string;
		publishing?: { state: string; blockedReason?: string };
		channels?: { type: string; status: string; reason?: string; setupUrl?: string }[];
	}[];
	credentials?: Record<string, string[]>;
	[key: string]: unknown;
};
