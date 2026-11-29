# Validation and packages

## What `validate` checks

`n8n-agents validate` (and `build` and `push`, which validate first) checks three kinds of thing.

**The schema of the target.** Every object is strict, so a misspelt or unknown key is an error instead of being
dropped without a word. Limits (lengths, ranges, ID formats) are checked too.

**Things n8n would only fail on later**, or drop without telling you:

<<< @/examples/packages/checks.ts

```text
✖ error [Checks] tools/weather.ts: calls fetch(): the tool sandbox has no network access
✖ error [Checks] config.integrations.0.settings.allowedUsers: a private Telegram channel needs at least one allowed user
✖ error [Checks] tools.0.node.credentials.gmailOAuth2.id: credential "AbCdEf0123456789" is a raw ID: use credential(name, type) so it is declared in the package (n8n rejects undeclared credentials with 422)
ℹ info [Checks] integrations: channels are never connected by an import: connect them once in the n8n UI, later new-version imports reuse them
```

Also: a tool or schedule reference with nothing packaged behind it (n8n drops it silently), credential values that
aren't n8n expressions, two agents or two workflows with the same ID, and workflow tool inputs that don't match
the workflow's trigger.

**Notes** that need you to do something in n8n: connect channels, publish packaged sub-agents and workflows, and
skills or sub-agents that aren't packaged and must already exist.

Node tool parameters aren't checked: the SDK doesn't have each node's definition. n8n checks them on import.

## From code

```ts
const pkg = await agent.build();
const issues = validatePackage(pkg);  // includes the build's own issues
if (hasErrors(issues)) console.error(formatIssues(issues));
```

`validatePackage` returns every issue from the build and the checks above, each with a `level`, the `agent` name,
a `path` into the config and a `message`.

## What's in a package

A `.n8np` is a gzipped tar of JSON files, with the manifest first:

```text
manifest.json                                         what's in the package and what it needs on the target
agents/<name>-<id>/agent.json                         the agent: config, custom tool code, schedules (and skills on 3.0.1)
agents/<name>-<id>/agent-metadata.json                version and published version
skills/<name>-<id>/skill.json                         3.2+: one per skill
workflows/<name>-<id>/workflow.json                   packaged workflows
workflows/<name>-<id>/workflow-metadata.json
credentials/<name>-<id>/credential.json               only for credentials created with values
```

`manifest.requirements` lists the credentials, workflows and node types the contents use. n8n checks it on
import: a credential the agent uses must be listed there.

Packages are byte-for-byte repeatable: the same source builds the same bytes.

## Reading and writing packages

```ts
import { createPackage, readPackage } from '@subworkflow/n8n-agents-sdk';

const bytes = createPackage(pkg);            // Uint8Array: write it to a file or return it from a Worker
const files = readPackage(bytes);            // { 'manifest.json': {...}, 'agents/…/agent.json': {...}, … }
```

From the command line, `inspect` lists a package and validates it against the version it came from:

```sh
npx n8n-agents inspect shouter.n8np
```

```text
Package from n8n 3.4.1; checking against n8n@3.4.1
  manifest.json
  agents/shouter-Z99Am4YFFwgxIlyU/agent.json
  agents/shouter-Z99Am4YFFwgxIlyU/agent-metadata.json
  workflows/shout-cHw58fqFePdWn9AN/workflow.json
  workflows/shout-cHw58fqFePdWn9AN/workflow-metadata.json
Valid package.
```
