# API reference

The [full API reference](./api/) is generated from the source, so it always matches this version. It has two
modules, one per entry point:

| Import from | Module | Runs in |
|---|---|---|
| `@subworkflow/n8n-agents-sdk` | [index](./api/index/) | Node: everything in `/core`, plus disk access, `dev`, `test`, cassettes and the sandbox |
| `@subworkflow/n8n-agents-sdk/core` | [core](./api/core/) | Anywhere: Node, Cloudflare Workers, browsers |

## Where to start

| You want to… | Look at |
|---|---|
| Define an agent | `Agent`, `credential`, `AI_GATEWAY`, `MANAGED` |
| Add tools | `customTool`, `CustomTool.fromSource`, `nodeTool`, `workflowTool`, `mcp` |
| Add skills, schedules, channels | `Skill`, `skill`, `Task`, `Channel` |
| Pass content | `file`, `base64`, `memoryFiles` |
| Check and package | `validatePackage`, `hasErrors`, `formatIssues`, `createPackage`, `readPackage` |
| Talk to n8n | `importPackage`, `exportPackage`, `instanceFromEnv`, `N8nApiError` |
| Manage agents on n8n | `listAgents`, `getAgent`, `createAgent`, `updateAgent`, `publishAgent`, `unpublishAgent`, `archiveAgent`, `unarchiveAgent`, `deleteAgent` |
| Run agents on n8n, see runs and versions | `runAgent`, `stopAgentExecution`, `listAgentExecutions`, `listAgentVersions`, `getAgentVersion` |
| Manage skills on n8n | `listSkills`, `getSkill`, `createSkill`, `updateSkill`, `deleteSkill` |
| Turn a package into source | `pullPackage`, `writePulled` |
| Change a package | `Agent.fromPackage` |
| Pick an n8n version | `TARGETS`, `DEFAULT_TARGET`, `getTarget` |
| Run agents in your own tests | `createLocalAgent`, `DevSession`, `defineMocks`, `defineEvals`, `runEvals` |
