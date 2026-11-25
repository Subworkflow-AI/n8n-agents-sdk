/**
 * `--sandbox`: run custom tools under n8n's tool-sandbox rules instead of plain Node, to catch "works locally,
 * fails in n8n" before deploying.
 *
 * n8n (3.x) runs a custom tool in a bare V8 isolate (isolated-vm): no Node globals (process, Buffer, require),
 * `require` only resolves @n8n/agents and zod, Web APIs are inert stubs (fetch throws, setTimeout calls back at once,
 * TextEncoder/URL are placeholders, console does nothing), 5 s per call, 32 MB memory.
 *
 * Here: a fresh `node:vm` context (also only JS built-ins) with equivalent stubs, the same require rule and 5 s per
 * call. The memory limit isn't enforced, and vm is not a security boundary: this checks behaviour, not trust.
 */
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import { transform } from 'esbuild';

// Inert stand-ins for the Web APIs a bare isolate lacks (our own, matching n8n's behaviour).
const STUBS = `
(function () {
	var g = globalThis;
	function inert() {}
	['TransformStream', 'ReadableStream', 'WritableStream', 'AbortController', 'Event', 'EventTarget', 'CustomEvent', 'MessageEvent', 'Headers', 'Request', 'Response'].forEach(function (n) {
		if (typeof g[n] === 'undefined') g[n] = inert;
	});
	if (typeof g.TextEncoder === 'undefined') g.TextEncoder = function () { this.encode = function (s) { return s; }; };
	if (typeof g.TextDecoder === 'undefined') g.TextDecoder = function () { this.decode = function (s) { return s; }; };
	if (typeof g.URL === 'undefined') g.URL = function (u) { this.href = u; this.toString = function () { return u; }; };
	g.setTimeout = function (fn) { fn(); return 0; };
	g.clearTimeout = inert;
	g.setInterval = function (fn) { fn(); return 0; };
	g.clearInterval = inert;
	g.fetch = function () { throw new Error('fetch is not available in the sandbox'); };
})();
`;

export type SandboxOptions = {
	/** Per call, like n8n (default 5000). */
	timeoutMs?: number;
	/** Called with what the tool logs (n8n discards it). */
	onConsole?: (level: 'log' | 'warn' | 'error', message: string) => void;
	/** The modules `require` may return: @n8n/agents and zod. */
	modules: { '@n8n/agents': unknown; zod: unknown };
};

export type BuiltTool = { name: string; handler?: (input: unknown, ctx: unknown) => Promise<unknown>; [k: string]: unknown };

const withTimeout = <T>(p: Promise<T>, ms: number, what: string) =>
	new Promise<T>((resolve, reject) => {
		const t = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms (n8n stops tool calls after 5 s)`)), ms);
		p.then(
			(v) => (clearTimeout(t), resolve(v)),
			(e) => (clearTimeout(t), reject(e)),
		);
	});

/** Compile and evaluate a tool file in a sandbox context; returns its built tool with a per-call time limit. */
export async function loadSandboxedTool(file: string, options: SandboxOptions): Promise<BuiltTool> {
	const timeoutMs = options.timeoutMs ?? 5000;
	const source = readFileSync(file, 'utf8');
	const { code } = await transform(source, { loader: 'ts', format: 'cjs', target: 'es2022', sourcefile: file });

	const fmt = (args: unknown[]) => args.map((a) => (typeof a === 'string' ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ');
	const sandboxConsole = {
		log: (...a: unknown[]) => options.onConsole?.('log', fmt(a)),
		info: (...a: unknown[]) => options.onConsole?.('log', fmt(a)),
		debug: (...a: unknown[]) => options.onConsole?.('log', fmt(a)),
		warn: (...a: unknown[]) => options.onConsole?.('warn', fmt(a)),
		error: (...a: unknown[]) => options.onConsole?.('error', fmt(a)),
	};
	const context = vm.createContext({ console: sandboxConsole });
	vm.runInContext(STUBS, context, { timeout: timeoutMs });

	const module = { exports: {} as Record<string, unknown> };
	const require = (id: string) => {
		if (id === '@n8n/agents' || id === 'zod') return options.modules[id];
		throw new Error(`Cannot find module '${id}': n8n's tool sandbox only provides @n8n/agents and zod`);
	};
	const wrapper = vm.runInContext(`(function (module, exports, require) {\n${code}\n})`, context, { filename: file, timeout: timeoutMs }) as (
		m: typeof module,
		e: typeof module.exports,
		r: typeof require,
	) => void;
	wrapper(module, module.exports, require);

	const exported = (module.exports.default ?? module.exports) as { build?: () => BuiltTool };
	if (!exported || typeof exported.build !== 'function') throw new Error(`${file}: must \`export default new Tool(...)\``);
	const built = exported.build();
	const handler = built.handler;
	if (!handler) return built;
	// Like n8n, copy results out of the sandbox (host-realm objects), and re-create errors as host Errors.
	const copyOut = (v: unknown) => (v === undefined ? v : structuredClone(v));
	return {
		...built,
		handler: async (input: unknown, ctx: unknown) => {
			try {
				return copyOut(await withTimeout(Promise.resolve().then(() => handler.call(built, input, ctx)), timeoutMs, `tool "${built.name}"`));
			} catch (err) {
				const e = err as { name?: string; message?: string } | undefined;
				const host = new Error(e?.message ?? String(err));
				if (e?.name) host.name = e.name;
				throw host;
			}
		},
	};
}
