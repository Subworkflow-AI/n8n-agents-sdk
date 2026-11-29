// Runs the examples in docs/examples the way a reader would, offline, and checks what the docs say they do.
// The docs pages include these files verbatim (`<<< @/examples/…`), so a passing test means the published code works.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { createPackage, readPackage, validatePackage } from '../src/index.js';

// The examples and CLI run as child processes and their output is matched as text. In an interactive terminal (an
// `npm publish` by hand, say) the environment asks for colour, which would put escape codes in it.
process.env.FORCE_COLOR = '0';

const root = path.resolve(import.meta.dirname, '..');
const examples = path.join(root, 'docs/examples');
const tsx = path.join(root, 'node_modules/.bin/tsx');
const work = mkdtempSync(path.join(tmpdir(), 'sdk-docs-'));
after(() => rmSync(work, { recursive: true, force: true }));

/** Run an example script with tsx (package name mapped to src/ by tsconfig paths) in a scratch folder. */
function run(example: string, options: { cwd?: string; args?: string[]; env?: Record<string, string>; stubFetch?: boolean } = {}) {
	const cwd = options.cwd ?? mkdtempSync(path.join(work, 'run-'));
	const preload = options.stubFetch ? ['--import', path.join(root, 'test/fixtures/docs-fetch-stub.mts')] : [];
	const stdout = execFileSync(tsx, ['--tsconfig', path.join(root, 'tsconfig.json'), ...preload, path.join(examples, example), ...(options.args ?? [])], {
		cwd,
		encoding: 'utf8',
		// Examples must not need an instance; the push/pull ones get a fake one (stubFetch).
		env: { ...process.env, N8N_API_URL: '', N8N_API_KEY: '', ...options.env },
	});
	return { stdout, cwd };
}

