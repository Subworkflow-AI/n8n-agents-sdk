import { existsSync, watch } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { styleText } from 'node:util';

import { tsImport } from 'tsx/esm/api';

import type { Instance } from '../api.js';
import { loadAgent } from '../load.js';
import { deployRemote, stopRemote, type RemoteBridge } from './remote.js';
import { formatIssues, validatePackage } from '../validate.js';
import { createLocalAgent, type LocalAgent, type Mocks } from './runtime.js';
import { DevSession, type Approver, type TurnEvent, type TurnResult } from './session.js';

/** Approve tool calls: fixed answer, or ask on the terminal. */
function approver(mode: 'ask' | 'yes' | 'no', ask: (q: string) => Promise<string>): Approver {
	if (mode !== 'ask') return () => mode === 'yes';
	return async ({ toolName, input }) => {
		try {
			return /^y(es)?$/i.test((await ask(styleText('yellow', `? approve ${toolName} ${short(input, 200)} [y/N] `))).trim());
		} catch {
			return false; // stdin closed: deny
		}
	};
}

export type DevCommandOptions = {
	file: string;
	model?: string;
	/** One message, then exit (no prompt). */
	message?: string;
	/** Mocks module; default `<agent>.mocks.ts` next to the agent file. `false`: no mocks. */
	mocks?: string | false;
	/** Print the turn result as JSON (with --message). */
	json?: boolean;
	watch?: boolean;
	/** Run workflow tools on this n8n instance (deploys the dev bridge and the agent's packaged workflows). */
	remote?: { instance: Instance; projectId?: string };
	/** Answer for tools that need approval: ask (default in a terminal), or always yes / no. */
	approve?: 'ask' | 'yes' | 'no';
	/** Run custom tools under n8n's sandbox rules. */
	sandbox?: boolean;
};

const dim = (s: string) => styleText('dim', s);
const short = (v: unknown, max = 300) => {
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	return s.length > max ? `${s.slice(0, max)}…` : s;
};

async function loadMocks(file: string, explicit?: string): Promise<Mocks> {
	const candidate = explicit ? path.resolve(explicit) : file.replace(/\.(m?[jt]s)$/, '.mocks.$1');
	if (!existsSync(candidate)) {
		if (explicit) throw new Error(`mocks file not found: ${explicit}`);
		return {};
	}
	const mod = (await tsImport(pathToFileURL(candidate).href, import.meta.url)) as { default?: Mocks };
	return mod.default ?? {};
}

/** Deployed workflow versions per bridge, so reloads only redeploy when a workflow changed. */
let deployed: { key: string; bridge: RemoteBridge } | undefined;

async function build(opts: DevCommandOptions, memory: unknown) {
	const { agent, baseDir } = await loadAgent(opts.file);
	const pkg = await agent.build({ baseDir });
	const issues = validatePackage(pkg).filter((i) => i.level !== 'info');
	const mocks = opts.mocks === false ? {} : await loadMocks(path.resolve(opts.file), opts.mocks);
	const root = pkg.agents[0]!;
	const workDir = path.join(baseDir, '.n8n-agents');
	let remote: RemoteBridge | undefined;
	if (opts.remote) {
		const key = [...root.workflows.map((w) => w.versionId), ...(root.config.tools ?? []).map((t) => (t.type === 'workflow' ? t.workflowId : ''))].join(',');
		if (deployed?.key !== key) {
			const host = new URL(opts.remote.instance.apiUrl).host;
			console.log(dim(`deploying the dev bridge${root.workflows.length ? ` and ${root.workflows.length} workflow(s)` : ''} to ${host}…`));
			const { bridge, result } = await deployRemote(root, { instance: opts.remote.instance, stateDir: workDir, projectId: opts.remote.projectId, target: pkg.target });
			for (const w of (result.workflows ?? []) as { name?: string; localId?: string; status?: string; publishing?: { state: string } }[])
				console.log(dim(`  workflow ${w.name} → ${w.localId}: ${w.status}, ${w.publishing?.state ?? '?'}`));
			deployed = { key, bridge };
		}
		remote = deployed!.bridge;
	}
	const local = await createLocalAgent(root, { model: opts.model, mocks, workDir, memory, remote, packageAgents: pkg.agents, sandbox: opts.sandbox });
	return { local, root, baseDir, issues };
}

function printer() {
	let inText = false;
	const print = (e: TurnEvent) => {
		if (e.type === 'text') {
			if (!inText) process.stdout.write(styleText('green', '◆ '));
			inText = true;
			process.stdout.write(e.delta);
			return;
		}
		if (inText) process.stdout.write('\n');
		inText = false;
		if (e.type === 'tool-call') console.log(styleText('cyan', `→ ${e.toolName}`), dim(short(e.input)));
		else if (e.type === 'stopped') console.log(styleText('red', `⛔ stopped by guardrail: ${e.reason}`));
		else if (e.type === 'notice') console.log(styleText('yellow', `⚠ ${e.code}`));
		else if (e.type === 'approval') console.log(styleText(e.approved ? 'green' : 'yellow', `  ${e.approved ? '✔ approved' : '✘ denied'} ${e.toolName}`));
		else if (e.type === 'tool-result') console.log(styleText(e.isError ? 'red' : 'cyan', `← ${e.toolName}`), dim(`${short(e.output)}${e.ms !== undefined ? ` (${e.ms} ms)` : ''}`));
		else if (e.type === 'error') {
			const err = e.error as { responseBody?: string; message?: string };
			console.log(styleText('red', `✖ ${short(err?.responseBody ?? err?.message ?? e.error, 600)}`));
		}
	};
	/** End the streamed reply's line before anything else is printed. */
	print.flush = () => {
		if (inText) process.stdout.write('\n');
		inText = false;
	};
	return print;
}

