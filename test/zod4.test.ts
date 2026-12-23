import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { getHost } from '../src/core/host.js';
import { nodeFiles } from '../src/index.js';

const modules = path.resolve(import.meta.dirname, '../node_modules');
const dirs: string[] = [];
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A project with its own installed zod, like one set up for n8n 3.6 (zod 3) or 3.7 (zod 4). */
function project(zod: 'zod' | 'zod4', type: 'module' | 'commonjs', tools: Record<string, string>) {
	const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'n8n-zod-')));
	dirs.push(dir);
	mkdirSync(path.join(dir, 'node_modules/@n8n'), { recursive: true });
	symlinkSync(path.join(modules, zod), path.join(dir, 'node_modules/zod'));
	symlinkSync(path.join(modules, '@n8n/agents'), path.join(dir, 'node_modules/@n8n/agents'));
	writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type }));
	for (const [name, body] of Object.entries(tools))
		writeFileSync(path.join(dir, name), `import { Tool } from '@n8n/agents';\nimport { z } from 'zod';\nexport default new Tool('t').description('d').input(${body}).handler(async () => ({}));\n`);
	return async (name: string, base = dir) => (await getHost().describeTool!(nodeFiles(base), name)).descriptor;
}

const schema = "z.object({ on: z.date(), mail: z.string().email(), tags: z.record(z.string()), n: z.number().default(1) })";

describe('a tool gets the zod 3 API, like inside n8n, whichever zod is installed', () => {
	for (const type of ['module', 'commonjs'] as const)
		it(`packages the same descriptor with zod 3 and zod 4 (${type})`, async () => {
			const three = await project('zod', type, { 'a.ts': schema })('a.ts');
			const four = await project('zod4', type, { 'a.ts': schema })('a.ts');
			assert.equal(JSON.stringify(four), JSON.stringify(three));
			const input = four.inputSchema as { additionalProperties?: unknown; properties: Record<string, unknown> };
			assert.equal(input.additionalProperties, false);
			assert.deepEqual(input.properties.on, { type: 'string', format: 'date-time' });
		});

	it('also when the project is reached through a symbolic link', async () => {
		const four = project('zod4', 'module', { 'a.ts': schema });
		const link = path.join(dirs.at(-1)!, 'link');
		symlinkSync(dirs.at(-1)!, link);
		assert.equal(((await four('a.ts', link)).inputSchema as { additionalProperties?: unknown }).additionalProperties, false);
	});

	it('refuses functions only zod 4 has, which n8n would refuse too', async () => {
		await assert.rejects(project('zod4', 'module', { 'b.ts': 'z.object({ mail: z.email() })' })('b.ts'), /email is not a function/);
	});
});
