// Print the builder config this agent compiles to.
import agent from './agent.ts';

const config = await agent.toConfig();
console.log(JSON.stringify(config, null, 2));
