/**
 * Record and replay HTTP calls (model providers, eval judges, the --remote bridge) so agent runs are repeatable
 * without network or API keys, e.g. evals in CI.
 *
 *   record  call through and save every request/response (replaces the cassette)
 *   replay  answer only from the cassette; an unrecorded request is an error (no network)
 *   auto    replay what matches, call through and add what doesn't
 *
 * Requests match on method + URL + JSON body (keys sorted). Within one run, provider-generated values (tool call
 * IDs, reasoning signatures) come from the recorded responses, so later requests match too. Headers are never
 * stored, and API keys in query strings are dropped.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export type CassetteMode = 'record' | 'replay' | 'auto';

type Interaction = {
	request: { method: string; url: string; key: string; body?: unknown };
	response: { status: number; contentType?: string; body: string };
};
type CassetteFile = { version: 1; interactions: Interaction[] };

const SECRET_PARAMS = /^(key|api[-_]?key|access[-_]?token|token)$/i;

/**
 * Requests that aren't agent behaviour and are never stored: @n8n/agents fetches the models.dev catalog (model
 * metadata, ~7 MB) once per process. They go to the network when recording; on replay they get these bodies.
 */
const NOT_RECORDED: { url: RegExp; replayBody: string }[] = [{ url: /^https:\/\/models\.dev\/api\.json/, replayBody: '{}' }];

/** Always redacted: the --remote dev bridge's secret webhook path. */
const BUILT_IN_REDACTIONS: RegExp[] = [/n8n-agents-dev-[0-9a-f]{8,}/g];

function cleanUrl(raw: string) {
	try {
		const u = new URL(raw);
		u.username = '';
		u.password = '';
		for (const k of [...u.searchParams.keys()]) if (SECRET_PARAMS.test(k)) u.searchParams.delete(k);
		return u.toString();
	} catch {
		return raw;
	}
}

/** Redact a URL's decoded path and query values (then the whole string, for anything else). */
function redactUrl(raw: string, redact: (t: string) => string) {
	try {
		const u = new URL(raw);
		u.pathname = redact(decodeURIComponent(u.pathname));
		for (const [k, v] of [...u.searchParams.entries()]) u.searchParams.set(k, redact(v));
		return redact(u.toString());
	} catch {
		return redact(raw);
	}
}

const redactDeep = (v: unknown, redact: (t: string) => string): unknown =>
	typeof v === 'string'
		? redact(v)
		: Array.isArray(v)
			? v.map((x) => redactDeep(x, redact))
			: v && typeof v === 'object'
				? Object.fromEntries(Object.entries(v).map(([k, x]) => [redact(k), redactDeep(x, redact)]))
				: v;

export type CassetteOptions = {
	/** Extra secrets to replace with "[redacted]" in URLs and bodies, before matching and saving. */
	redact?: (string | RegExp)[];
};

const sortKeys = (v: unknown): unknown =>
	Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;

function parseBody(body: unknown): { text: string; json?: unknown } {
	const text = typeof body === 'string' ? body : body instanceof Uint8Array ? Buffer.from(body).toString('utf8') : body == null ? '' : String(body);
	try {
		return { text, json: text ? JSON.parse(text) : undefined };
	} catch {
		return { text };
	}
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/**
 * Fields that don't take part in matching: costs come from pricing metadata (the models.dev catalog), which replay
 * doesn't have, and they reach later requests through tool results (e.g. a sub-agent's usage).
 */
const IGNORED_KEYS = new Set(['cost']);

const parseJsonString = (v: string): unknown => {
	if (!/^\s*[[{]/.test(v)) return undefined;
	try {
		return JSON.parse(v) as unknown;
	} catch {
		return undefined;
	}
};

/** Sorted keys, ignored fields dropped, and the same inside strings that hold JSON (tool results). */
function forMatching(v: unknown): unknown {
	if (typeof v === 'string') {
		const inner = parseJsonString(v);
		return inner === undefined ? v : JSON.stringify(forMatching(inner));
	}
	if (Array.isArray(v)) return v.map(forMatching);
	if (v && typeof v === 'object')
		return Object.fromEntries(
			Object.keys(v)
				.filter((k) => !IGNORED_KEYS.has(k))
				.sort()
				.map((k) => [k, forMatching((v as Record<string, unknown>)[k])]),
		);
	return v;
}

/**
 * What requests match on: method, URL and body (JSON with keys sorted). UUIDs are generated afresh each run (run IDs
 * and the like), so they don't take part.
 */
function matchKey(method: string, url: string, body: unknown) {
	const b = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(forMatching(body));
	return createHash('sha256').update(`${method} ${url}\n${b}`.replace(UUID, '<uuid>')).digest('hex');
}

/** Paths where two JSON values differ (UUIDs ignored, as in matching), e.g. `messages.3.content: "a…" → "b…"`. */
function jsonDiff(a: unknown, b: unknown, at = ''): string[] {
	const norm = (v: unknown) => (typeof v === 'string' ? v.replace(UUID, '<uuid>') : v);
	// Tool results reach the model as JSON strings: compare inside them.
	const ja = typeof a === 'string' ? parseJsonString(a) : undefined;
	const jb = typeof b === 'string' ? parseJsonString(b) : undefined;
	if (ja !== undefined && jb !== undefined) return jsonDiff(ja, jb, at);
	if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
		const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !IGNORED_KEYS.has(k));
		return keys.flatMap((k) => jsonDiff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], at ? `${at}.${k}` : k));
	}
	if (JSON.stringify(norm(a)) === JSON.stringify(norm(b))) return [];
	const show = (v: unknown) => (v === undefined ? '(missing)' : JSON.stringify(v).slice(0, 80));
	return [`${at || '(body)'}: ${show(a)} → ${show(b)}`];
}

