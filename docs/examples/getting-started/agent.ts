// agent.ts
import { Agent, AI_GATEWAY, file } from '@subworkflow/n8n-agents-sdk';

export default new Agent('Front desk')
	.target('n8n@3.2.2')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions(file('./instructions.md'));
