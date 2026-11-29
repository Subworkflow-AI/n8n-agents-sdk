import { getHost } from '../core/host.js';
import type { CustomToolBody, ToolDescriptor } from '../schema/package.js';
import type { ApprovalRoute, ToolRef } from '../schema/config.js';
import { BuildContext, FileRef, type Content } from './context.js';
import { CredentialRef } from './credential.js';
import { compileWorkflow, type CompiledWorkflow, type WorkflowSource } from './workflow.js';

export type ToolFlags = {
	enabled?: boolean;
	requireApproval?: boolean;
	/** n8n 3.4.1+: who approves, beyond the person in the conversation. Needs `requireApproval`. */
	approvalRoute?: ApprovalRoute;
};

export interface ToolBuilder {
	/** @internal */
	compile(ctx: BuildContext): Promise<{ ref: ToolRef; body?: CustomToolBody; workflow?: CompiledWorkflow; file?: string }>;
}

const SANDBOX_IMPORTS = new Set(['@n8n/agents', 'zod']);

/** Static checks for n8n's tool sandbox (isolated-vm: no network, only @n8n/agents + zod, 5 s / 32 MB). */
export function lintToolCode(code: string, where: string, ctx: BuildContext) {
	for (const m of code.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)) {
		const spec = m[1]!;
		if (!SANDBOX_IMPORTS.has(spec))
			ctx.issue('error', `imports "${spec}": n8n's tool sandbox only allows @n8n/agents and zod, and a tool must be a single file`, where);
	}
	if (/\bfetch\s*\(/.test(code)) ctx.issue('error', 'calls fetch(): the tool sandbox has no network access', where);
	if (/\b(setTimeout|setInterval)\s*\(/.test(code)) ctx.issue('warning', 'setTimeout/setInterval call back immediately in the tool sandbox', where);
	if (/\bprocess\.|\bBuffer\b|\brequire\(['"]node:/.test(code)) ctx.issue('warning', 'uses Node globals (process/Buffer/node:*) that the tool sandbox does not provide', where);
}

const baseName = (p: string) => p.replace(/\\/g, '/').split('/').pop() ?? p;

/**
 * A custom tool: `export default new Tool('name')...` (from @n8n/agents). Its source is what runs in n8n, so it
 * must be self-contained.
 *
 *   customTool('./tools/x.ts')                         // a file: Node runs it once to read its descriptor
 *   CustomTool.fromSource({ code, descriptor })         // anywhere (e.g. a Worker): code + a stored descriptor
 *
 * Workers can't evaluate code, so there the descriptor must come with it (`n8n-agents describe-tool`, or a package).
 */
export class CustomTool implements ToolBuilder {
	private flags: ToolFlags = {};
	private constructor(
		private readonly source: { file: string | URL } | { code: Content; descriptor: ToolDescriptor },
	) {}

	static fromFile(file: string | URL, flags: ToolFlags = {}) {
		const t = new CustomTool({ file });
		t.flags = flags;
		return t;
	}

	/** Tool code (string, bytes, base64 or file) with its descriptor, e.g. from a database or a package. */
	static fromSource(source: { code: Content; descriptor: ToolDescriptor }, flags: ToolFlags = {}) {
		const t = new CustomTool(source);
		t.flags = flags;
		return t;
	}

	requireApproval(value = true) {
		this.flags.requireApproval = value;
		return this;
	}

	/** n8n 3.4.1+: see `ToolFlags.approvalRoute`. */
	approvalRoute(route: ApprovalRoute) {
		this.flags.approvalRoute = route;
		return this;
	}

	enabled(value = true) {
		this.flags.enabled = value;
		return this;
	}

	/** @internal */
	async compile(ctx: BuildContext) {
		const src = this.source;
		const label = 'file' in src ? `tools/${baseName(String(src.file))}` : `tools/${src.descriptor.name}`;
		const placeholder = () => ({ ref: { type: 'custom', id: label.slice(6).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_]/g, '_') } as ToolRef });
		let code: string;
		let descriptor: ToolDescriptor;
		let file: string | undefined;
		try {
			if ('file' in src) {
				code = ctx.text(new FileRef(src.file), label);
				const describe = getHost().describeTool;
				if (!describe) throw new Error('describing a tool from its file needs Node: use CustomTool.fromSource({ code, descriptor })');
				const described = await describe(ctx.files, String(src.file));
				descriptor = described.descriptor;
				file = described.diskPath;
			} else {
				code = ctx.text(src.code, label);
				descriptor = src.descriptor;
			}
		} catch (err) {
			ctx.issue('error', `could not load the tool: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`, label);
			return placeholder();
		}
		lintToolCode(code, label, ctx);
		const ref: ToolRef = { type: 'custom', id: descriptor.name };
		if (this.flags.enabled === false) ref.enabled = false;
		if (this.flags.requireApproval !== undefined) ref.requireApproval = this.flags.requireApproval;
		if (this.flags.approvalRoute !== undefined) ref.approvalRoute = this.flags.approvalRoute;
		return { ref, body: { code, descriptor }, ...(file && { file }) };
	}
}

export type NodeToolOptions = {
	/** Tool name the model sees. */
	name: string;
	description?: string;
	/** n8n node type, e.g. "n8n-nodes-base.gmail". */
	type: string;
	version: number;
	parameters?: Record<string, unknown>;
	/**
	 * By n8n credential type, e.g. `{ gmailOAuth2: credential('Work Gmail', 'gmailOAuth2') }`. A plain `{ id, name }`
	 * is written as is: `{ id: '', name }` for one that isn't set yet, or n8n's AI Gateway form
	 * `{ id: null, name, __aiGatewayManaged: true }`.
	 */
	credentials?: Record<string, CredentialRef | { id: string; name: string } | { id: null; name: string; __aiGatewayManaged: true }>;
} & ToolFlags;

/** An n8n node used as a tool (the builder's "Add tool" → node). */
export class NodeTool implements ToolBuilder {
	constructor(private readonly options: NodeToolOptions) {}

	/** @internal */
	async compile(ctx: BuildContext) {
		const o = this.options;
		const credentials = o.credentials
			? Object.fromEntries(
					Object.entries(o.credentials).map(([credType, ref]) => {
						if (!(ref instanceof CredentialRef)) return [credType, ref];
						if (ref.type !== credType) ctx.issue('warning', `credential "${ref.name}" has type ${ref.type} but is set for ${credType}`, `tools.${o.name}`);
						return [credType, { id: ctx.useCredential(ref), name: ref.name }];
					}),
				)
			: undefined;
		const ref: ToolRef = {
			type: 'node',
			name: o.name,
			...(o.description !== undefined && { description: o.description }),
			node: {
				nodeType: o.type,
				nodeTypeVersion: o.version,
				nodeParameters: o.parameters ?? {},
				...(credentials && { credentials }),
			},
			...(o.enabled !== undefined && { enabled: o.enabled }),
			...(o.requireApproval !== undefined && { requireApproval: o.requireApproval }),
			...(o.approvalRoute !== undefined && { approvalRoute: o.approvalRoute }),
		};
		return { ref };
	}
}

export type WorkflowInput = { mode: 'ai'; description?: string } | { mode: 'fixed'; value: unknown } | { mode: 'expression'; value: string };

export type WorkflowToolOptions = {
	/**
	 * A workflow built with @n8n/workflow-sdk (packaged with the agent and created on import), or the display name of
	 * a workflow that already exists on the target (then also pass `workflowId`). Either way it must start with
	 * "When Executed by Another Workflow" and be published before the agent can be published.
	 */
	workflow: string | WorkflowSource;
	/** The existing workflow's ID on the target. Not needed for a packaged workflow. */
	workflowId?: string;
	/** Tool name the model sees. Default: the workflow name. */
	name?: string;
	description?: string;
	allOutputs?: boolean;
	/** How each trigger input is filled: by the model (`ai`), a fixed value, or an expression. */
	inputs?: Record<string, WorkflowInput>;
	/** Packaged workflows only: import it as published (with `publishingPolicy=match-source`). */
	publish?: boolean;
} & ToolFlags;

/** A workflow used as a tool. */
export class WorkflowTool implements ToolBuilder {
	constructor(private readonly options: WorkflowToolOptions) {}

	/** @internal */
	async compile(ctx: BuildContext) {
		const { workflow, workflowId, publish, ...rest } = this.options;
		if (typeof workflow === 'string') {
			if (!workflowId) ctx.issue('warning', `workflow tool "${workflow}" has no workflowId; n8n falls back to looking it up by name`, 'tools');
			const ref: ToolRef = { type: 'workflow', workflow, ...(workflowId && { workflowId }), ...rest };
			return { ref };
		}
		const compiled = compileWorkflow(workflow, ctx, { publish });
		if (workflowId && workflowId !== compiled.id) ctx.issue('warning', `workflowId is ignored for a packaged workflow (it gets ${compiled.id})`, `tools.${compiled.name}`);
		for (const key of Object.keys(rest.inputs ?? {}))
			if (!compiled.inputs.includes(key))
				ctx.issue('warning', `input "${key}" is not a field of the workflow trigger (${compiled.inputs.join(', ') || 'none'})`, `tools.${rest.name ?? compiled.name}`);
		for (const field of compiled.inputs)
			if (rest.inputs && !(field in rest.inputs))
				ctx.issue('info', `trigger field "${field}" has no input mapping; n8n leaves it empty`, `tools.${rest.name ?? compiled.name}`);
		const ref: ToolRef = { type: 'workflow', workflowId: compiled.id, workflow: compiled.name, ...rest };
		return { ref, workflow: compiled };
	}
}

/** Shorthands. */
export const nodeTool = (o: NodeToolOptions) => new NodeTool(o);
export const workflowTool = (o: WorkflowToolOptions) => new WorkflowTool(o);
export const customTool = (file: string | URL, flags?: ToolFlags) => CustomTool.fromFile(file, flags);
