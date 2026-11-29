// n8n 3.4.1: workflow guardrails, approval routes, human review, skill files and the agent lifecycle routes.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { expr, node, trigger, workflow } from '@n8n/workflow-sdk';

import {
	Agent,
	AI_GATEWAY,
	archiveAgent,
	base64,
	createPackage,
	credential,
	Mcp,
	memoryFiles,
	publishAgent,
	pullPackage,
	readPackage,
	Skill,
	TARGETS,
	unarchiveAgent,
	unpublishAgent,
	validatePackage,
	workflowTool,
	writePulled,
	type Target,
} from '../src/index.js';
import { loadAgent } from '../src/load.js';

const root = path.resolve(import.meta.dirname, '..');
const work = mkdtempSync(path.join(root, 'test/.tmp-341-'));
after(() => rmSync(work, { recursive: true, force: true }));

const flow = (id: string, name: string, type: string, fields: string[]) => {
	const start = trigger({ type, version: type.endsWith('executeWorkflowTrigger') ? 1.1 : 1, config: { name: 'Start', parameters: { workflowInputs: { values: fields.map((f) => ({ name: f, type: 'string' })) } } } });
	const done = node({ type: 'n8n-nodes-base.set', version: 3.4, config: { name: 'Done', parameters: { mode: 'manual', assignments: { assignments: [{ id: 'a1', name: 'tripwireTriggered', value: expr('{{ false }}'), type: 'boolean' }] } } } });
	return workflow(id, name).add(start).to(done);
};
const check = flow('check', 'Check', 'n8n-nodes-base.executeWorkflowTrigger', ['toolName', 'input', 'guardrailName']);
const decision = flow('decide', 'Decide', 'n8n-nodes-base.agentDecisionTrigger', []);
const echo = flow('echo', 'Echo', 'n8n-nodes-base.executeWorkflowTrigger', ['text']);

const base = (target: Target = 'n8n@3.4.1') =>
	new Agent('Guarded')
		.id('Guarded000000001')
		.target(target)
		.model('openai/gpt-5.6-terra', AI_GATEWAY)
		.instructions('x')
		.tool(workflowTool({ workflow: echo, name: 'echo', inputs: { text: { mode: 'ai' } }, requireApproval: true, approvalRoute: { type: 'conversation' } }));
const messages = async (a: Agent, level = 'error') => validatePackage(await a.build({ files: memoryFiles({}) })).filter((i) => i.level === level).map((i) => `${i.path}: ${i.message}`);

describe('n8n@3.4.1: workflow guardrails and approval routes', () => {
	const guarded = (target?: Target) => base(target).guardrail({ kind: 'workflow', id: 'check1', workflow: check });

	it('is the default target', () => assert.equal(Object.keys(TARGETS).at(-1), 'n8n@3.4.1'));

	it('packages the check workflow and wires its ID', async () => {
		const pkg = await guarded().build();
		assert.deepEqual(validatePackage(pkg).filter((i) => i.level === 'error'), []);
		const g = pkg.agents[0]!.config.config!.guardrails!.tools![0] as { workflowId: string };
		const manifest = readPackage(createPackage(pkg))['manifest.json'] as { requirements: { workflows: { id: string }[] } };
		assert.ok(manifest.requirements.workflows.some((w) => w.id === g.workflowId));
		assert.equal(pkg.agents[0]!.workflows.length, 2);
	});

	it('older targets reject both', async () => {
		const errs = await messages(guarded('n8n@3.4.0'));
		assert.ok(errs.some((m) => /approvalRoute/.test(m)), errs.join('\n'));
		assert.ok(errs.some((m) => /need n8n 3\.4\.1/.test(m)), errs.join('\n'));
	});

	it('a workflow guardrail cannot run after a call', async () => {
		const errs = await messages(base().guardrail({ kind: 'workflow', id: 'c', workflowId: 'abc', stage: 'after' }));
		assert.ok(errs.some((m) => /only runs before/.test(m)), errs.join('\n'));
	});

	it('fromPackage keeps the check workflow', async () => {
		const again = await Agent.fromPackage(createPackage(await guarded().build())).build({ files: memoryFiles({}) });
		assert.equal(again.agents[0]!.workflows.length, 2);
	});
});

