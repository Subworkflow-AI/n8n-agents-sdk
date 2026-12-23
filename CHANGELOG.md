# Changelog

## 0.6.0

- **Target `n8n@3.7.5`**, verified on n8n Cloud 3.7.5: import, export, publish, and model guardrails during runs. The
  default stays `n8n@3.6.8`.
  - `.modelGuardrail(…)`: guardrails on what goes into and comes out of the model.
  - Guardrail `stage: 'both'`, and `workflow` guardrails after a call. A check workflow also receives `stage`.
  - Slack `chatAllowlist`.
  - Tools named `find_tools` or `call_tool` are an error, as in n8n.
- An empty guardrail keyword or a blank guardrail name is an error on every target, as in n8n.
- `pull` and `Agent.fromPackage` refuse package format 3 (n8n 3.7+, skills with their versions) instead of misreading it.

## 0.5.1

- Custom tools are always loaded with the zod 3 API, as n8n does, including n8n 3.7 and later, which bundle zod 4.
  With zod 4 installed, the SDK used to package schemas n8n wouldn't produce (for example, objects without
  `additionalProperties: false`), and accepted tools that fail in n8n.
- Custom tool files work in CommonJS projects (`"type": "commonjs"`, or no `type`).

## 0.5.0

- **Target `n8n@3.6.8`**, now the default. Import, export, publish and a run are verified on n8n Cloud 3.6.8,
  except `response: 'approval'`, whose shape is read from n8n. The default moved from `n8n@3.4.1`: for an older
  instance, set `.target(…)`.
  - Tool guardrail `response` (`block`, `redact`, `approval`) and `approvalConfigurationId`.
  - `.sandboxEgress()` and `.responsesApi()` (Microsoft Foundry deployments).
- Agent runs (n8n 3.5+): `runAgent`, `stopAgentExecution`, `listAgentExecutions`, `listAgentVersions`,
  `getAgentVersion`, and the CLI commands `run`, `stop`, `executions` and `versions`.
- Skills API (n8n 3.6+): `listSkills`, `getSkill`, `createSkill`, `updateSkill`, `deleteSkill`, and the CLI commands
  `skills`, `get-skill` and `delete-skill`.
- Examples and docs use the `n8n@3.6.8` target, with `@n8n/agents` 1.6.6 and `@n8n/workflow-sdk` 1.6.3.
- `inspect` accepts package format 2, which n8n 3.5+ writes for packages with preferences or separately selected skills.

## 0.4.0

- **Target `n8n@3.4.1`** (verified on n8n Cloud 3.4.1), now the default:
  - `workflow` tool guardrails: `.guardrail({ kind: 'workflow', id, workflow })` packages the check workflow.
  - `approvalRoute` on custom, node and workflow tools and MCP servers.
  - Human review: `.humanReview(…)`. Off by default in n8n; its shapes are read from n8n and not verified by an import.
  - Skill files: any file in a skill folder, binary included, and `Skill.file(path, content)`. On this target a
    folder's `.txt` references keep their names instead of becoming `.md`, and files are sorted by path.
  - `publishAgent`, `unpublishAgent`, `archiveAgent`, `unarchiveAgent`, and the CLI commands `publish`, `unpublish`,
    `archive` and `unarchive`.
- Two different packaged workflows under one ID are now an error, including a guardrail or review workflow clashing
  with a tool's. A skill folder's symbolic links and key-like files are errors instead of being uploaded.
- **Published on the public npm registry as `@subworkflow/n8n-agents-sdk`.**
- Released under the MIT License.
- The package no longer ships source maps, which pointed at sources it doesn't include.
- Examples and docs use the `n8n@3.4.1` target, with `@n8n/agents` and `@n8n/workflow-sdk` 1.4.1. The default target
  moved from `n8n@3.2.2`: for an older instance, set `.target(…)`.

## 0.3.0

- Target `n8n@3.4.0` (verified on n8n Cloud 3.4.0). Tool guardrails may leave out `stage` and `tools`, the
  `customRegex` and `customPrompt` guardrails are rejected (3.4.0 removed them), and
  `memory.observationalMemory.windowShares` is allowed. The default target stays `n8n@3.2.2`.
