# CLI reference

```sh
npx n8n-agents <command> [options]
```

Every command takes `agent.ts`, a module whose default export is an `Agent`. Relative paths in it (`file()`,
`skill()`, `customTool()`) resolve against the module's folder.

## Global options

| Option | Does |
|---|---|
| `--strict` | Treat warnings as errors |
| `--env <file>` | Load environment variables from this file. Default: `./.env`, if there is one |
| `-h`, `--help` | Show the help |

## `validate <agent.ts>`

Builds the agent in memory and reports every problem. Exits with code 1 on errors (or warnings, with `--strict`).
See [Validation and packages](./09-validation-and-packages).

## `build <agent.ts>`

Validates, then writes the package.

| Option | Does |
|---|---|
| `-o`, `--out <file>` | Output path. Default: `<agent-name>.n8np` next to the source |
| `--config-only` | Write only the builder JSON, for the builder's **Import JSON**. Custom tool code, schedules and skill contents aren't in it |

## `push <agent.ts | package.n8np>`

Validates, packages and imports into n8n. Needs `N8N_API_URL` and `N8N_API_KEY` (scope `agent:import`). See
[Push and pull](./10-push-and-pull).

| Option | Values | Default |
|---|---|---|
| `--instance <name>` | Use `N8N_API_URL_<NAME>` / `N8N_API_KEY_<NAME>` | `N8N_API_URL` / `N8N_API_KEY` |
| `--project <id>` | Target project | the API key owner's personal project |
| `--conflict <policy>` | `fail`, `skip`, `new-version` | `new-version` |
| `--publish <policy>` | `preserve-published-state`, `match-source`, `publish-all`, `unpublish-all` | n8n's default |
| `--credentials <mode>` | `must-preexist`, `create-stub`, `create-with-values` | `must-preexist` |
| `--match <mode>` | `name-and-type`, `id-only`, `type-only` | `name-and-type` |
| `--dry-run` | Validate and package, but don't import | |

## `pull <agentId | package.n8np>`

Writes SDK source for an agent on n8n (needs scope `agent:export`) or in a package file.

| Option | Does |
|---|---|
| `-o`, `--out <dir>` | Where to write. Default: `./<agent-name>` |
| `--instance <name>` | For an agent ID: which instance to export from |
| `--force` | Overwrite a folder that isn't empty |

## `list`

Lists the agents the API key's owner can see, with their ID, whether they're published, and their name. Needs n8n
3.3 or later and scope `agent:list`. An API key made before the upgrade doesn't have that scope: add it to the key in
n8n, or create a new key.

| Option | Does |
|---|---|
| `--instance <name>` | Which instance |
| `--project <id>` | Only agents in this project |
| `--json` | Print the full rows as JSON |

## `get <agentId>`

Prints an agent as n8n's API returns it, including its builder config and `configHash`, as JSON. Needs n8n 3.3 or
later and scope `agent:read`.

## `delete <agentId>`

Deletes an agent right away, even a published one with live channels. Needs n8n 3.3 or later and scope
`agent:delete`. Skills the agent used may stay behind in the project.

## `publish <agentId>`

Publishes the agent's current draft. n8n refuses (422) and says why if it can't, for example when a workflow the
agent uses isn't published. Needs n8n 3.4.1 or later and scope `agent:publish`.

| Option | Does |
|---|---|
| `--version-id <id>` | Publish this saved version instead of the draft |
| `--instance <name>` | Which instance |

## `unpublish <agentId>`

Stops the published version and disconnects its live channels. Needs n8n 3.4.1 or later and scope `agent:unpublish`.

## `archive <agentId>`

Archives an agent. Needs n8n 3.4.1 or later and scope `agent:delete`.

## `unarchive <agentId>`

Restores an archived agent. It stays unpublished.

## `run <agentId>`

