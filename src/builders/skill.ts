import { memoryFiles, subFiles, type FileBytes, type SourceFiles } from '../core/files.js';
import type { SkillBody } from '../schema/package.js';
import { hex16 } from '../util/ids.js';
import { BuildContext, type Content } from './context.js';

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

	/** @internal */
	compile(ctx: BuildContext): CompiledSkill {
		if (this.existingId) return { id: this.existingId };
		let name = this.skillName;
		let description = this.desc;
		const label = `skills.${name ?? (typeof this.dir === 'string' ? this.dir : 'skill')}`;
		let instructions = this.body !== undefined ? ctx.text(this.body, `${label}.instructions`) : undefined;
		const references = this.refs.map((r) => ({ path: r.path, content: ctx.text(r.content, `${label}.${r.path}`) }));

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
			for (const f of files.list('references') ?? []) {
				const bytes = files.read(`references/${f}`);
				if (!bytes) continue; // a sub-folder
				if (/\.(md|markdown|txt)$/i.test(f)) references.push({ path: referencePath(f), content: ctx.text(bytes, `${where}/references/${f}`) });
				else ctx.issue('error', `references/${f}: n8n skill references must be text (.md, .markdown or .txt)`, where);
			}
			for (const reserved of ['scripts', 'templates', 'assets', 'examples'])
				if (files.list(reserved)) ctx.issue('error', `${reserved}/ is not supported in n8n skills`, where);
		}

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
