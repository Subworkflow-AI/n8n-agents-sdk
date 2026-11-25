import { Agent, AI_GATEWAY, Channel, credential } from '@subworkflow/n8n-agents-sdk';

export default new Agent('Office helper')
	.target('n8n@3.2.2')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions('Answer questions from the team about office facilities.')
	// n8n's built-in chat
	.channel(Channel.n8nChat())
	// Telegram, only for the listed users, through a bot credential
	.channel(
		Channel.telegram({ accessMode: 'private', allowedUsers: ['@alex', '@sam'] }).credential(credential('Office bot', 'telegramApi')),
	)
	// Slack: reply when mentioned, and ask a person before any tool call
	.channel(Channel.slack({ messagingExperience: 'agent', onlyRespondWhenMentioned: true, sessionIdleTimeoutMinutes: 60 }).approval('all'))
	// A webhook other systems can call (n8n 3.2+)
	.channel(Channel.webhook({ authentication: 'headerAuth' }));
