// checks.ts: an agent that passes the schema but would fail (or lose parts) in n8n
import { Agent, AI_GATEWAY, Channel, customTool, formatIssues, nodeTool, validatePackage } from '@subworkflow/n8n-agents-sdk';

const pkg = await new Agent('Checks')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions('Help the team.')
	// A credential pasted as an instance ID, instead of credential(name, type)
	.tool(nodeTool({ name: 'gmail_read', type: 'n8n-nodes-base.gmail', version: 2, credentials: { gmailOAuth2: { id: 'AbCdEf0123456789', name: 'Work Gmail' } } }))
	// A private Telegram channel that nobody is allowed to use
	.channel(Channel.telegram({ accessMode: 'private' }))
	// A custom tool that calls fetch()
	.tool(customTool('./tools/weather.ts'))
	.build({ baseDir: import.meta.dirname });

console.log(formatIssues(validatePackage(pkg)));
