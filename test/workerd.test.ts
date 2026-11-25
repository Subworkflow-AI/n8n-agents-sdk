import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

import { Agent, AI_GATEWAY, createPackage, customTool, file, readPackage, skill, Task } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
const example = path.join(root, 'examples/lead-qualifier');
type Json = Record<string, unknown>;
const agentBodies = (files: Json) => Object.fromEntries(Object.entries(files).filter(([p]) => p.endsWith('/agent.json') || p.endsWith('/skill.json')));

describe('/core in workerd (Cloudflare Workers runtime)', () => {
	let mf: Miniflare;
	before(async () => {
		const bundle = await build({
			entryPoints: [path.join(root, 'test/fixtures/worker/worker.ts')],
			bundle: true,
			platform: 'neutral',
			format: 'esm',
			mainFields: ['module', 'main'],
			conditions: ['workerd', 'worker', 'browser'],
			write: false,
			logLevel: 'silent',
		});
		mf = new Miniflare({ modules: true, script: bundle.outputFiles[0]!.text, compatibilityDate: '2025-09-01' });
	});
	after(async () => {
		await mf?.dispose();
	});

	// The same agent, built in Node from disk.
	const nodeBuild = () =>
		new Agent('Lead qualifier')
			.id('LeadQualifier001')
			.target('n8n@3.2.2')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions(file('./instructions.md'))
			.tool(customTool('./tools/working-days-between.ts'))
			.skill(skill('./skills/lead-qualification'))
			.task(new Task('Weekly pipeline summary').weekly('mon', '08:00', 'Europe/London').objective("Summarise this week's qualified leads by route.").enabled(false))
			.build({ baseDir: example });

	it('builds a package from posted content, identical to the Node build', async () => {
		const node = await nodeBuild();
		const skillDir = path.join(example, 'skills/lead-qualification');
		const skillFiles: Record<string, string> = { 'SKILL.md': readFileSync(path.join(skillDir, 'SKILL.md')).toString('base64') };
		for (const f of readdirSync(path.join(skillDir, 'references'))) skillFiles[`references/${f}`] = readFileSync(path.join(skillDir, 'references', f)).toString('base64');
		const tool = node.agents[0]!.tools.working_days_between!; // code + descriptor, as `describe-tool` would store it
		const res = await mf.dispatchFetch('http://worker/build', {
			method: 'POST',
			body: JSON.stringify({ instructions: readFileSync(path.join(example, 'instructions.md'), 'utf8'), skillFiles, tool }),
		});
		const out = (await res.json()) as { issues?: unknown[]; package?: string; error?: string };
		assert.equal(res.status, 200, out.error);
		assert.deepEqual(out.issues, []);
		const fromWorker = readPackage(Buffer.from(out.package!, 'base64'));
		assert.deepEqual(agentBodies(fromWorker), agentBodies(readPackage(createPackage(node))));
	});

	it('loads a package, edits it and rebuilds it', async () => {
		const bytes = createPackage(await nodeBuild());
		const res = await mf.dispatchFetch('http://worker/edit', { method: 'POST', body: bytes });
		const out = (await res.json()) as { issues?: unknown[]; package?: string; error?: string };
		assert.equal(res.status, 200, out.error);
		assert.deepEqual(out.issues, []);
		const files = readPackage(Buffer.from(out.package!, 'base64'));
		const agent = Object.entries(files).find(([p]) => p.endsWith('/agent.json'))![1] as { id: string; config: { name: string; instructions: string; tasks?: unknown[] }; tools: Json; tasks: Json };
		assert.equal(agent.id, 'LeadQualifier001');
		assert.equal(agent.config.name, 'Lead qualifier (customised)');
		assert.equal(agent.config.instructions, 'Customised in a Worker.');
		assert.deepEqual(agent.tasks, {});
		assert.ok(agent.tools.working_days_between, 'custom tool kept (never evaluated)');
	});
});
