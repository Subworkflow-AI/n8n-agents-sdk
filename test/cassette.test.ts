import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Cassette, CassetteMissError } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');

/** A fake network that counts calls and answers with the request body upper-cased. */
function fakeNetwork() {
	const calls: string[] = [];
	const fetchFn: typeof fetch = async (input, init) => {
		calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
		return new Response(String(init?.body ?? 'catalog').toUpperCase(), { status: 200, headers: { 'content-type': 'text/event-stream', 'x-secret': 'nope' } });
	};
	return { calls, fetchFn };
}
const post = (f: typeof fetch, url: string, body: unknown) =>
	f(url, { method: 'POST', headers: { authorization: 'Bearer sk-secret' }, body: JSON.stringify(body) }).then((r) => r.text());

describe('cassettes', () => {
	it('records, then replays without the network', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const net = fakeNetwork();
		const rec = new Cassette(file, 'record', net.fetchFn);
		assert.equal(await post(rec.fetch, 'https://api.example/v1/chat', { b: 2, a: 1 }), '{"B":2,"A":1}');
		await post(rec.fetch, 'https://api.example/v1/chat', { a: 1, b: 3 });
		rec.save();
		assert.equal(net.calls.length, 2);

		const offline = fakeNetwork();
		const play = new Cassette(file, 'replay', offline.fetchFn);
		// Key order doesn't matter; the same request twice replays in order.
		assert.equal(await post(play.fetch, 'https://api.example/v1/chat', { a: 1, b: 2 }), '{"B":2,"A":1}');
		assert.equal(await post(play.fetch, 'https://api.example/v1/chat', { b: 3, a: 1 }), '{"A":1,"B":3}');
		assert.equal(offline.calls.length, 0);
		assert.deepEqual(play.stats, { replayed: 2, recorded: 0 });
		await assert.rejects(post(play.fetch, 'https://api.example/v1/chat', { a: 9 }), CassetteMissError);
	});

	it('auto replays what it has and records the rest', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const net = fakeNetwork();
		const first = new Cassette(file, 'auto', net.fetchFn);
		await post(first.fetch, 'https://api.example/v1/chat', { q: 1 });
		first.save();
		const second = new Cassette(file, 'auto', net.fetchFn);
		await post(second.fetch, 'https://api.example/v1/chat', { q: 1 });
		await post(second.fetch, 'https://api.example/v1/chat', { q: 2 });
		second.save();
		assert.deepEqual(second.stats, { replayed: 1, recorded: 1 });
		assert.equal(net.calls.length, 2);
		assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { interactions: unknown[] }).interactions.length, 2);
	});

	it('never stores headers or API keys, and skips the model catalog', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const net = fakeNetwork();
		const rec = new Cassette(file, 'record', net.fetchFn);
		await post(rec.fetch, 'https://gen.example/v1/models/x:generate?key=sk-in-url&alt=sse', { q: 1 });
		await rec.fetch('https://models.dev/api.json');
		rec.save();
		const text = readFileSync(file, 'utf8');
		assert.ok(!text.includes('sk-secret') && !text.includes('sk-in-url') && !text.includes('x-secret'), text);
		assert.ok(text.includes('alt=sse'));
		assert.ok(!text.includes('models.dev'));
		assert.equal(net.calls.length, 2, 'the catalog still went to the network while recording');
		const play = new Cassette(file, 'replay', fakeNetwork().fetchFn);
		assert.equal(await (await play.fetch('https://models.dev/api.json')).text(), '{}');
	});
});

describe('cassette redaction', () => {
	it('redacts the bridge secret, URL credentials and registered secrets, and still matches on replay', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const bridge = 'https://user:pw@n8n.example/webhook/n8n-agents-dev-0123456789abcdef0123456789abcdef';
		const rec = new Cassette(file, 'record', fakeNetwork().fetchFn, { redact: ['tenant-42'] });
		await post(rec.fetch, bridge, { workflowId: 'W', inputs: { note: 'for tenant-42' } });
		rec.save();
		const text = readFileSync(file, 'utf8');
		assert.ok(!text.includes('0123456789abcdef') && !text.includes('user:pw') && !text.includes('tenant-42'), text);
		assert.ok(text.includes('n8n-agents-dev-[redacted]'));
		const play = new Cassette(file, 'replay', fakeNetwork().fetchFn, { redact: ['tenant-42'] });
		await post(play.fetch, bridge, { workflowId: 'W', inputs: { note: 'for tenant-42' } });
		assert.deepEqual(play.stats, { replayed: 1, recorded: 0 });
	});

	it('redacts secrets that are JSON-escaped or percent-encoded', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const rec = new Cassette(file, 'record', fakeNetwork().fetchFn, { redact: ['tenant-42'] });
		const escapedBody = '{"note":"\\u0074enant-42","tenant-42":1}';
		await rec.fetch('https://api.example/v1/t%65nant-42/x?who=t%65nant-42', { method: 'POST', body: escapedBody });
		rec.save();
		const text = readFileSync(file, 'utf8');
		assert.ok(!/tenant-42|t%65nant-42|\\u0074enant/.test(text), text);
	});
});

