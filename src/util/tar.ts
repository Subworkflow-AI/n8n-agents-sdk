/**
 * Minimal deterministic ustar writer/reader for .n8np packages (gzipped tar), on Uint8Array + fflate so it runs in
 * Node, Workers and browsers. n8n requires manifest.json to be the first entry; entries are written in the order
 * given, with mtime 0 and uid/gid 0 like n8n's own exports.
 */
import { gunzipSync, gzipSync } from 'fflate';

export type TarEntry = { path: string; content: Uint8Array | string };

const BLOCK = 512;
const enc = new TextEncoder();
const dec = new TextDecoder();
const byteLength = (s: string) => enc.encode(s).length;

function writeString(h: Uint8Array, s: string, offset: number, length: number) {
	h.set(enc.encode(s).subarray(0, length), offset);
}

function header(path: string, size: number, type: '0' | '5'): Uint8Array {
	const h = new Uint8Array(BLOCK);
	let name = path;
	let prefix = '';
	if (byteLength(name) > 100) {
		// Split into prefix (≤155) and name (≤100) at a slash.
		let i = path.length;
		while (i > 0) {
			i = path.lastIndexOf('/', i - 1);
			if (i <= 0) break;
			if (byteLength(path.slice(i + 1)) <= 100 && byteLength(path.slice(0, i)) <= 155) {
				prefix = path.slice(0, i);
				name = path.slice(i + 1);
				break;
			}
		}
		if (!prefix) throw new Error(`tar: path too long: ${path}`);
	}
	writeString(h, name, 0, 100);
	writeString(h, type === '5' ? '0000755\0' : '0000644\0', 100, 8);
	writeString(h, '0000000\0', 108, 8); // uid
	writeString(h, '0000000\0', 116, 8); // gid
	writeString(h, `${size.toString(8).padStart(11, '0')}\0`, 124, 12);
	writeString(h, '00000000000\0', 136, 12); // mtime 0
	writeString(h, '        ', 148, 8); // checksum placeholder
	writeString(h, type, 156, 1);
	writeString(h, 'ustar\0', 257, 6);
	writeString(h, '00', 263, 2);
	writeString(h, prefix, 345, 155);
	let sum = 0;
	for (const b of h) sum += b;
	writeString(h, `${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
	return h;
}

function concat(parts: Uint8Array[]) {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

/** The gzipped tar. Typed as backed by an `ArrayBuffer` (fflate allocates a fresh one), so it can be a `Response` body. */
export function createTarGz(entries: TarEntry[]): Uint8Array<ArrayBuffer> {
	const parts: Uint8Array[] = [];
	const dirs = new Set<string>();
	for (const e of entries) {
		const segs = e.path.split('/');
		for (let i = 1; i < segs.length; i++) {
			const dir = `${segs.slice(0, i).join('/')}/`;
			if (!dirs.has(dir)) {
				dirs.add(dir);
				parts.push(header(dir, 0, '5'));
			}
		}
		const data = typeof e.content === 'string' ? enc.encode(e.content) : e.content;
		parts.push(header(e.path, data.length, '0'), data);
		const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
		if (pad) parts.push(new Uint8Array(pad));
	}
	parts.push(new Uint8Array(BLOCK * 2));
	// mtime 0 in the gzip header too, so packages are byte-for-byte repeatable.
	return gzipSync(concat(parts), { mtime: 0 }) as Uint8Array<ArrayBuffer>;
}

export function readTarGz(buf: Uint8Array | ArrayBuffer): TarEntry[] {
	const tar = gunzipSync(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
	const out: TarEntry[] = [];
	let off = 0;
	let longName: string | undefined;
	while (off + BLOCK <= tar.length) {
		const h = tar.subarray(off, off + BLOCK);
		if (h.every((b) => b === 0)) break;
		const str = (s: number, l: number) => dec.decode(h.subarray(s, s + l)).replace(/\0.*$/s, '');
		const size = parseInt(str(124, 12).trim() || '0', 8);
		const type = str(156, 1) || '0';
		const prefix = str(345, 155);
		let path = longName ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100));
		longName = undefined;
		const data = tar.subarray(off + BLOCK, off + BLOCK + size);
		off += BLOCK + Math.ceil(size / BLOCK) * BLOCK;
		if (type === 'L') {
			longName = dec.decode(data).replace(/\0.*$/s, '');
			continue;
		}
		if (type === '0' || type === '') {
			path = path.replace(/^\.\//, '');
			out.push({ path, content: data.slice() });
		}
	}
	return out;
}
