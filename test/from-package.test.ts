import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { Agent, AI_GATEWAY, base64, Channel, createPackage, credential, customTool, memoryFiles, nodeTool, readPackage, Skill, skill, Task, validatePackage } from '../src/index.js';

const root = path.resolve(import.meta.dirname, '..');
/** Real n8n package exports (not in the repo): N8N_EXPORTS_DIR, or a test/real-exports folder or symlink. */
const realPackages = path.join(process.env.N8N_EXPORTS_DIR ?? path.join(root, 'test/real-exports'), 'package');
const hasRealExports = existsSync(realPackages);
const example = path.join(root, 'examples/lead-qualifier');
type Json = Record<string, unknown>;
const errors = (issues: ReturnType<typeof validatePackage>) => issues.filter((i) => i.level === 'error');
// Keyed by agent ID: n8n hyphenates spaces in folder names and the SDK drops them. Imports follow the manifest.
const agentFiles = (files: Json) => Object.fromEntries(Object.entries(files).filter(([p]) => p.endsWith('/agent.json')).map(([, v]) => [(v as { id: string }).id, v]));
const credReqs = (files: Json) =>
	((files['manifest.json'] as { requirements?: { credentials?: { id: string; name: string; type: string }[] } }).requirements?.credentials ?? [])
		.map((c) => `${c.id}|${c.name}|${c.type}`)
		.sort();

