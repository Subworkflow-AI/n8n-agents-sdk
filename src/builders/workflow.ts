/**
 * Bridge to @n8n/workflow-sdk: a workflow built there can be a workflow tool, and is then packaged with the agent.
 * The package format was observed in a real n8n 3.2.2 export with a workflow packaged alongside an agent.
 */
import { sha256Hex } from '../util/ids.js';

import { alnum16 } from '../util/ids.js';
import type { BuildContext } from './context.js';
import { CredentialRef } from './credential.js';

export const EXECUTE_WORKFLOW_TRIGGER = 'n8n-nodes-base.executeWorkflowTrigger';
/** The "Request from agent" trigger a human-review decision workflow starts with. */
export const AGENT_DECISION_TRIGGER = 'n8n-nodes-base.agentDecisionTrigger';

type NodeJson = {
	id?: string;
	name: string;
	type: string;
	typeVersion: number;
	position?: [number, number];
	parameters?: Record<string, unknown>;
	credentials?: Record<string, { id?: string | null; name?: string } | undefined>;
	[key: string]: unknown;
};

export type WorkflowJson = {
	id?: string;
	name: string;
	nodes: NodeJson[];
	connections: Record<string, unknown>;
	settings?: Record<string, unknown>;
	[key: string]: unknown;
};

/** Anything with workflow-sdk's `toJSON()` (and optionally `validate()`), or plain workflow JSON. */
export type WorkflowSource =
	| { toJSON(): unknown; validate?(): { errors: { message: string }[]; warnings: { message: string; severity?: string }[] } }
	| WorkflowJson;

export type CompiledWorkflow = {
	id: string;
	name: string;
	/** `workflow.json` contents. */
	body: {
		id: string;
		name: string;
		nodes: NodeJson[];
		connections: Record<string, unknown>;
		settings: Record<string, unknown>;
		parentFolderId: null;
		isArchived: false;
		tagIds: string[];
	};
	versionId: string;
	published: boolean;
	credentials: Map<string, CredentialRef>;
	/** Input field names declared on the "When Executed by Another Workflow" trigger. */
	inputs: string[];
};

const isBuilder = (w: WorkflowSource): w is Extract<WorkflowSource, { toJSON(): unknown }> => typeof (w as { toJSON?: unknown }).toJSON === 'function';

const uuidFrom = (...parts: string[]) => {
	const h = sha256Hex(parts.join('\0'));
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

export function compileWorkflow(source: WorkflowSource, ctx: BuildContext, options: { publish?: boolean; trigger?: string } = {}): CompiledWorkflow {
	const json = (isBuilder(source) ? source.toJSON() : source) as WorkflowJson;
	const where = `workflows.${json.name}`;

	if (isBuilder(source) && typeof source.validate === 'function') {
		const r = source.validate();
		for (const e of r.errors) ctx.issue('error', `workflow-sdk: ${e.message}`, where);
		for (const w of r.warnings) if (w.severity !== 'info') ctx.issue('warning', `workflow-sdk: ${w.message}`, where);
	}

	// n8n workflow IDs are 16 letters/digits; derive one from the workflow-sdk id (or name) otherwise.
	const id = /^[A-Za-z0-9]{16}$/.test(json.id ?? '') ? json.id! : alnum16('workflow', json.id || json.name);

	const credentials = new Map<string, CredentialRef>();
	// workflow-sdk assigns random node IDs on every run; derive them so rebuilds are identical.
	const nodes = json.nodes.map((n) => {
		const node: NodeJson = { ...n, id: uuidFrom(id, 'node', n.name) };
		if (n.credentials) {
			node.credentials = {};
			for (const [type, c] of Object.entries(n.credentials)) {
				if (!c?.name) {
					ctx.issue('error', `node "${n.name}": credential ${type} needs a name (workflow-sdk newCredential('Name'))`, where);
					continue;
				}
				const ref = new CredentialRef(c.name, type, c.id ? { id: c.id } : {});
				credentials.set(ref.id, ref);
				node.credentials[type] = { id: ref.id, name: ref.name };
			}
		}
		return node;
	});

	const triggerType = options.trigger ?? EXECUTE_WORKFLOW_TRIGGER;
	const trigger = nodes.find((n) => n.type === triggerType);
	if (!trigger)
		ctx.issue(
			'error',
			triggerType === EXECUTE_WORKFLOW_TRIGGER
				? `needs a "When Executed by Another Workflow" trigger (${EXECUTE_WORKFLOW_TRIGGER}) to be used by an agent`
				: `needs a "Request from agent" trigger (${triggerType}) to decide a human review`,
			where,
		);
	const values = (trigger?.parameters?.workflowInputs as { values?: { name?: string }[] } | undefined)?.values ?? [];
	const inputs = values.map((v) => v.name).filter((n): n is string => !!n);

	const body: CompiledWorkflow['body'] = {
		id,
		name: json.name,
		nodes,
		connections: json.connections,
		settings: json.settings ?? {},
		parentFolderId: null,
		isArchived: false,
		tagIds: [],
	};
	const versionId = uuidFrom(id, 'version', JSON.stringify(body));
	return { id, name: json.name, body, versionId, published: options.publish ?? false, credentials, inputs };
}
