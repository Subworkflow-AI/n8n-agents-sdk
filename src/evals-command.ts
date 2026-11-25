import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { styleText } from 'node:util';

import { tsImport } from 'tsx/esm/api';

import type { Instance } from './api.js';
import { deployRemote, stopRemote, type RemoteBridge } from './dev/remote.js';
import type { CassetteMode } from './dev/cassette.js';
import type { Mocks } from './dev/runtime.js';
import { runEvals, type CaseResult, type EvalSuite } from './evals.js';
import { loadAgent } from './load.js';
import { formatIssues, validatePackage } from './validate.js';

export type TestCommandOptions = {
	file: string;
	evals?: string;
	model?: string;
	judgeModel?: string;
	filter?: string;
	concurrency?: number;
	mocks?: string | false;
	json?: boolean;
	remote?: { instance: Instance; projectId?: string };
	sandbox?: boolean;
	/** Record/replay model calls per case in `<agent>.cassettes/` (or `cassetteDir`). */
	cassettes?: CassetteMode;
	cassetteDir?: string;
};

const dim = (s: string) => styleText('dim', s);
const sibling = (file: string, suffix: string) => file.replace(/\.(m?[jt]s)$/, `.${suffix}.$1`);

async function importDefault<T>(file: string): Promise<T> {
	const mod = (await tsImport(pathToFileURL(path.resolve(file)).href, import.meta.url)) as { default?: T };
	if (!mod.default) throw new Error(`${file}: needs a default export`);
	return mod.default;
}

function printCase(r: CaseResult) {
	const head = r.pass ? styleText('green', '✔') : styleText('red', '✖');
	const tape = r.cassette ? `, ${r.cassette.replayed} replayed / ${r.cassette.recorded} recorded` : '';
	// Fully replayed: nothing was spent (and pricing metadata isn't fetched on replay).
	const cost = r.cassette && !r.cassette.recorded ? '$0 replayed' : `$${r.usage.cost.toFixed(5)}`;
	console.log(`${head} ${r.name} ${dim(`(${(r.ms / 1000).toFixed(1)} s, ${cost}, tools: ${r.toolCalls.map((t) => t.tool).join(', ') || 'none'}${tape})`)}`);
	for (const s of r.scores)
		if (!s.pass) console.log(`    ${styleText(s.inconclusive ? 'yellow' : 'red', s.inconclusive ? '?' : '✖')} ${s.eval}: ${s.reasoning.replace(/\s+/g, ' ').slice(0, 300)}`);
}

export async function runTest(opts: TestCommandOptions) {
	const { agent, baseDir } = await loadAgent(opts.file);
	const pkg = await agent.build({ baseDir });
	const issues = validatePackage(pkg).filter((i) => i.level === 'error');
	if (issues.length && !opts.json) console.log(styleText('yellow', formatIssues(issues)));
	const evalsFile = opts.evals ?? sibling(path.resolve(opts.file), 'evals');
	if (!existsSync(evalsFile)) throw new Error(`no eval suite: create ${path.relative(process.cwd(), evalsFile)} (export default defineEvals({ cases: [...] })) or pass --evals`);
	const suite = await importDefault<EvalSuite>(evalsFile);
	const mocksFile = typeof opts.mocks === 'string' ? opts.mocks : sibling(path.resolve(opts.file), 'mocks');
	const mocks = opts.mocks === false || !existsSync(mocksFile) ? {} : await importDefault<Mocks>(mocksFile);
	const root = pkg.agents[0]!;
	const workDir = path.join(baseDir, '.n8n-agents');

	let bridge: RemoteBridge | undefined;
	try {
		if (opts.remote) bridge = (await deployRemote(root, { instance: opts.remote.instance, stateDir: workDir, projectId: opts.remote.projectId, target: pkg.target })).bridge;
		if (!opts.json) console.log(styleText('bold', `${root.name}: ${suite.cases.length} case(s)`), dim(opts.filter ? `matching "${opts.filter}"` : ''));
		const report = await runEvals(root, suite, {
			model: opts.model,
			judgeModel: opts.judgeModel,
			mocks,
			workDir,
			remote: bridge,
			packageAgents: pkg.agents,
			sandbox: opts.sandbox,
			...(opts.cassettes && { cassettes: { mode: opts.cassettes, dir: opts.cassetteDir ?? path.resolve(opts.file).replace(/\.(m?[jt]s)$/, '.cassettes') } }),
			filter: opts.filter,
			concurrency: opts.concurrency,
			outDir: path.join(workDir, 'evals'),
			onCase: opts.json ? undefined : printCase,
		});
		if (opts.json) console.log(JSON.stringify(report, (_k, v) => (v instanceof RegExp ? String(v) : v), 2));
		else {
			const colour = report.failed ? 'red' : 'green';
			const spent = report.cases.reduce((n, c) => n + (c.cassette && !c.cassette.recorded ? 0 : c.usage.cost), 0);
			console.log(styleText(colour, `\n${report.passed} passed, ${report.failed} failed`), dim(`on ${report.model} (judge: ${report.judgeModel}), $${spent.toFixed(4)} spent`));
			console.log(dim(`report: ${path.relative(process.cwd(), report.file!)}`));
		}
		if (report.failed) process.exitCode = 1;
	} finally {
		if (bridge) await stopRemote(bridge).catch(() => false);
	}
}
