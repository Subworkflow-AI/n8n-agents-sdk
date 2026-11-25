/**
 * `dev --remote`: run workflow tools on a (dev) n8n instance instead of mocking them.
 *
 * n8n's public API cannot execute a workflow, so we deploy a small bridge workflow once:
 *   Webhook (`POST /webhook/n8n-agents-dev-<secret>`) → Execute Workflow (id from the request, inputs passed through)
 * and respond with the sub-workflow's output items. Protection: the secret path, an allowlist of the agent's workflow
 * IDs baked into the bridge, and unpublishing the bridge when the dev session ends. Use dev instances only.
 * The bridge and the agent's packaged (workflow-sdk) workflows are imported as one package with `publish-all`.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { importPackage, type ImportResult, type Instance } from '../api.js';
import type { CompiledAgent } from '../builders/agent.js';
import { BuildContext } from '../builders/context.js';
import { compileWorkflow, type CompiledWorkflow } from '../builders/workflow.js';
import { createPackage } from '../package.js';
import { DEFAULT_TARGET, type Target } from '../targets.js';
import { alnum16 } from '../util/ids.js';

export type RemoteBridge = {
	url: string;
	workflowId: string;
	/** Workflow IDs the bridge will run (also enforced inside the bridge). */
	allowed?: string[];
	/** For looking up why a run failed. */
	instance?: Instance;
};
export type RemoteOptions = {
	instance: Instance;
	/** Where the bridge secret is kept (per instance), e.g. `<agent dir>/.n8n-agents`. Keep it out of git. */
	stateDir: string;
	projectId?: string;
	target?: Target;
};

type BridgeState = { secret: string };

function bridgeSecret(stateDir: string, host: string): string {
	const file = path.join(stateDir, `remote-${host}.json`);
	if (existsSync(file)) return (JSON.parse(readFileSync(file, 'utf8')) as BridgeState).secret;
	mkdirSync(stateDir, { recursive: true });
	const secret = randomBytes(16).toString('hex');
	writeFileSync(file, JSON.stringify({ secret } satisfies BridgeState, null, 2), { mode: 0o600 });
	return secret;
}

/** The bridge workflow: Webhook → Execute Workflow (by ID from the request body), responding with every output item. */
export function bridgeWorkflow(secret: string, allowedWorkflowIds: string[]) {
	const id = alnum16('n8n-agents-dev-bridge', secret);
	// Any other ID resolves to "" and Execute Workflow fails: the bridge only runs this agent's workflows.
	const allowed = JSON.stringify([...new Set(allowedWorkflowIds)].filter((w) => /^[A-Za-z0-9]+$/.test(w)));
	return {
		id,
		name: 'n8n-agents dev bridge (do not share)',
		nodes: [
			{
				name: 'Webhook',
				type: 'n8n-nodes-base.webhook',
				typeVersion: 2,
				position: [0, 0] as [number, number],
				webhookId: alnum16('n8n-agents-dev-bridge-webhook', secret),
				parameters: { httpMethod: 'POST', path: `n8n-agents-dev-${secret}`, responseMode: 'lastNode', responseData: 'allEntries', options: {} },
			},
			{
				name: 'Run workflow',
				type: 'n8n-nodes-base.executeWorkflow',
				typeVersion: 1.3,
				position: [220, 0] as [number, number],
				parameters: {
					source: 'database',
					workflowId: { __rl: true, value: `={{ ${allowed}.includes($json.body.workflowId) ? $json.body.workflowId : '' }}`, mode: 'id' },
					// No schema: the item passes through; its fields are the sub-workflow's inputs.
					workflowInputs: { mappingMode: 'defineBelow', value: '={{ $json.body.inputs }}', matchingColumns: [], schema: [], attemptToConvertTypes: false, convertFieldsToString: false },
					options: { waitForSubWorkflow: true },
				},
			},
		],
		connections: { Webhook: { main: [[{ node: 'Run workflow', type: 'main', index: 0 }]] } },
		settings: { executionOrder: 'v1' },
	};
}

/**
 * Deploy (create or update) the bridge plus the agent's packaged workflows, published.
 * Returns the bridge URL and the import result.
 */
