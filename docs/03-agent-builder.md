# The Agent builder

`new Agent(name)` starts an agent. Every method returns the agent, so calls chain. This page covers the agent's
own settings. Tools, skills, schedules and sub-agents have their own pages.

<<< @/examples/agent-builder/agent.ts

## Identity

| Method | What it sets |
|---|---|
| `.id('SupportTriage001')` | The agent's ID: exactly 16 letters or digits. Default: derived from the name. |
| `.target('n8n@3.6.8')` | The n8n version to build for. Default: the newest tested version. |
| `.description(text)` | The description shown in n8n. |
| `.icon(name, gradient?)` | The icon and its background: `{ from, to }` colours as `#RRGGBB`, optional `angle` (0–359). n8n's default icon is `robot`. |
| `.availableInMCP()` | Lists the agent on the instance's MCP server. |

## Model and instructions

```ts
.model('anthropic/claude-sonnet-4-5', AI_GATEWAY)          // n8n Cloud's AI gateway: no credential needed
.model('anthropic/claude-sonnet-4-5', credential('Anthropic', 'anthropicApi'))
.instructions('You triage support requests…')               // or file(), bytes, base64(): see Skills and content
```

The model is `provider/model`. With a credential, n8n uses that provider account; with `AI_GATEWAY` it uses the
instance's gateway credits.

## How it runs

| Method | Config key | Notes |
|---|---|---|
| `.reasoning('low' \| 'medium' \| 'high')` | `config.reasoning` | For models that support reasoning. |
| `.maxIterations(n)` | `config.maxIterations` | 1–200. Steps per run before it stops. |
| `.toolCallConcurrency(n)` | `config.toolCallConcurrency` | 1–100. Tool calls run at the same time. |
| `.promptCaching(true \| options)` | `config.promptCaching` | |
| `.webSearch(true \| { provider, credential })` | `config.webSearch` | Native search exists for Anthropic and OpenAI models. Others need `provider: 'brave'` or `'searxng'` with a credential, or the run fails. |

## Memory

```ts
.memory({ observational: true, episodic: { credential: MANAGED, topK: 5 } })
```

Calling `.memory()` turns on memory stored by n8n. Observational memory comes with it: n8n turns it on whenever
memory is set, unless you pass `observational: false`. Episodic memory is separate and needs a credential
(`MANAGED` uses n8n Cloud's). Both take tuning options; see `MemoryOptions` in the [API reference](./api/).

## Limits

```ts
.budget({ enabled: true, monthlyBudgetUsd: 50, alertThresholdPercent: 80, sessionCostCapUsd: 0.5 })
```

A run stops before its next model call once the conversation has cost `sessionCostCapUsd`, or the agent has
spent `monthlyBudgetUsd` this month. It finishes with a guardrail stop (`budget.session` or `budget.monthly`).

`.guardrail({...})` adds a check that runs before or after a tool call (keywords, personal data, secret keys,
URLs, an LLM check, or a workflow). Tool guardrails need n8n 3.2 or later. On 3.2.2, n8n checks them
when you publish but doesn't apply them when the agent runs, so don't rely on them yet.

From n8n 3.4.1 a guardrail can also be a workflow of your own, run before each covered call:

```ts
.guardrail({ kind: 'workflow', id: 'policy', workflow: checkWorkflow, publish: true })
// or one that's already on n8n: .guardrail({ kind: 'workflow', id: 'policy', workflowId: '…' })
```

The workflow starts with **When Executed by Another Workflow** and receives `toolName`, `input` and `guardrailName`.
The call is stopped if any output item has `tripwireTriggered: true`, or if the workflow fails or takes longer than
30 seconds. It only runs before a call, and it must be published before the agent can be. A `workflow` given in code
is packaged with the agent; leave `tools` out to check every tool. n8n 3.4.1 imports, exports and checks this on
publish; how it behaves during a run is *read from n8n's source*.

On n8n 3.6.8, `response` says what happens to a flagged call: `block` stops it, `redact` removes the match (only
`keywords`, `pii`, `secretKeys` and `urls`), and `approval` sends it to a human review. Left out, `pii` and `secretKeys`
redact and the others block.

```ts
.guardrail({ kind: 'pii', id: 'pii', type: 'all', response: 'block' })
.humanReview({ id: 'policy_review', name: 'Policy', method: 'workflow', workflow: decisionWorkflow })
.guardrail({ kind: 'urls', id: 'links', response: 'approval', approvalConfigurationId: 'policy_review' })
```

The review must be a `workflow` one, and human review is off by default in n8n.

`.sandboxEgress(false)` (3.6.8) keeps the agent's sandbox off the public internet. Without it, the instance's policy
decides, and an instance that turns egress off wins over `.sandboxEgress(true)`. `.responsesApi()` calls a Microsoft
Foundry (`azure-openai/…`) deployment on the Responses API.

On n8n 3.7.5, `.modelGuardrail({...})` checks the model call itself: the last user message on the way in, and the
model's answer on the way out. It takes the same kinds as `.guardrail`, without `tools`:

```ts
.modelGuardrail({ kind: 'pii', id: 'pii_in', type: 'all', stage: 'before', response: 'redact' })
.modelGuardrail({ kind: 'jailbreak', id: 'jailbreak' })   // no stage: before and after
```

That version also lets any guardrail run at `stage: 'both'`, lets a `workflow` guardrail run after a call, and gives
the check workflow a `stage` field. For a model call, `toolName` is `model` and `input` is the text being checked.

On n8n Cloud 3.7.5, a `redact` keyword reached the model as `<KEYWORD>`, and `block` stopped the run on either side of
the model call. **A blocked run still ends with status `success`**: over the API its `response` is an empty string and
its token counts are `null`, even when the model had already been called. Treat an empty answer as a possible block.

## What it compiles to

`agent.toConfig()` returns the builder JSON. For the agent above:

```json
{
  "name": "Support triage",
  "model": "anthropic/claude-sonnet-4-5",
  "instructions": "You triage support requests. Classify each one, then draft a short first reply.",
  "description": "Sorts incoming support requests and drafts first replies.",
  "credential": "mh5AsdUzswsD5fkA",
  "personalisation": { "icon": "robot", "gradient": { "from": "#152DFF", "to": "#7A5CFF", "angle": 135 } },
  "memory": {
    "enabled": true,
    "storage": "n8n",
    "observationalMemory": { "enabled": true },
    "episodicMemory": { "enabled": true, "credential": "managed", "topK": 5 }
  },
  "config": {
    "reasoning": "low",
    "maxIterations": 20,
    "toolCallConcurrency": 4,
    "promptCaching": { "enabled": true },
    "guardrails": {
      "budget": { "enabled": true, "monthlyBudgetUsd": 50, "alertThresholdPercent": 80, "sessionCostCapUsd": 0.5 }
    },
    "webSearch": { "enabled": true, "provider": "auto" }
  }
}
```

`credential` is the ID derived from the credential's type and name. `availableInMCP` isn't in the builder JSON:
it's stored on the agent, so it only travels in packages.

## Options the SDK doesn't cover

`.raw(config)` merges keys over the generated config (shallow, per key). Use it for options n8n adds before the
SDK has a method for them. The result is still validated against the target, so a key the target doesn't know is
reported.
