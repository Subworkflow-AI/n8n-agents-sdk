import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { MockLanguageModelV4 } from 'ai/test';

import { Agent, AI_GATEWAY, customTool, defineEvals, runEvals } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
const example = path.join(root, 'examples/lead-qualifier');
const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } };
const finish = (unified: 'stop' | 'tool-calls') => ({ type: 'finish' as const, finishReason: { unified, raw: unified }, usage });
const streamOf = (parts: unknown[]) => ({ stream: new ReadableStream({ start: (c) => (parts.forEach((p) => c.enqueue(p)), c.close()) }) });
const text = (t: string) => streamOf([{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: t }, { type: 'text-end', id: 't' }, finish('stop')]);
const toolCall = (toolName: string, input: unknown) => streamOf([{ type: 'tool-call', toolCallId: 'c1', toolName, input: JSON.stringify(input) }, finish('tool-calls')]);
/** A model that answers each call from `script` in order (one entry per model call). */
const scripted = (...script: ReturnType<typeof streamOf>[]) => new MockLanguageModelV4({ modelId: 'scripted', doStream: script as never });
/** A judge that always returns this verdict (both stream and generate, whichever the runtime uses). */
const judge = (verdict: { pass: boolean; reasoning: string }) => {
	const json = JSON.stringify(verdict);
	return new MockLanguageModelV4({
		modelId: 'judge',
		doStream: async () => text(json) as never,
		doGenerate: async () => ({ content: [{ type: 'text', text: json }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] }) as never,
	});
};

describe('test (evals)', () => {
	it('scores tool, text and multi-turn expectations, and writes a report', async () => {
		const pkg = await new Agent('Evald').model('openai/gpt-5.6-terra', AI_GATEWAY).tool(customTool('./tools/working-days-between.ts')).build({ baseDir: example });
		const suite = defineEvals({
			cases: [
				{ name: 'uses the tool', input: 'days?', expectTools: ['working_days_between'], contains: [/\b4\b/] },
				{ name: 'wrong answer', input: 'days?', contains: ['five'], notTools: ['working_days_between'] },
				{ name: 'two turns', input: ['I am Jim', 'Who am I?'], contains: ['jim'] },
			],
		});
		const models = [
			scripted(toolCall('working_days_between', { start: '2026-11-20', end: '2026-11-25' }), text('There are 4 working days.')),
			scripted(toolCall('working_days_between', { start: '2026-11-20', end: '2026-11-25' }), text('There are 4.')),
			scripted(text('Hi Jim.'), text('You are Jim.')),
		];
		const outDir = mkdtempSync(path.join(root, 'test/.tmp-'));
		const reports = [];
		// One run per case so each gets its own scripted model.
		for (const [i, c] of suite.cases.entries())
			reports.push(await runEvals(pkg.agents[0]!, { cases: [c] }, { model: models[i] as never, judgeModel: judge({ pass: true, reasoning: 'ok' }) as never, workDir: outDir, outDir, concurrency: 1 }));
		const [ok, wrong, multi] = reports.map((r) => r.cases[0]!);
		assert.equal(ok!.pass, true, JSON.stringify(ok!.scores));
		assert.deepEqual(ok!.toolCalls.map((t) => t.tool), ['working_days_between']);
		assert.equal(wrong!.pass, false);
		assert.deepEqual(wrong!.scores.filter((s) => !s.pass).map((s) => s.eval).sort(), ['contains', 'forbidden-tools']);
		assert.equal(multi!.pass, true, JSON.stringify(multi!.scores));
		assert.equal(multi!.output, 'You are Jim.');
		const report = JSON.parse(readFileSync(reports[0]!.file!, 'utf8'));
		assert.equal(report.passed, 1);
	});

	it('runs LLM-judged criteria with the judge model', async () => {
		const pkg = await new Agent('Judged').model('openai/gpt-5.6-terra', AI_GATEWAY).build();
		const outDir = mkdtempSync(path.join(root, 'test/.tmp-'));
		const run = (verdict: boolean) =>
			runEvals(pkg.agents[0]!, { cases: [{ name: 'polite', input: 'hi', criteria: 'Greets the user politely' }] }, {
				model: scripted(text('Hello! How can I help?')) as never,
				judgeModel: judge({ pass: verdict, reasoning: verdict ? 'polite greeting' : 'rude' }) as never,
				workDir: outDir,
				outDir,
			});
		const good = (await run(true)).cases[0]!;
		assert.equal(good.pass, true, JSON.stringify(good.scores));
		assert.deepEqual(good.scores.map((s) => s.eval), ['criteria']);
		const bad = (await run(false)).cases[0]!;
		assert.equal(bad.pass, false, JSON.stringify(bad.scores));
	});
});