describe('Agent.fromPackage: unchanged agents rebuild exactly', { skip: !hasRealExports }, () => {
	for (const f of hasRealExports ? readdirSync(realPackages).filter((f) => f.endsWith('.n8np')) : [])
		it(f, async () => {
			const original = readPackage(readFileSync(path.join(realPackages, f)));
			if (!(original['manifest.json'] as { agents?: unknown[] }).agents?.length) return;
			const pkg = await Agent.fromPackage(readFileSync(path.join(realPackages, f))).build({ files: memoryFiles({}) });
			const rebuilt = readPackage(createPackage(pkg));
			assert.deepEqual(agentFiles(rebuilt), agentFiles(original), 'agent.json bodies');
			assert.deepEqual(credReqs(rebuilt), credReqs(original), 'credential requirements');
			// By folder ID and file name, for the same reason as agentFiles.
			const wf = (files: Json) => Object.fromEntries(Object.entries(files).filter(([p]) => p.startsWith('workflows/')).map(([p, v]) => [p.replace(/^workflows\/.*-([^/-]+)\//, '$1/'), v]));
			assert.deepEqual(wf(rebuilt), wf(original), 'packaged workflows (node IDs, versions)');
		});
});

describe('Agent.fromPackage: edits', () => {
	it('renames, rewrites, removes and adds, keeping everything else', async () => {
		const original = await new Agent('Lead qualifier')
			.id('LeadQualifier001')
			.model('openai/gpt-5.6-terra', AI_GATEWAY)
			.instructions('Original instructions.')
			.tool(customTool('./tools/working-days-between.ts'))
			.tool(nodeTool({ name: 'send_email', type: 'n8n-nodes-base.gmail', version: 2.1, parameters: { sendTo: "={{ $fromAI('to') }}" }, credentials: { gmailOAuth2: credential('Work Gmail', 'gmailOAuth2') } }))
			.skill(skill('./skills/lead-qualification'))
			.task(new Task('Weekly pipeline summary').weekly('mon', '08:00', 'Europe/London').objective('Summarise.'))
			.channel(Channel.telegram({ accessMode: 'public' }).credential(credential('Lead bot', 'telegramApi')))
			.build({ baseDir: example });
		const bytes = createPackage(original);

		const edited = Agent.fromPackage(bytes)
			.rename('Lead qualifier (ACME)')
			.instructions(base64(Buffer.from('You qualify leads for ACME.').toString('base64')))
			.removeTool('send_email')
			.removeChannel('telegram')
			.channel(Channel.slack({ messagingExperience: 'agent' }).credential(credential('ACME Slack', 'slackApi')))
			.skill(new Skill('acme-tone').description('How ACME writes').instructions('Short, friendly sentences.').reference('glossary', 'ACV: annual contract value'))
			.task(new Task('Daily digest').daily('09:00').objective('List new leads.'));
		const pkg = await edited.build({ files: memoryFiles({}) });
		assert.deepEqual(errors(validatePackage(pkg)), []);
		const a = pkg.agents[0]!;
		const o = original.agents[0]!;
		assert.equal(a.id, 'LeadQualifier001', 'same agent');
		assert.equal(a.config.name, 'Lead qualifier (ACME)');
		assert.equal(a.config.instructions, 'You qualify leads for ACME.');
		assert.equal(a.config.model, o.config.model);
		assert.deepEqual(a.config.tools, [{ type: 'custom', id: 'working_days_between' }]);
		assert.deepEqual(a.tools, o.tools, 'custom tool code and descriptor kept, never re-run');
		assert.deepEqual(a.config.integrations?.map((i) => i.type), ['slack']);
		assert.equal(a.config.skills?.length, 2);
		assert.deepEqual(Object.values(a.skills).map((s) => s.name).sort(), ['acme-tone', 'lead-qualification']);
		assert.deepEqual(Object.values(a.skills).find((s) => s.name === 'acme-tone')!.references, [{ path: 'references/glossary.md', content: 'ACV: annual contract value' }]);
		assert.deepEqual(Object.values(a.tasks).map((t) => t.name).sort(), ['Daily digest', 'Weekly pipeline summary']);
		// Credentials: Gmail and the Telegram bot went with their tool/channel; Slack came in.
		assert.deepEqual([...a.credentials.values()].map((c) => c.name).sort(), ['ACME Slack']);
		const manifest = readPackage(createPackage(pkg))['manifest.json'] as { requirements?: { credentials?: { name: string }[] } };
		assert.deepEqual(manifest.requirements?.credentials?.map((c) => c.name), ['ACME Slack']);
	});

	it('changes a packaged sub-agent and keeps the rest of the package', async () => {
		const researcher = new Agent('Researcher').id('ResearcherAgent1').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).instructions('Research.');
		const lead = new Agent('Lead').id('LeadAgent0000001').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).instructions('Lead.').subAgent(researcher, { useWhen: 'research' });
		const bytes = createPackage(await lead.build());
		const loaded = Agent.fromPackage(bytes);
		loaded.packageAgent('Researcher')!.instructions('Research carefully, cite sources.');
		const pkg = await loaded.build({ files: memoryFiles({}) });
		assert.deepEqual(pkg.agents.map((a) => a.id), ['LeadAgent0000001', 'ResearcherAgent1']);
		assert.equal(pkg.agents[1]!.config.instructions, 'Research carefully, cite sources.');
		assert.deepEqual(pkg.agents[0]!.config.subAgents, { agents: [{ agentId: 'ResearcherAgent1', useWhen: 'research' }] });
	});

	it('refuses packages that do not validate (e.g. a skill reference leaving its folder)', () => {
		const files = {
			'manifest.json': { packageFormatVersion: '1', sourceN8nVersion: '3.2.2', agents: [{ id: 'HostileAgent0001', name: 'H', target: 'agents/h-HostileAgent0001' }] },
			'agents/h-HostileAgent0001/agent.json': { id: 'HostileAgent0001', name: 'H', config: { name: 'H', model: '', instructions: '', skills: [{ type: 'skill', id: 'skill_x' }] }, availableInMCP: false, tools: {}, tasks: {} },
			'skills/s-skill_x/skill.json': { id: 'skill_x', scope: 'project', frontmatter: null, skill: { name: 's', description: 'd', instructions: 'i', references: [{ path: 'references/../../../evil.md', content: 'x' }] } },
		};
		assert.throws(() => Agent.fromPackage(files), /doesn't validate, so it won't be loaded/);
	});
});
