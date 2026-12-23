// n8n 3.6.8: guardrail responses, sandbox egress, the Responses API switch, agent runs and versions, and the skills API.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

import {
	Agent,
	AI_GATEWAY,
	createPackage,
	createSkill,
	deleteSkill,
	getAgentVersion,
	getSkill,
	listAgentExecutions,
	listAgentVersions,
	listSkills,
	memoryFiles,
	N8nApiError,
	pullPackage,
	readPackage,
	runAgent,
	stopAgentExecution,
	updateSkill,
	validatePackage,
	writePulled,
	type GuardrailInput,
	type RemoteSkill,
	type Target,
} from '../src/index.js';
import { loadAgent } from '../src/load.js';

const work = mkdtempSync(path.join(import.meta.dirname, '.tmp-368-'));
after(() => rmSync(work, { recursive: true, force: true }));

const base = (target: Target = 'n8n@3.6.8') => new Agent('Guarded').id('Guarded368000001').target(target).model('openai/gpt-5.6-terra', AI_GATEWAY).instructions('x');
const messages = async (a: Agent, level = 'error') => validatePackage(await a.build({ files: memoryFiles({}) })).filter((i) => i.level === level).map((i) => `${i.path}: ${i.message}`);
const kw = (extra: object = {}): GuardrailInput => ({ id: 'kw', kind: 'keywords', keywords: ['secret'], ...extra });
const withReviews = () =>
	base()
		.humanReview({ id: 'flow', name: 'Flow', method: 'workflow', workflowId: 'wf1' })
		.humanReview({ id: 'chat', name: 'Chat', method: 'channel', channel: 'telegram', recipient: { kind: 'user', id: '1' } });

describe('n8n@3.6.8: guardrail responses', () => {
	it('takes a response the kind allows', async () => {
		assert.deepEqual(await messages(base().guardrail(kw({ response: 'redact' }))), []);
		assert.deepEqual(await messages(base().guardrail({ id: 'j', kind: 'jailbreak', response: 'block' })), []);
	});

	it('an LLM or workflow check cannot redact', async () => {
		for (const g of [{ id: 'j', kind: 'jailbreak' }, { id: 'n', kind: 'nsfw' }, { id: 't', kind: 'topicalAlignment' }, { id: 'w', kind: 'workflow', workflowId: 'x' }])
			assert.ok((await messages(base().guardrail({ ...g, response: 'redact' } as unknown as GuardrailInput))).some((m) => /response/.test(m)), g.kind);
	});

	it('approval needs a workflow review of this agent, and nothing else may name one', async () => {
		const errs = async (extra: object) => (await messages(withReviews().guardrail(kw(extra)))).join('\n');
		assert.equal(await errs({ response: 'approval', approvalConfigurationId: 'flow' }), '');
		assert.match(await errs({ response: 'approval' }), /required when response is "approval"/);
		assert.match(await errs({ response: 'approval', approvalConfigurationId: 'nope' }), /no human review "nope"/);
		assert.match(await errs({ response: 'approval', approvalConfigurationId: 'chat' }), /must be a workflow review/);
		assert.match(await errs({ response: 'block', approvalConfigurationId: 'flow' }), /only applies when/);
	});
});

