# Tools

An agent can use five kinds of help: custom tools, n8n nodes, MCP servers, other agents and workflows. It can also
run on a schedule. This page covers all but workflows, which have [their own page](./07-workflows).

<<< @/examples/tools/agent.ts

## Custom tools

A custom tool is a TypeScript file whose default export is a `Tool` from `@n8n/agents`:

<<< @/examples/tools/tools/order-total.ts

`customTool('./tools/order-total.ts')` packages the file. At build time the SDK runs it once in Node to read its
name, description and input and output schemas (the tool's *descriptor*). n8n runs the code itself.

n8n runs custom tools in a sandbox, so the file must follow its rules. `validate` checks them:

- **One file.** It may only import `@n8n/agents` and `zod` (n8n's own copies). Anything else is an error.
- **No network.** `fetch()` is an error. Use a node tool or a workflow to call an API.
- **No Node APIs.** `process`, `Buffer` and `node:` modules aren't there (a warning).
- **Short.** Each call has 5 seconds and 32 MB.

Match `@n8n/agents` and `zod` to the versions your n8n bundles (n8n 3.6.8: `@n8n/agents` 1.6.6 and
`zod` 3.25.76) so the schemas the SDK reads are the ones n8n sees. Write tools with the zod 3 API: n8n gives them that
even where it bundles zod 4 (3.7 and later), and so does the SDK, whichever zod you have installed. `z.email()` and
other zod 4 functions fail.

`n8n-agents dev --sandbox` runs your tools under the same rules on your machine. See
[Running locally](./12-running-locally).

### Without Node

Reading a descriptor means running the file, which a Cloudflare Worker or browser can't do. There, pass the code
and a stored descriptor instead:

```ts
CustomTool.fromSource({ code, descriptor })
```

`n8n-agents describe-tool tools/order-total.ts` prints both as JSON. See [Workers and browsers](./14-workers-and-browsers).

## Node tools

`nodeTool({...})` uses an n8n node as a tool, like **Add tool → node** in the builder:

- `type` and `version`: the node type, such as `n8n-nodes-base.telegram`, and its version.
- `parameters`: the node's parameters. Values the model should fill in use `$fromAI(key, description, type)`
  inside an expression.
- `credentials`: keyed by n8n credential type, for example `{ telegramApi: credential('Shop bot', 'telegramApi') }`.

The SDK doesn't know each node's parameters. n8n checks them on import against the node's definition. The
easiest way to get them right: set the tool up once in the n8n builder, then [`pull`](./10-push-and-pull) the
agent into source.

## Approval and switching tools off

Every tool takes `requireApproval` and `enabled`:

```ts
nodeTool({ …, requireApproval: true })   // a person approves each call in the chat
customTool('./tools/refund.ts').requireApproval()
customTool('./tools/old.ts').enabled(false)
```

From n8n 3.4.1, `approvalRoute` says who approves. `{ type: 'conversation' }` is the person in the chat:

```ts
nodeTool({ …, requireApproval: true, approvalRoute: { type: 'conversation' } })
mcp('docs').url('…').approvalRoute({ type: 'conversation' })
```

### Human review

n8n 3.4.1 and later can also send an approval to other people, after the person in the chat confirms: through a decision
workflow, or a Slack, Telegram or Discord message. It's **off by default**: the instance needs `human-review` in
`N8N_AGENTS_MODULES`, and without it the import fails with 422, "Human review is not enabled on this instance".

```ts
agent
	.humanReview({ id: 'review_lead', name: 'Team lead', method: 'channel', channel: 'telegram',
		credential: credential('Review bot', 'telegramApi'), recipient: { kind: 'user', id: '123456789' } })
	.humanReview({ id: 'review_policy', name: 'Policy check', method: 'workflow', workflow: decisionWorkflow })
	.tool(customTool('./tools/refund.ts', {
		requireApproval: true,
		approvalRoute: { type: 'configuration', configurationIds: ['review_lead', 'review_policy'] },
	}))
```

Every listed review must approve, in order. A decision workflow starts with **Request from agent**
(`n8n-nodes-base.agentDecisionTrigger`) and returns `{ approved, reason? }`. n8n's export clears the credential of a
channel review, so it has to be chosen again on the target.

The SDK's shapes for human review are **read from n8n's source and not yet verified by an import**, because our test
instance has it turned off. Try one on your instance before you rely on it.

## MCP servers

```ts
mcp('deepwiki').url('https://mcp.deepwiki.com/mcp')
mcp('docs')
	.url('https://mcp.example.com/mcp')
	.auth('bearerAuth', credential('Docs MCP', 'httpBearerAuth'))
	.permissions({ read: 'always_allow', write: 'require_approval' })
	.block('delete_page')
```

The transport defaults to streamable HTTP (`.transport('sse')` for older servers). `permissions` sets the default
for the server's read and write tools; `allow`, `requireApproval` and `block` override single tools.
`.registry('@n8n/mcp-registry.github')` uses a server from n8n's registry.

## Sub-agents

`.subAgent(agent, { useWhen })` lets the agent delegate. Pass an `Agent` to package it alongside: its ID is wired
into the parent for you. Pass a string to use an agent that already exists on n8n, by its ID.

```text
ℹ info: packaged sub-agents are imported unpublished: publish them before the parent can delegate to them
```

Packaged sub-agents arrive unpublished, and a parent can only delegate to published agents. Publish them in n8n,
or push with `--publish publish-all`.

`.maxSubAgents(n)` limits how many run at once (1–20). `.subAgentModels({ low, medium, high })` picks a model
by how hard the delegated job is.

## Schedules

A `Task` runs the agent on a timer with an objective:

```ts
new Task('Morning summary').daily('08:30', 'Europe/London').objective("Summarise yesterday's orders for the team.")
```

| Method | Cron |
|---|---|
| `.hourly(minute)` | `M * * * *` |
| `.daily('08:30')` | `30 8 * * *` |
| `.weekly('mon', '08:00')` | `0 8 * * 1` |
| `.monthly(1, '09:00')` | `0 9 1 * *` |
| `.cron('*/15 9-17 * * 1-5')` | as given |

Each takes an optional time zone (IANA name). `.enabled(false)` packages it switched off.