describe('docs: every page that includes an example points at a file that exists', () => {
	const pages = readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md'));
	for (const page of pages) {
		const refs = [...readFileSync(path.join(root, 'docs', page), 'utf8').matchAll(/^<<< @\/(\S+?)(?:[{#].*)?$/gm)].map((m) => m[1]!);
		if (refs.length) it(page, () => refs.forEach((r) => assert.ok(existsSync(path.join(root, 'docs', r)), `${page} includes missing ${r}`)));
	}
});

/** Run the CLI as `npx n8n-agents …` would. */
const cli = (...args: string[]) =>
	execFileSync(tsx, [path.join(root, 'src/cli.ts'), ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, N8N_API_URL: '', N8N_API_KEY: '' } });

describe('docs: 01 getting started', () => {
	it('n8n-agents validate and push --dry-run accept agent.ts', () => {
		const agent = 'docs/examples/getting-started/agent.ts';
		assert.match(cli('validate', agent), /^Valid for n8n@3\.4\.1:\n {2}Front desk \([A-Za-z0-9]{16}\): 0 custom tool/);
		assert.match(cli('push', agent, '--dry-run'), /Dry run: package is \d+ bytes, not imported\./);
	});

	it('build.ts writes a valid package for the Front desk agent', () => {
		const { stdout, cwd } = run('getting-started/build.ts');
		assert.match(stdout, /^Built Front desk \([A-Za-z0-9]{16}\) for n8n@3\.4\.1$/m);
		const files = readPackage(readFileSync(path.join(cwd, 'front-desk.n8np')));
		const manifest = files['manifest.json'] as { sourceN8nVersion: string; agents: { target: string }[] };
		assert.equal(manifest.sourceN8nVersion, '3.4.1');
		const agent = files[`${manifest.agents[0]!.target}/agent.json`] as { config: { instructions: string } };
		assert.match(agent.config.instructions, /opening hours/);
	});
});

const examplePath = (p: string) => path.join(examples, p);
const load = async (p: string) => (await import(examplePath(p))).default as import('../src/index.js').Agent;

describe('docs: 02 concepts', () => {
	it('ids-and-issues.ts prints what the page shows', () => {
		const { stdout } = run('concepts/ids-and-issues.ts');
		assert.match(stdout, /same name, same ID: true/);
		assert.match(stdout, /new name, new ID: true/);
		assert.match(stdout, /instructions: Read at build time\./);
		assert.match(stdout, /✖ error \[Broken\] config\.model: must be "provider\/model"/);
		assert.match(stdout, /✖ error \[Broken\] config\.config\.maxIterations: Number must be less than or equal to 200/);
	});
});

describe('docs: 03 agent builder', () => {
	it('agent.ts compiles every option to the keys the page names, and validates', async () => {
		const agent = await load('agent-builder/agent.ts');
		const pkg = await agent.build();
		assert.deepEqual(validatePackage(pkg).filter((i) => i.level !== 'info'), []);
		const a = pkg.agents[0]!;
		const c = a.config;
		assert.equal(a.id, 'SupportTriage001');
		assert.equal(a.availableInMCP, true);
		assert.match(c.credential!, /^[A-Za-z0-9]{16}$/);
		assert.deepEqual(c.personalisation, { icon: 'robot', gradient: { from: '#152DFF', to: '#7A5CFF', angle: 135 } });
		assert.deepEqual(c.memory, { enabled: true, storage: 'n8n', observationalMemory: { enabled: true }, episodicMemory: { enabled: true, credential: 'managed', topK: 5 } });
		assert.deepEqual(c.config, {
			reasoning: 'low',
			maxIterations: 20,
			toolCallConcurrency: 4,
			promptCaching: { enabled: true },
			guardrails: { budget: { enabled: true, monthlyBudgetUsd: 50, alertThresholdPercent: 80, sessionCostCapUsd: 0.5 } },
			webSearch: { enabled: true, provider: 'auto' },
		});
	});
	it('a credential ID is the same for the same name and type', async () => {
		const { credential } = await import('../src/index.js');
		const id = async (name: string) => {
			const { Agent } = await import('../src/index.js');
			return (await new Agent('X').model('anthropic/claude-sonnet-4-5', credential(name, 'anthropicApi')).instructions('x').toConfig()).credential;
		};
		assert.equal(await id('Anthropic'), await id('Anthropic'));
		assert.notEqual(await id('Anthropic'), await id('Anthropic 2'));
	});
});

describe('docs: 04 tools', () => {
	it('agent.ts packages the custom tool, node tool, MCP server, sub-agent and task', async () => {
		const agent = await load('tools/agent.ts');
		const pkg = await agent.build({ baseDir: examplePath('tools') });
		const issues = validatePackage(pkg);
		assert.deepEqual(issues.filter((i) => i.level !== 'info'), []);
		assert.ok(issues.some((i) => /packaged sub-agents are imported unpublished/.test(i.message)));
		const [shop, stock] = pkg.agents;
		assert.deepEqual([shop!.name, stock!.name], ['Shop assistant', 'Stock checker']);
		const tools = shop!.config.tools!;
		assert.deepEqual(tools[0], { type: 'custom', id: 'order_total' });
		assert.ok(shop!.tools.order_total, 'custom tool body packaged');
		assert.equal(shop!.tools.order_total!.descriptor.name, 'order_total');
		assert.equal((tools[1] as { requireApproval?: boolean }).requireApproval, true);
		assert.equal(shop!.config.mcpServers![0]!.transport, 'streamableHttp');
		assert.deepEqual(shop!.config.subAgents, { agents: [{ agentId: stock!.id, useWhen: 'The customer asks whether something is in stock.' }] });
		const [task] = Object.values(shop!.tasks);
		assert.deepEqual(task, { name: 'Morning summary', objective: "Summarise yesterday's orders for the team.", cronExpression: '30 8 * * *', timezone: 'Europe/London' });
	});
	it('the custom tool works as the page says', async () => {
		const tool = (await import(examplePath('tools/tools/order-total.ts'))).default;
		const built = tool.build();
		const out = await built.handler({ lines: [{ price: 10, quantity: 2 }, { price: 5, quantity: 1 }], vatPercent: 20 }, {});
		assert.deepEqual(out, { net: 25, vat: 5, total: 30 });
	});
});

describe('docs: 05 skills and content', () => {
	it('agent.ts packages three skills from a folder, code and memory', async () => {
		const agent = await load('skills/agent.ts');
		const pkg = await agent.build({ baseDir: examplePath('skills') });
		assert.deepEqual(validatePackage(pkg).filter((i) => i.level !== 'info'), []);
		const skills = Object.values(pkg.agents[0]!.skills);
		assert.deepEqual(
			skills.map((s) => [s.name, (s.references ?? []).map((r) => r.path)]),
			[['returns', ['references/wording.md']], ['tone', ['references/examples.md']], ['delivery', ['references/carriers.txt']]],
		);
		assert.equal(skills[1]!.instructions, "Use the customer's first name. No exclamation marks.");
		const files = readPackage(createPackage(pkg));
		assert.equal(Object.keys(files).filter((f) => /^skills\/[^/]+\/skill\.json$/.test(f)).length, 3);
	});
});

describe('docs: 06 channels', () => {
	it('agent.ts compiles each channel, notes they need connecting, and the webhook needs 3.2', async () => {
		const agent = await load('channels/agent.ts');
		const pkg = await agent.build();
		const issues = validatePackage(pkg);
		assert.deepEqual(issues.filter((i) => i.level !== 'info'), []);
		assert.ok(issues.some((i) => /channels are never connected by an import/.test(i.message)));
		const integrations = pkg.agents[0]!.config.integrations!;
		assert.deepEqual(integrations.map((i) => i.type), ['n8n_chat', 'telegram', 'slack', 'webhook']);
		assert.match(integrations[1]!.credentialId, /^[A-Za-z0-9]{16}$/);
		assert.deepEqual(integrations[2]!.approval, { mode: 'global' });
		const old = await (await load('channels/agent.ts')).target('n8n@3.0.1').build();
		assert.ok(validatePackage(old).some((i) => i.level === 'error' && i.path === 'config.integrations.3.type'));
	});
});

describe('docs: 07 workflows', () => {
	it('agent.ts packages the workflow-sdk workflow with a stable ID and wires the tool to it', async () => {
		const agent = await load('workflows/agent.ts');
		const pkg = await agent.build();
		const issues = validatePackage(pkg);
		assert.deepEqual(issues.filter((i) => i.level !== 'info'), []);
		assert.ok(issues.some((i) => /packaged workflow is imported unpublished/.test(i.message)));
		const a = pkg.agents[0]!;
		assert.equal(a.workflows[0]!.id, 'cHw58fqFePdWn9AN');
		assert.deepEqual(a.config.tools![0], {
			type: 'workflow',
			workflowId: 'cHw58fqFePdWn9AN',
			workflow: 'Shout',
			name: 'shout',
			description: 'Uppercase some text',
			inputs: { text: { mode: 'ai', description: 'The text to shout' } },
		});
		const files = Object.keys(readPackage(createPackage(pkg)));
		assert.ok(files.includes('workflows/shout-cHw58fqFePdWn9AN/workflow.json'));
		assert.equal(createPackage(pkg).length, createPackage(await (await load('workflows/agent.ts')).build()).length, 'rebuilds are identical');
	});
});

describe('docs: 08 targets', () => {
	it('compare.ts prints what the page shows', () => {
		const { stdout } = run('targets/compare.ts');
		assert.match(stdout, /n8n@3\.0\.1 \(@n8n\/agents 1\.0\.1\)\n {2}files: manifest\.json, agents\/helpdesk-\w+\/agent\.json, agents\/helpdesk-\w+\/agent-metadata\.json\n {2}✖ error \[Help desk\] config\.integrations\.0\.type: Invalid discriminator value/);
		assert.match(stdout, /n8n@3\.2\.2 \(@n8n\/agents 1\.2\.1\)\n {2}files: .*skills\/password-resets-skill_[0-9a-f]{16}\/skill\.json\n {2}valid/);
		assert.match(stdout, /n8n@3\.4\.1 \(@n8n\/agents 1\.4\.1\)\n {2}files: .*skill\.json\n {2}valid/);
		assert.match(stdout, /n8n@3\.4\.0 \(@n8n\/agents 1\.4\.0\)\n {2}files: .*skill\.json\n {2}valid/);
	});
});

describe('docs: 09 validation and packages', () => {
	it('checks.ts reports the three later failures', () => {
		const { stdout } = run('packages/checks.ts');
		assert.match(stdout, /tools\/weather\.ts: calls fetch\(\): the tool sandbox has no network access/);
		assert.match(stdout, /a private Telegram channel needs at least one allowed user/);
		assert.match(stdout, /credential "AbCdEf0123456789" is a raw ID/);
	});
	it('n8n-agents inspect lists a package and validates it', () => {
		const out = path.join(work, 'shouter.n8np');
		cli('build', 'docs/examples/workflows/agent.ts', '-o', out);
		assert.match(cli('inspect', out), /^Package from n8n 3\.4\.1; checking against n8n@3\.4\.1\n {2}manifest\.json\n[\s\S]*workflows\/shout-cHw58fqFePdWn9AN\/workflow\.json[\s\S]*Valid package\./);
	});
});

describe('docs: 10 push and pull', () => {
	const shop = path.join(work, 'shop.n8np');
	it('push.ts imports with the options the page names', () => {
		const log = path.join(work, 'push.log');
		const { stdout } = run('push-pull/push.ts', { stubFetch: true, env: { N8N_API_URL: 'https://n8n.example/api/v1', N8N_API_KEY: 'test-key', STUB_LOG: log } });
		assert.equal(stdout, 'Shop assistant → Vw4KMF3eUUrbhBxx: created\nStock checker → FfZR1FkFoAui1xBV: created\n');
		const req = JSON.parse(readFileSync(log, 'utf8').trim());
		assert.equal(req.url, 'https://n8n.example/api/v1/n8n-packages/import');
		assert.equal(req.apiKey, 'test-key');
		assert.deepEqual(req.fields, { conflictPolicy: 'new-version', credentialMatchingMode: 'name-and-type', credentialMissingMode: 'create-stub' });
	});
	it('pull.ts exports the agent and writes source that rebuilds the same agent', async () => {
		cli('build', 'docs/examples/tools/agent.ts', '-o', shop);
		const log = path.join(work, 'pull.log');
		const { stdout, cwd } = run('push-pull/pull.ts', { args: ['Vw4KMF3eUUrbhBxx'], stubFetch: true, env: { N8N_API_URL: 'https://n8n.example/api/v1', N8N_API_KEY: 'k', STUB_EXPORT: shop, STUB_LOG: log } });
		assert.deepEqual(stdout.trim().split('\n').sort(), ['agent.ts', 'instructions.md', 'stockchecker.instructions.md', 'tools/order_total.ts']);
		assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim()).body, { dependencyPolicy: 'include-in-package', agentIds: ['Vw4KMF3eUUrbhBxx'] });
		const pulled = readFileSync(path.join(cwd, 'pulled/agent.ts'), 'utf8');
		assert.match(pulled, /\.id\("Vw4KMF3eUUrbhBxx"\)/);
		assert.match(pulled, /const shopBotCred = credential\("Shop bot", "telegramApi"\);/);
	});
});

describe('docs: 11 editing packages', () => {
	it('edit.ts changes what it says and keeps the rest', async () => {
		const shop = path.join(work, 'shop-edit.n8np');
		cli('build', 'docs/examples/tools/agent.ts', '-o', shop);
		const { stdout, cwd } = run('editing/edit.ts', { args: [shop] });
		assert.equal(stdout, 'Shop assistant: order_total; skills: gift-wrap\nStock checker: anthropic/claude-sonnet-4-5\n');
		const before = readPackage(readFileSync(shop));
		const after = readPackage(readFileSync(path.join(cwd, 'edited.n8np')));
		const agentFile = (files: Record<string, unknown>) => Object.entries(files).find(([k, v]) => k.endsWith('/agent.json') && (v as { name: string }).name === 'Shop assistant')![1] as { tools: unknown; tasks: unknown; config: { mcpServers: unknown; subAgents: unknown } };
		const [b, a] = [agentFile(before), agentFile(after)];
		assert.deepEqual(a.tools, b.tools, 'custom tool code kept exactly');
		assert.deepEqual(a.tasks, b.tasks);
		assert.deepEqual(a.config.mcpServers, b.config.mcpServers);
		assert.deepEqual(a.config.subAgents, b.config.subAgents);
	});
});

describe('docs: 12 running locally', () => {
	it('the mocks file answers like the workflow it stands in for', async () => {
		const mocks = (await import(examplePath('workflows/agent.mocks.ts'))).default as Record<string, (input: unknown) => Promise<unknown>>;
		assert.deepEqual(await mocks.shout!({ text: 'hello' }), { shouted: 'HELLO' });
	});
});

describe('docs: 13 testing', () => {
	it('the lead-qualifier evals replay from cassettes with no network or API key', () => {
		const env = { ...process.env, OPENROUTER_API_KEY: '', N8N_API_URL: '', N8N_API_KEY: '' };
		const model = 'openrouter/google/gemini-3.1-flash-lite';
		const out = execFileSync(tsx, [path.join(root, 'src/cli.ts'), 'test', 'examples/lead-qualifier/agent.ts', '--model', model, '--judge-model', model, '--cassettes', 'replay'], { cwd: root, encoding: 'utf8', env });
		assert.match(out, /4 passed, 0 failed on openrouter\/google\/gemini-3\.1-flash-lite/);
		assert.match(out, /✔ counts working days with the tool \([\d.]+ s, \$0 replayed, tools: working_days_between, 2 replayed \/ 0 recorded\)/);
	});
});

describe('docs: 14 workers and browsers', () => {
	it('worker.ts only imports /core and returns a package, or 422 with the problems', async () => {
		const src = readFileSync(examplePath('workers/worker.ts'), 'utf8');
		assert.deepEqual([...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]), ['@subworkflow/n8n-agents-sdk/core', './order-total.tool.json']);
		const worker = (await import(examplePath('workers/worker.ts'))).default as { fetch(r: Request): Promise<Response> };
		const post = (body: unknown) => worker.fetch(new Request('https://worker.example/', { method: 'POST', body: JSON.stringify(body) }));
		const ok = await post({ name: 'Order help', instructions: 'Price orders.', skillMd: '---\nname: discounts\ndescription: Discount rules. Use when asked about discounts.\n---\n\n10% off over £100.' });
		assert.equal(ok.status, 200);
		const files = readPackage(await ok.arrayBuffer());
		const agent = Object.entries(files).find(([k]) => k.endsWith('/agent.json'))![1] as { tools: Record<string, { code: string }> };
		assert.match(agent.tools.order_total!.code, /export default new Tool\('order_total'\)/);
		assert.ok(Object.keys(files).some((f) => /^skills\/discounts-skill_\w+\/skill\.json$/.test(f)));
		const bad = await post({ name: 'Bad', instructions: 'x', skillMd: '---\nname: x\n---\nbody' });
		assert.equal(bad.status, 422);
		assert.match(await bad.text(), /skills\.x: needs a description/);
	});
});

describe('docs: 15 CLI reference', () => {
	it('lists every command and option in the CLI help', () => {
		const help = cli('--help');
		const page = readFileSync(path.join(root, 'docs/15-cli-reference.md'), 'utf8');
		const commands = [...help.matchAll(/^ {2}([a-z][a-z-]*) </gm)].map((m) => m[1]!);
		const options = [...new Set([...help.matchAll(/--[a-z-]+/g)].map((m) => m[0]))];
		assert.ok(commands.length >= 8 && options.length >= 20, 'parsed the help');
		for (const c of commands) assert.ok(page.includes(`## \`${c} `), `command ${c} missing`);
		for (const o of options) assert.ok(page.includes(`\`${o}`), `option ${o} missing`);
	});
});

describe('docs: 16 API reference', () => {
	it('names only exports that exist, in the entry it says', async () => {
		const page = readFileSync(path.join(root, 'docs/16-api-reference.md'), 'utf8');
		const named = [...page.split('## Where to start')[1]!.matchAll(/`([A-Za-z_]+)(?:\.[a-zA-Z]+)?`/g)].map((m) => m[1]!);
		const main = await import('../src/index.js');
		const core = await import('../src/core.js');
		for (const n of named) assert.ok(n in main, `${n} is not exported`);
		for (const n of ['Agent', 'validatePackage', 'createPackage', 'importPackage', 'pullPackage', 'TARGETS']) assert.ok(n in core, `${n} not in /core`);
		for (const n of ['writePulled', 'createLocalAgent', 'runEvals']) assert.ok(!(n in core), `${n} should be Node-only`);
	});
});

describe('docs: publishing', () => {
	it('the skill is in step with the docs (npm run skill:sync)', () => {
		execFileSync(tsx, [path.join(root, 'scripts/sync-skill.mts'), '--check'], { cwd: root, encoding: 'utf8' });
	});
	it('nothing private is in docs/ or skills/ (npm run docs:check)', () => {
		execFileSync(tsx, [path.join(root, 'scripts/check-docs-public.mts')], { cwd: root, encoding: 'utf8' });
	});
});
