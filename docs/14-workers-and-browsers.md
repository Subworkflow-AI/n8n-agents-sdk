# Workers and browsers

`@subworkflow/n8n-agents-sdk/core` has no disk access and no Node APIs, so it runs in Cloudflare Workers and
browsers as well as Node.

| In `/core` | Node only (the main entry) |
|---|---|
| The builders, `memoryFiles`, `file`, `base64` | Reading files from disk (`nodeFiles`, `build({ baseDir })`) |
| `validatePackage`, `createPackage`, `readPackage` | Describing a custom tool from its file |
| `Agent.fromPackage` editing | `writePulled` |
| `importPackage`, `exportPackage` (uses `fetch`) | `dev`, `test`, cassettes, the sandbox, the CLI |
| `pullPackage` (source as strings) | |

It needs only `zod` (3.25 or 4), so it installs next to libraries that use zod 4, such as Better Auth:

```sh
npm i @subworkflow/n8n-agents-sdk zod
```

## Building from memory

There's no disk, so files come from `memoryFiles({...})`, and text can be a string, bytes or `base64()`. A Worker
that builds an agent from a form:

<<< @/examples/workers/worker.ts

The response is the `.n8np`, ready to download or to pass to `importPackage`.

## Custom tools

A tool's descriptor (name, description, schemas) comes from running its file, and Workers can't run code they're
given. So store the tool's code and descriptor together, and pass both to `CustomTool.fromSource`:

```sh
npx n8n-agents describe-tool tools/order-total.ts > order-total.tool.json   # { "code": "…", "descriptor": {…} }
```

Or start from a package: `Agent.fromPackage` keeps the tools that are already in it. See
[Editing packages](./11-editing-packages).

## Tested in workerd

The SDK's own tests run `/core` inside workerd, the Cloudflare Workers runtime: a Worker builds an agent from posted
content (byte-for-byte the same package as the Node build from disk) and edits a package with `fromPackage`.
