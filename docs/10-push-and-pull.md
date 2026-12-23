# Push and pull

`push` imports an agent into n8n. `pull` goes the other way: it exports an agent and writes SDK source for it.
Both use n8n's public API.

## The API key

In n8n, **Settings → n8n API**, create a key with custom scopes: `agent:import` to push, `agent:export` to pull.
Set the instance URL (ending in `/api/v1`) and key in your environment or a `.env` file next to where you run the
CLI:

```ini
N8N_API_URL=https://your-instance.app.n8n.cloud/api/v1
N8N_API_KEY=…

# More instances, picked with --instance staging
N8N_API_URL_STAGING=https://staging.example.com/api/v1
N8N_API_KEY_STAGING=…
```

## Push

```sh
npx n8n-agents push agent.ts                         # or a built package: push shop.n8np
npx n8n-agents push agent.ts --instance staging --project <projectId>
```

```text
Importing into your-instance.app.n8n.cloud (new-version)…
  agent Shop assistant → Vw4KMF3eUUrbhBxx: created
  agent Stock checker → FfZR1FkFoAui1xBV: created
  credentials: matched 1
```

| Option | Values | Default |
|---|---|---|
| `--project` | a project ID | the API key owner's personal project |
| `--conflict` | `fail`, `skip`, `new-version` | `new-version`: replace the existing agent's draft |
| `--publish` | `preserve-published-state`, `match-source`, `publish-all`, `unpublish-all` | n8n's: leave publishing as it is |
| `--credentials` | `must-preexist`, `create-stub`, `create-with-values` | `must-preexist` |
| `--match` | `name-and-type`, `id-only`, `type-only` | `name-and-type` |
| `--dry-run` | | validate and package only |

`new-version` replaces the agent's whole draft with the package: nothing is merged. Published versions stay live
until you publish again.

### Credentials

Source declares credentials by name and type: `credential('Shop bot', 'telegramApi')`. With the default
`--match name-and-type`, the import binds it to the credential with that name and type in the target project.
If there isn't one:

- `must-preexist` (the CLI's default) stops the import, so nothing is half-created.
- `create-stub` creates an empty credential with that name for you to fill in.
- `create-with-values` creates it with values from the package. Values must be n8n expressions, such as
  `={{ $secrets.telegramToken }}`: packages never carry secrets. Declare them with
  `credential(name, type, { data, dataIsComplete: true })`. Without `dataIsComplete`, n8n creates the credential
  but blocks publishing.

To use a specific credential instead, pin its ID: `credential('Shop bot', 'telegramApi', { id: '…' })`, and push
with `--match id-only`.

### From code

<<< @/examples/push-pull/push.ts

`importPackage` throws `N8nApiError` when n8n refuses the import; its `status` and `body` say why. See
[Troubleshooting](./18-troubleshooting).

## Pull

```sh
npx n8n-agents pull <agentId> -o shop           # from the instance (needs agent:export)
npx n8n-agents pull shop.n8np -o shop           # or from a package file
```

```text
Wrote 4 file(s) to shop/:
  agent.ts
  stockchecker.instructions.md
  instructions.md
  tools/order_total.ts
```

| File | Contains |
|---|---|
| `agent.ts` | Builder calls for the whole agent. Sub-agents are `const`s; the main agent is the default export |
| `instructions.md` (`<name>.instructions.md` for sub-agents) | The instructions |
| `tools/<id>.ts` | Custom tool code, unchanged |
| `skills/<name>/SKILL.md`, `references/*` | Skills |
| `workflows/<name>-<id>.json` | Packaged workflows |

- **IDs are kept** (`.id(...)` on the agent, skills and schedules), so pushing the source back updates the same
  agent instead of creating a copy.
- **Credentials become `credential(name, type)`**, which is what push matches on.
- **Options without a builder method go into `.raw({...})`**, so the rebuilt agent matches what you pulled.

The test suite pulls real exports from n8n 3.0.1, 3.2.2, 3.4.0, 3.4.1 and 3.6.8, and each one rebuilds to the same configuration.

`pull` is also the quickest way to get node tool parameters right: set the tool up in the n8n builder, then pull.

### From code

<<< @/examples/push-pull/pull.ts

The CLI also exports the agent's sub-agents, so they come along as source. In a Worker, use
`pullPackage(readPackage(bytes))` and handle `result.files` yourself: `writePulled` needs a disk.
