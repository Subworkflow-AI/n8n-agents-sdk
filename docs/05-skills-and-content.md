# Skills and content

A skill is a set of instructions the agent loads only when it needs them: a name, a description of when to use
it, the instructions, and optional reference files it can read on demand. Skills keep the main instructions
short.

## Three ways to write a skill

<<< @/examples/skills/agent.ts

### A folder

`skill('./skills/returns')` reads a folder laid out like this:

```text
skills/returns/
  SKILL.md
  references/
    wording.md
```

::: code-group

<<< @/examples/skills/skills/returns/SKILL.md

<<< @/examples/skills/skills/returns/references/wording.md

:::

`SKILL.md` needs frontmatter with `name` and `description`. Its body becomes the instructions. Files in
`references/` must be text (`.md`, `.markdown` or `.txt`); `.txt` files become `.md`. n8n skills can't have
`scripts/`, `templates/`, `assets/` or `examples/` folders, so the SDK reports them as errors.

### In code

```ts
new Skill('tone').description('…').instructions('…').reference('examples', '…')
```

`.reference('examples', …)` adds `references/examples.md`.

### In memory

`Skill.fromFiles({ 'SKILL.md': …, 'references/x.txt': … })` takes the same layout as a folder, as a map of
paths to content. Use it when skills come from a database or an upload.

## Limits

| | Limit |
|---|---|
| Name | 1–128 characters |
| Description | 1024 characters on n8n 3.2 (512 on 3.0.1) |
| Instructions | 65,536 characters |
| References | 20 per skill, 65,536 characters each |

On n8n 3.2 and later, skills belong to the **project**, not to one agent, and names must be unique in the
project. Importing a skill whose name is already used by a different skill in that project fails with 422.
Give skills names specific to the agent if several agents in a project have similar skills.

## Using a skill that's already on n8n

```ts
Skill.existing('skill_abc123')
```

writes only the reference. The skill must exist in the target project.

## Content: text, bytes, base64 or files

Anywhere the SDK takes text (instructions, skill instructions, references, objectives), you can pass:

| Value | Example | Read as |
|---|---|---|
| A string | `'Answer briefly.'` | as is |
| Bytes | `Uint8Array`, `ArrayBuffer` | UTF-8 |
| Base64 | `base64('QW5zd2VyIGJyaWVmbHku')` | decoded, then UTF-8 (standard or URL-safe; whitespace ignored) |
| A file | `file('./instructions.md')` | read at build time |

Bytes must be valid UTF-8: the build reports an error rather than pass on garbled text.

## Where files come from

`file()`, `skill()` and `customTool()` read from the build's **file source**:

- In Node, the disk. Paths are relative to `baseDir`: the agent file's folder when you use the CLI, and the
  current directory when you call `build()` yourself (pass `build({ baseDir })` to change it).
- Anywhere, `memoryFiles({...})`: a map of paths to content.

```ts
import { memoryFiles } from '@subworkflow/n8n-agents-sdk/core';

await agent.build({
	files: memoryFiles({
		'instructions.md': 'You help customers with their orders.',
		'skills/returns/SKILL.md': skillMd,
		'skills/returns/references/wording.md': wordingBytes,
	}),
});
```

That's how agents are built in a Cloudflare Worker, from content held in memory. See
[Workers and browsers](./14-workers-and-browsers).
