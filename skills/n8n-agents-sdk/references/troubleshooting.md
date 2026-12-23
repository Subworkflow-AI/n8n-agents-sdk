<!-- Generated from docs/18-troubleshooting.md by `npm run skill:sync`. Edit the docs page, not this file. -->

# Troubleshooting

## Installing

**`npm error 404` for `@subworkflow/n8n-agents-sdk`.** Check the name, including the `@subworkflow` scope. If your
project has an `.npmrc` that sends the `@subworkflow` scope to another registry, remove that line: the package is on
the public npm registry.

**`ERESOLVE` about `zod`.** `@n8n/agents` decides which zod you can install: 1.6.6 (n8n 3.6.8) and earlier pin zod
3.25.76, and 1.7.4 (n8n 3.7.5) needs zod 4.6.7 or later. Change both together. A project that needs the other zod (Better
Auth uses zod 4, for example) can't also install `@n8n/agents` at its root. Use `/core`, which needs only zod and accepts 3.25 or 4, and keep the
Node features (CLI, custom tool files, `dev`, `test`) in a separate folder with its own `package.json`.

**`EBADENGINE` about `@n8n/agents`.** Version 1.7.4 asks for Node 26. The SDK's own tests pass with it on Node 24, where
npm only warns.

## Importing

`push` (and `importPackage`) report n8n's answer. The status says what kind of problem it is.

| Status | Message or issue | Cause and fix |
|---|---|---|
| 400 | `Package Agent file at agents/…/agent.json failed schema validation.` | The package is for another n8n version. A 3.0.1 package with skills doesn't import on 3.2: build with `.target('n8n@3.2.2')` |
| 400 | `Package credential file at credentials/…/credential.json failed schema validation.` | A credential value isn't an n8n expression. Use `={{ $secrets.… }}` or `={{ $vars.… }}` |
| 409 | `agent-conflict`, `kind: "existing"` | The agent already exists and you pushed with `--conflict fail`. Use `new-version` to update it |
| 409 | `agent-dependency-unresolved`, `dependencyType: "workflow"` | A workflow tool points at a workflow that isn't on the target. Package it (`workflowTool({ workflow })` with a workflow-sdk workflow), or fix `workflowId` |
| 422 | `agent-invalid` at `config`: "Human review is not enabled on this instance" | The agent uses `hitlConfigurations`. The instance needs `human-review` in `N8N_AGENTS_MODULES`, or remove `.humanReview(…)` and the routes to it |
| 422 | on `publish`: `workflow "…" is not published` | Publish the workflows the agent uses (tools and check workflows) first |
| 422 | `credential-unresolved`, `kind: "not_found"` | No credential with that name and type in the project, and `--credentials must-preexist`. Create it in n8n, check the name, or push with `--credentials create-stub` |
| 422 | `credential-unresolved`, `kind: "type_mismatch"` | A binding points at a credential of a different type |
| 422 | `agent-invalid` at `skills.<id>`: the name is taken | On n8n 3.2, another skill in the project already has this name. Rename the skill with `.name()` or in `SKILL.md`, or remove the old skill in n8n (Settings → Context → Skills) |

The 422 on skill names often comes from the upgrade to 3.2: it turned each agent's own skills into project skills,
renaming them to `name (Agent name)`. A leftover skill with the original name, used by no agent, then blocks the import.
Settings → Context → Skills shows which agents use each skill.

### After a successful import

- **A channel shows `setup-required`.** Imports never connect channels. Connect it once in the n8n UI; later
  `new-version` imports keep the connection.
- **Publishing is `blocked` with `incomplete-credential`.** A credential created from the package wasn't marked
  complete. Fill it in in n8n, or declare it with `dataIsComplete: true`.
- **The agent can't be published because of a workflow or sub-agent.** Packaged workflows and sub-agents arrive
  unpublished. Publish them first, or push with `--publish publish-all`.
- **A tool or schedule is missing.** n8n drops references with nothing behind them without saying so. `validate`
  reports these as errors, so check you pushed what you validated.

## Running locally

**`No OPENROUTER_API_KEY for model "…"`.** `dev` and `test` call the model themselves: set the provider's key, or
pick another model with `--model`. The agent's AI gateway isn't available outside n8n.

**`Web search is enabled but no fallback search provider is configured`.** Only Anthropic and OpenAI models have
their own web search. For other models, set `BRAVE_API_KEY` or `SEARXNG_URL` locally, and give the agent
`.webSearch({ provider: 'brave', credential })` for n8n.

**A custom tool works in `dev` but fails in n8n.** Run with `--sandbox`. n8n's sandbox has no network, no Node APIs
and only `@n8n/agents` and `zod` to import.

**`Workflow is not active and cannot be executed` with `--remote`.** Workflows must be published to run through the
dev bridge. Packaged workflows are published by the deploy; publish existing ones in n8n.

## Replaying cassettes

**A case fails on replay with a request that wasn't recorded.** Something in the request changed: the instructions,
a tool, the model, or the case. The error names the fields that differ from the closest recording. If the change
was intended, record again with `--cassettes record` (or `auto` to record only what's new).

**Replay asks for an API key.** Upgrade to 0.3.0 or later. Earlier versions didn't treat an empty
`<PROVIDER>_API_KEY` as unset, and CI sets one when a secret is missing.
