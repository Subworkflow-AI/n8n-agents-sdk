import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { loadAgent, pullPackage, readPackage, validatePackage, writePulled } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
/** Real n8n package exports (not in the repo): N8N_EXPORTS_DIR, or a test/real-exports folder or symlink. */
const realPackages = path.join(process.env.N8N_EXPORTS_DIR ?? path.join(root, 'test/real-exports'), 'package');
const hasRealExports = existsSync(realPackages);
const work = path.join(root, 'test/.tmp-pull');

type Json = Record<string, unknown>;

/** Replace credential IDs with "type:name" so configs compare across pull (IDs are re-derived on purpose). */
function normalise(v: unknown, credName: (id: string, type?: string, name?: string) => string, parentKey = ''): unknown {
	if (Array.isArray(v)) return v.map((x) => normalise(x, credName));
	if (!v || typeof v !== 'object') return v;
	const out: Json = {};
	for (const [k, x] of Object.entries(v as Json)) {
		if ((k === 'credential' || k === 'credentialId') && typeof x === 'string' && x !== '' && x !== 'managed' && x !== '__AI_GATEWAY_MANAGED__') out[k] = credName(x);
		else if (parentKey === 'credentials' && x && typeof x === 'object' && typeof (x as Json).id === 'string' && (x as Json).id !== '')
			// The manifest's name wins on pull; n8n can leave a stale name inside the node tool after a rename.
			out[k] = { id: credName((x as Json).id as string, k, (x as Json).name as string) };
		else if (k === 'versionId' && parentKey === 'skills') continue;
		else out[k] = normalise(x, credName, k);
	}
	// n8n fills these in; the builder writes them explicitly or not at all.
	if (out.providerTools && !Object.keys(out.providerTools as Json).length) delete out.providerTools;
	// Empty top-level lists mean the same as missing ones to n8n; pull leaves them out.
	if (parentKey === '') for (const [k, x] of Object.entries(out)) if (Array.isArray(x) && !x.length) delete out[k];
	if ('url' in out && 'name' in out && !('transport' in out) && 'toolPermissions' in out === false && parentKey === '') out.transport = 'streamableHttp';
	return out;
}

const withTransport = (config: Json) => ({
	...config,
	...(Array.isArray(config.mcpServers) && { mcpServers: (config.mcpServers as Json[]).map((m) => ({ transport: 'streamableHttp', ...m })) }),
	...(Array.isArray(config.skills) && { skills: (config.skills as Json[]).map(({ versionId: _, ...s }) => s) }),
});

describe('pull round-trips every real package export', { skip: !hasRealExports }, () => {
	rmSync(work, { recursive: true, force: true });
	for (const f of hasRealExports ? readdirSync(realPackages).filter((f) => f.endsWith('.n8np')) : [])
		it(f, async () => {
			const files = readPackage(readFileSync(path.join(realPackages, f)));
			const manifest = files['manifest.json'] as { agents?: { id: string; target: string }[]; requirements?: { credentials?: { id: string; name: string; type: string }[] } };
			if (!manifest.agents?.length) return; // e.g. an empty "ignore-unpublished" export
			const result = pullPackage(files);
			const dir = path.join(work, f.replace(/\.n8np$/, ''));
			writePulled(dir, result, { force: true });

			const { agent, baseDir } = await loadAgent(path.join(dir, 'agent.ts'));
			const pkg = await agent.build({ baseDir });
			const errors = validatePackage(pkg).filter((i) => i.level === 'error' && !/raw ID/.test(i.message));
			assert.deepEqual(errors, [], 'rebuilt source validates');

			const origCreds = new Map((manifest.requirements?.credentials ?? []).map((c) => [c.id, `${c.type}:${c.name}`]));
			for (const entry of manifest.agents) {
				const orig = files[`${entry.target}/agent.json`] as { id: string; config: Json; tools: Json; tasks: Json; skills?: Json; availableInMCP: boolean };
				const built = pkg.agents.find((a) => a.id === orig.id);
				assert.ok(built, `agent ${orig.id} rebuilt`);
				const builtCreds = new Map([...built.credentials.values()].map((c) => [c.id, `${c.type}:${c.name}`]));
				const a = normalise(withTransport(orig.config), (id, type, name) => origCreds.get(id) ?? (type && name ? `${type}:${name}` : `?${id}`));
				const b = normalise(withTransport(built.config as Json), (id, type, name) => builtCreds.get(id) ?? (type && name ? `${type}:${name}` : `?${id}`));
				assert.deepEqual(b, a, `config of ${orig.id}`);
				assert.deepEqual(built.tools, orig.tools, 'custom tools');
				assert.deepEqual(built.tasks, orig.tasks, 'schedules');
				assert.equal(built.availableInMCP, orig.availableInMCP);
				// Skill bodies: from agent.json (3.0.1) or skills/<dir>/skill.json (3.2+); instructions are trimmed by SKILL.md.
				const origSkills: Json = { ...(orig.skills ?? {}) };
				for (const [p, body] of Object.entries(files)) if (p.endsWith('/skill.json')) origSkills[(body as { id: string }).id] = (body as { skill: Json }).skill;
				for (const [id, body] of Object.entries(built.skills)) {
					const o = origSkills[id] as { instructions: string } | undefined;
					assert.ok(o, `skill ${id} came from the package`);
					assert.deepEqual({ ...body, instructions: body.instructions.trim() }, { ...o, instructions: o.instructions.trim() }, `skill ${id}`);
				}
			}
		});
});

