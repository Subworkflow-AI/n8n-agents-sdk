#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import './node/host.js';

import { getHost } from './core/host.js';
import { nodeFiles } from './node/host.js';
import { archiveAgent, deleteAgent, deleteSkill, getAgentVersion, getSkill, listAgentExecutions, listAgentVersions, listSkills, publishAgent, runAgent, stopAgentExecution, unarchiveAgent, unpublishAgent, exportPackage, getAgent, importPackage, instanceFromEnv, listAgents, N8nApiError, type ImportOptions, type ImportResult, type RunStatus } from './api.js';
import { loadAgent } from './load.js';
import { createPackage, readPackage } from './package.js';
import { DEFAULT_TARGET, getTarget, TARGETS } from './targets.js';
import { formatIssues, hasErrors, validatePackage, zodIssues } from './validate.js';
import type { Issue } from './builders/context.js';

const HELP = `n8n-agents <command> [options]

Commands
  validate <agent.ts>             Build in memory and report problems
  build <agent.ts>                Write the package (.n8np)
      -o, --out <file>            Output path (default: <agent-name>.n8np next to the source)
      --config-only               Write only the builder config JSON (for the UI's Import JSON)
  push <agent.ts|package.n8np>    Validate, package and import into n8n
      --instance <name>           Use N8N_API_URL_<NAME> / N8N_API_KEY_<NAME> (default: N8N_API_URL / N8N_API_KEY)
      --project <id>              Target project (default: the API key owner's personal project)
      --conflict <policy>         fail | skip | new-version (default: new-version)
      --publish <policy>          preserve-published-state | match-source | publish-all | unpublish-all
      --credentials <mode>        must-preexist | create-stub | create-with-values (default: must-preexist)
      --match <mode>              Credential matching: name-and-type | id-only | type-only (default: name-and-type)
      --dry-run                   Validate and package, but don't import
  dev <agent.ts>                  Chat with the agent locally (reloads when the source changes)
      --model <id>                Model to run with (default: N8N_AGENTS_DEV_MODEL, then the agent's model),
                                  e.g. openrouter/google/gemini-3.1-flash-lite; needs that provider's API key
      -m, --message <text>        Send one message and exit (add --json for a machine-readable result)
      --mocks <file>              Tool mocks (default: <agent>.mocks.ts next to the agent)
      --no-mocks                  Ignore the mocks file
      --approve <ask|yes|no>      Tools that need approval: ask (default in a terminal), always run, or always deny
      --sandbox                   Run custom tools under n8n's sandbox rules (no network/Node APIs, 5 s per call)
      --no-watch                  Don't reload on file changes
      --remote                    Run workflow tools on n8n (--instance/--project pick where): deploys a dev bridge
                                  webhook and the agent's packaged workflows, published. Dev instances only
  test <agent.ts>                 Run the agent locally over its eval cases and score them (exit 1 on failures)
      --evals <file>              Eval suite (default: <agent>.evals.ts next to the agent)
      --model <id>                Model to run with (as for dev); --judge-model <id> for LLM-judged evals
      --filter <text>             Only cases whose name contains this
      --concurrency <n>           Cases at a time (default 3)
      --cassettes <mode>          record | replay | auto: save model/judge calls per case in <agent>.cassettes/ and
                                  replay them (replay needs no network or API key)
      --cassette-dir <dir>        Where cassettes live
      --remote, --mocks, --no-mocks, --sandbox, --json   As for dev
  pull <agentId|package.n8np>     Turn an agent on n8n (or a package file) into SDK source
      -o, --out <dir>             Where to write (default: ./<agent-name>)
      --instance <name>           For an agent ID: which instance to export from
      --force                     Overwrite a non-empty directory
  inspect <package.n8np>          List a package's files and validate its agents
  list                            List the agents on n8n (n8n 3.3+; the API key needs agent:list)
      --instance <name>, --project <id>, --json
  get <agentId>                   Print an agent's details and config as JSON (n8n 3.3+)
      --instance <name>
  delete <agentId>                Delete an agent on n8n right away, even if published (n8n 3.3+)
      --instance <name>
  publish <agentId>               Publish an agent's draft on n8n (n8n 3.4.1+; agent:publish)
      --version-id <id>           Publish this saved version instead of the draft
      --instance <name>
  unpublish <agentId>             Stop the published version (n8n 3.4.1+; agent:unpublish)
      --instance <name>
  archive <agentId>               Archive an agent; unarchive restores it (n8n 3.4.1+; agent:delete)
      --instance <name>
  unarchive <agentId>             Restore an archived agent, unpublished
      --instance <name>
  run <agentId> -m <text>         Run the published agent on n8n and print its answer; its tools really run (n8n 3.5+;
                                  agent:execute). Exits 1 if the run fails
      --session <id>              Continue this session
      --instance <name>, --json
  stop <agentId> <executionId>    Stop a run (n8n 3.5+; agent:execute)
      --instance <name>
  executions <agentId>            List an agent's runs, newest first (n8n 3.5+; agent:read)
      --session <id>, --status <running|success|error|cancelled|interrupted|awaiting>
      --limit <n>                 How many (default 20)
      --instance <name>, --json
  versions <agentId>              List an agent's saved versions (n8n 3.5+; agent:read)
      --version-id <id>           Print this version's config, tools and skills as JSON instead
      --limit <n>                 How many (default 20)
      --instance <name>, --json
  skills                          List the skills on n8n (n8n 3.6+; the API key needs skill:list)
      --instance <name>, --project <id>, --json
  get-skill <skillId>             Print a skill and its files as JSON (n8n 3.6+; skill:read)
      --instance <name>
  delete-skill <skillId>          Delete a skill no agent uses (n8n 3.6+; skill:delete)
      --instance <name>
  describe-tool <tool.ts>         Print a custom tool's { code, descriptor } as JSON, for CustomTool.fromSource()
                                  where tools can't be run (Workers, browsers)

Options
  --strict                        Treat warnings as errors
  --env <file>                    Load environment variables from this file (default: ./.env if present)
`;

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		out: { type: 'string', short: 'o' },
		'config-only': { type: 'boolean' },
		instance: { type: 'string' },
		project: { type: 'string' },
		'version-id': { type: 'string' },
		session: { type: 'string' },
		status: { type: 'string' },
		limit: { type: 'string' },
		conflict: { type: 'string' },
		publish: { type: 'string' },
		credentials: { type: 'string' },
		match: { type: 'string' },
		'dry-run': { type: 'boolean' },
		strict: { type: 'boolean' },
		env: { type: 'string' },
		model: { type: 'string' },
		message: { type: 'string', short: 'm' },
		mocks: { type: 'string' },
		json: { type: 'boolean' },
		'no-watch': { type: 'boolean' },
		remote: { type: 'boolean' },
		'no-mocks': { type: 'boolean' },
		force: { type: 'boolean' },
		evals: { type: 'string' },
		'judge-model': { type: 'string' },
		filter: { type: 'string' },
		concurrency: { type: 'string' },
		approve: { type: 'string' },
		sandbox: { type: 'boolean' },
		cassettes: { type: 'string' },
		'cassette-dir': { type: 'string' },
		help: { type: 'boolean', short: 'h' },
	},
});

