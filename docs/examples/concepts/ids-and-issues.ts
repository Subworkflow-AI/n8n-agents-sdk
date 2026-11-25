import { Agent, AI_GATEWAY, file, formatIssues, memoryFiles, validatePackage } from '@subworkflow/n8n-agents-sdk';

// 1. IDs come from names, so every build of the same source gets the same IDs.
const a = new Agent('Front desk').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).instructions('Hi.');
const b = new Agent('Front desk').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).instructions('Hello.');
const c = new Agent('Reception').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).instructions('Hi.');
const id = async (agent: Agent) => (await agent.build()).agents[0]!.id;
console.log('same name, same ID:', (await id(a)) === (await id(b)));
console.log('new name, new ID:', (await id(a)) !== (await id(c)));

// 2. Nothing is read until build(): the file below only has to exist by then.
const lazy = new Agent('Lazy').model('anthropic/claude-sonnet-4-5', AI_GATEWAY).instructions(file('instructions.md'));
const files = memoryFiles({ 'instructions.md': 'Read at build time.' });
console.log('instructions:', (await lazy.toConfig({ files })).instructions);

// 3. Problems are collected, not thrown, so you see all of them at once.
const broken = await new Agent('Broken').model('claude', AI_GATEWAY).maxIterations(500).build();
console.log(formatIssues(validatePackage(broken)));
