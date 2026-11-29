import { Agent, AI_GATEWAY, credential, customTool, mcp, nodeTool, Task } from '@subworkflow/n8n-agents-sdk';

const telegram = credential('Shop bot', 'telegramApi');

// A sub-agent packaged with the main agent. Its ID is wired into the parent for you.
const stockChecker = new Agent('Stock checker')
	.model('anthropic/claude-haiku-4-5', AI_GATEWAY)
	.instructions('Answer questions about stock levels. Say "unknown" if you are not sure.');

export default new Agent('Shop assistant')
	.target('n8n@3.4.0')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions('Help customers with orders. Use order_total for prices. Ask the stock checker about availability.')
	// A custom tool: TypeScript in a file, run by n8n in its sandbox
	.tool(customTool('./tools/order-total.ts'))
	// An n8n node as a tool. $fromAI() marks the values the model fills in.
	.tool(
		nodeTool({
			name: 'telegram_send',
			description: 'Send a Telegram message to the shop team.',
			type: 'n8n-nodes-base.telegram',
			version: 1.2,
			parameters: {
				resource: 'message',
				operation: 'sendMessage',
				chatId: "={{ $fromAI('chatId', 'Chat id', 'string') }}",
				text: "={{ $fromAI('text', 'Message text', 'string') }}",
			},
			credentials: { telegramApi: telegram },
			requireApproval: true, // a person approves each message before it's sent
		}),
	)
	// An MCP server (this one is public and needs no auth)
	.mcp(mcp('deepwiki').url('https://mcp.deepwiki.com/mcp').description('Answers questions about GitHub repositories.'))
	// Delegate to another agent
	.subAgent(stockChecker, { useWhen: 'The customer asks whether something is in stock.' })
	// A scheduled task: the agent runs with this objective on a timer
	.task(new Task('Morning summary').daily('08:30', 'Europe/London').objective("Summarise yesterday's orders for the team."));
