import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** SHA-256 of UTF-8 text: synchronous and identical everywhere (Node, Workers, browsers). */
export const sha256Hex = (text: string) => bytesToHex(sha256(new TextEncoder().encode(text)));

const ALPHANUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Deterministic 16-char hex ID from the given parts (keep stable: existing packages depend on it). */
export const hex16 = (...parts: string[]) => sha256Hex(parts.join('\0')).slice(0, 16);

/** Deterministic 16-char alphanumeric ID: the shape n8n uses for agent and credential IDs. */
export function alnum16(...parts: string[]): string {
	const bytes = sha256(new TextEncoder().encode(parts.join('\0')));
	let out = '';
	for (let i = 0; i < 16; i++) out += ALPHANUM[bytes[i]! % ALPHANUM.length];
	return out;
}

/** n8n's slug for agent package folders: lowercase name with non-alphanumerics removed. */
export const agentSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '') || 'agent';

/** Credential folder slugs keep hyphens. */
export const credentialSlug = (name: string) =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '') || 'credential';

/** Skill folder slugs (3.2+ exports): spaces become hyphens, other non-alphanumerics are dropped. */
export const skillSlug = (name: string) =>
	name
		.toLowerCase()
		.trim()
		.replace(/\s+/g, '-')
		.replace(/[^a-z0-9-]/g, '')
		.replace(/-+/g, '-') || 'skill';
