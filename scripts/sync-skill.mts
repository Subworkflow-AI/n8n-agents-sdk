// Keeps skills/n8n-agents-sdk in step with the docs: refreshes `<!-- include: path -->` code blocks in SKILL.md and
// regenerates references/ from docs pages. `--check` changes nothing and exits 1 if anything is out of date.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const skill = path.join(root, 'skills/n8n-agents-sdk');
const site = 'https://subworkflow-ai.github.io/n8n-agents-sdk';
const check = process.argv.includes('--check');
const read = (p: string) => readFileSync(path.join(root, p), 'utf8');

const outputs = new Map<string, string>();

const skillMd = read('skills/n8n-agents-sdk/SKILL.md').replace(
	/<!-- include: (\S+) -->\n```(\w+)\n[\s\S]*?\n```/g,
	(_, file: string, lang: string) => `<!-- include: ${file} -->\n\`\`\`${lang}\n${read(file).trimEnd()}\n\`\`\``,
);
outputs.set(path.join(skill, 'SKILL.md'), skillMd);

for (const [page, name] of [
	['docs/17-cheatsheet.md', 'cheatsheet.md'],
	['docs/18-troubleshooting.md', 'troubleshooting.md'],
] as const) {
	// Links between chapters point at the hosted site, since the skill is installed on its own.
	const body = read(page).replace(/\]\(\.\/(\d\d-[a-z-]+)(#[a-z0-9-]+)?\)/g, (_, slug: string, hash = '') => `](${site}/${slug}${hash})`);
	outputs.set(path.join(skill, 'references', name), `<!-- Generated from ${page} by \`npm run skill:sync\`. Edit the docs page, not this file. -->\n\n${body}`);
}

let stale = 0;
for (const [file, content] of outputs) {
	let current = '';
	try {
		current = readFileSync(file, 'utf8');
	} catch {}
	if (current === content) continue;
	stale++;
	if (check) console.error(`out of date: ${path.relative(root, file)}`);
	else writeFileSync(file, content);
}
if (check && stale) {
	console.error('Run `npm run skill:sync`.');
	process.exit(1);
}
if (!check) console.log(stale ? `Updated ${stale} file(s).` : 'Skill is up to date.');
