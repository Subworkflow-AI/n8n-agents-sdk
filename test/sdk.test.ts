import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Agent, AI_GATEWAY, Channel, createPackage, credential, customTool, file, nodeTool, readPackage, skill, Task, validatePackage, workflowTool } from '../src/index.js';
import { TARGETS } from '../src/targets.js';
import { createTarGz, readTarGz } from '../src/util/tar.js';

const root = path.resolve(import.meta.dirname, '..');
const example = path.join(root, 'examples/lead-qualifier');
/** Real n8n exports (not in the repo): N8N_EXPORTS_DIR, or a test/real-exports folder or symlink. Tests that need them skip without. */
const realExports = process.env.N8N_EXPORTS_DIR ?? path.join(root, 'test/real-exports');
const hasRealExports = existsSync(path.join(realExports, 'package'));
const schemaFor = (file: string) => {
	const v = file.match(/__n8n-(\d+\.\d+\.\d+)/)?.[1];
	const t = TARGETS[`n8n@${v}` as keyof typeof TARGETS];
	return t?.schema;
};
const schema = TARGETS['n8n@3.0.1'].schema;

const errors = (issues: ReturnType<typeof validatePackage>) => issues.filter((i) => i.level === 'error');

describe('tar', () => {
	it('round-trips entries in order, manifest first', () => {
		const long = `agents/${'x'.repeat(90)}/${'y'.repeat(40)}/agent.json`;
		const entries = [
			{ path: 'manifest.json', content: '{}' },
			{ path: long, content: 'é'.repeat(700) },
		];
		const back = readTarGz(createTarGz(entries));
		assert.deepEqual(
			back.map((e) => [e.path, typeof e.content === "string" ? e.content : new TextDecoder().decode(e.content)]),
			entries.map((e) => [e.path, e.content]),
		);
	});

	it('reads real n8n exports', { skip: !hasRealExports }, () => {
		const files = readPackage(readFileSync(path.join(realExports, 'package/built-by-skill-roundtrip__n8n-3.0.1.n8np')));
		assert.equal(Object.keys(files)[0], 'manifest.json');
	});
});

