import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, it } from 'node:test';

import { build } from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');

describe('/core runs without Node', () => {
	it('bundles for a neutral platform: no node: built-ins, no tsx, no esbuild', async () => {
		const result = await build({
			entryPoints: [path.join(root, 'src/core.ts')],
			bundle: true,
			platform: 'neutral',
			format: 'esm',
			mainFields: ['module', 'main'],
			write: false,
			logLevel: 'silent',
			metafile: true,
		});
		const inputs = Object.keys(result.metafile!.inputs);
		assert.deepEqual(inputs.filter((i) => /node:|tsx|esbuild|src\/(node|dev)\//.test(i)), []);
		const code = result.outputFiles[0]!.text;
		assert.ok(!/from\s*["']node:|require\(["']node:/.test(code), 'no node: imports in the bundle');
	});
});
