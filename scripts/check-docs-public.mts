// Fail if anything we publish (docs/, the generated API pages, the skill) contains secrets or private addresses.
// `npm run docs:check`. Extra patterns, such as IDs from your own n8n instances, can go in
// scripts/private-patterns.local.txt (gitignored; one regular expression per line, # for comments) or in
// DOCS_CHECK_PATTERNS (patterns separated by newlines).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const scan = ['docs', 'skills'];
const skipDirs = new Set(['node_modules', 'cache', 'dist', '.vitepress/cache', '.vitepress/dist']);
const textExt = /\.(md|ts|mts|json|txt|yml|yaml|svg|html)$/;

const localPatterns = [
	...(existsSync(path.join(import.meta.dirname, 'private-patterns.local.txt')) ? readFileSync(path.join(import.meta.dirname, 'private-patterns.local.txt'), 'utf8').split('\n') : []),
	...(process.env.DOCS_CHECK_PATTERNS ?? '').split('\n'),
]
	.map((l) => l.trim())
	.filter((l) => l && !l.startsWith('#'));

const rules: { name: string; re: RegExp; allow?: RegExp }[] = [
	{ name: 'n8n API key', re: /\bn8n_api_[A-Za-z0-9]{10,}/ },
	{ name: 'JWT', re: /\beyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/ },
	{ name: 'API key (sk-)', re: /\bsk-(?:or-|ant-|proj-)?[A-Za-z0-9_-]{20,}/ },
	{ name: 'GitHub token', re: /\b(?:ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/ },
	{ name: 'Slack token', re: /\bxox[abpr]-[A-Za-z0-9-]{10,}/ },
	{ name: 'Telegram bot token', re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
	{ name: 'email address', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/, allow: /@(?:example\.(?:com|org)|users\.noreply\.github\.com)\b/ },
	{ name: 'n8n Cloud instance', re: /\b[a-z0-9-]+\.app\.n8n\.cloud\b/, allow: /\byour-instance\.app\.n8n\.cloud\b/ },
	...localPatterns.map((p) => ({ name: 'private pattern', re: new RegExp(p, 'i') })),
];

function* files(dir: string): Generator<string> {
	for (const name of readdirSync(dir)) {
		const p = path.join(dir, name);
		const rel = path.relative(path.join(root, 'docs'), p);
		if (statSync(p).isDirectory()) {
			if (!skipDirs.has(name) && !skipDirs.has(rel)) yield* files(p);
		} else if (textExt.test(name)) yield p;
	}
}

const problems: string[] = [];
for (const top of scan)
	for (const file of files(path.join(root, top))) {
		readFileSync(file, 'utf8')
			.split('\n')
			.forEach((line, i) => {
				for (const rule of rules) {
					const m = line.match(rule.re);
					if (m && !(rule.allow && rule.allow.test(m[0]))) problems.push(`${path.relative(root, file)}:${i + 1}: ${rule.name}: ${m[0]}`);
				}
			});
	}

if (problems.length) {
	console.error(`Not safe to publish:\n${problems.map((p) => `  ${p}`).join('\n')}`);
	process.exit(1);
}
console.log('docs:check: nothing private found in docs/ or skills/.');