describe('each target schema accepts every real package export from that version', { skip: !hasRealExports }, () => {
	const dir = path.join(realExports, 'package');
	for (const f of readdirSync(dir).filter((f) => f.endsWith('.n8np') && schemaFor(f)))
		it(f, () => {
			const schema = schemaFor(f)!;
			const files = readPackage(readFileSync(path.join(dir, f)));
			assert.ok(schema.manifest.safeParse(files['manifest.json']).success, 'manifest');
			for (const [p, body] of Object.entries(files)) {
				if (p.endsWith('/agent.json')) {
					const r = schema.packageAgent.safeParse(body);
					assert.ok(r.success, `${p}: ${r.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
				}
				if (p.endsWith('/credential.json')) assert.ok(schema.credentialFile.safeParse(body).success, p);
				if (p.endsWith('/skill.json')) {
					const r = schema.skillEntry.safeParse(body);
					assert.ok(r.success, `${p}: ${r.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
				}
				if (p.endsWith('/agent-metadata.json')) assert.ok(schema.agentMetadata.safeParse(body).success, p);
				if (p.endsWith('/workflow.json')) {
					const r = schema.workflowFile.safeParse(body);
					assert.ok(r.success, `${p}: ${r.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
				}
				if (p.endsWith('/workflow-metadata.json')) assert.ok(schema.workflowMetadata.safeParse(body).success, p);
			}
		});
});

describe('3.0.1 schema accepts every builder export', { skip: !hasRealExports }, () => {
	for (const sub of ['maximal', 'minimal']) {
		const dir = path.join(realExports, sub);
		for (const f of existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [])
			it(`${sub}/${f}`, () => {
				const r = schema.agentConfig.safeParse(JSON.parse(readFileSync(path.join(dir, f), 'utf8')));
				assert.ok(r.success, r.error?.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
			});
	}
});

describe('build', () => {
	it('rebuilds the built-by-skill fixture identically to n8n’s re-export', { skip: !hasRealExports }, async () => {
		const exported = readPackage(readFileSync(path.join(realExports, 'package/built-by-skill-roundtrip__n8n-3.0.1.n8np')));
		const [agentPath] = Object.keys(exported).filter((p) => p.endsWith('/agent.json'));
		const want = exported[agentPath!] as { id: string; name: string; config: { instructions: string; integrations: { credentialId: string }[] } };
		const manifest = exported['manifest.json'] as { requirements: { credentials: { id: string; name: string }[] } };
		const cred = manifest.requirements.credentials[0]!;

		const agent = new Agent(want.name)
			.target('n8n@3.0.1')
			.id(want.id)
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions(want.config.instructions)
			.tool(customTool('./tools/working-days-between.ts'))
			.skill(skill('./skills/lead-qualification'))
			.task(new Task('Weekly pipeline summary').weekly('mon', '08:00', 'Europe/London').objective("Summarise this week's qualified leads by route.").enabled(false))
			.channel(Channel.telegram({ accessMode: 'private', allowedUsers: ['@placeholder_no_such_user'] }).credential(credential(cred.name, 'telegramApi', { id: cred.id })));
		const pkg = await agent.build({ baseDir: example });
		assert.deepEqual(errors(validatePackage(pkg)), []);

		const built = readPackage(createPackage(pkg));
		assert.deepEqual(built[agentPath!], want);
		assert.deepEqual(
			(built['manifest.json'] as typeof manifest).requirements,
			manifest.requirements,
		);
	});

	it('builds the example from its source file', async () => {
		const { loadAgent } = await import('../src/load.js');
		const { agent, baseDir } = await loadAgent(path.join(example, 'agent.ts'));
		const pkg = await agent.build({ baseDir });
		assert.deepEqual(errors(validatePackage(pkg)), []);
		const a = pkg.agents[0]!;
		assert.deepEqual(a.config.tools, [{ type: 'custom', id: 'working_days_between' }]);
		assert.match(a.config.skills![0]!.id, /^skill_[0-9a-f]{16}$/);
		assert.equal(Object.values(a.tasks)[0]!.cronExpression, '0 8 * * 1');
		assert.equal(a.config.instructions.trim().startsWith('You qualify'), true);
	});

	it('is deterministic', async () => {
		const make = () => new Agent('Det').model('anthropic/claude-sonnet-4-5', credential('Anthropic', 'anthropicApi')).task(new Task('t').daily('09:30').objective('x'));
		const a = createPackage(await make().build());
		const b = createPackage(await make().build());
		assert.ok(Buffer.from(a).equals(Buffer.from(b)), "same bytes");
	});

	it('packages sub-agents and wires their IDs', async () => {
		const researcher = new Agent('Researcher').model('anthropic/claude-sonnet-4-5', AI_GATEWAY);
		const pkg = await new Agent('Lead').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).subAgent(researcher, { useWhen: 'research' }).build();
		assert.equal(pkg.agents.length, 2);
		assert.deepEqual(pkg.agents[0]!.config.subAgents, { agents: [{ agentId: pkg.agents[1]!.id, useWhen: 'research' }] });
		assert.deepEqual(errors(validatePackage(pkg)), []);
	});

	it('rebuilds the workflow-tool export (include-in-package) from workflow-sdk source', { skip: !hasRealExports }, async () => {
		const exported = readPackage(readFileSync(path.join(realExports, 'package/wf-tool-include-in-package__n8n-3.2.2.n8np')));
		const wfPath = Object.keys(exported).find((p) => p.endsWith('/workflow.json'))!;
		const want = exported[wfPath] as { id: string; name: string; nodes: { id: string }[] };
		const { default: shout } = await import('../examples/shouter/shout-workflow.ts');
		const { workflow } = await import('@n8n/workflow-sdk');
		// Same nodes and connections as the example, under the instance's workflow ID and name.
		const json = shout.toJSON() as { nodes: unknown[]; connections: unknown };
		const wf = workflow.fromJSON({ ...json, id: want.id, name: want.name } as never);
		const exportedAgent = Object.entries(exported).find(([p]) => p.endsWith('/agent.json'))![1] as { id: string; name: string; config: { instructions: string; tools: unknown[] } };
		const pkg = await new Agent(exportedAgent.name)
			.id(exportedAgent.id)
			.target('n8n@3.2.2')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions(exportedAgent.config.instructions)
			.tool(workflowTool({ workflow: wf, name: 'shout', description: 'Uppercase some text', inputs: { text: { mode: 'ai', description: 'The text to shout' } } }))
			.build();
		assert.deepEqual(errors(validatePackage(pkg)), []);
		const built = readPackage(createPackage(pkg));
		const stripIds = (w: { nodes: { id: string }[] }) => ({ ...w, nodes: w.nodes.map(({ id: _, ...n }) => n) });
		assert.deepEqual(stripIds(built[wfPath] as typeof want), stripIds(want));
		const builtAgent = Object.entries(built).find(([p]) => p.endsWith('/agent.json'))![1] as typeof exportedAgent;
		assert.deepEqual(builtAgent.config.tools, exportedAgent.config.tools);
		const m = (x: Record<string, unknown>) => {
			const { sourceId: _, ...rest } = x['manifest.json'] as Record<string, unknown>;
			return rest;
		};
		assert.deepEqual(m(built), m(exported));
	});

	it('writes 3.2.2 skills as package entries', async () => {
		const pkg = await new Agent('Skilled').target('n8n@3.2.2').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).skill(skill('./skills/lead-qualification')).build({ baseDir: example });
		assert.deepEqual(errors(validatePackage(pkg)), []);
		const files = readPackage(createPackage(pkg));
		const agentFile = Object.entries(files).find(([p]) => p.endsWith('/agent.json'))![1] as Record<string, unknown>;
		assert.equal('skills' in agentFile, false);
		const [skillPath, entry] = Object.entries(files).find(([p]) => p.endsWith('/skill.json'))! as [string, { id: string; scope: string }];
		assert.equal(entry.scope, 'project');
		assert.deepEqual((files['manifest.json'] as { skills: unknown }).skills, [{ id: entry.id, name: 'lead-qualification', target: path.dirname(skillPath) }]);
		assert.ok(TARGETS['n8n@3.2.2'].schema.skillEntry.safeParse(entry).success);
	});

	it('rejects options a target does not support', async () => {
		const pkg = await new Agent('Old')
			.target('n8n@3.0.1')
			.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
			.guardrail({ id: 'g1', kind: 'keywords', keywords: ['x'], stage: 'before', tools: [{ type: 'node', name: 'n' }] })
			.build();
		assert.match(errors(validatePackage(pkg)).map((i) => i.message).join('\n'), /need n8n 3.2/);
	});

	it('declares credentials by name + type in the manifest', async () => {
		const gmail = credential('Work Gmail', 'gmailOAuth2');
		const pkg = await new Agent('Mailer')
			.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
			.tool(nodeTool({ name: 'send_email', type: 'n8n-nodes-base.gmail', version: 2.1, parameters: { operation: 'send' }, credentials: { gmailOAuth2: gmail } }))
			.build();
		const m = readPackage(createPackage(pkg))['manifest.json'] as { requirements: { credentials: unknown[] } };
		assert.deepEqual(m.requirements.credentials, [{ id: gmail.id, name: 'Work Gmail', type: 'gmailOAuth2', usedBy: [{ kind: 'agent', id: pkg.agents[0]!.id }] }]);
	});
});

describe('validation catches', () => {
	const base = () => new Agent('Bad').model('anthropic/claude-sonnet-4-5', AI_GATEWAY);
	const messages = async (a: Agent, baseDir?: string) => errors(validatePackage(await a.build({ baseDir }))).map((i) => `${i.path}: ${i.message}`);

	it('raw credential IDs', async () => {
		const m = await messages(base().raw({ credential: 'abc123' }));
		assert.match(m.join('\n'), /credential "abc123" is a raw ID/);
	});
	it('unknown keys (typos)', async () => {
		const m = await messages(base().raw({ temperature: 0.2 } as never));
		assert.match(m.join('\n'), /unknown key\(s\) "temperature"/);
	});
	it('bad cron and missing objective', async () => {
		const m = await messages(base().task(new Task('t').cron('every day')));
		assert.match(m.join('\n'), /5-field cron/);
		assert.match(m.join('\n'), /needs an objective/);
	});
	it('tool code the sandbox would reject', async () => {
		// Inside the repo so the tool can resolve @n8n/agents and zod.
		const dir = mkdtempSync(path.join(root, 'test/.tmp-'));
		writeFileSync(
			path.join(dir, 'bad.ts'),
			`import { Tool } from '@n8n/agents';\nimport { z } from 'zod';\nimport { x } from './helper';\nexport default new Tool('bad').description('d').input(z.object({})).handler(async () => fetch('https://x'));\n`,
		);
		writeFileSync(path.join(dir, 'helper.ts'), 'export const x = 1;\n');
		const m = await messages(base().tool(customTool(path.join(dir, 'bad.ts'))));
		assert.match(m.join('\n'), /imports "\.\/helper"/);
		assert.match(m.join('\n'), /fetch\(\)/);
		rmSync(dir, { recursive: true, force: true });
	});
	it('tool files that fail to load, without throwing', async () => {
		const m = await messages(base().tool(customTool(path.join(example, 'instructions.md'))));
		assert.match(m.join('\n'), /could not load the tool/);
	});
	it('credential data that is not an expression', async () => {
		const m = await messages(base().model('anthropic/claude-sonnet-4-5', credential('A', 'anthropicApi', { data: { apiKey: 'sk-literal' } })));
		assert.match(m.join('\n'), /must be n8n expressions/);
	});
	it('private Telegram channel without users', async () => {
		const m = await messages(base().channel(Channel.telegram({ accessMode: 'private' }).credential(credential('Bot', 'telegramApi'))));
		assert.match(m.join('\n'), /at least one allowed user/);
	});
	it('reads instructions from a file relative to baseDir', async () => {
		const cfg = await base().instructions(file('./instructions.md')).toConfig({ baseDir: example });
		assert.match(cfg.instructions, /qualify inbound leads/);
	});
});
