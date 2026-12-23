---
name: n8n-agents-sdk
description: Build n8n Agents (the standalone Agents feature, not the AI Agent workflow node) from TypeScript with @subworkflow/n8n-agents-sdk — the fluent Agent builder, custom/node/workflow tools, MCP servers, skills, schedules, channels, sub-agents, validation, .n8np packages, push/pull through n8n's public API, local runs (dev), evals with cassettes (test), and building or editing packages in Cloudflare Workers (/core). Use whenever the task involves @subworkflow/n8n-agents-sdk, n8n-agents CLI commands, .n8np files, or creating, changing or testing an n8n Agent in code.
---

# @subworkflow/n8n-agents-sdk

Builds **n8n Agents** (n8n's standalone Agents feature) from source: builder → `validate` → `.n8np` package →
import through n8n's public API. Documented against **0.6** and n8n **3.6.8** (the default target; also 3.7.5, 3.4.1, 3.4.0, 3.2.2 and 3.0.1).
Full docs: https://subworkflow-ai.github.io/n8n-agents-sdk/

## Don't guess the API

| Plausible but wrong | Real |
| --- | --- |
| `new Agent({ name, model })`, `Agent.create(...)` | `new Agent('Name').model('provider/model', AI_GATEWAY)` |
| `agent.addTool(...)`, `agent.tools([...])` | `.tool(customTool('./tools/x.ts'))` (also accepts an array) |
| `agent.toJSON()` | `await agent.build()` (package) or `await agent.toConfig()` (builder JSON) |
| `agent.publish()`, `agent.deploy()` | `npx n8n-agents push agent.ts --publish publish-all`, or `importPackage(...)` |
| `new Tool(...)` from the SDK | `Tool` comes from **`@n8n/agents`**; the SDK's `customTool(path)` packages it |
| `[...pkg.issues, ...validatePackage(pkg)]` | `validatePackage(pkg)` — it already includes the build's issues |
| A credential ID from the instance | `credential('Shop bot', 'telegramApi')`: by name and type, matched on import |

## Procedure

1. **Check the version**: `npm ls @subworkflow/n8n-agents-sdk @n8n/agents zod`. Pin `@n8n/agents` and `zod` to
   what the target n8n bundles (3.6.8: `@n8n/agents@1.6.6`, `zod@3.25.76`).
2. **Set the target** to the n8n version the agent will be imported into: `.target('n8n@3.6.8')`.
3. **Never invent node tool `parameters`.** The SDK can't check them; n8n does on import. Get them by setting the
   tool up in the n8n builder and running `npx n8n-agents pull <agentId>`.
4. **Validate before handing anything over**: `npx n8n-agents validate agent.ts` (add `--strict` to fail on
   warnings). Read the `info` lines too: they list what someone must do in n8n after importing.
5. **Try it locally** when behaviour matters: `npx n8n-agents dev agent.ts --model openrouter/google/gemini-3.1-flash-lite -m "…"`.

## Canonical agent

<!-- include: docs/examples/tools/agent.ts -->
```ts
import { Agent, AI_GATEWAY, credential, customTool, mcp, nodeTool, Task } from '@subworkflow/n8n-agents-sdk';

const telegram = credential('Shop bot', 'telegramApi');

// A sub-agent packaged with the main agent. Its ID is wired into the parent for you.
const stockChecker = new Agent('Stock checker')
	.model('anthropic/claude-haiku-4-5', AI_GATEWAY)
	.instructions('Answer questions about stock levels. Say "unknown" if you are not sure.');

export default new Agent('Shop assistant')
	.target('n8n@3.6.8')
	.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)
	.instructions('Help customers with orders. Use order_total for prices. Ask the stock checker about availability.')
	// A custom tool: TypeScript in a file, run by n8n in its sandbox
	.tool(customTool('./tools/order-total.ts'))
	// An n8n node as a tool. $fromAI() marks the values the model fills in.
	.tool(
		nodeTool({
			name: 'telegram_send',
			description: 'Send a Telegram message to the shop team.',
			type: 'n8n-nodes-base.telegram',
			version: 1.2,
			parameters: {
				resource: 'message',
				operation: 'sendMessage',
				chatId: "={{ $fromAI('chatId', 'Chat id', 'string') }}",
				text: "={{ $fromAI('text', 'Message text', 'string') }}",
			},
			credentials: { telegramApi: telegram },
			requireApproval: true, // a person approves each message before it's sent
		}),
	)
	// An MCP server (this one is public and needs no auth)
	.mcp(mcp('deepwiki').url('https://mcp.deepwiki.com/mcp').description('Answers questions about GitHub repositories.'))
	// Delegate to another agent
	.subAgent(stockChecker, { useWhen: 'The customer asks whether something is in stock.' })
	// A scheduled task: the agent runs with this objective on a timer
	.task(new Task('Morning summary').daily('08:30', 'Europe/London').objective("Summarise yesterday's orders for the team."));
```

A custom tool is one self-contained file:

<!-- include: docs/examples/tools/tools/order-total.ts -->
```ts
// tools/order-total.ts: a custom tool. It runs in n8n's sandbox: no network, no Node APIs.
import { Tool } from '@n8n/agents';
import { z } from 'zod';

export default new Tool('order_total')
	.description('Add up order lines and apply VAT. Use whenever the user asks what an order costs.')
	.input(
		z.object({
			lines: z.array(z.object({ price: z.number().describe('Unit price'), quantity: z.number().int().min(1) })),
			vatPercent: z.number().default(20).describe('VAT rate in percent'),
		}),
	)
	.output(z.object({ net: z.number(), vat: z.number(), total: z.number() }))
	.handler(async ({ lines, vatPercent }) => {
		const net = lines.reduce((sum, l) => sum + l.price * l.quantity, 0);
		const vat = Math.round(net * vatPercent) / 100;
		return { net, vat, total: net + vat };
	});
```

## Traps

| Trap | Do this |
| --- | --- |
| Custom tool imports anything but `@n8n/agents` / `zod`, calls `fetch`, or uses `process`/`Buffer` | n8n runs tools in a bare sandbox (no network, 5 s, 32 MB). Use a node tool or a workflow for API calls. Check with `dev --sandbox` |
| Expecting the AI gateway in `dev`/`test` | Not available locally: pass `--model` and set `<PROVIDER>_API_KEY` |
| Renaming an agent | The ID derives from the name, so it becomes a new agent. Pin `.id('16LettersOrDigit')` first |
| Two agents in one project with skills of the same name (n8n 3.2+) | Import fails with 422. Give skills agent-specific names (`.name(...)`) |
| Building for 3.0.1 and importing into 3.2 (or back) | 400 on import. Build for the target you import into |
| Expecting channels to work after import | Imports never connect channels: connect once in the n8n UI |
| Packaged sub-agents or workflows | Arrive unpublished; the parent can't publish until they are (`push --publish publish-all`) |
| `config.guardrails.tools` for safety | n8n 3.2.2 validates tool guardrails on publish but doesn't apply them at run time. Check the version you deploy to |
| `.humanReview(…)` on n8n Cloud | Off by default (`N8N_AGENTS_MODULES=human-review`): the import fails with 422 |
| `scripts/` or binary files in a skill before 3.4.1 | Only `references/*.md` there |
| Web search on non-Anthropic/OpenAI models | Needs `.webSearch({ provider: 'brave' | 'searxng', credential })` |
| `file()` paths | Relative to the agent file's folder (CLI) or `build({ baseDir })` |
| Building in a Worker | Import from `@subworkflow/n8n-agents-sdk/core`; files via `memoryFiles({...})`; custom tools via `CustomTool.fromSource({ code, descriptor })` from `n8n-agents describe-tool` |
| An option the builder lacks | `.raw({ ... })` merges config keys; still validated against the target |

## Verify

```sh
npx n8n-agents validate agent.ts --strict
npx n8n-agents build agent.ts -o out.n8np && npx n8n-agents inspect out.n8np
npx n8n-agents test agent.ts --model … --cassettes replay      # if the agent has evals and recorded cassettes
```

## References

| File | Read it when |
| --- | --- |
| `references/cheatsheet.md` | You need a method, command or limit quickly |
| `references/troubleshooting.md` | An import, install or local run fails |

---

Maintained by [Subworkflow AI Limited](https://subworkflow.ai). Not affiliated with or endorsed by n8n.