describe('pull refuses hostile packages', () => {
	const base = (over: Record<string, unknown> = {}) => ({
		'manifest.json': { packageFormatVersion: '1', sourceN8nVersion: '3.2.2', agents: [{ id: 'HostileAgent0001', name: 'H', target: 'agents/h-HostileAgent0001' }] },
		'agents/h-HostileAgent0001/agent.json': {
			id: 'HostileAgent0001',
			name: 'H',
			config: { name: 'H', model: '', instructions: '' },
			availableInMCP: false,
			tools: {},
			tasks: {},
			...over,
		},
	});

	it('rejects a tool ID that would break out of the generated code', () => {
		const files = base({ tools: { "x');process.exit(1);('": { code: 'x', descriptor: {} } }, config: { name: 'H', model: '', instructions: '', tools: [{ type: 'custom', id: "x');process.exit(1);('" }] } });
		assert.throws(() => pullPackage(files), /doesn't validate/);
	});

	it('rejects skill reference paths that leave the skill folder', () => {
		const files = {
			...base({ config: { name: 'H', model: '', instructions: '', skills: [{ type: 'skill', id: 'skill_x' }] } }),
			'skills/s-skill_x/skill.json': { id: 'skill_x', scope: 'project', frontmatter: null, skill: { name: 's', description: 'd', instructions: 'i', references: [{ path: 'references/../../../evil.md', content: 'x' }] } },
		};
		assert.throws(() => pullPackage(files), /doesn't validate/);
	});

	it('keeps hostile names out of code and file paths', () => {
		const evil = "../../a'); require('child_process') //";
		const files = base({ name: evil, config: { name: evil, model: '', instructions: 'ok' } });
		const r = pullPackage(files);
		const src = r.files.find((f) => f.path === 'agent.ts')!.content;
		assert.ok(src.includes(`new Agent(${JSON.stringify(evil)})`), 'the name only appears as a JSON string');
		for (const f of r.files) assert.ok(!f.path.includes('..'), f.path);
	});

	it('rejects __proto__ IDs instead of skipping their validation', () => {
		const files = {
			...base({ config: { name: 'H', model: '', instructions: '', skills: [{ type: 'skill', id: '__proto__' }] } }),
			'skills/s/skill.json': { id: '__proto__', scope: 'project', frontmatter: null, skill: { name: 's', description: 'd', instructions: 'i', references: [{ path: 'references/../../evil.md', content: 'x' }] } },
		};
		assert.throws(() => pullPackage(files), /doesn't validate[\s\S]*__proto__/);
	});

	it('never writes outside the output directory', () => {
		assert.throws(() => writePulled(path.join(work, 'safe'), { files: [{ path: '../escaped.txt', content: 'x' }], rootAgentId: 'x', notes: [] }, { force: true }), /refusing to write outside/);
		assert.equal(existsSync(path.join(work, 'escaped.txt')), false);
	});
});
