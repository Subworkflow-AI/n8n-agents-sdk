import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { MockLanguageModelV4 } from 'ai/test';

import { Agent, AI_GATEWAY, createLocalAgent, DevSession, mcpAuthFromEnv } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const finish = (unified: 'stop' | 'tool-calls') => ({ type: 'finish' as const, finishReason: { unified, raw: unified }, usage });
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) });
const scripted = (toolName: string, input: unknown, text: string) =>
	new MockLanguageModelV4({
		modelId: 'scripted',
		doStream: [
			streamOf([{ type: 'tool-call', toolCallId: 'c1', toolName, input: JSON.stringify(input) }, finish('tool-calls')]),
			streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, finish('stop')]),
		] as never,
	});
const work = () => mkdtempSync(path.join(root, 'test/.tmp-'));

describe('dev gaps', () => {
	it('web search falls back to Brave with BRAVE_API_KEY (no native search for the run provider)', async () => {
		const pkg = await new Agent('Searcher').model('openai/gpt-5.6-terra', AI_GATEWAY).webSearch(true).build();
		const requests: string[] = [];
		const fakeBrave: typeof fetch = async (input) => {
			requests.push(String(input));
			return Response.json({ web: { results: [{ title: 'Otters', url: 'https://example.org/otters', description: 'All about otters' }] } });
		};
		const dir = work();
		const local = await createLocalAgent(pkg.agents[0]!, {
			model: scripted('web_search', { query: 'otters' }, 'Found it.') as never,
			env: { BRAVE_API_KEY: 'brave-test' },
			workDir: dir,
			fetch: fakeBrave,
		});
		assert.match(local.notes.join('\n'), /web_search tool via Brave/);
		const r = await new DevSession(local, path.join(dir, 'runs'), 's').send('otters?');
		assert.equal(r.toolCalls[0]?.toolName, 'web_search');
		assert.equal(r.toolCalls[0]?.isError, false, JSON.stringify(r.toolCalls[0]?.output));
		// (The runtime may also fetch the models.dev catalog through the same fetch.)
		assert.ok(requests.some((u) => /^https:\/\/api\.search\.brave\.com\/.*q=otters/.test(u)), requests.join('\n'));
		assert.match(JSON.stringify(r.toolCalls[0]?.output), /example\.org\/otters/);
	});

	it('web search says what is missing when nothing is configured', async () => {
		const pkg = await new Agent('Searcher').model('openai/gpt-5.6-terra', AI_GATEWAY).webSearch({ provider: 'searxng' }).build();
		const local = await createLocalAgent(pkg.agents[0]!, { model: scripted('x', {}, '') as never, env: {}, workDir: work() });
		assert.match(local.notes.join('\n'), /web search: skipped .*SEARXNG_URL/);
	});

	it('vector stores: mocked by search_<name>, or a note naming the env vars they need', async () => {
		const pkg = await new Agent('Kb')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.vectorStore({ provider: 'qdrant', name: 'kb', collectionName: 'docs', useWhen: 'product questions', credential: '', embedding: { model: 'openai/text-embedding-3-small', credential: '' } })
			.build();
		const dir = work();
		const bare = await createLocalAgent(pkg.agents[0]!, { model: scripted('x', {}, '') as never, env: {}, workDir: dir });
		assert.match(bare.notes.join('\n'), /vector store kb: skipped, set VECTOR_KB_URL, OPENAI_API_KEY/);
		const mocked = await createLocalAgent(pkg.agents[0]!, {
			model: scripted('search_kb', { query: 'pricing' }, 'Here.') as never,
			env: {},
			workDir: dir,
			mocks: { search_kb: async ({ query }) => [{ text: `doc about ${String(query)}` }] },
		});
		const r = await new DevSession(mocked, path.join(dir, 'runs'), 'k').send('pricing?');
		assert.deepEqual(r.toolCalls[0]?.output, [{ text: 'doc about pricing' }]);
	});

	it('memory: observational on by default, episodic needs an embedding key', async () => {
		const pkg = await new Agent('Mem').model('openai/gpt-5.6-terra', AI_GATEWAY).memory({ episodic: { credential: 'managed' } }).build();
		const local = await createLocalAgent(pkg.agents[0]!, { model: scripted('x', {}, '') as never, env: {}, workDir: work() });
		const notes = local.notes.join('\n');
		assert.match(notes, /observational memory: on/);
		assert.match(notes, /episodic memory: skipped, set OPENAI_API_KEY/);
	});

	it('tool guardrails are reported as not enforced (like n8n 3.2.2)', async () => {
		const pkg = await new Agent('G')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.guardrail({ id: 'kw', kind: 'keywords', keywords: ['x'], stage: 'before', tools: [{ type: 'node', name: 'n' }] })
			.build();
		const local = await createLocalAgent(pkg.agents[0]!, { model: scripted('x', {}, '') as never, env: {}, workDir: work() });
		assert.match(local.notes.join('\n'), /tool guardrails \(1\): not enforced/);
	});

	it('MCP OAuth servers take an access token from the env', () => {
		assert.deepEqual(mcpAuthFromEnv('github', 'mcpOAuth2Api', { MCP_GITHUB_TOKEN: 't' }), {
			headers: { Authorization: 'Bearer t' },
			how: 'mcpOAuth2Api: access token from MCP_GITHUB_TOKEN',
		});
		assert.match((mcpAuthFromEnv('github', 'githubOAuth2Api', {}) as { missing: string }).missing, /set MCP_GITHUB_TOKEN/);
	});
});
