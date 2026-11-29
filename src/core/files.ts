/**
 * Where a build reads files from (file(), Skill.fromDir, customTool(path)): the disk in Node (`nodeFiles`, in the
 * Node entry), or a map held in memory (`memoryFiles`), e.g. in a Cloudflare Worker or from an upload.
 * Paths use "/" and are relative to the source's root.
 */
import { Base64, decodeBase64 } from './content.js';

export interface SourceFiles {
	/** A file's bytes, or undefined if there's no such file. */
	read(path: string): Uint8Array | undefined;
	/** Names directly inside a directory ("" = the root), or undefined if it isn't one. */
	list(dir: string): string[] | undefined;
	/** The absolute disk path of a file, when the files are on disk (Node uses it to run custom tools). */
	diskPath?(path: string): string;
	/** True for a symbolic link (disk sources only). */
	isLink?(path: string): boolean;
}

export type FileBytes = string | Uint8Array | ArrayBuffer | Base64;

/** Normalise a relative POSIX path: drops "./" and "", resolves ".." (never above the root). */
export function normalisePath(p: string) {
	const out: string[] = [];
	for (const seg of p.replace(/\\/g, '/').split('/')) {
		if (seg === '' || seg === '.') continue;
		if (seg === '..') {
			if (!out.length) throw new Error(`path leaves the file source's root: ${p}`);
			out.pop();
		} else out.push(seg);
	}
	return out.join('/');
}

export const joinPath = (...parts: string[]) => normalisePath(parts.filter(Boolean).join('/'));

const toBytes = (v: FileBytes): Uint8Array =>
	typeof v === 'string' ? new TextEncoder().encode(v) : v instanceof Uint8Array ? v : v instanceof Base64 ? decodeBase64(v.value) : new Uint8Array(v);

/**
 * Files held in memory, by path: `memoryFiles({ 'instructions.md': '…', 'skills/triage/SKILL.md': bytes,
 * 'skills/triage/references/rubric.md': base64('…') })`.
 */
export function memoryFiles(files: Record<string, FileBytes>): SourceFiles {
	const map = new Map<string, Uint8Array>();
	for (const [p, v] of Object.entries(files)) map.set(normalisePath(p), toBytes(v));
	return {
		read: (p) => map.get(normalisePath(p)),
		list(dir) {
			const d = normalisePath(dir);
			const prefix = d ? `${d}/` : '';
			const names = new Set<string>();
			for (const key of map.keys()) if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split('/')[0]!);
			return names.size || !d ? [...names].sort() : undefined;
		},
	};
}

/** A view of `files` rooted at `dir`. */
export function subFiles(files: SourceFiles, dir: string): SourceFiles {
	return {
		read: (p) => files.read(joinPath(dir, p)),
		list: (d) => files.list(joinPath(dir, d)),
		...(files.isLink && { isLink: (p: string) => files.isLink!(joinPath(dir, p)) }),
		...(files.diskPath && { diskPath: (p: string) => files.diskPath!(joinPath(dir, p)) }),
	};
}
