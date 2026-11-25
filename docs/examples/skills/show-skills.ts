import agent from './agent.ts';

const pkg = await agent.build({ baseDir: import.meta.dirname });
const root = pkg.agents[0]!;
console.log('config.skills:', JSON.stringify(root.config.skills));
for (const [id, s] of Object.entries(root.skills))
	console.log(`${id}: ${s.name} | ${s.instructions.split('\n')[0]} | references: ${(s.references ?? []).map((r) => r.path).join(', ') || 'none'}`);