describe('n8n@3.4.1: human review (shapes read from n8n, not yet verified by an import)', () => {
	const reviewed = () =>
		new Agent('Reviewed')
			.id('Reviewed00000001')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions('x')
			.humanReview({ id: 'review_a', name: 'Lead', method: 'channel', channel: 'telegram', credential: credential('Review bot', 'telegramApi'), recipient: { kind: 'user', id: '123' } })
			.humanReview({ id: 'review_b', name: 'Policy', method: 'workflow', workflow: decision })
			.tool(workflowTool({ workflow: echo, name: 'echo', inputs: { text: { mode: 'ai' } }, requireApproval: true, approvalRoute: { type: 'configuration', configurationIds: ['review_a', 'review_b'] } }))
			.mcp(new Mcp('docs').url('https://mcp.example.com/mcp').approvalRoute({ type: 'configuration', configurationIds: ['review_a'] }));

	it('validates, packages the decision workflow and credential, and warns that n8n has it off', async () => {
		const pkg = await reviewed().build();
		const issues = validatePackage(pkg);
		assert.deepEqual(issues.filter((i) => i.level === 'error'), []);
		assert.ok(issues.some((i) => i.level === 'warning' && /human-review/.test(i.message)));
		assert.equal(pkg.agents[0]!.workflows.length, 2);
		assert.deepEqual([...pkg.agents[0]!.credentials.values()].map((c) => c.name), ['Review bot']);
	});

	it('rejects a route to a review that does not exist', async () => {
		const errs = await messages(base().tool(workflowTool({ workflow: 'X', workflowId: 'y', name: 'x', requireApproval: true, approvalRoute: { type: 'configuration', configurationIds: ['nope'] } })));
		assert.ok(errs.some((m) => /no human review "nope"/.test(m)), errs.join('\n'));
	});

	it('pull writes it back as builder calls that rebuild the same config', async () => {
		const pkg = await reviewed().build();
		const dir = path.join(work, 'reviewed');
		writePulled(dir, pullPackage(readPackage(createPackage(pkg))));
		assert.match(readFileSync(path.join(dir, 'agent.ts'), 'utf8'), /\.humanReview\(/);
		const { agent, baseDir } = await loadAgent(path.join(dir, 'agent.ts'));
		const again = await agent.build({ baseDir });
		assert.deepEqual(again.agents[0]!.config, pkg.agents[0]!.config);
		assert.equal(again.agents[0]!.workflows.length, 2);
	});
});

describe('n8n@3.4.1: skill files', () => {
	const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
	const files = memoryFiles({
		'skill/SKILL.md': '---\nname: files\ndescription: Many files.\n---\n\nSee files.',
		'skill/scripts/run.py': 'print(1)\n',
		'skill/assets/logo.png': new Uint8Array(png),
		'skill/.DS_Store': 'junk',
	});
	const withSkill = (target: Target) => new Agent('S').target(target).model('openai/gpt-5.6-terra', AI_GATEWAY).instructions('x').skill(Skill.fromDir('skill'));

	it('takes every file in the folder, binary as base64, and skips dot files', async () => {
		const pkg = await withSkill('n8n@3.4.1').build({ files });
		assert.deepEqual(validatePackage(pkg).filter((i) => i.level === 'error'), []);
		assert.deepEqual(Object.values(pkg.agents[0]!.skills)[0]!.references, [
			{ path: 'assets/logo.png', content: png.toString('base64'), isBinary: true },
			{ path: 'scripts/run.py', content: 'print(1)\n' },
		]);
	});

	it('older targets still refuse them', async () => {
		const errs = validatePackage(await withSkill('n8n@3.4.0').build({ files })).filter((i) => i.level === 'error');
		assert.ok(errs.some((i) => /scripts\/ needs n8n 3\.4\.1/.test(i.message)));
	});

	it('rejects paths that leave the skill', async () => {
		for (const p of ['../x', '/etc/passwd', 'a/../../b', 'SKILL.md', 'C:/x', 'a\\b']) {
			const s = new Skill('s').description('d').instructions('i').file(p, base64('aGk='));
			const errs = await messages(new Agent('S').model('openai/gpt-5.6-terra', AI_GATEWAY).instructions('x').skill(s));
			assert.ok(errs.length, `accepted ${p}`);
		}
	});
});

describe('n8n@3.4.1: publish, unpublish, archive', () => {
	it('posts to the routes n8n has', async () => {
		const seen: string[] = [];
		const real = globalThis.fetch;
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			seen.push(`${init.method} ${url.replace('https://n8n.example/api/v1', '')} ${init.body ?? ''}`.trim());
			return new Response('{"id":"a"}', { status: 200, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
		try {
			const n8n = { apiUrl: 'https://n8n.example/api/v1', apiKey: 'k' };
			await publishAgent(n8n, 'a');
			await publishAgent(n8n, 'a', { versionId: 'v1' });
			await unpublishAgent(n8n, 'a');
			await archiveAgent(n8n, 'a');
			await unarchiveAgent(n8n, 'a');
		} finally {
			globalThis.fetch = real;
		}
		assert.deepEqual(seen, ['POST /agents/a/publish {}', 'POST /agents/a/publish {"versionId":"v1"}', 'POST /agents/a/unpublish', 'POST /agents/a/archive', 'POST /agents/a/unarchive']);
	});
});
