import { Agent, AI_GATEWAY, credential, Mcp, nodeTool } from '@subworkflow/n8n-agents-sdk';

/** Packaged with the parent and imported alongside it (publish it before the parent can delegate in n8n). */
const summariser = new Agent('Summariser')
	.id('SummariserExampl')
	.model('openai/gpt-5.6-terra', AI_GATEWAY)
	.instructions('Summarise what you are given in at most three short bullet points. No preamble.');

export default new Agent('Research desk')
	.id('ResearchDeskExam')
	.target('n8n@3.4.0')
	.model('openai/gpt-5.6-terra', AI_GATEWAY)
	.instructions(
		'You answer questions about open-source GitHub repositories using the deepwiki tools. ' +
			'Delegate summarising long findings to the Summariser sub-agent. ' +
			'Only email results when the user asks you to.',
	)
	// Public MCP server, no auth. Read tools run freely; anything else needs approval.
	.mcp(new Mcp('deepwiki').url('https://mcp.deepwiki.com/mcp').permissions({ read: 'always_allow', write: 'require_approval' }))
	.subAgent(summariser, { useWhen: 'A finding is longer than a paragraph and needs summarising' })
	.tool(
		nodeTool({
			name: 'send_email',
			description: 'Email a short report',
			type: 'n8n-nodes-base.gmail',
			version: 2.1,
			parameters: {
				operation: 'send',
				sendTo: "={{ $fromAI('to', 'Recipient email address') }}",
				subject: "={{ $fromAI('subject', 'Email subject') }}",
				message: "={{ $fromAI('message', 'Email body') }}",
			},
			credentials: { gmailOAuth2: credential('Work Gmail', 'gmailOAuth2') },
			requireApproval: true,
		}),
	);
