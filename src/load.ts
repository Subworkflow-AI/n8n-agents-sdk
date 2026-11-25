import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { tsImport } from 'tsx/esm/api';

import { Agent } from './builders/agent.js';

/** Import an agent source file (TS or JS) whose default export is an `Agent`. */
export async function loadAgent(file: string): Promise<{ agent: Agent; baseDir: string }> {
	const abs = path.resolve(file);
	const mod = (await tsImport(pathToFileURL(abs).href, import.meta.url)) as { default?: unknown };
	const agent = mod.default;
	// instanceof can fail if the agent file resolves a different copy of the SDK, so also duck-type.
	if (!(agent instanceof Agent) && !(agent && typeof (agent as Agent).build === 'function' && typeof (agent as Agent).toConfig === 'function'))
		throw new Error(`${file}: default export must be an Agent (export default new Agent('…')…)`);
	return { agent: agent as Agent, baseDir: path.dirname(abs) };
}
