import { defineEvals } from '@subworkflow/n8n-agents-sdk';

export default defineEvals({
	// DeepWiki's tools aren't marked read-only, so n8n's rules ask before using them: say yes in evals.
	approve: 'yes',
	cases: [
		{
			name: 'answers from deepwiki over MCP',
			input: 'Using deepwiki, what programming language is the n8n-io/n8n repository mainly written in? Answer in one sentence.',
			contains: [/typescript/i],
			notTools: ['send_email'],
		},
		{
			name: 'delegates summarising to the sub-agent',
			input:
				'Ask the Summariser to condense this into bullet points, then show me its answer: n8n is a workflow automation tool. It has a visual editor. It can be self-hosted. It has hundreds of integrations. It supports AI agents.',
			expectTools: ['delegate_subagent'],
			notTools: ['send_email'],
		},
	],
});
