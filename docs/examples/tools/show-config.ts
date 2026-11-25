import agent from './agent.ts';

const pkg = await agent.build({ baseDir: import.meta.dirname });
for (const a of pkg.agents) console.log(a.name, JSON.stringify({ tools: a.config.tools, mcpServers: a.config.mcpServers, subAgents: a.config.subAgents, tasks: a.config.tasks }, null, 2));
console.log('task bodies:', JSON.stringify(pkg.agents[0]!.tasks, null, 2));
