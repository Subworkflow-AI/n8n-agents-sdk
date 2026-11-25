import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { Agent, AI_GATEWAY, createAgent, deleteAgent, getAgent, listAgents, N8nApiError, updateAgent, validatePackage } from '../src/index.js';

const instance = { apiUrl: 'https://n8n.test/api/v1', apiKey: 'k' };
const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

type Call = { method: string; url: string; body?: unknown; key?: string | null };
/** Replace fetch with a handler; returns the calls it saw. */
function stub(handler: (c: Call) => { status: number; body: unknown }) {
	const calls: Call[] = [];
	globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
		const c: Call = {
			method: init?.method ?? 'GET',
			url: String(input),
			body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
			key: new Headers(init?.headers).get('X-N8N-API-KEY'),
		};
		calls.push(c);
		const r = handler(c);
		return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json' } });
	}) as typeof fetch;
	return calls;
}

const row = (id: string) => ({ id, name: id, projectId: 'p1', availableInMCP: false, isArchived: false, versionId: 'v', activeVersionId: null, createdAt: '', updatedAt: '' });

describe('agents API client', () => {
	it('lists every page by following nextCursor (offset cursors, as n8n 3.4 returns them)', async () => {
		const pages: Record<string, { data: unknown[]; nextCursor: string | null }> = {
			'': { data: [row('a'), row('b')], nextCursor: 'c1' },
			c1: { data: [row('c')], nextCursor: null },
		};
		const calls = stub((c) => ({ status: 200, body: pages[new URL(c.url).searchParams.get('cursor') ?? ''] }));
		const agents = await listAgents(instance, { projectId: 'p1', pageSize: 2 });
		assert.deepEqual(agents.map((a) => a.id), ['a', 'b', 'c']);
		assert.equal(calls.length, 2);
		assert.equal(calls[0].url, 'https://n8n.test/api/v1/agents?projectId=p1&limit=2');
		assert.equal(calls[1].url, 'https://n8n.test/api/v1/agents?projectId=p1&limit=2&cursor=c1');
		assert.equal(calls[0].key, 'k');
	});

	it('explains a 404 on the list route as an n8n older than 3.3', async () => {
		stub(() => ({ status: 404, body: { message: 'not found' } }));
		await assert.rejects(listAgents(instance), (e: N8nApiError) => e.status === 404 && /needs n8n 3\.3 or later/.test(e.message));
	});

	it('passes a 403 through (a key created before the upgrade has no agent:list)', async () => {
		stub(() => ({ status: 403, body: { message: 'Forbidden' } }));
		await assert.rejects(listAgents(instance), (e: N8nApiError) => e.status === 403 && /Forbidden/.test(e.message));
	});

	it('get and delete return undefined for an unknown agent', async () => {
		stub(() => ({ status: 404, body: { message: 'Not Found' } }));
		assert.equal(await getAgent(instance, 'ZZZZZZZZZZZZZZZZ'), undefined);
		assert.equal(await deleteAgent(instance, 'ZZZZZZZZZZZZZZZZ'), undefined);
	});

	it('update sends the config with the hash it was read at, and surfaces 409', async () => {
		const calls = stub((c) =>
			c.method === 'PUT' && (c.body as { baseConfigHash: string }).baseConfigHash === 'old'
				? { status: 409, body: { message: 'Agent config was changed elsewhere; reload to get the latest version' } }
				: { status: 200, body: { ...row('a'), config: (c.body as { config: unknown }).config, configHash: 'new', tools: {} } },
		);
		const updated = await updateAgent(instance, 'a', { name: 'a', model: 'openai/x', instructions: 'hi' }, 'h1');
		assert.equal(updated.configHash, 'new');
		assert.deepEqual(calls[0], { method: 'PUT', url: 'https://n8n.test/api/v1/agents/a', key: 'k', body: { config: { name: 'a', model: 'openai/x', instructions: 'hi' }, baseConfigHash: 'h1' } });
		await assert.rejects(updateAgent(instance, 'a', {}, 'old'), (e: N8nApiError) => e.status === 409);
	});

	it('create posts the body as given', async () => {
		const calls = stub((c) => ({ status: 201, body: { ...row('newId'), ...(c.body as object) } }));
		const a = await createAgent(instance, { name: 'X', config: { name: 'X', model: 'openai/x', instructions: '' } });
		assert.equal(a.id, 'newId');
		assert.equal(calls[0].method, 'POST');
		assert.equal(calls[0].url, 'https://n8n.test/api/v1/agents');
	});
});

describe('n8n@3.4.0 target', () => {
	const unscoped = { id: 'kw', kind: 'keywords' as const, keywords: ['secret'] };
	const build = (target: 'n8n@3.2.2' | 'n8n@3.4.0', setup: (a: Agent) => Agent) =>
		setup(new Agent('Guarded').id('GuardedAgent0001').target(target).model('openai/gpt-5.6-terra', AI_GATEWAY).instructions('x')).build();
	const errorsOf = async (target: 'n8n@3.2.2' | 'n8n@3.4.0', setup: (a: Agent) => Agent) =>
		validatePackage(await build(target, setup))
			.filter((i) => i.level === 'error')
			.map((i) => i.message);

	it('accepts a tool guardrail without stage or tools; 3.2.2 requires both', async () => {
		assert.deepEqual(await errorsOf('n8n@3.4.0', (a) => a.guardrail(unscoped)), []);
		const old = await errorsOf('n8n@3.2.2', (a) => a.guardrail(unscoped));
		assert.equal(old.length, 2);
		assert.ok(old.every((m) => /required before n8n 3\.3/.test(m)));
	});

	it('rejects customRegex and customPrompt guardrails, which 3.2.2 accepts', async () => {
		const legacy = (a: Agent) =>
			a
				.guardrail({ id: 'rx', kind: 'customRegex', stage: 'before', tools: [{ type: 'node', name: 'x' }], regex: [{ name: 'r', value: '/a/' }] })
				.guardrail({ id: 'cp', kind: 'customPrompt', stage: 'after', tools: [{ type: 'node', name: 'x' }] });
		const errs = await errorsOf('n8n@3.4.0', legacy);
		assert.equal(errs.length, 2);
		assert.ok(errs.every((m) => /removed in n8n 3\.4/.test(m)));
		assert.deepEqual(await errorsOf('n8n@3.2.2', legacy), []);
	});

	it('accepts observational memory windowShares; 3.2.2 rejects the key', async () => {
		const withShares = (a: Agent) => a.raw({ memory: { enabled: true, storage: 'n8n', observationalMemory: { enabled: true, windowShares: { maxContextWindowTokens: 0 } } } });
		assert.deepEqual(await errorsOf('n8n@3.4.0', withShares), []);
		assert.ok((await errorsOf('n8n@3.2.2', withShares)).some((m) => /windowShares/.test(m)));
	});
});