/** Statuses that can't carry a body (e.g. MCP's 202/204 for notifications and session close). */
const bodyFor = (status: number, body: string) => ([101, 204, 205, 304].includes(status) ? null : body);

export class CassetteMissError extends Error {}

export class Cassette {
	private interactions: Interaction[];
	private used = new Set<number>();
	private dirty = false;
	private readonly redactions: RegExp[];
	readonly stats = { replayed: 0, recorded: 0 };

	constructor(
		readonly file: string,
		readonly mode: CassetteMode,
		private readonly realFetch: typeof fetch = globalThis.fetch,
		options: CassetteOptions = {},
	) {
		const extra = (options.redact ?? []).filter((r) => r !== '').map((r) => (typeof r === 'string' ? new RegExp(r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : new RegExp(r.source, r.flags.includes('g') ? r.flags : `${r.flags}g`)));
		this.redactions = [...BUILT_IN_REDACTIONS, ...extra];
		const existing = mode !== 'record' && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as CassetteFile) : undefined;
		// Recompute keys from what's stored, so cassettes survive changes to how keys are made.
		this.interactions = (existing?.interactions ?? []).map((x) => ({ ...x, request: { ...x.request, key: matchKey(x.request.method, x.request.url, x.request.body) } }));
		if (mode === 'record') this.dirty = true;
	}

	/** A `fetch` that records or replays according to the mode. */
	readonly fetch: typeof fetch = async (input, init) => {
		const request = input instanceof Request ? input : undefined;
		const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
		const redact = (t: string) => this.redactions.reduce((acc, r) => acc.replace(r, (m) => (m.startsWith('n8n-agents-dev-') ? 'n8n-agents-dev-[redacted]' : '[redacted]')), t);
		const url = redactUrl(cleanUrl(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url), redact);
		const skip = NOT_RECORDED.find((n) => n.url.test(url));
		if (skip) return this.mode === 'replay' ? new Response(skip.replayBody, { status: 200, headers: { 'content-type': 'application/json' } }) : this.realFetch(input, init);
		// A GET that asks for an event stream is a long-lived listener (MCP's server-to-client channel): it never ends,
		// so it can't be recorded. Live while recording; on replay the server "doesn't offer" it (405, as the MCP spec
		// allows), and the client carries on without it.
		const accept = new Headers(init?.headers ?? request?.headers).get('accept') ?? '';
		if (method === 'GET' && accept.includes('text/event-stream'))
			return this.mode === 'replay' ? new Response(null, { status: 405, statusText: 'Method Not Allowed' }) : this.realFetch(input, init);
		const rawBody = init?.body ?? (request && method !== 'GET' ? await request.clone().text() : undefined);
		// Redact the decoded values (JSON strings and keys), not just the raw text, so escaped secrets can't slip through.
		const parsed = parseBody(rawBody);
		const body = parsed.json !== undefined ? { text: '', json: redactDeep(parsed.json, redact) } : { text: redact(parsed.text) };
		const key = matchKey(method, url, body.json !== undefined ? body.json : body.text || undefined);

		if (this.mode !== 'record') {
			const i = this.interactions.findIndex((x, n) => x.request.key === key && !this.used.has(n));
			if (i >= 0) {
				this.used.add(i);
				this.stats.replayed++;
				const r = this.interactions[i]!.response;
				return new Response(bodyFor(r.status, r.body), { status: r.status, headers: r.contentType ? { 'content-type': r.contentType } : {} });
			}
			if (this.mode === 'replay')
			{
				// Point at what changed: the closest recording to the same URL, and where the bodies differ.
				const candidates = this.interactions.filter((x) => x.request.method === method && x.request.url === url);
				const current = body.json !== undefined ? body.json : body.text;
				const diffs = candidates.map((x) => jsonDiff(x.request.body, current)).sort((a, b) => a.length - b.length)[0];
				const hint = diffs?.length ? ` Differences from the closest recording: ${diffs.slice(0, 3).join('; ')}.` : '';
				throw new CassetteMissError(
					`No recorded response for ${method} ${url} in ${path.basename(this.file)}: the request changed (prompt, tools, model?).${hint} Re-record with --cassettes record (or auto).`,
				);
			}
		}

		const res = await this.realFetch(input, init);
		const text = await res.text();
		this.interactions.push({
			request: { method, url, key, ...(body.json !== undefined ? { body: body.json } : body.text ? { body: body.text } : {}) },
			response: { status: res.status, ...(res.headers.get('content-type') && { contentType: res.headers.get('content-type')! }), body: text },
		});
		this.used.add(this.interactions.length - 1);
		this.stats.recorded++;
		this.dirty = true;
		return new Response(bodyFor(res.status, text), { status: res.status, statusText: res.statusText, headers: res.headers });
	};

	/** Write the cassette if anything was recorded. In record mode, unused old interactions are dropped. */
	save() {
		if (!this.dirty) return false;
		const interactions = this.mode === 'auto' ? this.interactions : this.interactions.filter((_, n) => this.used.has(n));
		mkdirSync(path.dirname(this.file), { recursive: true });
		writeFileSync(this.file, `${JSON.stringify({ version: 1, interactions } satisfies CassetteFile, null, 2)}\n`);
		this.dirty = false;
		return true;
	}
}