- Agents API (n8n 3.3+): `listAgents`, `getAgent`, `createAgent`, `updateAgent` (3.4+) and `deleteAgent`, and the CLI
  commands `list`, `get <agentId>` and `delete <agentId>`.

- Documentation site (`docs/`, VitePress) with a generated API reference, and a Claude skill in
  `skills/n8n-agents-sdk`. Every example in the docs is run by the tests.
- Docs: an Enterprise chapter on deploying agents across dev and prod instances (n8n's Git sync and Promotions
  don't include agents), with the gaps (no API to delete or list agents) and an FAQ.
- More types are exported, for options and results you may want to type yourself: `ModelRef`, `VectorStoreInput`,
  `ChannelType`, `McpAuth`, `McpPermission`, `NodeToolOptions`, `WorkflowToolOptions`, `WorkflowInput`, `ToolFlags`,
  `CompiledWorkflow`, `WorkflowJson`, `WorkflowSource`, `ExportOptions`, `AgentConfig`, `Integration`,
  `VectorStore`, `SkillBody`, `TaskBody`, `CustomToolBody`, `Features`, `TarEntry`, and (Node) `CassetteOptions`,
  `BuiltTool`, `AgentsModule`, `JsonSchema`.
- `createPackage()` returns `Uint8Array<ArrayBuffer>`, so a package can be a `Response` body without a cast
  (TypeScript rejected the previous `Uint8Array<ArrayBufferLike>`).
- `test --cassettes replay` treats an empty `<PROVIDER>_API_KEY` as unset. CI passes a secret that isn't configured
  as an empty variable, which made replay ask for a key it doesn't need.

## 0.2.2

- `@n8n/agents` and `@n8n/workflow-sdk` are no longer peer dependencies at all. Some registries drop
  `peerDependenciesMeta` from their metadata, so 0.2.1's "optional" peer was still required there and a zod-4
  install still failed. Node users install them as before (see Install); `/core` needs only zod (3.25 or 4).

## 0.2.1

- `@n8n/agents` is now an optional peer dependency. In 0.2.0 it was required, so installing into a project with
  zod 4 (e.g. a Worker using Better Auth) failed with ERESOLVE: `@n8n/agents` pins zod 3.25.76. `/core` needs only
  zod (3.25 or 4). Verified in a zod-4 project: build from memory, validation and `fromPackage` all work.

## 0.2.0

- **`@subworkflow/n8n-agents-sdk/core`**: builders, validation, `.n8np` create/read, editing, the API client and
  in-memory `pull`, with no Node APIs. Runs in Cloudflare Workers (tested in workerd) and browsers. The main entry
  is unchanged (core plus the Node extras).
- **Content from memory**: text inputs accept a string, `Uint8Array`, `ArrayBuffer`, `file(path)` or `base64('…')`
  (strict UTF-8). `build({ files: memoryFiles({...}) })` serves `file()` / `Skill.fromDir`; `Skill.fromFiles(map)`.
- Skill references: `.reference('x')` → `references/x.md`; `.txt` references become `.md`.
- `CustomTool.fromSource({ code, descriptor })` and `n8n-agents describe-tool <tool.ts>`.
- **`Agent.fromPackage(bytes)`**: load a package, change it (setters, adds, `remove*`, `rename`, `packageAgent`),
  rebuild; untouched parts are kept exactly. Packages are validated before loading.
- Schemas import `zod/v3` (peer: zod `^3.25 || ^4`). SHA-256 via `@noble/hashes` (IDs unchanged), gzip via `fflate`.
- Packages and API calls use `Uint8Array` instead of `Buffer` (a `Buffer` still works as input).

## 0.1.0

First release: builder, validate/build/push/pull, `dev` (mocks, `--remote`, `--sandbox`, MCP, sub-agents,
approvals, web search, vector stores, budget), `test` (evals, cassettes), n8n 3.0.1 and 3.2.2 targets.
