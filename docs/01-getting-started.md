# Getting started

The SDK turns TypeScript source into an n8n Agent you can import into n8n. You write the agent with a builder,
the SDK checks it against the n8n version you target, packages it as an `.n8np` file and imports it through n8n's
public API.

This page takes you from an empty folder to an agent on your n8n instance.

## What you need

- **Node.js 24** or later.
- **An n8n instance with Agents**: n8n 3.0.1 or later. The SDK targets 3.0.1, 3.2.2, 3.4.0, 3.4.1, 3.6.8 (the default) and 3.7.5.
- **An [n8n API key](#import-into-n8n)** with the `agent:import` scope, to import agents.

## Install

Install the SDK from npm, with the versions of `@n8n/agents` and `zod` that your n8n release bundles. For
n8n 3.6.8:

```sh
npm i -D @subworkflow/n8n-agents-sdk @n8n/agents@1.6.6 zod@3.25.76 tsx
```

For n8n 3.7.5, install `@n8n/agents@1.7.4 zod@4.6.7` instead and add `.target('n8n@3.7.5')` to your agents.
`@n8n/agents` 1.7.4 asks for Node 26.

`@n8n/agents` and `zod` are only needed for the Node features (the CLI, custom tool files, local runs and evals).
Building in a Cloudflare Worker or a browser needs neither: see [Workers and browsers](./14-workers-and-browsers).

## Your first agent

An agent is a module whose default export is an `Agent`. Here it reads its instructions from a Markdown file
next to it:

::: code-group

<<< @/examples/getting-started/agent.ts

<<< @/examples/getting-started/instructions.md

:::

- `.target('n8n@3.6.8')` picks the n8n version to build for. It decides which options exist and how the package
  is laid out. See [Targets and n8n versions](./08-targets).
- `.model(id, AI_GATEWAY)` uses the model through n8n's AI gateway, so no model credential is needed.
- `file('./instructions.md')` is read when the agent is built, relative to the agent's folder.

## Check it

```sh
npx n8n-agents validate agent.ts
```

```text
Valid for n8n@3.6.8:
  Front desk (X3mvZUEWRTgPYsYi): 0 custom tool(s), 0 skill(s), 0 schedule(s), 0 workflow(s), 0 credential(s)
```

`validate` builds the agent in memory and reports everything n8n would reject, with warnings for things n8n
would change on import. It exits with code 1 if there are errors (add `--strict` to fail on warnings too).

The ID in brackets is derived from the agent's name, so it stays the same between builds. Importing again
updates the same agent instead of creating a copy. Set your own with `.id('FrontDesk0000001')` (16 letters or
digits).

## Build the package

```sh
npx n8n-agents build agent.ts            # writes front-desk.n8np next to agent.ts
npx n8n-agents build agent.ts -o out.n8np
npx n8n-agents build agent.ts --config-only   # only the JSON for the builder's "Import JSON"
```

You can do the same from code, for example in a build script:

<<< @/examples/getting-started/build.ts

## Import into n8n

Create an API key in n8n (**Settings → n8n API**). Choose custom scopes and give it `agent:import` (and
`agent:export` if you'll use `pull`). Put the instance URL and key in a `.env` file in the folder you run the CLI
from (or pass `--env <file>`), or in your environment:

```ini
N8N_API_URL=https://your-instance.app.n8n.cloud/api/v1
N8N_API_KEY=…
```

The URL ends in `/api/v1`. Then:

```sh
npx n8n-agents push agent.ts --dry-run   # validate and package only
npx n8n-agents push agent.ts             # import into your personal project
```

`push` validates first and refuses to import a package with errors. By default it imports into the API key
owner's personal project and updates an agent that already exists (`--conflict new-version`) without changing
whether it's published. [Push and pull](./10-push-and-pull) covers projects, conflicts and credentials.

A new agent arrives unpublished. Open it in n8n, try it in the builder's chat, then publish it.

## Next steps

- [Concepts](./02-concepts): how building works, and what's in a package.
- [The Agent builder](./03-agent-builder): every option.
- [Running locally](./12-running-locally): chat with the agent on your machine before you push it.
