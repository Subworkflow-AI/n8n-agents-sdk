import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import type { LocalAgent } from './runtime.js';

type Chunk = { type: string; [key: string]: unknown };
type Usage = { promptTokens?: number; completionTokens?: number; totalTokens?: number; cost?: number };

export type TurnEvent =
	| { type: 'text'; delta: string }
	| { type: 'reasoning'; delta: string }
	| { type: 'tool-call'; toolCallId: string; toolName: string; input: unknown }
	| { type: 'tool-result'; toolCallId: string; toolName: string; output: unknown; isError: boolean; ms?: number }
	| { type: 'approval'; toolName: string; input: unknown; approved: boolean }
	| { type: 'notice'; code: string }
	| { type: 'stopped'; reason: string }
	| { type: 'error'; error: unknown };

/** A tool call waiting for approval. Return true to run it. */
export type ApprovalRequest = { toolName: string; input: unknown; toolCallId: string };
export type Approver = (request: ApprovalRequest) => boolean | Promise<boolean>;

export type TurnResult = {
	text: string;
	toolCalls: { toolName: string; input: unknown; output: unknown; isError: boolean }[];
	usage: { promptTokens: number; completionTokens: number; cost: number; steps: number };
	ms: number;
	error?: string;
	/** Set when a guardrail stopped the run, e.g. "budget.session". */
	stoppedBy?: string;
};

/** A conversation with a local agent. Every event is appended to a JSONL run log. */
export class DevSession {
	private threadId = `thread-${Date.now()}`;
	readonly logFile: string;

