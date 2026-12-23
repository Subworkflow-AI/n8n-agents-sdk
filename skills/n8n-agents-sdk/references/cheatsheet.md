<!-- Generated from docs/17-cheatsheet.md by `npm run skill:sync`. Edit the docs page, not this file. -->

# Cheatsheet

## An agent

```ts
import { Agent, AI_GATEWAY, Channel, credential, customTool, file, mcp, nodeTool, skill, Task, workflowTool } from '@subworkflow/n8n-agents-sdk';

export default new Agent('Shop assistant')
	.target('n8n@3.6.8')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)           // or credential('Anthropic', 'anthropicApi')
	.instructions(file('./instructions.md'))
	.tool(customTool('./tools/order-total.ts'))
	.tool(nodeTool({ name: 'telegram_send', type: 'n8n-nodes-base.telegram', version: 1.2, parameters: { … }, credentials: { telegramApi: credential('Shop bot', 'telegramApi') } }))
	.tool(workflowTool({ workflow: myWorkflow, name: 'shout', inputs: { text: { mode: 'ai' } } }))
	.mcp(mcp('deepwiki').url('https://mcp.deepwiki.com/mcp'))
	.skill(skill('./skills/returns'))
	.task(new Task('Morning summary').daily('08:30', 'Europe/London').objective('…'))
	.subAgent(otherAgent, { useWhen: '…' })
	.channel(Channel.telegram({ accessMode: 'private', allowedUsers: ['@me'] }).credential(credential('Shop bot', 'telegramApi')))
	.memory({ observational: true })
	.maxIterations(20)
	.budget({ enabled: true, sessionCostCapUsd: 0.5 });
```

## n8n 3.4.1 options

```ts
agent
	.tool(nodeTool({ …, requireApproval: true, approvalRoute: { type: 'conversation' } }))
	.guardrail({ kind: 'workflow', id: 'policy', workflow: checkWorkflow, publish: true })
	.humanReview({ id: 'review_lead', name: 'Lead', method: 'workflow', workflow: decisionWorkflow }) // off by default in n8n
	.skill(new Skill('report').description('…').instructions('…').file('scripts/totals.py', file('./totals.py')));
```

## n8n 3.6.8 options

```ts
agent
	.guardrail({ kind: 'pii', id: 'pii', type: 'all', response: 'redact' })  // or 'block', 'approval'
	.sandboxEgress(false)                                                    // no public internet from the sandbox
	.responsesApi();                                                         // azure-openai models only
```

## n8n 3.7.5 options

```ts
agent
	.modelGuardrail({ kind: 'pii', id: 'pii_in', type: 'all', stage: 'before', response: 'redact' })  // no stage: before and after
	.guardrail({ kind: 'secretKeys', id: 'keys', permissiveness: 'strict', stage: 'both' })
	.channel(Channel.slack({ messagingExperience: 'agent', chatAllowlist: [{ kind: 'identity', id: 'U123', name: 'Ann' }] }));
```

## Commands

```sh
npx n8n-agents validate agent.ts
npx n8n-agents build agent.ts [-o out.n8np] [--config-only]
npx n8n-agents push agent.ts [--instance staging] [--project <id>] [--publish publish-all] [--dry-run]
npx n8n-agents pull <agentId | file.n8np> [-o dir]
npx n8n-agents inspect file.n8np
npx n8n-agents dev agent.ts --model openrouter/google/gemini-3.1-flash-lite [-m "hi"] [--sandbox] [--remote]
npx n8n-agents test agent.ts --model … [--cassettes record | replay | auto]
npx n8n-agents describe-tool tools/x.ts
npx n8n-agents list | get <agentId> | delete <agentId>                    # n8n 3.3+
npx n8n-agents publish | unpublish | archive | unarchive <agentId>        # n8n 3.4.1+
npx n8n-agents run <agentId> -m "hi" [--session <id>]                     # n8n 3.5+; a real run
npx n8n-agents stop <agentId> <executionId>                               # n8n 3.5+
npx n8n-agents executions | versions <agentId> [--limit 20]               # n8n 3.5+
npx n8n-agents skills | get-skill <skillId> | delete-skill <skillId>      # n8n 3.6+
```

## From code

```ts
const pkg = await agent.build({ baseDir });               // or { files: memoryFiles({...}) }
const issues = validatePackage(pkg);
if (hasErrors(issues)) throw new Error(formatIssues(issues));
const bytes = createPackage(pkg);
await importPackage(instanceFromEnv(), bytes, { conflictPolicy: 'new-version' });

const edited = await Agent.fromPackage(bytes).instructions('…').removeTool('telegram_send').build();
const source = pullPackage(readPackage(bytes));            // { files: [{ path, content }], notes }
```

## Files next to an agent

| File | For |
|---|---|
| `agent.ts` | The agent (default export) |
| `instructions.md` | `file('./instructions.md')` |
| `tools/*.ts` | Custom tools (`export default new Tool(...)` from `@n8n/agents`) |
| `skills/<name>/SKILL.md`, `references/*.md` (any file on 3.4.1) | Skills |
| `agent.mocks.ts` | Mocks for `dev` and `test` |
| `agent.evals.ts` | Cases for `test` |
| `agent.cassettes/` | Recorded runs. Commit them |
| `.n8n-agents/` | Run logs, eval reports, the dev bridge's secret. Keep out of git |
| `.env` | `N8N_API_URL`, `N8N_API_KEY`, model keys. Keep out of git |

## Limits worth remembering

| | |
|---|---|
| Agent ID | exactly 16 letters or digits |
| `maxIterations` | 1–200 |
| `toolCallConcurrency` | 1–100 |
| Skill description | 1024 characters (512 on 3.0.1) |
| Custom tool call | 5 s, 32 MB, only `@n8n/agents` and `zod`, no network |