Runs the **published** version of an agent on n8n, waits, and prints its answer. This is a real run: its tools act and
it costs model tokens. To try an agent locally, use [`dev`](#dev-agent-ts). n8n refuses (422) an agent that isn't
published or that uses anything needing approval. Exits 1 if the run doesn't succeed; stopping the command stops the
run. Needs n8n 3.5 or later and scope `agent:execute`, which an API key made before the upgrade doesn't have.

A run that a guardrail blocked still counts as `success`: the answer is empty and the token counts are `null` (*observed
on 3.7.5*). Check for an empty answer if you script this.

| Option | Does |
|---|---|
| `-m`, `--message <text>` | The message (required) |
| `--session <id>` | Continue this session; each run prints its session ID |
| `--instance <name>` | Which instance |
| `--json` | Print the run as JSON, with status, tokens and cost |

## `stop <agentId> <executionId>`

Stops a run. Needs n8n 3.5 or later and scope `agent:execute`.

## `executions <agentId>`

Lists an agent's runs, newest first. Runs as a sub-agent aren't included. Needs n8n 3.5 or later and scope `agent:read`.

| Option | Does |
|---|---|
| `--session <id>` | Only this session |
| `--status <status>` | Only `running`, `success`, `error`, `cancelled`, `interrupted` or `awaiting` |
| `--limit <n>` | How many (default 20) |
| `--instance <name>`, `--json` | As above |

## `versions <agentId>`

Lists an agent's saved versions, marking the published and the current one. Publish an older one with
`publish --version-id`. Needs n8n 3.5 or later and scope `agent:read`.

| Option | Does |
|---|---|
| `--version-id <id>` | Print this version's config, tools and skills as JSON instead |
| `--limit <n>` | How many (default 20) |
| `--instance <name>`, `--json` | As above |

## `skills`

Lists the skills the API key's owner can read. Takes `--project`, `--instance` and `--json`. Needs n8n 3.6 or later and
scope `skill:list`, which an API key made before the upgrade doesn't have.

## `get-skill <skillId>`

Prints a skill with its instructions and files as JSON. Needs n8n 3.6 or later and scope `skill:read`.

## `delete-skill <skillId>`

Deletes a skill with all its versions. n8n refuses (409) while an agent uses it. Needs n8n 3.6 or later and scope
`skill:delete`.

## `inspect <package.n8np>`

Lists a package's files and validates its agents against the n8n version the package came from.

## `describe-tool <tool.ts>`

Prints a custom tool's `{ code, descriptor }` as JSON, for `CustomTool.fromSource()` where tools can't be run
(Workers, browsers).

## `dev <agent.ts>`

Chat with the agent on your machine. Reloads when the source changes. See [Running locally](./12-running-locally).

| Option | Does |
|---|---|
| `--model <id>` | Model to run with. Default: `N8N_AGENTS_DEV_MODEL`, then the agent's model. Needs that provider's API key |
| `-m`, `--message <text>` | Send one message and exit |
| `--json` | With `-m`: print a machine-readable result |
| `--mocks <file>` | Tool mocks. Default: `<agent>.mocks.ts` next to the agent |
| `--no-mocks` | Ignore the mocks file |
| `--approve <ask\|yes\|no>` | Tools that need approval: ask (default in a terminal), always run, or always deny |
| `--sandbox` | Run custom tools under n8n's sandbox rules (no network or Node APIs, 5 s per call) |
| `--no-watch` | Don't reload on changes |
| `--remote` | Run workflow tools on n8n through a dev bridge (`--instance` and `--project` pick where). Dev instances only |

## `test <agent.ts>`

Runs the agent over its eval cases and scores them. Exits with code 1 if any case fails. See
[Testing](./13-testing).

| Option | Does |
|---|---|
| `--evals <file>` | Eval suite. Default: `<agent>.evals.ts` next to the agent |
| `--model <id>` | Model to run with, as for `dev` |
| `--judge-model <id>` | Model for LLM-judged checks. Default: the run model |
| `--filter <text>` | Only cases whose name contains this |
| `--concurrency <n>` | Cases at a time. Default: 3 |
| `--cassettes <mode>` | `record`, `replay` or `auto`: save model and judge calls per case and replay them |
| `--cassette-dir <dir>` | Where cassettes live. Default: `<agent>.cassettes/` |
| `--remote`, `--mocks`, `--no-mocks`, `--sandbox`, `--json` | As for `dev` |

## Environment

| Variable | Used by |
|---|---|
| `N8N_API_URL`, `N8N_API_KEY` | `push`, `pull`, `list`, `get`, `delete`, `dev --remote`. The URL ends in `/api/v1` |
| `N8N_API_URL_<NAME>`, `N8N_API_KEY_<NAME>` | the same, with `--instance <name>` |
| `N8N_AGENTS_DEV_MODEL` | `dev`, `test`: the default model |
| `<PROVIDER>_API_KEY` | `dev`, `test`: the model's key, e.g. `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY` |
| `MCP_<NAME>_TOKEN`, `MCP_<NAME>_HEADERS` | `dev`, `test`: MCP server auth |
| `BRAVE_API_KEY`, `SEARXNG_URL` | `dev`, `test`: web search for models without their own |
