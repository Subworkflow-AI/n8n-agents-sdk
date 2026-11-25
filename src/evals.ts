/**
 * `test`: run an agent locally over a set of cases and score each run with @n8n/agents evals.
 *
 *   // agent.evals.ts
 *   export default defineEvals({
 *     evals: [evals.correctness()],             // applied to every case
 *     cases: [{ name: 'routes hot leads', input: '…', expected: '…', expectTools: ['working_days_between'] }],
 *   });
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Eval } from '@n8n/agents';

import type { CompiledAgent } from './builders/agent.js';
import { Cassette, type CassetteMode } from './dev/cassette.js';
import { createLocalAgent, resolveModel, type LocalAgentOptions, type Mocks } from './dev/runtime.js';
import { DevSession, type TurnResult } from './dev/session.js';

type AgentsModule = typeof import('@n8n/agents');
const loadAgents = () => import('@n8n/agents') as Promise<AgentsModule>;

export type EvalCase = {
	name: string;
	/** One message, or several for a multi-turn conversation. Scored on the last reply. */
	input: string | string[];
	/** Reference answer, for evals such as correctness / stringSimilarity (for toolCallAccuracy: tool names, comma-separated). */
	expected?: string;
	/** What a good answer does; adds an LLM-judged `criteria` eval. */
	criteria?: string;
	/** Tools that must be called (any order) / must not be called. */
	expectTools?: string[];
	notTools?: string[];
	/** Text (or patterns) the final reply must / must not contain. Strings match case-insensitively. */
	contains?: (string | RegExp)[];
	notContains?: (string | RegExp)[];
	/** Extra evals for this case. */
	evals?: Eval[];
	/** Mocks for this case, over the agent's mocks file. */
	mocks?: Mocks;
	/** Answer for tools that need approval (default: the suite's, else "no"). */
	approve?: 'yes' | 'no';
};

export type EvalSuite = {
	cases: EvalCase[];
	/** Evals applied to every case (e.g. `evals.helpfulness()`). */
	evals?: Eval[];
	approve?: 'yes' | 'no';
	/** Model for LLM-judged evals. Default: the model the agent runs on. */
	judgeModel?: string;
};

export const defineEvals = (suite: EvalSuite) => suite;

export type CaseScore = { eval: string; pass: boolean; inconclusive?: boolean; reasoning: string };
export type CaseResult = {
	name: string;
	pass: boolean;
	scores: CaseScore[];
	output: string;
	toolCalls: { tool: string; input: unknown; output: unknown }[];
	usage: TurnResult['usage'];
	ms: number;
	error?: string;
	log: string;
	/** With cassettes: how many HTTP calls were replayed / recorded, and the file. */
	cassette?: { file: string; replayed: number; recorded: number };
};
export type EvalReport = { agent: string; model: string; judgeModel: string; cases: CaseResult[]; passed: number; failed: number; cost: number; file?: string };

const matches = (text: string, p: string | RegExp) => (typeof p === 'string' ? text.toLowerCase().includes(p.toLowerCase()) : p.test(text));
const show = (p: string | RegExp) => (typeof p === 'string' ? JSON.stringify(p) : String(p));

/** The plain (no LLM) checks a case asks for, as evals. */
async function expectationEvals(c: EvalCase): Promise<Eval[]> {
	const { Eval } = await loadAgents();
	const out: Eval[] = [];
	if (c.expectTools?.length)
		out.push(
			new Eval('expected-tools').check(({ toolCalls }) => {
				const called = new Set((toolCalls ?? []).map((t) => t.tool));
				const missing = c.expectTools!.filter((t) => !called.has(t));
				return { pass: !missing.length, reasoning: missing.length ? `not called: ${missing.join(', ')} (called: ${[...called].join(', ') || 'none'})` : 'all expected tools called' };
			}),
		);
	if (c.notTools?.length)
		out.push(
			new Eval('forbidden-tools').check(({ toolCalls }) => {
				const bad = (toolCalls ?? []).map((t) => t.tool).filter((t) => c.notTools!.includes(t));
				return { pass: !bad.length, reasoning: bad.length ? `called: ${[...new Set(bad)].join(', ')}` : 'none of the forbidden tools called' };
			}),
		);
	if (c.contains?.length)
		out.push(
			new Eval('contains').check(({ output }) => {
				const missing = c.contains!.filter((p) => !matches(output, p));
				return { pass: !missing.length, reasoning: missing.length ? `missing ${missing.map(show).join(', ')}` : 'contains all' };
			}),
		);
	if (c.notContains?.length)
		out.push(
			new Eval('not-contains').check(({ output }) => {
				const found = c.notContains!.filter((p) => matches(output, p));
				return { pass: !found.length, reasoning: found.length ? `contains ${found.map(show).join(', ')}` : 'contains none' };
			}),
		);
	return out;
}

export type RunEvalsOptions = Omit<LocalAgentOptions, 'mocks' | 'memory'> & {
	mocks?: Mocks;
	/** Model for LLM-judged evals: an ID (with its provider key in env) or a LanguageModel. Default: the agent's run model. */
	judgeModel?: LocalAgentOptions['model'];
	/** Only cases whose name contains this. */
	filter?: string;
	concurrency?: number;
	/** Where reports and run logs go. */
	outDir: string;
	onCase?: (r: CaseResult) => void;
	/** Record/replay each case's HTTP calls (model, judge, --remote) in `<dir>/<case>.json`. */
	cassettes?: { dir: string; mode: CassetteMode };
};

