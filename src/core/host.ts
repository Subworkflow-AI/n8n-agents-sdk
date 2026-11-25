/**
 * What the host environment adds to a build. The core works anywhere; the Node entry registers a disk file source
 * (the default for `build()`) and a way to describe custom tools by running their files (tsx + @n8n/agents).
 */
import type { ToolDescriptor } from '../schema/package.js';
import type { SourceFiles } from './files.js';

type Host = {
	/** The default file source when `build()` gets none. */
	defaultFiles?: (baseDir?: string) => SourceFiles;
	/** Run a custom tool file and return its descriptor (and its disk path, for local runs). */
	describeTool?: (files: SourceFiles, path: string) => Promise<{ descriptor: ToolDescriptor; diskPath?: string }>;
};

const host: Host = {};

export function registerHost(h: Host) {
	Object.assign(host, h);
}

export const getHost = (): Readonly<Host> => host;
