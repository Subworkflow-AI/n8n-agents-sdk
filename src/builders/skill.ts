import { memoryFiles, subFiles, type FileBytes, type SourceFiles } from '../core/files.js';
import { Base64, decodeBase64, decodeUtf8 } from '../core/content.js';
import type { SkillBody } from '../schema/package.js';
import { getTarget } from '../targets.js';
import { hex16 } from '../util/ids.js';
import { BuildContext, FileRef, type Content } from './context.js';

/**
 * Reference names as n8n wants them: `references/<name>.md`. A bare name gets ".md"; ".txt" becomes ".md" (plain text
 * is valid markdown). Other extensions are kept, and validation reports them.
 */
export function referencePath(name: string) {
	const base = name.replace(/^references\//, '');
	const md = /\.(md|markdown)$/i.test(base) ? base : /\.txt$/i.test(base) ? base.replace(/\.txt$/i, '.md') : /\.[A-Za-z0-9]{1,8}$/.test(base) ? base : `${base}.md`;
	return `references/${md}`;
}

/** Parse `---\nkey: value\n---\nbody` frontmatter (flat keys only, like SKILL.md). */
export function parseFrontmatter(md: string) {
	const m = md.replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
	if (!m) return undefined;
	const fields: Record<string, string> = {};
	for (const line of m[1]!.split('\n')) {
		const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
		if (!kv) continue;
		const raw = kv[2]!;
		// Double-quoted values are JSON strings (so they can hold quotes, colons and escapes).
		if (/^".*"$/.test(raw))
			try {
				fields[kv[1]!] = JSON.parse(raw) as string;
				continue;
			} catch {
				/* fall through */
			}
		fields[kv[1]!] = raw.replace(/^(['"])(.*)\1$/, '$2');
	}
	return { fields, body: m[2]!.trim() };
}

type SkillFile = NonNullable<SkillBody['references']>[number];

/** Bytes as n8n 3.4.1+ stores them: UTF-8 text as is, anything else as base64 with `isBinary`. */
function asSkillFile(path: string, bytes: Uint8Array): SkillFile {
	try {
		const content = decodeUtf8(bytes);
		if (!content.includes('\0')) return { path, content };
	} catch {
		/* not text */
	}
	let bin = '';
	for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return { path, content: btoa(bin), isBinary: true };
}

/** Names that usually hold keys or passwords. A folder is uploaded whole, so these need an explicit `.file()`. */
const SECRET_FILE = /\.(pem|key|p12|pfx|jks|keystore)$|^id_(rsa|dsa|ecdsa|ed25519)|^(credentials|secrets?|service[-_]?account[\w-]*)\.(json|ya?ml|env|toml|ini)$/i;

/** Every file below `dir`, except SKILL.md, dot files, `node_modules` and Python caches. */
function walk(files: SourceFiles, refuse: (path: string, why: string) => void, dir = ''): string[] {
	return (files.list(dir) ?? []).flatMap((name) => {
		if (name.startsWith('.') || name === '__pycache__' || name === 'node_modules') return [];
		const p = dir ? `${dir}/${name}` : name;
		// A link can point anywhere on the machine, and whatever it points at would be uploaded.
		if (files.isLink?.(p)) return refuse(p, 'is a symbolic link: copy the file into the skill folder'), [];
		if (files.list(p)) return walk(files, refuse, p);
		if (!dir && name.toLowerCase() === 'skill.md') return [];
		if (SECRET_FILE.test(name)) return refuse(p, 'looks like a key or credentials file, so it is not packaged: remove it, or add it on purpose with .file()'), [];
		return [p];
	});
}

export type CompiledSkill = { id: string; body?: SkillBody };

/**
 * An agent-only skill (packaged with the agent), or a reference to an existing project/instance skill.
 *
 *   Skill.fromDir('./skills/triage')         // SKILL.md (name + description frontmatter) + references/*.md
 *   new Skill('triage').description('…').instructions(file('./triage.md')).reference('notes.md', '…')
 *   Skill.existing('skill_abc123')          // already on the target; only the ref is written
 */
export class Skill {
	private desc?: string;
	private body?: Content;
	private refs: { path: string; content: Content }[] = [];
	private extra: { path: string; content: Content }[] = [];
	private fixedId?: string;
	private dir?: string | URL;
	private ownFiles?: SourceFiles;
	private existingId?: string;

	constructor(private skillName?: string) {}

	/** A skill folder in the build's file source: SKILL.md (name + description frontmatter) + references/. */
	static fromDir(dir: string | URL) {
		const s = new Skill();
		s.dir = dir;
		return s;
	}

	/**
	 * A skill folder held in memory, laid out like `fromDir`:
	 * `Skill.fromFiles({ 'SKILL.md': bytes, 'references/rubric.txt': base64('…') })`.
	 */
	static fromFiles(files: Record<string, FileBytes>) {
		const s = new Skill();
		s.ownFiles = memoryFiles(files);
		s.dir = '';
		return s;
	}

	static existing(id: string) {
		const s = new Skill();
		s.existingId = id;
		return s;
	}

	/**
	 * Override the name (e.g. from SKILL.md). From n8n 3.2 skills belong to the project, and names must be
	 * unique within it: the import fails if another agent's skill already has this name.
	 */
	name(name: string) {
		this.skillName = name;
		return this;
	}

	/** Pin the skill ID. Default: derived from the agent ID + skill name, so rebuilds keep it. */
	id(id: string) {
		this.fixedId = id;
		return this;
	}
	description(text: string) {
		this.desc = text;
		return this;
	}
	instructions(text: Content) {
		this.body = text;
		return this;
	}
	/** Add `references/<name>.md`, a file the skill can read on demand ("x" and "x.txt" become "x.md"). */
	reference(name: string, content: Content) {
		this.refs.push({ path: referencePath(name), content });
		return this;
	}

	/**
	 * n8n 3.4.1+: add any file at a path inside the skill (`scripts/run.py`, `assets/logo.png`). Bytes that aren't
	 * UTF-8 text are stored as binary. A `fromDir` file at the same path is replaced.
	 */
	file(path: string, content: Content) {
		this.extra.push({ path: path.replace(/^\.\//, ''), content });
		return this;
	}

	/** @internal */
	compile(ctx: BuildContext): CompiledSkill {
		if (this.existingId) return { id: this.existingId };
		let name = this.skillName;
		let description = this.desc;
		const label = `skills.${name ?? (typeof this.dir === 'string' ? this.dir : 'skill')}`;
		let instructions = this.body !== undefined ? ctx.text(this.body, `${label}.instructions`) : undefined;
		const anyFile = getTarget(ctx.target).features.skillFiles;
		const references: SkillFile[] = this.refs.map((r) => ({ path: r.path, content: ctx.text(r.content, `${label}.${r.path}`) }));
		const added: SkillFile[] = this.extra.map((r) => {
			const where = `${label}.${r.path}`;
			if (!anyFile) ctx.issue('error', `${r.path}: .file() needs n8n 3.4.1 or later (use .reference() for Markdown)`, label);
			const c = r.content;
			if (typeof c === 'string') return { path: r.path, content: c };
			return asSkillFile(r.path, c instanceof FileRef ? ctx.readFile(c.path) : c instanceof Base64 ? decodeBase64(c.value) : new Uint8Array(c));
		});

		if (this.dir !== undefined) {
			const files = this.ownFiles ?? subFiles(ctx.files, String(this.dir));
			const where = this.ownFiles ? 'skill (in memory)' : `skills/${String(this.dir).replace(/\/+$/, '').split('/').pop()}`;
			const skillMd = files.read('SKILL.md');
			if (!skillMd) throw new Error(`${where}: SKILL.md not found`);
			const fm = parseFrontmatter(ctx.text(skillMd, `${where}/SKILL.md`));
			if (!fm) throw new Error(`${where}/SKILL.md: needs frontmatter with name and description`);
			name ??= fm.fields.name;
			description ??= fm.fields.description;
			instructions ??= fm.body;
			if (anyFile) {
				const refuse = (p: string, why: string) => {
					// A file given with .file() at the same path replaces the folder's one.
					if (!added.some((a) => a.path === p)) ctx.issue('error', `${p} ${why}`, where);
				};
				const found = walk(files, refuse);
				for (const p of found) {
					const bytes = files.read(p);
					if (bytes) references.push(asSkillFile(p, bytes));
				}
				const other = found.filter((p) => !p.startsWith('references/'));
				if (other.length) ctx.issue('info', `uploads ${other.length} file(s) besides references/: ${other.slice(0, 20).join(', ')}${other.length > 20 ? ', …' : ''}`, where);
			} else {
				for (const f of files.isLink?.('references') ? [] : (files.list('references') ?? [])) {
					if (files.isLink?.(`references/${f}`)) {
						ctx.issue('error', `references/${f} is a symbolic link: copy the file into the skill folder`, where);
						continue;
					}
					const bytes = files.read(`references/${f}`);
					if (!bytes) continue; // a sub-folder
					if (/\.(md|markdown|txt)$/i.test(f)) references.push({ path: referencePath(f), content: ctx.text(bytes, `${where}/references/${f}`) });
					else ctx.issue('error', `references/${f}: before n8n 3.4.1, skill references must be text (.md, .markdown or .txt)`, where);
				}
				if (files.isLink?.('references')) ctx.issue('error', 'references is a symbolic link: copy the folder into the skill', where);
				for (const reserved of ['scripts', 'templates', 'assets', 'examples'])
					if (files.list(reserved)) ctx.issue('error', `${reserved}/ needs n8n 3.4.1 or later`, where);
			}
		}
		for (const a of added) {
			const at = references.findIndex((r) => r.path === a.path);
			if (at < 0) references.push(a);
			else references[at] = a;
		}
		// n8n 3.4.1 exports skill files sorted by path.
		if (anyFile) references.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

		if (!name) throw new Error('A skill needs a name');
		if (!description) ctx.issue('error', 'needs a description', `skills.${name}`);
		if (!instructions?.trim()) ctx.issue('error', 'needs instructions', `skills.${name}`);
		const id = this.fixedId ?? `skill_${hex16(ctx.agentId, 'skill', name)}`;
		return {
			id,
			body: { name, description: description ?? '', instructions: instructions ?? '', ...(references.length && { references }) },
		};
	}
}

export const skill = (dir: string | URL) => Skill.fromDir(dir);
