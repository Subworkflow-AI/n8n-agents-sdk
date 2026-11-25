// Build one agent for each tested n8n version and compare.
import { Agent, AI_GATEWAY, Channel, createPackage, formatIssues, readPackage, Skill, TARGETS, validatePackage, type Target } from '@subworkflow/n8n-agents-sdk';

const agent = (target: Target) =>
	new Agent('Help desk')
		.target(target)
		.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
		.instructions('Answer IT questions.')
		.skill(new Skill('password-resets').description('How to reset a password. Use when someone is locked out.').instructions('…'))
		.channel(Channel.webhook({ authentication: 'none' }));

for (const target of Object.keys(TARGETS) as Target[]) {
	const pkg = await agent(target).build();
	const errors = validatePackage(pkg).filter((i) => i.level === 'error');
	const files = Object.keys(readPackage(createPackage(pkg))).filter((f) => !f.endsWith('/'));
	console.log(`${target} (@n8n/agents ${TARGETS[target].agents})`);
	console.log(`  files: ${files.join(', ')}`);
	console.log(errors.length ? formatIssues(errors).replace(/^/gm, '  ') : '  valid');
}
