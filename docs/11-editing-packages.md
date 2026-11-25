# Editing packages

`Agent.fromPackage(bytes)` loads a `.n8np` as a builder, so you can change an agent without its source: customise
a template for a client, rename a copy, or switch a model.

<<< @/examples/editing/edit.ts

```text
Shop assistant: order_total; skills: gift-wrap
Stock checker: anthropic/claude-sonnet-4-5
```

## What changes and what's kept

- **Setters replace** a value: `.instructions()`, `.model()`, `.description()`, `.icon()`, `.memory()`, and so on.
- **`.tool()`, `.skill()`, `.task()`, `.channel()`, `.mcp()`, `.subAgent()` add.**
- **`removeTool(name)`, `removeSkill(idOrName)`, `removeTask(idOrName)`, `removeChannel(type)`, `removeMcp(name)`,
  `removeVectorStore(name)`, `removeSubAgent(agentId)` take things out.**
- **Everything else is kept exactly**: custom tool code (which is never run), skills, schedules, packaged
  workflows, MCP servers, sub-agents and credential IDs.
- Credentials that nothing uses any more are dropped from the package.

`.rename(name)` changes the name but keeps the ID, so it's still the same agent on n8n. To make a separate copy,
also give it a new `.id()`. On n8n 3.2, skills belong to the project and their names must be unique there, so
rename the copy's skills too if both copies go into one project.

`packageAgent(idOrName)` returns a sub-agent from the same package to change it as well.

## Packages are checked first

`fromPackage` validates the package before loading it and throws if it isn't valid: a package can come from
anywhere. Building then validates the result like any other agent.

## In a Worker

`fromPackage` is in `/core`, so it works in Cloudflare Workers and browsers. A template customised per request:

```ts
const custom = await Agent.fromPackage(templateBytes)
	.rename('Support bot (ACME)')
	.instructions(form.instructions)
	.removeChannel('telegram')
	.build();
return new Response(createPackage(custom));
```
