// Publishes the current build to GitHub Packages as @subworkflow-ai/n8n-agents-sdk, alongside the npm release
// (@subworkflow/n8n-agents-sdk). GitHub Packages only accepts the owner's scope, so the package is repacked under that
// name, including the import path that `pull` writes into generated source.
//
//   GITHUB_TOKEN=… npm run publish:github [-- --dry-run]
//
// GITHUB_TOKEN needs write:packages. Run `npm run build` first (npm publish runs it for the npm release).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const NPM_NAME = '@subworkflow/n8n-agents-sdk';
const GITHUB_NAME = '@subworkflow-ai/n8n-agents-sdk';
const GITHUB_REGISTRY = 'https://npm.pkg.github.com';

const root = path.resolve(import.meta.dirname, '..');
const dryRun = process.argv.includes('--dry-run');
if (!dryRun && !process.env.GITHUB_TOKEN) {
	console.error('GITHUB_TOKEN (with write:packages) is not set.');
	process.exit(1);
}

const work = mkdtempSync(path.join(tmpdir(), 'n8n-agents-sdk-gh-'));
try {
	const [packed] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', work], { cwd: root, encoding: 'utf8' })) as { filename: string }[];
	execFileSync('tar', ['-xzf', path.join(work, packed.filename), '-C', work]);
	const dir = path.join(work, 'package');

	const pkgFile = path.join(dir, 'package.json');
	const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
	if (pkg.name !== NPM_NAME) throw new Error(`Expected package name ${NPM_NAME}, got ${pkg.name}`);
	pkg.name = GITHUB_NAME;
	pkg.publishConfig = { registry: GITHUB_REGISTRY };
	delete pkg.scripts; // the build is already done; don't run prepublishOnly in the extracted copy
	writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');

	let rewritten = 0;
	const walk = (d: string) => {
		for (const name of readdirSync(d)) {
			const p = path.join(d, name);
			if (statSync(p).isDirectory()) walk(p);
			else if (/\.(js|d\.ts|map|md)$/.test(name)) {
				const text = readFileSync(p, 'utf8');
				if (text.includes(NPM_NAME)) {
					writeFileSync(p, text.split(NPM_NAME).join(GITHUB_NAME));
					rewritten++;
				}
			}
		}
	};
	walk(dir);

	// npm expands ${GITHUB_TOKEN} itself, so the token is never written to disk.
	writeFileSync(path.join(dir, '.npmrc'), `@subworkflow-ai:registry=${GITHUB_REGISTRY}\n//npm.pkg.github.com/:_authToken=\${GITHUB_TOKEN}\n`);
	console.log(`Publishing ${GITHUB_NAME}@${pkg.version} to GitHub Packages (${rewritten} file(s) renamed)${dryRun ? ', dry run' : ''}…`);
	execFileSync('npm', ['publish', ...(dryRun ? ['--dry-run'] : [])], { cwd: dir, stdio: 'inherit', env: { ...process.env, GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '' } });
} finally {
	rmSync(work, { recursive: true, force: true });
}
