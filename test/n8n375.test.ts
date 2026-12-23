// n8n 3.7.5, from its source: guardrails on model calls, `stage: 'both'`, the Slack allowlist and reserved tool names.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { Agent, AI_GATEWAY, Channel, createPackage, CustomTool, memoryFiles, pullPackage, readPackage, validatePackage, writePulled, type ModelGuardrailInput, type Target } from '../src/index.js';
import { loadAgent } from '../src/load.js';

const work = mkdtempSync(path.join(import.meta.dirname, '.tmp-375-'));
after(() => rmSync(work, { recursive: true, force: true }));

const base = (target: Target = 'n8n@3.7.5') => new Agent('Watched').id('Watched375000001').target(target).model('openai/gpt-5.6-terra', AI_GATEWAY).instructions('x');
const build = (a: Agent) => a.build({ files: memoryFiles({}) });
const messages = async (a: Agent, level = 'error') => validatePackage(await build(a)).filter((i) => i.level === level).map((i) => `${i.path}: ${i.message}`);
const check = (field: string) => ({
	id: `check${field}`,
	name: 'Check',
	nodes: [{ id: '1', name: 'Start', type: 'n8n-nodes-base.executeWorkflowTrigger', typeVersion: 1.1, position: [0, 0], parameters: { workflowInputs: { values: [{ name: field, type: 'string' }] } } }],
	connections: {},
});
const tool = (name: string) =>
	CustomTool.fromSource({ code: 'x', descriptor: { name, description: 'd', systemInstruction: null, inputSchema: { type: 'object' }, outputSchema: null, hasSuspend: false, hasResume: false, hasToMessage: false, requireApproval: false, providerOptions: null } });

describe('n8n@3.7.5: guardrails on model calls', () => {
	const pii: ModelGuardrailInput = { id: 'pii', kind: 'pii', type: 'all', stage: 'both', response: 'redact' };

	it('go under guardrails.main, next to tool guardrails with the same id', async () => {
		const pkg = await build(base().guardrail({ id: 'pii', kind: 'pii', type: 'all' }).modelGuardrail(pii));
		assert.deepEqual(pkg.agents[0]!.config.config!.guardrails, { tools: [{ id: 'pii', kind: 'pii', type: 'all' }], main: [pii] });
		assert.deepEqual(validatePackage(pkg).filter((i) => i.level === 'error'), []);
	});

	it('follow the rules of tool guardrails, but cover no tools', async () => {
		const errs = async (g: object) => (await messages(base().modelGuardrail({ id: 'g', kind: 'keywords', keywords: ['a'], ...g } as ModelGuardrailInput))).join('\n');
		assert.match(await errs({ tools: [{ type: 'node', name: 'n' }] }), /guardrails\.main\.0: unknown key\(s\) "tools"/);
		assert.match(await errs({ response: 'approval' }), /guardrails\.main\.0\.approvalConfigurationId: required/);
		assert.match(await errs({ keywords: [''] }), /keywords\.0/);
		assert.match(await errs({ name: ' ' }), /name/);
		assert.match((await messages(base().modelGuardrail(pii).modelGuardrail(pii))).join('\n'), /guardrails\.main: guardrail id "pii" is used twice/);
	});

	it('package a check workflow, which now also receives the stage', async () => {
		const guarded = (field: string, target?: Target) => base(target).guardrail({ id: 'w', kind: 'workflow', workflow: check(field) });
		const pkg = await build(base().modelGuardrail({ id: 'w', kind: 'workflow', stage: 'after', workflow: check('stage') }));
		const [main] = pkg.agents[0]!.config.config!.guardrails!.main!;
		assert.deepEqual(pkg.agents[0]!.workflows.map((w) => w.id), [(main as { workflowId: string }).workflowId]);
		assert.deepEqual(validatePackage(pkg).filter((i) => i.level !== 'info'), []);
		assert.deepEqual(await messages(guarded('stage'), 'warning'), []);
		assert.match((await messages(guarded('stage', 'n8n@3.6.8'), 'warning')).join('\n'), /"stage" is never filled/);
		assert.match((await messages(guarded('nope'), 'warning')).join('\n'), /"nope" is never filled/);
	});

	it('pull writes them back as builder calls that rebuild the same config', async () => {
		const pkg = await build(base().modelGuardrail(pii).modelGuardrail({ id: 'w', kind: 'workflow', workflow: check('stage') }).channel(Channel.slack({ messagingExperience: 'agent', chatAllowlist: [{ kind: 'identity', id: 'U1', name: 'Ann' }] })));
		const dir = path.join(work, 'pulled');
		writePulled(dir, pullPackage(readPackage(createPackage(pkg))));
		assert.match(readFileSync(path.join(dir, 'agent.ts'), 'utf8'), /\.modelGuardrail\(/);
		const { agent, baseDir } = await loadAgent(path.join(dir, 'agent.ts'));
		assert.deepEqual((await agent.build({ baseDir })).agents[0]!.config, pkg.agents[0]!.config);
	});

	it('fromPackage keeps them and adds new ones', async () => {
		const pkg = readPackage(createPackage(await build(base().modelGuardrail(pii))));
		const again = await build(Agent.fromPackage(pkg).modelGuardrail({ id: 'more', kind: 'jailbreak' }));
		assert.deepEqual(again.agents[0]!.config.config!.guardrails!.main!.map((g) => g.id), ['pii', 'more']);
	});
});

describe('n8n@3.7.5: what 3.6.8 refuses', () => {
	it('model guardrails, stage "both", a workflow check after a call, and the Slack allowlist', async () => {
		const errs = async (a: Agent) => (await messages(a)).join('\n');
		assert.match(await errs(base('n8n@3.6.8').modelGuardrail({ id: 'j', kind: 'jailbreak' })), /unknown key\(s\) "main"/);
		const options = (t?: Target) =>
			base(t)
				.guardrail({ id: 'b', kind: 'urls', stage: 'both' })
				.guardrail({ id: 'w', kind: 'workflow', workflowId: 'x', stage: 'after' })
				.channel(Channel.slack({ messagingExperience: 'agent', chatAllowlist: [] }));
		assert.equal(await errs(options()), '');
		const old = await errs(options('n8n@3.6.8'));
		assert.match(old, /"both" needs n8n 3\.7/);
		assert.match(old, /until n8n 3\.7/);
		assert.match(old, /chatAllowlist: needs n8n 3\.7/);
	});

	it('tools may no longer be called find_tools or call_tool, unless they are off', async () => {
		assert.match((await messages(base().tool(tool('find_tools')))).join('\n'), /"find_tools" is a tool name n8n/);
		assert.deepEqual(await messages(base().tool(tool('find_tools').enabled(false))), []);
		assert.deepEqual(await messages(base('n8n@3.6.8').tool(tool('find_tools'))), []);
	});
});

it('a format 3 package is refused with a reason', () => {
	const manifest = { packageFormatVersion: '3', sourceN8nVersion: '3.8.1', agents: [{ id: 'Watched375000001', name: 'W', target: 'agents/w' }] };
	const files = { 'manifest.json': manifest } as never;
	assert.throws(() => pullPackage(files), /package format 3 .* not supported yet/);
	assert.throws(() => Agent.fromPackage(files), /package format 3 .* not supported yet/);
});
