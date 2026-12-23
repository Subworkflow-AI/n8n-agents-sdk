# n8n Agents SDK

[![npm](https://img.shields.io/npm/v/@subworkflow/n8n-agents-sdk)](https://www.npmjs.com/package/@subworkflow/n8n-agents-sdk)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Build [n8n Agents](https://docs.n8n.io/build/build-and-manage-agents) from source code. Define an agent in
TypeScript, validate it against the n8n version you deploy to, package it as an `.n8np` file and import it through
n8n's public API. You don't need a local copy of n8n.

- **A fluent builder** for agents, custom, node and workflow tools, MCP servers, skills, schedules, channels, sub-agents and guardrails
- **Validation before import**, so problems show up in your editor or CI instead of in n8n
- **Push and pull** through n8n's public API, with IDs derived from names so a re-push updates the same agent
- **Local runs and evals**: chat with an agent on your machine, write eval cases, and record model calls to replay in CI
- **Runs in Cloudflare Workers and browsers** through the `/core` entry

**Documentation:** https://subworkflow-ai.github.io/n8n-agents-sdk/

> [!NOTE]
> n8n Agents is in preview, and its format changes between n8n releases. The SDK is tested against specific
> releases (**n8n 3.7.5, 3.6.8, 3.4.1, 3.4.0, 3.2.2 and 3.0.1**; 3.6.8 is the default). See
> [Targets](https://subworkflow-ai.github.io/n8n-agents-sdk/08-targets). This is an independent project, not
> affiliated with or endorsed by n8n.

## Install

Requires Node.js 24 or later.

```sh
# Node (CLI, custom tool files, local runs and evals), with the @n8n/agents and zod versions n8n 3.6.8 bundles
npm i -D @subworkflow/n8n-agents-sdk @n8n/agents@1.6.6 zod@3.25.76 tsx

# Cloudflare Workers or browsers (the /core entry): zod 3.25 or 4 only
npm i @subworkflow/n8n-agents-sdk zod
```

`@n8n/agents` (and `@n8n/workflow-sdk`, if you use workflows as tools) aren't declared as peer dependencies, because
`/core` users don't need them. Install the versions your n8n release bundles.

## Quick start

```ts
// agent.ts
import { Agent, AI_GATEWAY, customTool, file, skill, Task } from '@subworkflow/n8n-agents-sdk';

export default new Agent('Lead qualifier')
	.target('n8n@3.6.8')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions(file('./instructions.md'))
	.tool(customTool('./tools/working-days-between.ts')) // export default new Tool(...) from @n8n/agents
	.skill(skill('./skills/lead-qualification')) // SKILL.md + references/*.md
	.task(new Task('Weekly pipeline summary').weekly('mon', '08:00', 'Europe/London').objective('…'));
```

```sh
npx n8n-agents validate agent.ts
npx n8n-agents push agent.ts          # N8N_API_URL (…/api/v1) and N8N_API_KEY (scope agent:import), from ./.env
npx n8n-agents dev agent.ts --model openrouter/google/gemini-3.1-flash-lite
npx n8n-agents test agent.ts --model … --cassettes replay
npx n8n-agents pull <agentId> -o my-agent
```

[Getting started](https://subworkflow-ai.github.io/n8n-agents-sdk/01-getting-started) walks through this step by
step. `examples/` has complete agents:
- `lead-qualifier`: a custom tool, a skill, a schedule, and evals with cassettes
- `research-desk`: MCP, a sub-agent and approvals
- `shouter`: a workflow-sdk workflow used as a tool

## Development

```sh
npm install
npm test               # node:test via tsx, including every example in the docs
npm run typecheck      # src and docs/examples
npm run build          # dist/
npm run docs:dev       # the docs site, live (docs:build for the static site with the API reference)
```

The schemas in `src/schema/` are written from n8n's observed behaviour, not copied from n8n's source, which is under
the Sustainable Use License. Please keep it that way in contributions. Some tests also check each target against real
n8n exports, which aren't in this repository. Point `N8N_EXPORTS_DIR` at a folder of exports (or put them in
`test/real-exports`) to run them. Without them, those tests are skipped.

## License

[MIT](LICENSE) © Subworkflow AI Limited
