/**
 * `pull`: turn an n8n package (.n8np) back into SDK source: agent.ts (builder calls), instructions.md, tools/*.ts,
 * `skills/<name>/SKILL.md` (+ references), workflows/*.json. IDs (agent, skills, schedules) are kept so a later push
 * updates the same objects; credentials become `credential(name, type)` (matched by name and type on push).
 * Anything the builder has no method for goes into `.raw({...})`, so the rebuilt config matches the package.
 */

import type { AgentConfig, Integration, McpServer, ToolRef } from './schema/config.js';
import type { CustomToolBody, SkillBody, TaskBody } from './schema/package.js';
import { DEFAULT_TARGET, getTarget, TARGETS } from './targets.js';
import { agentSlug, skillSlug } from './util/ids.js';
import { checkPackageFormat } from './util/package-format.js';

type Json = Record<string, unknown>;
type PackageAgentFile = {
	id: string;
	name: string;
	config: AgentConfig;
	availableInMCP: boolean;
	skills?: Record<string, SkillBody>;
	tools: Record<string, CustomToolBody>;
	tasks: Record<string, TaskBody>;
};
type CredentialInfo = { name: string; type: string };

export type PulledFile = { path: string; content: string };
export type PullResult = { files: PulledFile[]; rootAgentId: string; notes: string[] };

const AI_GATEWAY_ID = '__AI_GATEWAY_MANAGED__';