export async function deployRemote(agent: CompiledAgent, options: RemoteOptions): Promise<{ bridge: RemoteBridge; result: ImportResult; workflows: CompiledWorkflow[] }> {
	const host = new URL(options.instance.apiUrl).host;
	const secret = bridgeSecret(options.stateDir, host);
	const ctx = new BuildContext(undefined, agent.id, agent.name);
	const toolWorkflowIds = (agent.config.tools ?? []).flatMap((t) => (t.type === 'workflow' && t.workflowId ? [t.workflowId] : []));
	const bridge = compileWorkflow(bridgeWorkflow(secret, toolWorkflowIds), ctx, { publish: true });
	const workflows = agent.workflows.map((w) => ({ ...w, published: true }));
	const pkg = createPackage({ target: options.target ?? DEFAULT_TARGET, agents: [], workflows: [bridge, ...workflows], issues: [] });
	const result = await importPackage(options.instance, pkg, {
		conflictPolicy: 'new-version',
		publishingPolicy: 'publish-all',
		credentialMatchingMode: 'name-and-type',
		credentialMissingMode: 'must-preexist',
		...(options.projectId && { projectId: options.projectId }),
	});
	// An import whose content didn't change leaves an unpublished bridge unpublished (e.g. after the last session's
	// stopRemote), so publish it explicitly.
	const pub = await fetch(`${options.instance.apiUrl}/workflows/${bridge.id}/publish`, {
		method: 'POST',
		headers: { 'X-N8N-API-KEY': options.instance.apiKey, 'content-type': 'application/json' },
		body: '{}',
	});
	if (!pub.ok) throw new Error(`could not publish the dev bridge ${bridge.id}: HTTP ${pub.status} ${await pub.text()}`);
	const base = options.instance.apiUrl.replace(/\/api\/v\d+$/, '');
	return { bridge: { url: `${base}/webhook/n8n-agents-dev-${secret}`, workflowId: bridge.id, allowed: toolWorkflowIds, instance: options.instance }, result, workflows };
}

/** Run a workflow on the instance through the bridge. One output item comes back as an object, several as an array. */
export async function runRemoteWorkflow(bridge: RemoteBridge, workflowId: string, inputs: Record<string, unknown>, fetchFn: typeof fetch = fetch) {
	if (bridge.allowed && !bridge.allowed.includes(workflowId))
		return { error: `workflow ${workflowId} is not one of this agent's workflow tools, so the dev bridge won't run it` };
	const sentAt = Date.now();
	const res = await fetchFn(bridge.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workflowId, inputs }) });
	const text = await res.text();
	let body: unknown = text;
	try {
		body = JSON.parse(text);
	} catch {
		/* not JSON */
	}
	if (!res.ok) {
		// Only a failed run has an execution to explain it; a 404 means the bridge itself isn't live.
		const fromExecution = (body as { message?: string })?.message === 'Error in workflow' ? await lastBridgeError(bridge, sentAt) : undefined;
		const fallback = res.status === 404 ? 'the dev bridge is not live (unpublished?): restart dev --remote' : `workflow run failed (HTTP ${res.status})`;
		return { error: fromExecution ?? fallback, details: body };
	}
	return Array.isArray(body) && body.length === 1 ? body[0] : body;
}

type Execution = { id: string; startedAt?: string; data?: { resultData?: { error?: { message?: string; description?: string; node?: { name?: string } } } } };

/** The bridge's webhook only says "Error in workflow"; the execution record has the real message. */
async function lastBridgeError(bridge: RemoteBridge, since: number): Promise<string | undefined> {
	if (!bridge.instance) return undefined;
	try {
		const url = `${bridge.instance.apiUrl}/executions?workflowId=${bridge.workflowId}&status=error&limit=1&includeData=true`;
		const res = await fetch(url, { headers: { 'X-N8N-API-KEY': bridge.instance.apiKey } });
		if (!res.ok) return undefined;
		const latest = ((await res.json()) as { data?: Execution[] }).data?.[0];
		// Ignore older failures: allow a little clock skew between us and the instance.
		if (!latest?.startedAt || Date.parse(latest.startedAt) < since - 5000) return undefined;
		const e = latest.data?.resultData?.error;
		if (!e?.message) return undefined;
		return `workflow run failed${e.node?.name ? ` in "${e.node.name}"` : ''}: ${e.message}${e.description ? ` (${e.description})` : ''}`;
	} catch {
		return undefined;
	}
}

/** Unpublish the bridge so its webhook stops answering (called when a dev session ends). */
export async function stopRemote(bridge: RemoteBridge) {
	if (!bridge.instance) return false;
	const headers = { 'X-N8N-API-KEY': bridge.instance.apiKey };
	const base = `${bridge.instance.apiUrl}/workflows/${bridge.workflowId}`;
	let res = await fetch(`${base}/unpublish`, { method: 'POST', headers });
	if (res.status === 404) res = await fetch(`${base}/deactivate`, { method: 'POST', headers });
	return res.ok;
}
