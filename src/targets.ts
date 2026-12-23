import { configSchemas, type Features } from './schema/config.js';
import * as common from './schema/package.js';
import { packageSchemas } from './schema/package.js';

/** All schemas for one target. A named type, so declaration files refer to it instead of expanding it per target. */
export type TargetSchemas = typeof common & ReturnType<typeof configSchemas> & ReturnType<typeof packageSchemas>;

export type TargetDefinition = {
	n8nVersion: string;
	/** Versions of @n8n/agents and zod bundled in that n8n release. */
	agents: string;
	zod: string;
	features: Features;
	schema: TargetSchemas;
};

const target = (n8nVersion: string, agents: string, zod: string, features: Features): TargetDefinition => ({
	n8nVersion,
	agents,
	zod,
	features,
	schema: { ...common, ...configSchemas(features), ...packageSchemas(features) },
});

/**
 * One entry per n8n version we have verified against. `agents` / `zod` are the versions bundled in that
 * n8n release: custom tools are described with them locally and run against them in n8n's sandbox.
 */
export const TARGETS: Record<'n8n@3.0.1' | 'n8n@3.2.2' | 'n8n@3.4.0' | 'n8n@3.4.1' | 'n8n@3.6.8' | 'n8n@3.7.5', TargetDefinition> = {
	'n8n@3.0.1': target('3.0.1', '1.0.1', '3.25.76', {
		webhookChannel: false,
		toolGuardrails: false,
		skillDescriptionMax: 512,
		skillsInPackage: 'agent-file',
		guardrailScopeOptional: false,
		legacyGuardrailKinds: true,
		observationalWindowShares: false,
		workflowGuardrail: false,
		humanReview: false,
		skillFiles: false,
		guardrailResponse: false,
		sandboxEgress: false,
		responsesApi: false,
		modelGuardrails: false,
		guardrailStageBoth: false,
		slackAllowlist: false,
		reservedToolNames: false,
	}),
	'n8n@3.2.2': target('3.2.2', '1.2.1', '3.25.76', {
		webhookChannel: true,
		toolGuardrails: true,
		skillDescriptionMax: 1024,
		skillsInPackage: 'skill-entries',
		guardrailScopeOptional: false,
		legacyGuardrailKinds: true,
		observationalWindowShares: false,
		workflowGuardrail: false,
		humanReview: false,
		skillFiles: false,
		guardrailResponse: false,
		sandboxEgress: false,
		responsesApi: false,
		modelGuardrails: false,
		guardrailStageBoth: false,
		slackAllowlist: false,
		reservedToolNames: false,
	}),
	// Verified 2026-11-25 on Cloud 3.4.0 (offered as beta). 3.3.0 was never run, so it has no target.
	'n8n@3.4.0': target('3.4.0', '1.4.0', '3.25.76', {
		webhookChannel: true,
		toolGuardrails: true,
		skillDescriptionMax: 1024,
		skillsInPackage: 'skill-entries',
		guardrailScopeOptional: true,
		legacyGuardrailKinds: false,
		observationalWindowShares: true,
		workflowGuardrail: false,
		humanReview: false,
		skillFiles: false,
		guardrailResponse: false,
		sandboxEgress: false,
		responsesApi: false,
		modelGuardrails: false,
		guardrailStageBoth: false,
		slackAllowlist: false,
		reservedToolNames: false,
	}),
	// Verified 2026-11-29 on Cloud 3.4.1, except human review (off on that instance: see `approvalRoute` in schema/config).
	'n8n@3.4.1': target('3.4.1', '1.4.1', '3.25.76', {
		webhookChannel: true,
		toolGuardrails: true,
		skillDescriptionMax: 1024,
		skillsInPackage: 'skill-entries',
		guardrailScopeOptional: true,
		legacyGuardrailKinds: false,
		observationalWindowShares: true,
		workflowGuardrail: true,
		humanReview: true,
		skillFiles: true,
		guardrailResponse: false,
		sandboxEgress: false,
		responsesApi: false,
		modelGuardrails: false,
		guardrailStageBoth: false,
		slackAllowlist: false,
		reservedToolNames: false,
	}),
	// Verified 2026-12-23 on Cloud 3.6.8 (import, export, publish, run), except human review and guardrail `response: 'approval'`.
	'n8n@3.6.8': target('3.6.8', '1.6.6', '3.25.76', {
		webhookChannel: true,
		toolGuardrails: true,
		skillDescriptionMax: 1024,
		skillsInPackage: 'skill-entries',
		guardrailScopeOptional: true,
		legacyGuardrailKinds: false,
		observationalWindowShares: true,
		workflowGuardrail: true,
		humanReview: true,
		skillFiles: true,
		guardrailResponse: true,
		sandboxEgress: true,
		responsesApi: true,
		modelGuardrails: false,
		guardrailStageBoth: false,
		slackAllowlist: false,
		reservedToolNames: false,
	}),
	// Verified 2026-12-23 on Cloud 3.7.5 (import, export, publish, model guardrails during runs), except human review,
	// guardrail `response: 'approval'` and a connected Slack channel with an allowlist.
	'n8n@3.7.5': target('3.7.5', '1.7.4', '4.6.7', {
		webhookChannel: true,
		toolGuardrails: true,
		skillDescriptionMax: 1024,
		skillsInPackage: 'skill-entries',
		guardrailScopeOptional: true,
		legacyGuardrailKinds: false,
		observationalWindowShares: true,
		workflowGuardrail: true,
		humanReview: true,
		skillFiles: true,
		guardrailResponse: true,
		sandboxEgress: true,
		responsesApi: true,
		modelGuardrails: true,
		guardrailStageBoth: true,
		slackAllowlist: true,
		reservedToolNames: true,
	}),
};

export type Target = keyof typeof TARGETS;
export const DEFAULT_TARGET: Target = 'n8n@3.6.8';

export function getTarget(target: string): TargetDefinition {
	if (!(target in TARGETS)) {
		throw new Error(`Unknown target "${target}". Supported: ${Object.keys(TARGETS).join(', ')}`);
	}
	return TARGETS[target as Target];
}
