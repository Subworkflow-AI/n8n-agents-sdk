import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { PullResult } from '../pull.js';

/** Write pulled files into `dir` (which must be empty or missing unless `force`). */
export function writePulled(dir: string, result: PullResult, options: { force?: boolean } = {}) {
	if (existsSync(dir) && readdirSync(dir).length && !options.force) throw new Error(`${dir} is not empty (use --force to overwrite)`);
	const root = path.resolve(dir);
	for (const f of result.files) {
		const p = path.resolve(root, f.path);
		// Never write outside the output directory, whatever the package contained.
		if (path.isAbsolute(f.path) || !p.startsWith(root + path.sep)) throw new Error(`pull: refusing to write outside ${dir}: ${f.path}`);
		mkdirSync(path.dirname(p), { recursive: true });
		writeFileSync(p, f.content);
	}
}