/** A TypeScript literal for a JSON value, indented to `depth` tabs. Everything interpolated into source goes through these. */
const lit = (v: unknown, depth = 1) => JSON.stringify(v, null, '\t').replace(/\n/g, `\n${'\t'.repeat(depth)}`);
const str = (s: string) => JSON.stringify(String(s));
const RESERVED = new Set(
	'break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await'.split(' '),
);
/** An object key: bare if it's a plain identifier, quoted otherwise. */
const key = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k));
const num = (n: unknown, what: string) => {
	if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`pull: ${what} is not a number`);
	return String(n);
};
const bool = (b: unknown, what: string) => {
	if (typeof b !== 'boolean') throw new Error(`pull: ${what} is not a boolean`);
	return String(b);
};
/** A safe file-name part: letters, digits, "_" and "-" only. */
const safeRefPart = (s: string) => s.replace(/[^A-Za-z0-9_. -]+/g, '-').replace(/^\.+/, '_') || 'file';
const safeName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
const ident = (name: string, taken: Set<string>) => {
	let base = name.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ? c.toUpperCase() : '')).replace(/^[^A-Za-z_]+/, '');
	base = (base[0]?.toLowerCase() ?? 'a') + base.slice(1) || 'agent';
	if (RESERVED.has(base)) base = `${base}Agent`;
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}${n}`;
	taken.add(id);
	return id;
};

/** Read a package's files into the pieces pull needs. */
function readParts(files: Record<string, unknown>) {
	const manifest = (files['manifest.json'] ?? {}) as {
		sourceN8nVersion?: string;
		agents?: { id: string; target: string }[];
		requirements?: { credentials?: { id: string; name: string; type: string }[] };
	};
	const agents = (manifest.agents ?? []).map((e) => files[`${e.target}/agent.json`] as PackageAgentFile).filter(Boolean);
	// Null-prototype maps, and IDs checked before insertion: a "__proto__" key must not slip past validation.
	const ID = /^[A-Za-z0-9_-]+$/;
	const bad: string[] = [];
	const skills: Record<string, SkillBody> = Object.create(null);
	for (const [p, body] of Object.entries(files))
		if (p.endsWith('/skill.json')) {
			const e = body as { id: string; skill: SkillBody };
			if (typeof e.id === 'string' && ID.test(e.id) && e.id !== '__proto__') skills[e.id] = e.skill;
			else bad.push(`skill id ${JSON.stringify(e.id)}`);
		}
	for (const a of agents)
		for (const [id, body] of Object.entries(a.skills ?? {}))
			if (ID.test(id) && id !== '__proto__') skills[id] = body;
			else bad.push(`skill id ${JSON.stringify(id)}`);
	const workflows: Record<string, Json> = Object.create(null);
	for (const [p, body] of Object.entries(files))
		if (p.endsWith('/workflow.json')) {
			const id = (body as { id?: unknown }).id;
			if (typeof id === 'string' && ID.test(id) && id !== '__proto__') workflows[id] = body as Json;
			else bad.push(`workflow id ${JSON.stringify(id)}`);
		}
	const credentials = new Map<string, CredentialInfo>((manifest.requirements?.credentials ?? []).map((c) => [c.id, { name: c.name, type: c.type }]));
	return { manifest, agents, skills, workflows, credentials, bad };
}

/**
 * Generate source for the agents in a package. `rootAgentId`: which agent is the default export (default: the one
 * no other packaged agent delegates to).
 */
export function pullPackage(files: Record<string, unknown>, options: { rootAgentId?: string } = {}): PullResult {
	const { manifest, agents, skills, workflows, credentials, bad } = readParts(files);
	checkPackageFormat(manifest as { packageFormatVersion?: unknown });
	if (!agents.length) throw new Error('The package has no agents');
	// Validate before turning anything into code or file names: the schemas pin down IDs, paths and value types.
	const { schema } = getTarget(manifest.sourceN8nVersion && `n8n@${manifest.sourceN8nVersion}` in TARGETS ? `n8n@${manifest.sourceN8nVersion}` : DEFAULT_TARGET);
	const problems: string[] = [...bad];
	for (const a of agents) {
		const r = schema.packageAgent.safeParse(a);
		if (!r.success) problems.push(...r.error.issues.map((i) => `agent ${String(a.id)}: ${i.path.join('.')}: ${i.message}`));
	}
	for (const [id, body] of Object.entries(skills)) {
		const r = schema.skillBody.safeParse(body);
		if (!r.success || !/^[A-Za-z0-9_-]+$/.test(id)) problems.push(`skill ${id}: ${r.success ? 'bad id' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
	}
	for (const [id, wf] of Object.entries(workflows)) {
		const r = schema.workflowFile.safeParse(wf);
		if (!r.success || !/^[A-Za-z0-9_-]+$/.test(id)) problems.push(`workflow ${id}: ${r.success ? 'bad id' : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
	}
	if (problems.length) throw new Error(`The package doesn't validate, so it won't be turned into code:\n- ${problems.slice(0, 20).join('\n- ')}`);
	const notes: string[] = [];
	const out: PulledFile[] = [];
	const imports = new Set<string>(['Agent']);
	const taken = new Set<string>(['shared']);
	const header: string[] = [];

	const delegated = new Set(agents.flatMap((a) => (a.config.subAgents?.agents ?? []).map((s) => s.agentId)));
	const root = agents.find((a) => a.id === options.rootAgentId) ?? agents.find((a) => !delegated.has(a.id)) ?? agents[0]!;
	const target = manifest.sourceN8nVersion && `n8n@${manifest.sourceN8nVersion}` in TARGETS ? `n8n@${manifest.sourceN8nVersion}` : undefined;
	if (manifest.sourceN8nVersion && !target) notes.push(`package is from n8n ${manifest.sourceN8nVersion}, which has no SDK target: using the default`);

	// Credentials: by name + type; the derived ID is matched on push (credentialMatchingMode=name-and-type).
	const credVars = new Map<string, string>();
	const cred = (id: string | undefined, typeHint?: string, nameHint?: string): string | undefined => {
		if (id === undefined) return undefined;
		if (id === '') return "''"; // not set yet in n8n
		if (id === AI_GATEWAY_ID) return imports.add('AI_GATEWAY'), 'AI_GATEWAY';
		if (id === 'managed') return imports.add('MANAGED'), 'MANAGED';
		const info = credentials.get(id) ?? (typeHint && nameHint ? { name: nameHint, type: typeHint } : undefined);
		if (!info) {
			notes.push(`credential ${id} is not described in the package: kept as credential("unknown-${id}", "unknown", { id })`);
			imports.add('credential');
			return `credential(${str(`unknown-${id}`)}, 'unknown', { id: ${str(id)} })`;
		}
		const key = `${info.type}\0${info.name}`;
		if (!credVars.has(key)) {
			imports.add('credential');
			const v = ident(`${info.name} cred`, taken);
			credVars.set(key, v);
			header.push(`const ${v} = credential(${str(info.name)}, ${str(info.type)});`);
		}
		return credVars.get(key)!;
	};
	const modelRef = (m: { model: string; credential: string }) => `{ model: ${str(m.model)}, credential: ${cred(m.credential)} }`;

	const workflowFiles = new Map<string, string>();
	const wfVar = (id: string) => {
		if (!workflowFiles.has(id)) {
			const wf = workflows[id]!;
			const file = `workflows/${safeName(skillSlug(String(wf.name)))}-${safeName(id)}.json`;
			const v = ident(`${wf.name} workflow`, taken);
			workflowFiles.set(id, v);
			// workflowTool accepts plain workflow JSON; only the fields n8n keeps are written.
			const { id: wid, name, nodes, connections, settings } = wf;
			out.push({ path: file, content: `${JSON.stringify({ id: wid, name, nodes, connections, settings }, null, '\t')}\n` });
			header.push(`import ${v} from ${str(`./${file}`)} with { type: 'json' };`);
		}
		return workflowFiles.get(id)!;
	};

	const toolFile = new Map<string, string>();
	const agentVars = new Map<string, string>();
	const blocks: string[] = [];

	const emitAgent = (a: PackageAgentFile): string => {
		if (agentVars.has(a.id)) return agentVars.get(a.id)!;
		agentVars.set(a.id, '');
		// Sub-agents first, so they can be referenced.
		for (const s of a.config.subAgents?.agents ?? []) {
			const child = agents.find((x) => x.id === s.agentId);
			if (child && !agentVars.get(child.id)) emitAgent(child);
		}
		const isRoot = a === root;
		const v = ident(a.name, taken);
		agentVars.set(a.id, v);
		const c = { ...a.config } as Json & AgentConfig;
		const chain: string[] = [];
		const done = (...keys: string[]) => keys.forEach((k) => delete c[k]);

		chain.push(`.id(${str(a.id)})`);
		if (target) chain.push(`.target(${str(target)})`);
		done('name');
		if (c.description !== undefined) chain.push(`.description(${str(c.description)})`), done('description');
		if (c.model !== undefined) {
			const credArg = cred(c.credential);
			chain.push(`.model(${str(c.model)}${credArg ? `, ${credArg}` : ''})`);
			done('model', 'credential');
		}
		const instrFile = isRoot ? 'instructions.md' : `${safeName(agentSlug(a.name))}.instructions.md`;
		out.push({ path: instrFile, content: c.instructions });
		imports.add('file');
		chain.push(`.instructions(file(${str(`./${instrFile}`)}))`);
		done('instructions');
		if (c.personalisation) {
			const { icon, gradient } = c.personalisation;
			chain.push(`.icon(${str(icon)}${gradient ? `, ${lit(gradient)}` : ''})`);
			done('personalisation');
		}

		// Memory: the builder covers enabled/storage/observational/episodic; anything else stays raw.
		if (c.memory && c.memory.storage === 'n8n') {
			const m = c.memory;
			const parts: string[] = [];
			if (m.enabled !== true) parts.push(`enabled: ${bool(m.enabled, 'memory.enabled')}`);
			const om = m.observationalMemory;
			if (om) {
				if (om.enabled === true) {
					const { enabled: _e, observerModel, reflectorModel, ...rest } = om;
					const fields = [...Object.entries(rest).map(([k, val]) => `${key(k)}: ${lit(val, 2)}`), ...(observerModel ? [`observerModel: ${modelRef(observerModel)}`] : []), ...(reflectorModel ? [`reflectorModel: ${modelRef(reflectorModel)}`] : [])];
					parts.push(fields.length ? `observational: { ${fields.join(', ')} }` : 'observational: true');
				} else notes.push(`${a.name}: observational memory settings with enabled: ${om.enabled} kept in .raw()`);
			}
			const em = m.episodicMemory;
			if (em) {
				if (em.enabled === false) parts.push('episodic: false');
				else {
					const { enabled: _e, credential: ec, reflectorModel, ...rest } = em;
					const fields = [`credential: ${cred(ec)}`, ...Object.entries(rest).map(([k, val]) => `${key(k)}: ${lit(val, 2)}`), ...(reflectorModel ? [`reflectorModel: ${modelRef(reflectorModel)}`] : [])];
					parts.push(`episodic: { ${fields.join(', ')} }`);
				}
			}
			if (!om || om.enabled === true) {
				chain.push(`.memory(${parts.length ? `{ ${parts.join(', ')} }` : ''})`);
				done('memory');
			}
		}

		for (const t of c.tools ?? []) chain.push(`.tool(${toolCall(t, a)})`);
		done('tools');

		for (const s of c.skills ?? []) {
			const body = Object.hasOwn(skills, s.id) ? skills[s.id] : undefined;
			if (!body) {
				imports.add('Skill');
				chain.push(`.skill(Skill.existing(${str(s.id)}))`);
				continue;
			}
			const dir = `skills/${safeName(skillSlug(body.name))}`;
			const fm = (k: string, val: string) => `${k}: ${/^[\w .,()/-]*$/.test(val) && val.trim() === val ? val : JSON.stringify(val)}`;
			out.push({ path: `${dir}/SKILL.md`, content: `---\n${fm('name', body.name)}\n${fm('description', body.description)}\n---\n\n${body.instructions}\n` });
			// Files a folder can't carry back (binary, or a name that isn't safe on disk) are written into the source.
			const inline: string[] = [];
			for (const r of body.references ?? []) {
				const safe = r.path.split('/').map(safeRefPart).join('/');
				if (r.isBinary) {
					imports.add('base64');
					inline.push(`.file(${str(r.path)}, base64(${str(r.content)}))`);
				} else if (safe !== r.path && !r.path.startsWith('references/')) inline.push(`.file(${str(r.path)}, ${str(r.content)})`);
				else out.push({ path: `${dir}/${safe}`, content: r.content });
			}
			imports.add('skill');
			chain.push(`.skill(skill(${str(`./${dir}`)}).id(${str(s.id)})${inline.join('')})`);
		}
		done('skills');

		for (const t of c.tasks ?? []) {
			const body = Object.hasOwn(a.tasks, t.id) ? a.tasks[t.id] : undefined;
			if (!body) {
				notes.push(`${a.name}: schedule ${t.id} has no body in the package, kept in .raw()`);
				continue;
			}
			imports.add('Task');
			const objective = body.objective.length > 200 || body.objective.includes('\n') ? lit(body.objective, 2) : str(body.objective);
			chain.push(
				`.task(new Task(${str(body.name)}).id(${str(t.id)}).cron(${str(body.cronExpression)}${body.timezone ? `, ${str(body.timezone)}` : ''}).objective(${objective})${bool(t.enabled, 'task.enabled') === 'true' ? '' : '.enabled(false)'})`,
			);
		}
		if ((c.tasks ?? []).every((t) => Object.hasOwn(a.tasks, t.id))) done('tasks');

		for (const i of c.integrations ?? []) chain.push(`.channel(${channelCall(i)})`);
		done('integrations');
		for (const s of c.mcpServers ?? []) chain.push(`.mcp(${mcpCall(s)})`);
		done('mcpServers');
		for (const vs of c.vectorStores ?? []) {
			const { credential: vc, embedding, ...rest } = vs;
			const fields = Object.entries(rest).map(([k, val]) => `${key(k)}: ${JSON.stringify(val)}`);
			chain.push(`.vectorStore({ ${[...fields, `credential: ${cred(vc)}`, `embedding: ${modelRef(embedding)}`].join(', ')} })`);
		}
		done('vectorStores');

		if (c.subAgents) {
			const sa = c.subAgents;
			for (const s of sa.agents ?? []) {
				const child = agents.find((x) => x.id === s.agentId);
				const opts = [s.useWhen !== undefined && `useWhen: ${str(s.useWhen)}`, s.enabled !== undefined && `enabled: ${bool(s.enabled, 'subAgent.enabled')}`].filter(Boolean);
				chain.push(`.subAgent(${child ? agentVars.get(child.id) : str(s.agentId)}${opts.length ? `, { ${opts.join(', ')} }` : ''})`);
			}
			if (sa.maxChildren !== undefined) chain.push(`.maxSubAgents(${num(sa.maxChildren, 'maxChildren')})`);
			if (sa.modelsByDifficulty)
				chain.push(`.subAgentModels({ ${Object.entries(sa.modelsByDifficulty).map(([k, m]) => `${key(k)}: ${modelRef(m!)}`).join(', ')} })`);
			done('subAgents');
		}

		if (c.config) {
			const rc = { ...c.config };
			if (rc.reasoning) chain.push(`.reasoning(${str(rc.reasoning)})`);
			if (rc.promptCaching) chain.push(`.promptCaching(${rc.promptCaching.enabled && Object.keys(rc.promptCaching).length === 1 ? '' : lit(rc.promptCaching, 2)})`);
			if (rc.webSearch) {
				const { enabled, credential: wc, ...ws } = rc.webSearch;
				if (!enabled && wc === undefined && !Object.keys(ws).length) chain.push('.webSearch(false)');
				else if (enabled) {
					const fields = [...Object.entries(ws).map(([k, val]) => `${key(k)}: ${str(String(val))}`), ...(wc !== undefined ? [`credential: ${cred(wc)}`] : [])];
					chain.push(`.webSearch(${fields.length ? `{ ${fields.join(', ')} }` : ''})`);
				} else notes.push(`${a.name}: disabled web search with settings kept in .raw()`);
			}
			if (rc.toolCallConcurrency !== undefined) chain.push(`.toolCallConcurrency(${num(rc.toolCallConcurrency, 'toolCallConcurrency')})`);
			if (rc.maxIterations !== undefined) chain.push(`.maxIterations(${num(rc.maxIterations, 'maxIterations')})`);
			if (rc.sandboxEgress !== undefined) chain.push(`.sandboxEgress(${bool(rc.sandboxEgress, 'sandboxEgress')})`);
			if (rc.responsesApiEnabled !== undefined) chain.push(`.responsesApi(${bool(rc.responsesApiEnabled, 'responsesApiEnabled')})`);
			if (rc.guardrails?.budget) chain.push(`.budget(${lit(rc.guardrails.budget, 2)})`);
			for (const [method, g] of [
				...(rc.guardrails?.tools ?? []).map((x) => ['guardrail', x] as const),
				...(rc.guardrails?.main ?? []).map((x) => ['modelGuardrail', x] as const),
			]) {
				if (g.kind === 'workflow' && Object.hasOwn(workflows, g.workflowId)) {
					const { workflowId, ...rest } = g;
					const fields = Object.entries(rest).map(([k, val]) => `${key(k)}: ${lit(val, 2)}`);
					chain.push(`.${method}({ ${fields.join(', ')}, workflow: ${wfVar(workflowId)} })`);
				} else chain.push(`.${method}(${lit(g, 2)})`);
			}
			const webSearchRaw = rc.webSearch && !rc.webSearch.enabled && Object.keys(rc.webSearch).length > 1;
			if (!webSearchRaw) done('config');
		}
		for (const r of c.hitlConfigurations ?? []) {
			if (r.method === 'workflow' && Object.hasOwn(workflows, r.workflowId)) {
				const { workflowId, ...rest } = r;
				const fields = Object.entries(rest).map(([k, val]) => `${key(k)}: ${lit(val, 2)}`);
				chain.push(`.humanReview({ ${fields.join(', ')}, workflow: ${wfVar(workflowId)} })`);
			} else if (r.method === 'channel') {
				const { credentialId, ...rest } = r;
				const fields = Object.entries(rest).map(([k, val]) => `${key(k)}: ${lit(val, 2)}`);
				const ref = credentialId ? `, credential: ${cred(credentialId)}` : '';
				chain.push(`.humanReview({ ${fields.join(', ')}${ref} })`);
			} else chain.push(`.humanReview(${lit(r, 2)})`);
		}
		done('hitlConfigurations');
		if (a.availableInMCP) chain.push('.availableInMCP()');

		// Whatever is left is passed through untouched. Empty lists and an empty providerTools are left out: n8n treats
		// them the same as missing.
		const isEmpty = (val: unknown) => (Array.isArray(val) ? !val.length : !!val && typeof val === 'object' && !Object.keys(val).length);
		const rest = Object.fromEntries(Object.entries(c).filter(([k, val]) => !((k === 'providerTools' || Array.isArray(val)) && isEmpty(val))));
		if (Object.keys(rest).length) {
			chain.push(`.raw(${lit(rest, 2)})`);
			notes.push(`${a.name}: kept in .raw(): ${Object.keys(rest).join(', ')}`);
		}

		blocks.push(`${isRoot ? 'export default' : `const ${v} =`} new Agent(${str(a.name)})\n\t${chain.join('\n\t')};`);
		return v;
	};

	function toolCall(t: ToolRef, a: PackageAgentFile): string {
		const flags = [
			t.enabled !== undefined && `enabled: ${bool(t.enabled, 'tool.enabled')}`,
			t.requireApproval !== undefined && `requireApproval: ${bool(t.requireApproval, 'tool.requireApproval')}`,
			t.approvalRoute !== undefined && `approvalRoute: ${lit(t.approvalRoute, 2)}`,
		].filter(Boolean) as string[];
		if (t.type === 'custom') {
			const body = Object.hasOwn(a.tools, t.id) ? a.tools[t.id] : undefined;
			imports.add('customTool');
			if (!body) {
				notes.push(`${a.name}: custom tool ${t.id} has no code in the package`);
				return `customTool(${str(`./tools/${safeName(t.id)}.ts`)}${flags.length ? `, { ${flags.join(', ')} }` : ''})`;
			}
			let file = `tools/${safeName(t.id)}.ts`;
			if (toolFile.has(file) && toolFile.get(file) !== body.code) file = `tools/${safeName(agentSlug(a.name))}-${safeName(t.id)}.ts`;
			if (!toolFile.has(file)) {
				toolFile.set(file, body.code);
				out.push({ path: file, content: body.code });
			}
			return `customTool(${str(`./${file}`)}${flags.length ? `, { ${flags.join(', ')} }` : ''})`;
		}
		if (t.type === 'node') {
			imports.add('nodeTool');
			const creds = t.node.credentials
				? `, credentials: { ${Object.entries(t.node.credentials)
						.map(([type, ref]) => `${key(type)}: ${ref.id === null || ref.id === '' ? lit(ref, 2).replace(/\n\s*/g, ' ') : cred(ref.id, type, ref.name)}`)
						.join(', ')} }`
				: '';
			const params = t.node.nodeParameters && Object.keys(t.node.nodeParameters).length ? `, parameters: ${lit(t.node.nodeParameters, 2)}` : '';
			return `nodeTool({ name: ${str(t.name)}${t.description !== undefined ? `, description: ${str(t.description)}` : ''}, type: ${str(t.node.nodeType)}, version: ${num(t.node.nodeTypeVersion, 'nodeTypeVersion')}${params}${creds}${flags.length ? `, ${flags.join(', ')}` : ''} })`;
		}
		imports.add('workflowTool');
		const { type: _t, workflow, workflowId, enabled: _e, requireApproval: _r, approvalRoute: _a, ...rest } = t;
		const packaged = workflowId && Object.hasOwn(workflows, workflowId) ? workflows[workflowId] : undefined;
		const fields = [
			packaged && workflowId ? `workflow: ${wfVar(workflowId)}` : `workflow: ${str(workflow)}`,
			...(!packaged && workflowId ? [`workflowId: ${str(workflowId)}`] : []),
			...Object.entries(rest).map(([k, val]) => `${key(k)}: ${lit(val, 2)}`),
			...flags,
		];
		return `workflowTool({ ${fields.join(', ')} })`;
	}

	function channelCall(i: Integration): string {
		imports.add('Channel');
		if (i.type === 'n8n_chat') return 'Channel.n8nChat()';
		const fn = ({ slack: 'slack', telegram: 'telegram', teams: 'teams', linear: 'linear', discord: 'discord', whatsapp: 'whatsapp', webhook: 'webhook' } as const)[i.type];
		if (!fn) throw new Error(`pull: unknown channel type ${String((i as { type: unknown }).type)}`);
		let call = `Channel.${fn}(${i.settings ? lit(i.settings, 2) : ''})`;
		if (i.credentialId) call += `.credential(${cred(i.credentialId)})`;
		if (i.approval) call += `.approval(${i.approval.mode === 'global' ? "'all'" : lit(i.approval.tools, 2)})`;
		return call;
	}

	function mcpCall(s: McpServer): string {
		imports.add('Mcp');
		let call = `new Mcp(${str(s.name)}).url(${str(s.url)})`;
		if (s.description !== undefined) call += `.description(${str(s.description)})`;
		if (s.transport && s.transport !== 'streamableHttp') call += `.transport(${str(s.transport)})`;
		if (s.authentication !== undefined) call += `.auth(${str(s.authentication)}${s.credential !== undefined ? `, ${cred(s.credential)}` : ''})`;
		else if (s.credential) notes.push(`MCP ${s.name}: a credential without authentication is dropped`);
		if (s.toolPermissions) {
			call += `.permissions(${lit(s.toolPermissions.categories, 2)})`;
			for (const [tool, p] of Object.entries(s.toolPermissions.tools ?? {}))
				call += p === 'blocked' ? `.block(${str(tool)})` : p === 'require_approval' ? `.requireApproval(${str(tool)})` : `.allow(${str(tool)})`;
		}
		if (s.approvalRoute) call += `.approvalRoute(${lit(s.approvalRoute, 2)})`;
		if (s.metadata?.nodeTypeName) call += `.registry(${str(s.metadata.nodeTypeName)})`;
		if (s.connectionTimeoutMs !== undefined) call += `.timeout(${num(s.connectionTimeoutMs, 'connectionTimeoutMs')})`;
		return call;
	}

	for (const a of agents) emitAgent(a);
	// The root goes last (it may reference the others).
	const rootIndex = blocks.findIndex((b) => b.startsWith('export default'));
	const ordered = [...blocks.filter((_, i) => i !== rootIndex), blocks[rootIndex]!];

	const source = [
		`import { ${[...imports].sort().join(', ')} } from '@subworkflow/n8n-agents-sdk';`,
		...header.filter((h) => h.startsWith('import ')),
		'',
		...header.filter((h) => !h.startsWith('import ')),
		...(header.some((h) => !h.startsWith('import ')) ? [''] : []),
		ordered.join('\n\n'),
		'',
	].join('\n');
	out.unshift({ path: 'agent.ts', content: source });
	return { files: out, rootAgentId: root.id, notes };
}