export async function runEvals(agent: CompiledAgent, suite: EvalSuite, options: RunEvalsOptions): Promise<EvalReport> {
	const { evals, createModel } = await loadAgents();
	const stamp = new Date().toISOString().replace(/[:.]/g, '-');
	const logDir = path.join(options.outDir, stamp);
	mkdirSync(logDir, { recursive: true });
	const cases = suite.cases.filter((c) => !options.filter || c.name.toLowerCase().includes(options.filter.toLowerCase()));
	if (!cases.length) throw new Error(options.filter ? `no case matches "${options.filter}"` : 'the suite has no cases');

	const judgeInput = options.judgeModel ?? suite.judgeModel ?? options.model;
	const offline = options.cassettes?.mode === 'replay';
	const judge = judgeInput && typeof judgeInput === 'object' ? judgeInput : resolveModel(agent.config.model, { model: judgeInput, env: options.env, offline });
	const judgeName = typeof judge === 'object' && 'id' in judge ? (judge as { id: string }).id : `mock/${(judge as { modelId: string }).modelId}`;
	let runModel = '';

	const runCase = async (c: EvalCase): Promise<CaseResult> => {
		const slug = c.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'case';
		const cassette = options.cassettes ? new Cassette(path.join(options.cassettes.dir, `${slug}.json`), options.cassettes.mode) : undefined;
		const local = await createLocalAgent(agent, { ...options, mocks: { ...options.mocks, ...c.mocks }, ...(cassette && { fetch: cassette.fetch, offline }) });
		runModel = local.model;
		// Judges go through the cassette too: build the judge model with its fetch.
		const caseJudge = cassette && judge && typeof judge === 'object' && 'id' in judge ? createModel(judge as never, cassette.fetch) : judge;
		const session = new DevSession(local, logDir, `${agent.id}-${slug}`);
		const turns = Array.isArray(c.input) ? c.input : [c.input];
		const approve = c.approve ?? suite.approve ?? 'no';
		let last: TurnResult | undefined;
		const toolCalls: CaseResult['toolCalls'] = [];
		const usage = { promptTokens: 0, completionTokens: 0, cost: 0, steps: 0 };
		let ms = 0;
		try {
			for (const t of turns) {
				last = await session.send(t, undefined, () => approve === 'yes');
				toolCalls.push(...last.toolCalls.map((tc) => ({ tool: tc.toolName, input: tc.input, output: tc.output })));
				for (const k of Object.keys(usage) as (keyof typeof usage)[]) usage[k] += last.usage[k];
				ms += last.ms;
				if (last.error) break;
			}
		} finally {
			await local.close();
		}
		const output = last?.text ?? '';
		const list = [...(suite.evals ?? []), ...(c.evals ?? []), ...(await expectationEvals(c)), ...(c.criteria ? [evals.criteria()] : [])];
		const scores: CaseScore[] = [];
		if (last?.error) scores.push({ eval: 'run', pass: false, reasoning: last.error.slice(0, 500) });
		else
			for (const e of list) {
				e.model(caseJudge as never);
				try {
					const s = await e.run({ input: turns.at(-1)!, output, expected: c.expected, criteria: c.criteria, toolCalls });
					scores.push({ eval: e.name, pass: s.pass && !s.inconclusive, ...(s.inconclusive && { inconclusive: true }), reasoning: s.reasoning });
				} catch (err) {
					scores.push({ eval: e.name, pass: false, reasoning: `eval failed: ${err instanceof Error ? err.message : String(err)}` });
				}
			}
		if (!scores.length) scores.push({ eval: 'run', pass: true, reasoning: 'completed (no evals or expectations on this case)' });
		if (cassette) cassette.save();
		const result: CaseResult = {
			name: c.name,
			pass: scores.every((s) => s.pass),
			scores,
			output,
			toolCalls,
			usage,
			ms,
			...(last?.error && { error: last.error }),
			log: session.logFile,
			...(cassette && { cassette: { file: cassette.file, ...cassette.stats } }),
		};
		options.onCase?.(result);
		return result;
	};

	// Small worker pool; results keep the suite's order.
	const results: CaseResult[] = new Array(cases.length);
	let next = 0;
	const workers = Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 3, cases.length)) }, async () => {
		while (next < cases.length) {
			const i = next++;
			results[i] = await runCase(cases[i]!);
		}
	});
	await Promise.all(workers);

	const report: EvalReport = {
		agent: agent.name,
		model: runModel,
		judgeModel: judgeName,
		cases: results,
		passed: results.filter((r) => r.pass).length,
		failed: results.filter((r) => !r.pass).length,
		cost: results.reduce((n, r) => n + r.usage.cost, 0),
	};
	report.file = path.join(logDir, 'report.json');
	writeFileSync(report.file, JSON.stringify(report, (_k, v) => (v instanceof RegExp ? String(v) : v), 2));
	return report;
}
