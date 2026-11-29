import { Agent, AI_GATEWAY, workflowTool } from '@subworkflow/n8n-agents-sdk';

import shoutWorkflow from './shout-workflow.ts';

export default new Agent('Shouter')
	.id('ShouterExample01')
	.target('n8n@3.4.1')
	.model('openai/gpt-5.6-terra', AI_GATEWAY)
	.instructions('When the user asks you to shout something, use the shout tool and reply with its result.')
	.tool(
		workflowTool({
			workflow: shoutWorkflow, // built with @n8n/workflow-sdk; packaged and created on import
			name: 'shout',
			description: 'Uppercase some text',
			inputs: { text: { mode: 'ai', description: 'The text to shout' } },
		}),
	);
