import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { MockLanguageModelV4 } from 'ai/test';

import { createServer } from 'node:http';

import { Agent, AI_GATEWAY, bridgeWorkflow, createLocalAgent, customTool, DevSession, fromAiSchema, nodeTool, resolveModel, skill, workflowTool } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
const example = path.join(root, 'examples/lead-qualifier');
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const finish = (unified: 'stop' | 'tool-calls') => ({ type: 'finish' as const, finishReason: { unified, raw: unified }, usage });
const streamOf = (parts: unknown[]) => ({
	stream: new ReadableStream({
		start(c) {
			for (const p of parts) c.enqueue(p);
			c.close();
		},
	}),
});
/** A model that calls one tool, then answers with `text`. */
const scripted = (toolName: string, input: unknown, text: string) =>
	new MockLanguageModelV4({
		modelId: 'scripted',
		doStream: [
			streamOf([{ type: 'tool-call', toolCallId: 'call-1', toolName, input: JSON.stringify(input) }, finish('tool-calls')]),
			streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: text }, { type: 'text-end', id: 't' }, finish('stop')]),
		] as never,
	});

describe('dev runtime', () => {
	it('builds node tool input schemas from $fromAI expressions', () => {
		const schema = fromAiSchema({
			chatId: "={{ $fromAI('chatId', 'Chat id', 'string') }}",
			text: "={{ $fromAI(\"text\", \"Message text\") }}",
			options: { count: "={{ $fromAI('count', '', 'number') }}" },
		});
		assert.deepEqual(schema, {
			type: 'object',
			properties: { chatId: { type: 'string', description: 'Chat id' }, text: { type: 'string', description: 'Message text' }, count: { type: 'number' } },
			required: ['chatId', 'text', 'count'],
		});
	});

	it('resolves models from env and explains what is missing', () => {
		assert.deepEqual(resolveModel('anthropic/claude-sonnet-4-5', { env: { ANTHROPIC_API_KEY: 'k' } }), { id: 'anthropic/claude-sonnet-4-5', apiKey: 'k' });
		assert.deepEqual(resolveModel('openai/gpt-5', { env: { N8N_AGENTS_DEV_MODEL: 'openrouter/google/gemini-3.1-flash-lite', OPENROUTER_API_KEY: 'k' } }).id, 'openrouter/google/gemini-3.1-flash-lite');
		assert.throws(() => resolveModel('openai/gpt-5.6-terra', { env: {} }), /No OPENAI_API_KEY .*AI Gateway/);
		// Replay needs no key, also when CI passes a missing secret as an empty variable.
		assert.equal(resolveModel('openai/gpt-5', { env: { OPENAI_API_KEY: '' }, offline: true }).apiKey, 'offline-replay');
		assert.throws(() => resolveModel('openai/gpt-5', { env: { OPENAI_API_KEY: '' } }), /No OPENAI_API_KEY/);
	});

	it('runs a real custom tool and a skill, logging the run', async () => {
		const pkg = await new Agent('Local').model('openai/gpt-5.6-terra', AI_GATEWAY).instructions('Be brief.')
			.tool(customTool('./tools/working-days-between.ts')).skill(skill('./skills/lead-qualification')).build({ baseDir: example });
		const work = mkdtempSync(path.join(root, 'test/.tmp-'));
		const local = await createLocalAgent(pkg.agents[0]!, { model: scripted('working_days_between', { start: '2026-11-20', end: '2026-11-25' }, 'Four.') as never, workDir: work });
		assert.match(local.notes.join('\n'), /working_days_between: real/);
		assert.match(local.notes.join('\n'), /skills: lead-qualification/);
		const session = new DevSession(local, path.join(work, 'runs'), pkg.agents[0]!.id);
		const r = await session.send('How many working days?');
		assert.equal(r.error, undefined);
		assert.equal(r.text, 'Four.');
		assert.deepEqual(r.toolCalls[0]!.output, { workingDays: 4, calendarDays: 6 });
		const log = readFileSync(session.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l).type);
		assert.deepEqual(log.filter((t) => t !== 'usage'), ['session-start', 'user', 'tool-call', 'tool-result', 'assistant']);
	});

	it('uses mocks for node tools, and a placeholder when there is none', async () => {
		const pkg = await new Agent('Mocky').model('openai/gpt-5.6-terra', AI_GATEWAY)
			.tool(nodeTool({ name: 'send_email', type: 'n8n-nodes-base.gmail', version: 2.1, parameters: { sendTo: "={{ $fromAI('to', 'Recipient') }}" } }))
			.build();
		const work = mkdtempSync(path.join(root, 'test/.tmp-'));
		const mocked = await createLocalAgent(pkg.agents[0]!, { model: scripted('send_email', { to: 'a@b.c' }, 'Sent.') as never, workDir: work, mocks: { send_email: async ({ to }) => ({ sent: true, to }) } });
		const r1 = await new DevSession(mocked, path.join(work, 'runs'), 'm').send('Email a@b.c');
		assert.deepEqual(r1.toolCalls[0]!.output, { sent: true, to: 'a@b.c' });
		const bare = await createLocalAgent(pkg.agents[0]!, { model: scripted('send_email', { to: 'a@b.c' }, 'Sent.') as never, workDir: work });
		const r2 = await new DevSession(bare, path.join(work, 'runs'), 'm').send('Email a@b.c');
		assert.equal((r2.toolCalls[0]!.output as { mocked: boolean }).mocked, true);
	});

	it('runs workflow tools through the remote bridge, with fixed inputs merged; mocks still win', async () => {
		const calls: unknown[] = [];
		const server = createServer((req, res) => {
			let body = '';
			req.on('data', (c) => (body += c));
			req.on('end', () => {
				calls.push(JSON.parse(body));
				res.setHeader('content-type', 'application/json');
				res.end(JSON.stringify([{ shouted: 'HI' }]));
			});
		});
		await new Promise<void>((r) => server.listen(0, r));
		const port = (server.address() as { port: number }).port;
		try {
			const { default: shout } = await import('../examples/shouter/shout-workflow.ts');
			const pkg = await new Agent('Remote').model('openai/gpt-5.6-terra', AI_GATEWAY)
				.tool(workflowTool({ workflow: shout, name: 'shout', inputs: { text: { mode: 'ai' }, volume: { mode: 'fixed', value: 11 } } }))
				.build();
			const a = pkg.agents[0]!;
			const work = mkdtempSync(path.join(root, 'test/.tmp-'));
			const remote = { url: `http://127.0.0.1:${port}/webhook/x`, workflowId: 'bridge' };
			const local = await createLocalAgent(a, { model: scripted('shout', { text: 'hi' }, 'HI') as never, workDir: work, remote });
			assert.match(local.notes.join('\n'), new RegExp(`shout: on n8n \\(${a.workflows[0]!.id}\\)`));
			const r = await new DevSession(local, path.join(work, 'runs'), 'r').send('shout hi');
			assert.deepEqual(r.toolCalls[0]!.output, { shouted: 'HI' });
			assert.deepEqual(calls, [{ workflowId: a.workflows[0]!.id, inputs: { text: 'hi', volume: 11 } }]);

			// The model tries to override the fixed input: rejected before anything reaches n8n.
			const sneaky = await createLocalAgent(a, { model: scripted('shout', { text: 'hi', volume: 0 }, 'x') as never, workDir: work, remote });
			const r3 = await new DevSession(sneaky, path.join(work, 'runs'), 'r').send('shout hi');
			assert.equal(r3.toolCalls[0]!.isError, true);
			assert.equal(calls.length, 1);

			const mocked = await createLocalAgent(a, { model: scripted('shout', { text: 'hi' }, 'x') as never, workDir: work, remote, mocks: { shout: async () => ({ mocked: 1 }) } });
			const r2 = await new DevSession(mocked, path.join(work, 'runs'), 'r').send('shout hi');
			assert.deepEqual(r2.toolCalls[0]!.output, { mocked: 1 });
			assert.equal(calls.length, 1);
		} finally {
			server.close();
		}
	});

	it('builds a bridge workflow keyed by its secret, allowing only the given workflows', () => {
		const a = bridgeWorkflow('s1', ['WfA', 'WfB']);
		assert.equal(a.id, bridgeWorkflow('s1', []).id);
		assert.notEqual(a.id, bridgeWorkflow('s2', []).id);
		assert.match(JSON.stringify(a.nodes[1]!.parameters.workflowId), /\[\\"WfA\\",\\"WfB\\"\]\.includes/);
		assert.equal(a.nodes[0]!.parameters.path, 'n8n-agents-dev-s1');
		assert.equal(a.nodes[1]!.type, 'n8n-nodes-base.executeWorkflow');
	});

	it('asks before running tools that need approval, and respects the answer', async () => {
		const pkg = await new Agent('Careful').model('openai/gpt-5.6-terra', AI_GATEWAY)
			.tool(nodeTool({ name: 'send_email', type: 'n8n-nodes-base.gmail', version: 2.1, parameters: { sendTo: "={{ $fromAI('to') }}" }, requireApproval: true }))
			.build();
		const work = mkdtempSync(path.join(root, 'test/.tmp-'));
		for (const answer of [true, false]) {
			let sent = 0;
			const asked: string[] = [];
			const local = await createLocalAgent(pkg.agents[0]!, {
				model: scripted('send_email', { to: 'a@b.c' }, answer ? 'Sent.' : 'Not sent.') as never,
				workDir: work,
				mocks: { send_email: async () => ({ sent: ++sent }) },
			});
			const r = await new DevSession(local, path.join(work, 'runs'), 'c').send('Email a@b.c', undefined, ({ toolName }) => {
				asked.push(toolName);
				return answer;
			});
			assert.deepEqual(asked, ['send_email']);
			assert.equal(sent, answer ? 1 : 0, `approved=${answer}`);
			assert.equal(r.error, undefined);
		}
	});
});
