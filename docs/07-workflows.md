# Workflows

An n8n workflow can be a tool. Build the workflow with [`@n8n/workflow-sdk`](https://www.npmjs.com/package/@n8n/workflow-sdk)
and the SDK packages it with the agent, so one import creates or updates both.

::: code-group

<<< @/examples/workflows/agent.ts

<<< @/examples/workflows/shout-workflow.ts

:::

Install `@n8n/workflow-sdk` at the version your n8n bundles (n8n 3.6.8: `1.6.3`).

## What the SDK does with the workflow

- **Packages it** under `workflows/` and lists it in the manifest, with the node types it needs.
- **Gives it a stable ID.** A 16-character workflow-sdk id is used as is. Anything else, like `'shouter-shout'`,
  becomes a 16-character ID derived from it (`cHw58fqFePdWn9AN` here), so pushing again updates the same workflow.
  Node IDs are derived too, so every build is identical.
- **Fills in the tool's `workflowId`** for you.
- **Checks it:** workflow-sdk's own validation, the trigger, and that the tool's `inputs` match the trigger's fields.

```json
{
  "type": "workflow",
  "workflowId": "cHw58fqFePdWn9AN",
  "workflow": "Shout",
  "name": "shout",
  "description": "Uppercase some text",
  "inputs": { "text": { "mode": "ai", "description": "The text to shout" } }
}
```

This example was imported and published on n8n Cloud 3.2.2: one import created the workflow and the agent.

From n8n 3.4.1 workflows also serve as [tool guardrails](./03-agent-builder#limits) and as
[human review](./04-tools#human-review) decisions. They're packaged the same way.

## n8n's rules

- The workflow must start with **When Executed by Another Workflow** (`n8n-nodes-base.executeWorkflowTrigger`).
  It's the only trigger agents can call.
- **It must be published before the agent can be published.** A packaged workflow arrives unpublished:

  ```text
  ℹ info [Shouter] workflows.Shout: packaged workflow is imported unpublished: publish it (or use publish: true)
  before publishing the agent
  ```

  Push with `--publish publish-all`, or set `workflowTool({ …, publish: true })` and push with
  `--publish match-source`.
- It must be in the same project as the agent.

## Inputs

Each field of the trigger is filled in one of three ways:

```ts
inputs: {
	text: { mode: 'ai', description: 'The text to shout' },  // the model decides
	language: { mode: 'fixed', value: 'en' },                 // always this value
	user: { mode: 'expression', value: '={{ $json.user }}' },  // an n8n expression
}
```

## A workflow that's already on n8n

```ts
workflowTool({ workflow: 'Shout', workflowId: 'cHw58fqFePdWn9AN', name: 'shout', inputs: { … } })
```

Only the reference is packaged. The workflow must exist in the target project.

## Running workflow tools locally

`n8n-agents dev` can't run a workflow on your machine. It mocks it, or runs it on a dev instance with `--remote`.
See [Running locally](./12-running-locally).
