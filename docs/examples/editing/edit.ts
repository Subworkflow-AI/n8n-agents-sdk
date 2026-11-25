// edit.ts <package.n8np>: change an agent in a package without its source
import { readFile, writeFile } from 'node:fs/promises';
import { Agent, AI_GATEWAY, createPackage, formatIssues, hasErrors, Skill, validatePackage } from '@subworkflow/n8n-agents-sdk';

const agent = Agent.fromPackage(await readFile(process.argv[2]!)) // validates the package first
	.instructions('Help customers with orders. Be brief.')
	.removeTool('telegram_send')
	.skill(new Skill('gift-wrap').description('Gift wrapping options. Use when asked about gifts.').instructions('Gift wrap costs £3.'));

// Sub-agents in the same package can be changed too
agent.packageAgent('Stock checker')?.model('anthropic/claude-sonnet-4-5', AI_GATEWAY);

const pkg = await agent.build(); // everything not changed above is kept exactly
const issues = validatePackage(pkg);
if (hasErrors(issues)) throw new Error(formatIssues(issues));

await writeFile('edited.n8np', createPackage(pkg));
const [shop, stock] = pkg.agents;
console.log(`${shop!.name}: ${shop!.config.tools!.map((t) => ('id' in t ? t.id : t.name)).join(', ')}; skills: ${Object.values(shop!.skills).map((s) => s.name).join(', ')}`);
console.log(`${stock!.name}: ${stock!.config.model}`);