	constructor(
		private local: LocalAgent,
		logDir: string,
		private readonly agentId: string,
	) {
		mkdirSync(logDir, { recursive: true });
		this.logFile = path.join(logDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${agentId}.jsonl`);
		this.log({ type: 'session-start', model: local.model, notes: local.notes });
	}

	/** Swap in a rebuilt agent; the conversation (shared memory) continues. */
	replace(local: LocalAgent) {
		this.local = local;
		this.log({ type: 'reload', model: local.model, notes: local.notes });
	}

	/** Start a new conversation. */
	reset() {
		this.threadId = `thread-${Date.now()}`;
		this.log({ type: 'reset' });
	}

	private log(event: Record<string, unknown>) {
		appendFileSync(this.logFile, JSON.stringify({ t: new Date().toISOString(), thread: this.threadId, ...event }) + '\n');
	}

	/**
	 * Send a message and stream the reply. Tools that need approval ask `approve` (default: deny), and the run
	 * continues with that answer. The runtime's own console output goes to the run log, not the terminal.
	 */
	async send(message: string, onEvent: (e: TurnEvent) => void = () => {}, approve: Approver = () => false): Promise<TurnResult> {
		const started = Date.now();
		this.log({ type: 'user', message });
		const result: TurnResult = { text: '', toolCalls: [], usage: { promptTokens: 0, completionTokens: 0, cost: 0, steps: 0 }, ms: 0 };
		const pending = new Map<string, { toolName: string; input: unknown; start?: number }>();
		const persistence = { resourceId: `dev-${this.agentId}`, threadId: this.threadId };
		const extra = this.local.runOptions?.(this.threadId, (code) => {
			this.log({ type: 'guardrail-notice', code });
			onEvent({ type: 'notice', code });
		}) ?? {};
		const restore = this.captureConsole();
		try {
			let next: { stream: ReadableStream<unknown> } | undefined = await this.local.agent.stream(message, { persistence, ...extra });
			while (next) {
				const suspended: { runId: string; toolCallId: string; toolName: string; input: unknown }[] = [];
				for await (const c of next.stream as unknown as AsyncIterable<Chunk>) {
					if (c.type === 'tool-call-suspended') suspended.push({ runId: c.runId as string, toolCallId: c.toolCallId as string, toolName: c.toolName as string, input: c.input });
					else this.handleChunk(c, result, pending, onEvent);
				}
				next = undefined;
				const s = suspended[0];
				if (s) {
					restore.pause();
					const approved = await approve({ toolName: s.toolName, input: s.input, toolCallId: s.toolCallId });
					restore.resume();
					this.log({ type: 'approval', toolName: s.toolName, toolCallId: s.toolCallId, approved });
					onEvent({ type: 'approval', toolName: s.toolName, input: s.input, approved });
					const opts = { runId: s.runId, toolCallId: s.toolCallId, persistence, ...extra };
					next = approved ? await this.local.agent.approve('stream', opts) : await this.local.agent.deny('stream', opts);
				}
			}
		} catch (err) {
			result.error = err instanceof Error ? err.message : String(err);
			onEvent({ type: 'error', error: err });
		} finally {
			restore.done();
		}
		result.ms = Date.now() - started;
		this.log({ type: 'assistant', text: result.text, usage: result.usage, ms: result.ms, ...(result.error && { error: result.error }) });
		return result;
	}

	/** Send console.error/warn (the runtime's raw error dumps) to the run log while a turn runs. */
	private captureConsole() {
		// console.log stays on the terminal (sandboxed tools print through it); the runtime's info/debug go to the log.
		const original = { error: console.error, warn: console.warn, info: console.info, debug: console.debug };
		const capture = (level: 'error' | 'warn' | 'info' | 'debug') => (...args: unknown[]) =>
			this.log({ type: 'runtime-log', level, message: args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : safeJson(a))).join(' ') });
		const on = () => {
			console.error = capture('error');
			console.warn = capture('warn');
			console.info = capture('info');
			console.debug = capture('debug');
		};
		const off = () => Object.assign(console, original);
		on();
		return { pause: off, resume: on, done: off };
	}

	private handleChunk(c: Chunk, result: TurnResult, pending: Map<string, { toolName: string; input: unknown; start?: number }>, onEvent: (e: TurnEvent) => void) {
		switch (c.type) {
			case 'text-delta':
				result.text += c.delta as string;
				onEvent({ type: 'text', delta: c.delta as string });
				break;
			case 'reasoning-delta':
				onEvent({ type: 'reasoning', delta: c.delta as string });
				break;
			case 'tool-call': {
				const e = { toolCallId: c.toolCallId as string, toolName: c.toolName as string, input: c.input };
				pending.set(e.toolCallId, { toolName: e.toolName, input: e.input });
				this.log({ type: 'tool-call', ...e });
				onEvent({ type: 'tool-call', ...e });
				break;
			}
			case 'tool-execution-start': {
				const p = pending.get(c.toolCallId as string);
				if (p) p.start = c.startTime as number;
				break;
			}
			case 'tool-result': {
				const p = pending.get(c.toolCallId as string);
				const e = {
					toolCallId: c.toolCallId as string,
					toolName: c.toolName as string,
					output: c.output,
					isError: Boolean(c.isError),
					...(p?.start && { ms: Date.now() - p.start }),
				};
				result.toolCalls.push({ toolName: e.toolName, input: p?.input, output: e.output, isError: e.isError });
				this.log({ type: 'tool-result', ...e });
				onEvent({ type: 'tool-result', ...e });
				break;
			}
			case 'usage': {
				const u = c.usage as Usage;
				result.usage.promptTokens += u.promptTokens ?? 0;
				result.usage.completionTokens += u.completionTokens ?? 0;
				result.usage.cost += u.cost ?? 0;
				result.usage.steps += 1;
				this.log({ type: 'usage', model: c.model, usage: { promptTokens: u.promptTokens, completionTokens: u.completionTokens, cost: u.cost } });
				break;
			}
			case 'finish': {
				// A guardrail (e.g. the budget) ended the run: n8n reports the same code.
				const g = c.guardrail as { code?: string } | undefined;
				if (c.finishReason === 'guardrail') {
					result.stoppedBy = g?.code ?? 'guardrail';
					this.log({ type: 'stopped', reason: result.stoppedBy });
					onEvent({ type: 'stopped', reason: result.stoppedBy });
				}
				break;
			}
			case 'error': {
				const err = c.error as { message?: string; responseBody?: string } | undefined;
				result.error = err?.responseBody ?? err?.message ?? String(c.error);
				onEvent({ type: 'error', error: c.error });
				break;
			}
		}
	}
}

function safeJson(v: unknown) {
	try {
		return JSON.stringify(v);
	} catch {
		return String(v);
	}
}