describe('n8n@3.6.8: run options', () => {
	const all = (t?: Target) => base(t).sandboxEgress(false).responsesApi().guardrail(kw({ response: 'redact' }));

	it('older targets reject every new option', async () => {
		const errs = (await messages(all('n8n@3.4.1'))).join('\n');
		assert.match(errs, /sandboxEgress/);
		assert.match(errs, /responsesApiEnabled/);
		assert.match(errs, /needs n8n 3\.5/);
	});

	it('warns when the Responses API switch does nothing', async () => {
		assert.ok((await messages(all(), 'warning')).some((m) => /azure-openai/.test(m)));
		assert.ok(!(await messages(all().model('azure-openai/my-deployment', AI_GATEWAY), 'warning')).some((m) => /azure-openai/.test(m)));
	});

	it('pull writes them back as builder calls that rebuild the same config', async () => {
		const pkg = await all().build({ files: memoryFiles({}) });
		const dir = path.join(work, 'pulled');
		writePulled(dir, pullPackage(readPackage(createPackage(pkg))));
		const source = readFileSync(path.join(dir, 'agent.ts'), 'utf8');
		assert.match(source, /\.target\(['"]n8n@3\.6\.8['"]\)/);
		assert.match(source, /\.sandboxEgress\(false\)/);
		assert.match(source, /\.responsesApi\(true\)/);
		const { agent, baseDir } = await loadAgent(path.join(dir, 'agent.ts'));
		assert.deepEqual((await agent.build({ baseDir })).agents[0]!.config, pkg.agents[0]!.config);
	});

	it('fromPackage keeps them, and can change them', async () => {
		const again = await Agent.fromPackage(createPackage(await all().build())).sandboxEgress(true).build({ files: memoryFiles({}) });
		assert.equal(again.agents[0]!.config.config!.sandboxEgress, true);
		assert.equal(again.agents[0]!.config.config!.responsesApiEnabled, true);
	});
});

describe('n8n 3.5+ and 3.6+ API client', () => {
	const n8n = { apiUrl: 'https://n8n.test/api/v1', apiKey: 'k' };
	const real = globalThis.fetch;
	afterEach(() => void (globalThis.fetch = real));
	/** Answers with each reply in turn (the last one repeats) and returns the requests seen. */
	const stub = (...replies: { status?: number; body?: unknown }[]) => {
		const seen: string[] = [];
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			seen.push(`${init.method} ${url.replace(n8n.apiUrl, '')} ${init.body ?? ''}`.trim());
			const { status = 200, body } = replies[Math.min(seen.length, replies.length) - 1]!;
			return new Response(body === undefined ? null : JSON.stringify(body), { status });
		}) as typeof fetch;
		return seen;
	};

	it('runs an agent, continues a session and stops a run', async () => {
		const seen = stub({ body: { response: 'hi', status: 'success' } });
		assert.equal((await runAgent(n8n, 'a', 'hello')).response, 'hi');
		await runAgent(n8n, 'a', 'again', { sessionId: 's1' });
		await stopAgentExecution(n8n, 'a', 'e/1');
		assert.deepEqual(seen, ['POST /agents/a/run {"message":"hello"}', 'POST /agents/a/run {"message":"again","sessionId":"s1"}', 'POST /agents/a/executions/e%2F1/stop']);
	});

	it('passes the abort signal on, since closing the connection is what stops the run', async () => {
		let passed: unknown;
		globalThis.fetch = (async (_: string, init: RequestInit) => ((passed = init.signal), new Response('{}'))) as typeof fetch;
		const { signal } = new AbortController();
		await runAgent(n8n, 'a', 'x', { signal });
		assert.equal(passed, signal);
	});

	it('follows cursors, and stops at the limit', async () => {
		const page = (n: number, nextCursor: string | null) => ({ body: { data: Array.from({ length: n }, (_, i) => ({ executionId: `e${i}` })), nextCursor } });
		const seen = stub(page(2, 'c1'), page(2, 'c2'));
		assert.equal((await listAgentExecutions(n8n, 'a', { status: 'error', sessionId: 's', limit: 3 })).length, 3);
		assert.deepEqual(seen, ['GET /agents/a/executions?sessionId=s&status=error&limit=3', 'GET /agents/a/executions?sessionId=s&status=error&limit=3&cursor=c1']);
		const every = stub(page(2, 'c1'), page(1, null));
		assert.equal((await listAgentVersions(n8n, 'a')).length, 3);
		assert.deepEqual(every, ['GET /agents/a/versions', 'GET /agents/a/versions?cursor=c1']);
		await assert.rejects(listAgentVersions(n8n, 'a', { limit: 0 }), /positive/);
	});

	it('an unknown version or skill is undefined, and a missing skills API is explained', async () => {
		stub({ status: 404, body: { message: 'Not Found' } });
		assert.equal(await getAgentVersion(n8n, 'a', 'v'), undefined);
		assert.equal(await getSkill(n8n, 's'), undefined);
		assert.equal(await deleteSkill(n8n, 's'), false);
		await assert.rejects(listSkills(n8n), (e: N8nApiError) => e.status === 404 && /3\.6 or later/.test(e.message));
	});

	it('creates, updates and deletes a skill (delete answers 204 with no body), and surfaces conflicts', async () => {
		const skill = { id: 's1', name: 'n', description: 'd', instructions: 'i', scope: 'instance', projectId: null, references: [], skillHash: 'h' } as unknown as RemoteSkill;
		const seen = stub({ body: skill }, { body: skill }, { status: 204 }, { status: 409, body: { message: 'in use' } });
		await createSkill(n8n, { name: 'n', description: 'd', instructions: 'i', scope: 'instance' });
		await updateSkill(n8n, skill);
		assert.equal(await deleteSkill(n8n, 's1'), true);
		await assert.rejects(deleteSkill(n8n, 's1'), (e: N8nApiError) => e.status === 409);
		assert.deepEqual(seen.map((s) => s.split(' ').slice(0, 2).join(' ')), ['POST /skills', 'PUT /skills/s1', 'DELETE /skills/s1', 'DELETE /skills/s1']);
		assert.match(seen[1]!, /"skillHash":"h"/);
	});
});
