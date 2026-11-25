import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import * as agents from '@n8n/agents';
import * as zod from 'zod';

import { loadSandboxedTool } from '../src/index.js';

const dir = path.resolve(import.meta.dirname, 'fixtures/sandbox');
const example = path.resolve(import.meta.dirname, '../examples/lead-qualifier/tools/working-days-between.ts');
const modules = { '@n8n/agents': agents, zod };
const call = (t: { handler?: (i: unknown, c: unknown) => Promise<unknown> }, input: unknown) => t.handler!(input, {});

describe('--sandbox (n8n tool sandbox rules)', () => {
	it('runs a well-behaved tool with the same result as Node', async () => {
		const t = await loadSandboxedTool(example, { modules });
		assert.deepEqual(await call(t, { start: '2026-11-20', end: '2026-11-25', holidays: [] }), { workingDays: 4, calendarDays: 6 });
	});

	it('has no network', async () => {
		const t = await loadSandboxedTool(path.join(dir, 'fetcher.ts'), { modules });
		await assert.rejects(call(t, { url: 'https://example.com' }), /fetch is not available in the sandbox/);
	});

	it('only resolves @n8n/agents and zod', async () => {
		await assert.rejects(loadSandboxedTool(path.join(dir, 'node-api.ts'), { modules }), /Cannot find module 'node:fs'/);
	});

	it('has no Node globals, immediate timers, captured console, and a time limit', async () => {
		const logs: string[] = [];
		const t = await loadSandboxedTool(path.join(dir, 'globals.ts'), { modules, timeoutMs: 300, onConsole: (_l, m) => logs.push(m) });
		await assert.rejects(call(t, { what: 'process' }), /process is not defined/);
		const timer = (await call(t, { what: 'timer' })) as { waitedMs: number };
		assert.ok(timer.waitedMs < 100, `timer waited ${timer.waitedMs} ms`);
		assert.deepEqual(await call(t, { what: 'console' }), { logged: true });
		assert.deepEqual(logs, ['hello from the tool {"n":1}']);
		await assert.rejects(call(t, { what: 'hang' }), /took longer than 300 ms/);
	});
});
