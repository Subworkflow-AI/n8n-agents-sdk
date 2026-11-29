# Running locally (`dev`)

`n8n-agents dev` runs the agent on your machine and opens a chat in the terminal. Try changes without pushing.

```sh
OPENROUTER_API_KEY=… npx n8n-agents dev agent.ts --model openrouter/google/gemini-3.1-flash-lite
```

Tool calls and their results stream as they happen. Each turn ends with its token count, cost and time. The agent
is rebuilt when its source changes, and the conversation carries on.

| Command | Does |
|---|---|
| `/reset` | Start a new conversation |
| `/task <name>` | Run a schedule's objective now |
| `/reload` | Rebuild the agent |
| `/exit` | Quit |

`-m "message"` sends one message and exits. Add `--json` for output a script can read.

Every run is logged as JSON lines in `.n8n-agents/runs/` next to the agent, including approvals and the runtime's
warnings. Keep `.n8n-agents/` out of git.

## The model

n8n's credentials, including the AI gateway, aren't available on your machine, so you bring a model and its key:
`--model`, else `N8N_AGENTS_DEV_MODEL`, else the agent's own model, with `<PROVIDER>_API_KEY` from your
environment (for example `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`). A cheap model is fine for most checks:
`openrouter/google/gemini-3.1-flash-lite` costs about $0.001 a turn.

## What's real and what's mocked

| Part | Locally |
|---|---|
| Instructions, skills, reasoning, max iterations, tool concurrency, memory | Real (`@n8n/agents`; memory in-process) |
| Custom tools | Real, from their files. Add `--sandbox` to run them under n8n's rules |
| Node tools | Mocked. Without a mock they return a placeholder |
| Workflow tools | Mocked, or run on n8n with `--remote` |
| MCP servers | Real. Auth from `MCP_<NAME>_TOKEN` or `MCP_<NAME>_HEADERS` (JSON) |
| Sub-agents | Packaged ones run locally. Ones that only exist on n8n are skipped |
| Approvals | Asked in the terminal: `? approve … [y/N]`. `--approve yes` or `no` answers for you |
| Web search | The provider's own (Anthropic, OpenAI), else Brave (`BRAVE_API_KEY`) or SearXNG (`SEARXNG_URL`) |
| Budget | Enforced: a stopped run shows `⛔ stopped by guardrail: budget.session` |
| Tool guardrails, `workflow` ones included | Listed, not applied |
| Approval routes and human review | Not applied: only `requireApproval` asks |
| Channels | Not run: use the terminal |

## Mocks

Mocks go in `<agent>.mocks.ts` next to the agent (or `--mocks <file>`), keyed by tool name. Each returns what the
real tool would:

<<< @/examples/workflows/agent.mocks.ts

`--no-mocks` ignores the file.

## Custom tools under n8n's rules (`--sandbox`)

In n8n a custom tool runs in a bare V8 isolate: no `process` or `Buffer`, only `@n8n/agents` and `zod` to import,
no `fetch`, timers that fire at once, console output thrown away, and 5 seconds per call. `--sandbox` runs your
tools under the same rules, so a tool that only works in Node fails on your machine rather than after you push.

It's a behaviour check, not a security boundary, and it doesn't enforce n8n's 32 MB memory limit.

## Workflow tools on n8n (`--remote`)

```sh
npx n8n-agents dev agent.ts --remote --instance staging --no-mocks
```

n8n's public API can't run a workflow, so `--remote` deploys a small **dev bridge** workflow to the instance: a
webhook at a secret URL that runs the agent's workflow tools and returns their output. The agent's packaged
workflows are deployed with it.

- **Use a dev instance.** The bridge is protected by its secret URL, stored in `.n8n-agents/` next to the agent.
- It only runs **the agent's own workflow tools**, and only with the inputs the tool declares as `ai`.
- It's **published while the session runs and unpublished when it ends**.
- Workflows must be published to run this way. Packaged ones are published by the deploy.

## From code

`createLocalAgent(compiled, { model, mocks, workDir, remote })` and `DevSession` are the building blocks the CLI
uses. `model` can also be an AI SDK `LanguageModel`, such as a scripted mock, to run agents in your own tests with
no network.