const summary = (r: TurnResult) =>
	dim(`  ${r.usage.steps} step(s), ${r.usage.promptTokens}+${r.usage.completionTokens} tokens, $${r.usage.cost.toFixed(5)}, ${(r.ms / 1000).toFixed(1)} s`);

export async function runDev(opts: DevCommandOptions) {
	try {
		await runDevSession(opts);
	} finally {
		if (deployed) {
			const ok = await stopRemote(deployed.bridge).catch(() => false);
			console.log(dim(ok ? 'dev bridge unpublished' : `could not unpublish the dev bridge ${deployed.bridge.workflowId}; unpublish it in n8n`));
			deployed = undefined;
		}
	}
}

async function runDevSession(opts: DevCommandOptions) {
	const { Memory } = await import('@n8n/agents');
	const memory = new Memory().storage('memory');
	let state = await build(opts, memory);
	const session = new DevSession(state.local, path.join(state.baseDir, '.n8n-agents', 'runs'), state.root.id);

	const header = (local: LocalAgent, issues: typeof state.issues) => {
		console.log(styleText('bold', `${state.root.name}`), dim(`(${state.root.id}) on ${local.model}`));
		for (const n of local.notes) console.log(dim(`  · ${n}`));
		if (issues.length) console.log(styleText('yellow', formatIssues(issues)));
	};

	if (opts.message !== undefined) {
		if (!opts.json) header(state.local, state.issues);
		const p = printer();
		const mode = opts.approve ?? (process.stdin.isTTY && !opts.json ? 'ask' : 'no');
		const rl1 = mode === 'ask' ? createInterface({ input: process.stdin, output: process.stdout }) : undefined;
		const r = await session.send(opts.message, opts.json ? undefined : p, approver(mode, (q) => rl1!.question(q)));
		rl1?.close();
		await state.local.close();
		p.flush();
		if (opts.json) console.log(JSON.stringify({ ...r, model: state.local.model, log: session.logFile }, null, 2));
		else console.log(summary(r));
		if (r.error) process.exitCode = 1;
		return;
	}

	header(state.local, state.issues);
	console.log(dim(`  log: ${path.relative(process.cwd(), session.logFile)}\n  /reset new conversation · /task <name> run a schedule · /reload · /exit\n`));

	let dirty = false;
	const watcher =
		opts.watch === false
			? undefined
			: watch(state.baseDir, { recursive: true }, (_e, f) => {
					if (f && !/(^|\/)(\.n8n-agents|node_modules|\.git)(\/|$)/.test(f)) dirty = true;
				});
	const reload = async (why: string) => {
		try {
			const previous = state.local;
			state = await build(opts, memory);
			session.replace(state.local);
			await previous.close();
			console.log(dim(`↻ reloaded (${why})`));
			if (state.issues.length) console.log(styleText('yellow', formatIssues(state.issues)));
		} catch (err) {
			console.log(styleText('red', `✖ reload failed, keeping the previous build: ${err instanceof Error ? err.message : err}`));
		}
	};

	const rl = createInterface({ input: process.stdin, output: process.stdout });
	const approve = approver(opts.approve ?? 'ask', (q) => rl.question(q));
	try {
		for (;;) {
			let line: string;
			try {
				line = (await rl.question(styleText('bold', '› '))).trim();
			} catch {
				break; // stdin closed (Ctrl-D or end of piped input)
			}
			if (dirty) {
				dirty = false;
				await reload('source changed');
			}
			if (!line) continue;
			if (line === '/exit' || line === '/quit') break;
			if (line === '/reset') {
				session.reset();
				console.log(dim('new conversation'));
				continue;
			}
			if (line === '/reload') {
				await reload('requested');
				continue;
			}
			let message = line;
			if (line.startsWith('/task')) {
				const name = line.slice(5).trim();
				const tasks = Object.values(state.root.tasks);
				const task = tasks.find((t) => t.name.toLowerCase() === name.toLowerCase()) ?? (tasks.length === 1 && !name ? tasks[0] : undefined);
				if (!task) {
					console.log(dim(`schedules: ${tasks.map((t) => `"${t.name}"`).join(', ') || 'none'}`));
					continue;
				}
				console.log(dim(`running schedule "${task.name}" (${task.cronExpression}${task.timezone ? ` ${task.timezone}` : ''})`));
				message = task.objective;
			}
			const p = printer();
			const r = await session.send(message, p, approve);
			p.flush();
			console.log(summary(r));
		}
	} finally {
		rl.close();
		await state.local.close();
		watcher?.close();
	}
}
