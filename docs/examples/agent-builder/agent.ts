import { Agent, credential, MANAGED } from '@subworkflow/n8n-agents-sdk';

const anthropic = credential('Anthropic', 'anthropicApi');

export default new Agent('Support triage')
	.id('SupportTriage001')
	.target('n8n@3.4.0')
	.description('Sorts incoming support requests and drafts first replies.')
	.icon('robot', { from: '#152DFF', to: '#7A5CFF', angle: 135 })
	.model('anthropic/claude-sonnet-4-5', anthropic)
	.instructions('You triage support requests. Classify each one, then draft a short first reply.')
	// How the agent runs
	.reasoning('low')
	.maxIterations(20)
	.toolCallConcurrency(4)
	.promptCaching()
	.webSearch({ provider: 'auto' })
	// What it remembers
	.memory({ observational: true, episodic: { credential: MANAGED, topK: 5 } })
	// Limits
	.budget({ enabled: true, monthlyBudgetUsd: 50, alertThresholdPercent: 80, sessionCostCapUsd: 0.5 })
	// Visible to n8n's MCP server
	.availableInMCP();
