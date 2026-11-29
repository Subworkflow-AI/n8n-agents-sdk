/**
 * The Node host: builds read files from disk by default, and custom tool files are run once (tsx + @n8n/agents) to
 * read their descriptors. Imported by the main entry; the /core entry never loads this.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { tsImport } from 'tsx/esm/api';

import type { SourceFiles } from '../core/files.js';
import { registerHost } from '../core/host.js';
import type { ToolDescriptor } from '../schema/package.js';

/** Files on disk, relative to `baseDir` (default: the current directory). `file:` URLs and absolute paths work too. */
export function nodeFiles(baseDir: string = process.cwd()): SourceFiles {
	const abs = (p: string) => (p.startsWith('file:') ? fileURLToPath(p) : path.resolve(baseDir, p));
	return {
		read(p) {
			const f = abs(p);
			return existsSync(f) && statSync(f).isFile() ? new Uint8Array(readFileSync(f)) : undefined;
		},
		list(dir) {
			const d = abs(dir || '.');
			return existsSync(d) && statSync(d).isDirectory() ? readdirSync(d).sort() : undefined;
		},
		diskPath: abs,
		isLink: (p) => lstatSync(abs(p), { throwIfNoEntry: false })?.isSymbolicLink() ?? false,
	};
}

/** Run a tool file to read its descriptor (the file must be on disk). */
async function describeTool(files: SourceFiles, p: string) {
	const diskPath = files.diskPath?.(p);
	if (!diskPath) throw new Error('describing a tool needs the file on disk: use CustomTool.fromSource({ code, descriptor })');
	const mod = (await tsImport(pathToFileURL(diskPath).href, import.meta.url)) as { default?: { describe?: () => ToolDescriptor } };
	const tool = mod.default;
	if (!tool || typeof tool.describe !== 'function') throw new Error('must `export default new Tool(...)` from @n8n/agents');
	return { descriptor: tool.describe(), diskPath };
}

registerHost({ defaultFiles: (baseDir) => nodeFiles(baseDir), describeTool });
