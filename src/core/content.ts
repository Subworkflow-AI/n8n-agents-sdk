/**
 * Text inputs (instructions, skill instructions and references, schedule objectives, tool code) can be given as a
 * string, bytes (Uint8Array / ArrayBuffer, e.g. a Buffer or an upload), a file in the build's file source
 * (`file(path)`), or explicit base64 (`base64('…')`). Bytes are decoded as strict UTF-8.
 * Base64 is never guessed: a short plain string can also be valid base64.
 */

/** A path in the build's file source (disk in Node, or `memoryFiles`), read when the agent is built. */
export class FileRef {
	constructor(readonly path: string | URL) {}
}

/** `file('./instructions.md')`: read a text file when the agent is built. */
export const file = (p: string | URL) => new FileRef(p);

/** Base64-encoded text, decoded when the agent is built. */
export class Base64 {
	constructor(readonly value: string) {}
}

/** `base64('SGVsbG8…')`: text that arrives base64-encoded (JSON APIs, database blobs). */
export const base64 = (value: string) => new Base64(value);

export type Content = string | Uint8Array | ArrayBuffer | FileRef | Base64;

/** Decode base64 (standard or URL-safe, whitespace ignored) to bytes. Works in Node, Workers and browsers. */
export function decodeBase64(value: string): Uint8Array {
	const clean = value.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 === 1) throw new Error('not valid base64');
	const bin = atob(clean.padEnd(Math.ceil(clean.length / 4) * 4, '='));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/** Strict UTF-8 (a BOM is dropped); throws on invalid bytes. */
export function decodeUtf8(bytes: Uint8Array): string {
	return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/** Read content as text. `read` resolves a FileRef; `where` names the input in errors. */
export function contentToText(c: Content, read: (ref: FileRef) => Uint8Array, where: string): string {
	if (typeof c === 'string') return c;
	let bytes: Uint8Array;
	try {
		bytes = c instanceof FileRef ? read(c) : c instanceof Base64 ? decodeBase64(c.value) : c instanceof Uint8Array ? c : new Uint8Array(c);
	} catch (err) {
		throw new Error(`${where}: ${err instanceof Error ? err.message : String(err)}`);
	}
	try {
		return decodeUtf8(bytes);
	} catch {
		throw new Error(`${where}: not valid UTF-8 text`);
	}
}