const [command, input] = positionals;

function report(issues: Issue[]) {
	if (issues.length) console.error(formatIssues(issues));
	const failed = hasErrors(issues) || (values.strict && issues.some((i) => i.level === 'warning'));
	if (failed) {
		console.error(`\nFailed: ${issues.filter((i) => i.level === 'error').length} error(s), ${issues.filter((i) => i.level === 'warning').length} warning(s)`);
		process.exit(1);
	}
}

async function compile(file: string) {
	const { agent, baseDir } = await loadAgent(file);
	const pkg = await agent.build({ baseDir });
	const issues = validatePackage(pkg);
	return { pkg, issues, baseDir };
}

function summarise(pkg: Awaited<ReturnType<typeof compile>>['pkg']) {
	for (const a of pkg.agents)
		console.log(
			`  ${a.name} (${a.id}): ${Object.keys(a.tools).length} custom tool(s), ${Object.keys(a.skills).length} skill(s), ` +
				`${Object.keys(a.tasks).length} schedule(s), ${a.workflows.length} workflow(s), ${a.credentials.size} credential(s)`,
		);
}

function printImport(result: ImportResult) {
	for (const a of result.agents ?? []) {
		const pub = a.publishing ? `, publishing ${a.publishing.state}${a.publishing.blockedReason ? ` (${a.publishing.blockedReason})` : ''}` : '';
		console.log(`  agent ${a.name} → ${a.localId}: ${a.status}${pub}`);
		for (const c of a.channels ?? []) console.log(`    channel ${c.type}: ${c.status}${c.reason ? ` (${c.reason})` : ''}${c.setupUrl ? ` ${c.setupUrl}` : ''}`);
	}
	for (const w of (result.workflows ?? []) as { name?: string; localId?: string; status?: string; publishing?: { state: string; blockedReason?: string } }[])
		console.log(`  workflow ${w.name} → ${w.localId}: ${w.status}${w.publishing ? `, publishing ${w.publishing.state}${w.publishing.blockedReason ? ` (${w.publishing.blockedReason})` : ''}` : ''}`);
	const creds = Object.entries(result.credentials ?? {}).filter(([, ids]) => ids.length);
	if (creds.length) console.log(`  credentials: ${creds.map(([k, ids]) => `${k} ${ids.length}`).join(', ')}`);
}

