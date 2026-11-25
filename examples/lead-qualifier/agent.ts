import { Agent, AI_GATEWAY, Channel, credential, customTool, file, skill, Task } from '@subworkflow/n8n-agents-sdk';

export default new Agent('Lead qualifier')
	.id('LeadQualifier001')
	.target('n8n@3.2.2')
	.model('openai/gpt-5.6-terra', AI_GATEWAY)
	.instructions(file('./instructions.md'))
	.tool(customTool('./tools/working-days-between.ts'))
	.skill(skill('./skills/lead-qualification'))
	.task(
		new Task('Weekly pipeline summary')
			.weekly('mon', '08:00', 'Europe/London')
			.objective("Summarise this week's qualified leads by route.")
			.enabled(false),
	)
	.channel(
		Channel.telegram({ accessMode: 'private', allowedUsers: ['@placeholder_no_such_user'] }).credential(
			credential('Lead bot', 'telegramApi'),
		),
	);
