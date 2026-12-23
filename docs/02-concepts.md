# Concepts

A few ideas explain most of how the SDK behaves.

## Two formats n8n accepts

n8n can take an agent in two forms:

| | Builder JSON | Package (`.n8np`) |
|---|---|---|
| What it is | The agent's configuration | A gzipped archive: a manifest plus files |
| How you import it | **Import JSON** in the agent builder | `POST /api/v1/n8n-packages/import` (what `push` does) |
| Carries | Settings, tool and skill references | Everything: custom tool code, skill contents, schedules, workflows, sub-agents |

The SDK builds both from the same source. `n8n-agents build --config-only` (or `agent.toConfig()`) gives you the
builder JSON. Anything that has a body, like a custom tool's code, only travels in a package, so use packages
unless you're pasting into the UI.

## Building is lazy

Builder methods only record what you asked for. Nothing is read, imported or checked until `build()`, so the
order of calls doesn't matter and files only have to exist at build time.

`build()` compiles the agent and its packaged sub-agents into a `CompiledPackage`: the config, tool and skill
bodies, schedules and the credentials they use. `createPackage()` turns that into `.n8np` bytes.

## IDs come from names

n8n identifies agents, skills, schedules and credentials by ID. An import updates whatever already has the same
ID. So you never have to copy IDs from an instance into your source, the SDK derives them:

- an **agent** ID from its name (16 letters or digits),
- a **skill** or **schedule** ID from the agent's ID and the skill or schedule name,
- a **credential** ID from its type and name.

The same source always builds the same IDs, so pushing again updates the agent in place. Renaming an agent gives
it a new ID, which makes it a new agent on n8n. To rename without that, pin the ID with `.id('…')` first.

## Problems are collected, not thrown

`build()` and `validatePackage()` return **issues** instead of stopping at the first problem, so you see all of
them at once. Each has a level:

- **error**: n8n would reject the package. `validate` and `push` stop.
- **warning**: n8n would accept it but change or drop something, or it won't work as you'd expect.
- **info**: worth knowing, such as "packaged sub-agents are imported unpublished".

All three ideas in one script:

<<< @/examples/concepts/ids-and-issues.ts

```text
same name, same ID: true
new name, new ID: true
instructions: Read at build time.
✖ error [Broken] config.model: must be "provider/model", e.g. "anthropic/claude-sonnet-4-5"
✖ error [Broken] config.config.maxIterations: Number must be less than or equal to 200
```

A few problems do throw, because there's nothing to build: for example a skill folder without `SKILL.md`, or a
sub-agent that delegates back to itself.

## Targets

Agents are in preview and the format changes between n8n releases. A **target** (`n8n@3.6.8`, `n8n@3.4.1`, `n8n@3.4.0`, `n8n@3.2.2`, `n8n@3.0.1`) is
one tested release: which options exist, their limits, and how the package is laid out. Validation checks against
the target you build for. See [Targets and n8n versions](./08-targets).

## Credentials by name

Source never contains secrets or instance IDs. You declare a credential by its name and n8n type, such as
`credential('Shop bot', 'telegramApi')`. On import, n8n binds it to the credential with that name and type in
the target project. If there isn't one, the import fails by default, or `push --credentials create-stub` creates
an empty one for you to fill in. See [Push and pull](./10-push-and-pull).
