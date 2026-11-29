import { Agent, AI_GATEWAY, base64, file, Skill, skill } from '@subworkflow/n8n-agents-sdk';

// Content can be text, bytes, base64 or a file: all four become the same Markdown.
const toneGuide = base64('VXNlIHRoZSBjdXN0b21lcidzIGZpcnN0IG5hbWUuIE5vIGV4Y2xhbWF0aW9uIG1hcmtzLg==');

export default new Agent('Customer care')
	.target('n8n@3.4.1')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions('You help customers with their orders. Use your skills when they apply.')
	// 1. A skill folder: SKILL.md with name + description frontmatter, and references/
	.skill(skill('./skills/returns'))
	// 2. A skill written in code
	.skill(
		new Skill('tone')
			.description('How to word every reply. Use for all customer messages.')
			.instructions(toneGuide)
			.reference('examples', file('./skills/returns/references/wording.md')),
	)
	// 3. A skill held in memory, laid out like a folder (e.g. loaded from a database)
	.skill(
		Skill.fromFiles({
			'SKILL.md': '---\nname: delivery\ndescription: Delivery times and tracking. Use when asked where an order is.\n---\n\nStandard delivery takes 2–3 working days.',
			'references/carriers.txt': 'Royal Mail, DPD',
		}),
	);
