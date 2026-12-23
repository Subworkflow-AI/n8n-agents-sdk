# Targets and n8n versions

Agents are in preview, and n8n changes the format between releases. A **target** is one n8n release the SDK has
been tested against. It decides what's valid, the limits, and how the package is laid out.

| Target | `@n8n/agents` | `zod` | Default |
|---|---|---|---|
| `n8n@3.7.5` | 1.7.4 | 4.6.7 | |
| `n8n@3.6.8` | 1.6.6 | 3.25.76 | yes |
| `n8n@3.4.1` | 1.4.1 | 3.25.76 | |
| `n8n@3.4.0` | 1.4.0 | 3.25.76 | |
| `n8n@3.2.2` | 1.2.1 | 3.25.76 | |
| `n8n@3.0.1` | 1.0.1 | 3.25.76 | |

Pick it with `.target('n8n@3.2.2')`. Without one, the agent builds for the default, 3.6.8. If your instance runs an
older release, set the target.
There's no 3.3 target: on 3.3.0 we've only checked the agents API read routes (the routes behind `list` and `get`
return the same shapes as on 3.4.0). For 3.3, use 3.2.2.

## What differs

| | n8n 3.0.1 | n8n 3.2.2 | n8n 3.4.0 | n8n 3.4.1 | n8n 3.6.8 | n8n 3.7.5 |
|---|---|---|---|---|---|---|
| Skills in a package | Inside `agent.json`, belonging to the agent | Separate `skills/<name>-<id>/skill.json` files, belonging to the project | as 3.2.2 | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| Skill names | | Unique in the project (import fails with 422 otherwise) | as 3.2.2 | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| Skill description | 512 characters | 1024 characters | 1024 characters | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| Webhook channel | no | yes | yes | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| Tool guardrails | no | yes (checked on publish, not applied at run time) | yes | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| Guardrail `stage` and `tools` | | required | optional: leaving them out covers every stage and every tool | as 3.4.0 | optional: leaving out `stage` runs the stages its kind supports (below) | as 3.6.8, plus `stage: 'both'` |
| `customRegex`, `customPrompt` guardrails | | yes | **removed** (import fails with 400) | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| `observationalMemory.windowShares` | | no | yes | as 3.4.0 | as 3.4.1 | as 3.6.8 |
| Agents API (list, get, update, delete) | no | no | yes, see [`list`, `get`, `delete`](./15-cli-reference#list) | also publish, unpublish, archive | also run, stop, executions, versions, and a skills API | as 3.6.8 |
| `workflow` tool guardrail | no | no | no | yes | as 3.4.1 | also after a call |
| `approvalRoute`, `hitlConfigurations` (human review) | no | no | no | yes, off by default | as 3.4.1 | as 3.6.8 |
| Skill files | `references/*.md` | `references/*.md` | `references/*.md` | any file, binary included | as 3.4.1 | as 3.6.8 |
| Skill file limits | 20 files, 64K characters each, 256K in all | as 3.0.1 | as 3.0.1 | 500 files, 1 MiB each, 2 MiB in all | as 3.4.1 | as 3.6.8 |
| Guardrail `response` | no | no | no | no | `block`, `redact` or `approval` | as 3.6.8 |
| `sandboxEgress`, `responsesApiEnabled` | no | no | no | no | yes | as 3.6.8 |
| `guardrails.main` (`.modelGuardrail`) | no | no | no | no | no | yes |
| Slack `chatAllowlist` | no | no | no | no | no | yes |
| Tool names `find_tools`, `call_tool` refused | no | no | no | no | no | yes |

The n8n 3.7.5 additions were checked on n8n Cloud 3.7.5: imported, exported again and, for model guardrails, run. The
Slack allowlist was only imported and exported, on a channel that wasn't connected. `stage: 'both'` on a tool guardrail
was imported and published, but not seen acting on a tool call.

n8n 3.4.1 is a larger release than its number suggests. Everything in the table for it was checked by importing into
n8n Cloud 3.4.1 and exporting again, except human review: that instance has it turned off and refuses such an agent
("Human review is not enabled on this instance"), so the SDK's shapes for it come from reading n8n.

The n8n 3.6.8 options were checked by importing into n8n Cloud 3.6.8 and exporting again, except the `approval`
response, which needs human review. How they behave during a run is *read from n8n's source*: a guardrail without `stage`
runs before the call for `pii`, `secretKeys`, `urls` and `workflow`, after it for `jailbreak` and `nsfw`, and both for
`keywords` and `topicalAlignment`.

A package built for 3.0.1 that contains skills doesn't import on 3.2.2 (400), and a 3.2.2 package doesn't import on
3.0.1. Build for the version you import into.

The same agent built for each:

<<< @/examples/targets/compare.ts

```text
n8n@3.0.1 (@n8n/agents 1.0.1)
  files: manifest.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent-metadata.json
  ✖ error [Help desk] config.integrations.0.type: Invalid discriminator value. Expected 'slack' | 'telegram' | 'linear' | 'discord' | 'whatsapp' | 'teams' | 'n8n_chat'
n8n@3.2.2 (@n8n/agents 1.2.1)
  files: manifest.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent-metadata.json, skills/password-resets-skill_351654679c6a79a7/skill.json
  valid
n8n@3.4.0 (@n8n/agents 1.4.0)
  files: manifest.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent-metadata.json, skills/password-resets-skill_351654679c6a79a7/skill.json
  valid
n8n@3.4.1 (@n8n/agents 1.4.1)
  files: manifest.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent-metadata.json, skills/password-resets-skill_351654679c6a79a7/skill.json
  valid
n8n@3.6.8 (@n8n/agents 1.6.6)
  files: manifest.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent.json, agents/helpdesk-XRKI7Yiy9UpHapdJ/agent-metadata.json, skills/password-resets-skill_351654679c6a79a7/skill.json
  valid
```

## `@n8n/agents` and `zod` versions

Custom tools run inside n8n with the copies of `@n8n/agents` and `zod` that n8n bundles. Locally the SDK reads a
tool's schemas with the `@n8n/agents` you've installed, so install the version in the table. Tools always get the zod 3
API, in n8n and in the SDK, even where zod 4 is installed.

## Your n8n version isn't listed

Use the closest older target and check the import on a test instance first. A newer n8n usually accepts what an
older one did, but it may reject or drop options, as 3.2 did with skills inside `agent.json`.