describe('matching and MCP-shaped traffic', () => {
	it('answers event-stream GETs with 405 on replay, and empty 2xx with no body', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const calls: string[] = [];
		const net: typeof fetch = async (input, init) => {
			calls.push(`${init?.method ?? 'GET'} ${String(input)}`);
			return init?.method === 'DELETE' ? new Response(null, { status: 204 }) : new Response('{"jsonrpc":"2.0","id":0,"result":{}}', { status: 200 });
		};
		const rec = new Cassette(file, 'record', net);
		await rec.fetch('https://mcp.example/mcp', { headers: { accept: 'text/event-stream' } }); // live, not stored
		await rec.fetch('https://mcp.example/mcp', { method: 'DELETE' });
		rec.save();
		assert.equal(calls.length, 2);
		const play = new Cassette(file, 'replay', net);
		assert.equal((await play.fetch('https://mcp.example/mcp', { headers: { accept: 'text/event-stream' } })).status, 405);
		const del = await play.fetch('https://mcp.example/mcp', { method: 'DELETE' });
		assert.equal(del.status, 204);
		assert.equal(calls.length, 2, 'replay used no network');
	});

	it('ignores UUIDs and costs (also inside JSON strings) when matching, and explains misses', async () => {
		const file = path.join(mkdtempSync(path.join(root, 'test/.tmp-')), 'c.json');
		const rec = new Cassette(file, 'record', fakeNetwork().fetchFn);
		const toolResult = (runId: string, cost?: number) => JSON.stringify({ status: 'completed', runId, usage: { promptTokens: 5, ...(cost !== undefined && { cost }) } });
		await post(rec.fetch, 'https://api.example/v1/chat', { messages: [{ role: 'tool', content: toolResult('0b8a9a2e-1111-4222-8333-944455556666', 0.0002) }] });
		rec.save();
		const play = new Cassette(file, 'replay', fakeNetwork().fetchFn);
		await post(play.fetch, 'https://api.example/v1/chat', { messages: [{ role: 'tool', content: toolResult('7c1d2e3f-aaaa-4bbb-8ccc-dddd00001111') }] });
		assert.equal(play.stats.replayed, 1);
		await assert.rejects(post(play.fetch, 'https://api.example/v1/chat', { messages: [{ role: 'tool', content: JSON.stringify({ status: 'failed' }) }] }), (err: Error) => {
			assert.match(err.message, /Differences from the closest recording: messages\.0\.content\.status: "completed" → "failed"/);
			return true;
		});
	});
});

describe('example evals replay offline', () => {
	const replayExample = async (name: string) => {
		const { loadAgent, runEvals } = await import('../src/index.js');
		const { agent, baseDir } = await loadAgent(path.join(root, `examples/${name}/agent.ts`));
		const pkg = await agent.build({ baseDir });
		const { default: suite } = (await import(`../examples/${name}/agent.evals.ts`)) as { default: import('../src/index.js').EvalSuite };
		const noNetwork: typeof fetch = async (input) => {
			throw new Error(`network used in replay: ${String(input)}`);
		};
		const outDir = mkdtempSync(path.join(root, 'test/.tmp-'));
		const original = globalThis.fetch;
		globalThis.fetch = noNetwork; // anything that bypasses the cassette fails loudly
		try {
			const report = await runEvals(pkg.agents[0]!, suite, {
				model: 'openrouter/google/gemini-3.1-flash-lite',
				env: {},
				workDir: outDir,
				outDir,
				packageAgents: pkg.agents,
				concurrency: 1,
				cassettes: { dir: path.join(root, `examples/${name}/agent.cassettes`), mode: 'replay' },
			});
			assert.equal(report.failed, 0, JSON.stringify(report.cases.map((c) => [c.name, c.scores])));
			assert.ok(report.cases.every((c) => c.cassette && c.cassette.recorded === 0));
			return report;
		} finally {
			globalThis.fetch = original;
		}
	};

	it('lead-qualifier passes from its recorded cassettes (no network, no API key)', async () => {
		await replayExample('lead-qualifier');
	});

	it('research-desk passes with MCP (DeepWiki) and sub-agent traffic replayed', async () => {
		const report = await replayExample('research-desk');
		const tools = report.cases.flatMap((c) => c.toolCalls.map((t) => t.tool));
		assert.ok(tools.includes('deepwiki_ask_wiki_question'), tools.join(', '));
		assert.ok(tools.includes('delegate_subagent'), tools.join(', '));
	});
});