async function main() {
	if (values.help || !command) return console.log(HELP);
	const envFile = values.env ?? (existsSync('.env') ? '.env' : undefined);
	if (envFile) process.loadEnvFile(envFile);
	if (command === 'list') {
		const agents = await listAgents(instanceFromEnv(values.instance), { ...(values.project && { projectId: values.project }) });
		if (values.json) return console.log(JSON.stringify(agents, null, 2));
		for (const a of agents)
			console.log(`${a.id}  ${a.activeVersionId ? 'published  ' : 'unpublished'}${a.isArchived ? ' archived' : ''}  ${a.name}${values.project ? '' : `  (project ${a.projectId})`}`);
		console.log(`${agents.length} agent(s)`);
		return;
	}
	if (command === 'skills') {
		const skills = await listSkills(instanceFromEnv(values.instance), { ...(values.project && { projectId: values.project }) });
		if (values.json) return console.log(JSON.stringify(skills, null, 2));
		for (const s of skills) console.log(`${s.id}  v${s.latestVersion}  ${s.name}  (${s.scope === 'instance' ? 'instance' : `project ${s.projectId}`}, ${s.source})`);
		console.log(`${skills.length} skill(s)`);
		return;
	}
	if (!input) {
		const agentCommands = ['get', 'delete', 'publish', 'unpublish', 'archive', 'unarchive', 'run', 'stop', 'executions', 'versions'];
		throw new Error(`${command}: missing ${agentCommands.includes(command) ? 'agent ID' : command.endsWith('-skill') ? 'skill ID' : 'file argument'}`);
	}
	const limit = values.limit === undefined ? 20 : Number(values.limit);
	if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a positive whole number');
	/** These routes answer 404 for an unknown ID, and so does an n8n that doesn't have them. */
	const since35 = (what: string) => (e: unknown) => {
		if (e instanceof N8nApiError && e.status === 404) throw new Error(`No ${what} on this instance, or no ${command} route (it needs n8n 3.5 or later)`);
		throw e;
	};

	switch (command) {
		case 'validate': {
			const { pkg, issues } = await compile(input);
			report(issues);
			console.log(`Valid for ${pkg.target}:`);
			summarise(pkg);
			return;
		}
		case 'build': {
			const { pkg, issues, baseDir } = await compile(input);
			report(issues);
			const root = pkg.agents[0]!;
			const base = root.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
			if (values['config-only']) {
				const out = values.out ?? path.join(baseDir, `${base}.json`);
				writeFileSync(out, JSON.stringify(root.config, null, 2));
				console.log(`Wrote ${out} (builder config only: custom tools, schedules and agent-only skills are not included)`);
				return;
			}
			const out = values.out ?? path.join(baseDir, `${base}.n8np`);
			writeFileSync(out, createPackage(pkg));
			console.log(`Wrote ${out} for ${pkg.target}:`);
			summarise(pkg);
			return;
		}
		case 'push': {
			let pkgBytes: Uint8Array;
			if (input.endsWith('.n8np')) pkgBytes = readFileSync(input);
			else {
				const { pkg, issues } = await compile(input);
				report(issues);
				summarise(pkg);
				pkgBytes = createPackage(pkg);
			}
			if (values['dry-run']) return console.log(`Dry run: package is ${pkgBytes.length} bytes, not imported.`);
			const instance = instanceFromEnv(values.instance);
			const options: ImportOptions = {
				conflictPolicy: (values.conflict ?? 'new-version') as ImportOptions['conflictPolicy'],
				credentialMissingMode: (values.credentials ?? 'must-preexist') as ImportOptions['credentialMissingMode'],
				credentialMatchingMode: (values.match ?? 'name-and-type') as ImportOptions['credentialMatchingMode'],
				...(values.project && { projectId: values.project }),
				...(values.publish && { publishingPolicy: values.publish as ImportOptions['publishingPolicy'] }),
			};
			console.log(`Importing into ${new URL(instance.apiUrl).host} (${options.conflictPolicy})…`);
			printImport(await importPackage(instance, pkgBytes, options));
			return;
		}
		case 'dev': {
			const { runDev } = await import('./dev/command.js');
			await runDev({
				file: input,
				model: values.model,
				message: values.message,
				mocks: values['no-mocks'] ? false : values.mocks,
				json: values.json,
				watch: !values['no-watch'],
				...(values.approve && { approve: values.approve as 'ask' | 'yes' | 'no' }),
				sandbox: values.sandbox,
				...(values.remote && { remote: { instance: instanceFromEnv(values.instance), projectId: values.project } }),
			});
			return;
		}
		case 'test': {
			const { runTest } = await import('./evals-command.js');
			await runTest({
				file: input,
				evals: values.evals,
				model: values.model,
				judgeModel: values['judge-model'],
				filter: values.filter,
				concurrency: values.concurrency ? Number(values.concurrency) : undefined,
				mocks: values['no-mocks'] ? false : values.mocks,
				json: values.json,
				sandbox: values.sandbox,
				...(values.cassettes && { cassettes: values.cassettes as 'record' | 'replay' | 'auto' }),
				cassetteDir: values['cassette-dir'],
				...(values.remote && { remote: { instance: instanceFromEnv(values.instance), projectId: values.project } }),
			});
			return;
		}
		case 'pull': {
			const { pullPackage } = await import('./pull.js');
			const { writePulled } = await import('./node/pull.js');
			let files: Record<string, unknown>;
			if (input.endsWith('.n8np')) files = readPackage(readFileSync(input));
			else {
				const instance = instanceFromEnv(values.instance);
				const exportAgents = async (ids: string[]) => readPackage(await exportPackage(instance, { agentIds: ids, dependencyPolicy: 'include-in-package' }));
				files = await exportAgents([input]);
				// Sub-agents are only referenced; export again with them so they come along as source too.
				const missing = ((files['manifest.json'] as { requirements?: { agents?: { id: string }[] } }).requirements?.agents ?? []).map((a) => a.id);
				if (missing.length) files = await exportAgents([input, ...missing]);
			}
			const result = pullPackage(files, { rootAgentId: input.endsWith('.n8np') ? undefined : input });
			const rootName = (Object.entries(files).find(([p]) => p.endsWith(`-${result.rootAgentId}/agent.json`))?.[1] as { name?: string } | undefined)?.name ?? result.rootAgentId;
			const out = values.out ?? rootName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
			writePulled(out, result, { force: values.force });
			console.log(`Wrote ${result.files.length} file(s) to ${out}/:`);
			for (const f of result.files) console.log(`  ${f.path}`);
			for (const n of result.notes) console.log(`  note: ${n}`);
			console.log(`Next: n8n-agents validate ${path.join(out, 'agent.ts')}`);
			return;
		}
		case 'get': {
			const agent = await getAgent(instanceFromEnv(values.instance), input);
			if (!agent) throw new Error(`No agent ${input} on this instance (or the API key can't see it)`);
			console.log(JSON.stringify(agent, null, 2));
			return;
		}
		case 'delete': {
			const deleted = await deleteAgent(instanceFromEnv(values.instance), input);
			if (!deleted) throw new Error(`No agent ${input} on this instance (or the API key can't see it)`);
			console.log(`Deleted ${deleted.name} (${deleted.id})`);
			return;
		}
		case 'publish':
		case 'unpublish':
		case 'archive':
		case 'unarchive': {
			const instance = instanceFromEnv(values.instance);
			const run = {
				publish: () => publishAgent(instance, input, { ...(values['version-id'] && { versionId: values['version-id'] }) }),
				unpublish: () => unpublishAgent(instance, input),
				archive: () => archiveAgent(instance, input),
				unarchive: () => unarchiveAgent(instance, input),
			}[command];
			const agent = await run().catch((e: unknown) => {
				// Before 3.4.1 the route itself is missing, so a 404 is either that or a wrong ID.
				if (e instanceof N8nApiError && e.status === 404) throw new Error(`No agent ${input} on this instance, or no ${command} route (it needs n8n 3.4.1 or later)`);
				throw e;
			});
			console.log(`${{ publish: 'Published', unpublish: 'Unpublished', archive: 'Archived', unarchive: 'Unarchived' }[command]} ${agent.name} (${agent.id})`);
			return;
		}
		case 'run': {
			if (!values.message) throw new Error('run: pass the message with -m');
			const run = await runAgent(instanceFromEnv(values.instance), input, values.message, { ...(values.session && { sessionId: values.session }) }).catch(
				since35(`agent ${input}${values.session ? ` or session ${values.session}` : ''}`),
			);
			if (values.json) console.log(JSON.stringify(run, null, 2));
			else {
				console.log(run.response);
				const { totalTokens, cost } = run.usage;
				console.error(`\n${run.status}${run.error ? `: ${run.error}` : ''}  session ${run.sessionId}  execution ${run.executionId}${totalTokens === null ? '' : `  ${totalTokens} tokens`}${cost === null ? '' : `  $${cost}`}`);
			}
			if (run.status !== 'success') process.exitCode = 1;
			return;
		}
		case 'stop': {
			const executionId = positionals[2];
			if (!executionId) throw new Error('stop: missing execution ID');
			const { status } = await stopAgentExecution(instanceFromEnv(values.instance), input, executionId).catch(since35(`execution ${executionId} of agent ${input}`));
			console.log(status === 'cancel_requested' ? `Stopping ${executionId}` : `${executionId} is not running (${status})`);
			return;
		}
		case 'executions': {
			const rows = await listAgentExecutions(instanceFromEnv(values.instance), input, {
				limit,
				...(values.session && { sessionId: values.session }),
				...(values.status && { status: values.status as RunStatus }),
			}).catch(since35(`agent ${input}`));
			if (values.json) return console.log(JSON.stringify(rows, null, 2));
			for (const r of rows) console.log(`${r.executionId}  ${r.status}  ${r.createdAt}  session ${r.sessionId}${r.source ? `  ${r.source}` : ''}`);
			console.log(`${rows.length} run(s)${rows.length === limit ? ' (there may be more: --limit)' : ''}`);
			return;
		}
		case 'versions': {
			const instance = instanceFromEnv(values.instance);
			if (values['version-id']) {
				const version = await getAgentVersion(instance, input, values['version-id']);
				if (!version) throw new Error(`No version ${values['version-id']} of agent ${input} on this instance, or no versions route (it needs n8n 3.5 or later)`);
				return console.log(JSON.stringify(version, null, 2));
			}
			const rows = await listAgentVersions(instance, input, { limit }).catch(since35(`agent ${input}`));
			if (values.json) return console.log(JSON.stringify(rows, null, 2));
			for (const v of rows) console.log(`${v.versionId}  ${v.createdAt}  ${v.author}${v.isActive ? '  published' : ''}${v.isCurrent ? '  current' : ''}${v.name ? `  ${v.name}` : ''}`);
			console.log(`${rows.length} version(s)${rows.length === limit ? ' (there may be more: --limit)' : ''}`);
			return;
		}
		case 'get-skill': {
			const skill = await getSkill(instanceFromEnv(values.instance), input);
			if (!skill) throw new Error(`No skill ${input} on this instance (or the API key can't see it)`);
			console.log(JSON.stringify(skill, null, 2));
			return;
		}
		case 'delete-skill': {
			if (!(await deleteSkill(instanceFromEnv(values.instance), input))) throw new Error(`No skill ${input} on this instance (or the API key can't see it)`);
			console.log(`Deleted skill ${input}`);
			return;
		}
		case 'describe-tool': {
			const files = nodeFiles(path.dirname(path.resolve(input)));
			const name = path.basename(input);
			const code = readFileSync(input, 'utf8');
			const { descriptor } = await getHost().describeTool!(files, name);
			const out = JSON.stringify({ code, descriptor }, null, 2);
			if (values.out) {
				writeFileSync(values.out, `${out}\n`);
				console.error(`Wrote ${values.out} (tool "${descriptor.name}")`);
			} else console.log(out);
			return;
		}
		case 'inspect': {
			const files = readPackage(readFileSync(input));
			const issues: Issue[] = [];
			const version = (files['manifest.json'] as { sourceN8nVersion?: string } | undefined)?.sourceN8nVersion;
			const targetName = version && `n8n@${version}` in TARGETS ? `n8n@${version}` : DEFAULT_TARGET;
			console.log(`Package from n8n ${version ?? '?'}; checking against ${targetName}`);
			const { schema } = getTarget(targetName);
			for (const [p, content] of Object.entries(files)) {
				console.log(`  ${p}`);
				if (p.endsWith('/agent.json')) {
					const r = schema.packageAgent.safeParse(content);
					if (!r.success) issues.push(...zodIssues(r.error, p));
				}
				if (p.endsWith('/skill.json')) {
					const r = schema.skillEntry.safeParse(content);
					if (!r.success) issues.push(...zodIssues(r.error, p));
				}
				if (p === 'manifest.json') {
					const r = schema.manifest.safeParse(content);
					if (!r.success) issues.push(...zodIssues(r.error, p));
				}
			}
			report(issues);
			console.log('Valid package.');
			return;
		}
		default:
			throw new Error(`Unknown command "${command}"\n\n${HELP}`);
	}
}

main().catch((err: unknown) => {
	if (err instanceof N8nApiError) console.error(`${err.message}\n${JSON.stringify(err.body, null, 2)}`);
	else console.error(err instanceof Error ? err.message : err);
	process.exit(1);
});
