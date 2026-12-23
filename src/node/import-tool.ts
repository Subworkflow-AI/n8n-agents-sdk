/**
 * Import a custom tool file the way n8n runs it: `zod` is the zod 3 API, whichever zod is installed.
 *
 * n8n's tool sandbox has only ever offered the zod 3 API. From n8n 3.7 the packages around it use zod 4, so
 * `@n8n/agents` asks for zod 4 to be installed, but a tool's `import { z } from 'zod'` still gets `zod/v3` inside
 * n8n. zod 4 writes different JSON Schemas (and has functions zod 3 lacks), so loading a tool with it would package a
 * descriptor n8n wouldn't produce, or accept a tool that fails there.
 */
import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

import { tsImport } from 'tsx/esm/api';

const toolUrls = new Set<string>();
let hooked = false;

function hook() {
	if (hooked) return;
	hooked = true;
	registerHooks({
		resolve(specifier, context, nextResolve) {
			// tsx adds a query to the URLs of files it loads (percent-encoded for CommonJS). Only tool files are redirected,
			// not their dependencies.
			const parent = context.parentURL?.split(/\?|%3Fnamespace=/)[0];
			return nextResolve(specifier === 'zod' && parent && toolUrls.has(parent) ? 'zod/v3' : specifier, context);
		},
	});
}

/** The module of a tool file on disk (its default export is the Tool). */
export async function importTool(diskPath: string): Promise<{ default?: unknown }> {
	const url = pathToFileURL(realpathSync(diskPath)).href; // Node reports real paths to the hook
	hook();
	toolUrls.add(url);
	const mod = (await tsImport(url, import.meta.url)) as { default?: unknown };
	// In a CommonJS project the file's exports arrive as the default export.
	const inner = mod.default as { __esModule?: boolean; default?: unknown } | undefined;
	return inner?.__esModule && inner.default ? { default: inner.default } : mod;
}
