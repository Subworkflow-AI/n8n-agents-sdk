# @subworkflow/n8n-agents-sdk

Fluent builder → validate → `.n8np` → n8n public API import, for n8n Agents. Maintainer-only notes, if any, are in
`CLAUDE.local.md` (gitignored).

- Schemas in `src/schema/` are **our own**, written from observed behaviour; per-version differences are `Features`
  flags in `src/targets.ts`. Never copy n8n source (Sustainable Use License). Check them against real n8n exports:
  tests read them from `N8N_EXPORTS_DIR` or `test/real-exports` (gitignored) and skip without.
- One target per verified n8n version (`src/targets.ts`), pinning the `@n8n/agents` / `zod` bundled in that release.
- Builders are lazy: methods record values, `build({ files | baseDir })` reads content and compiles.
  Problems go to `ctx.issue()`, not exceptions, so `validate` can report everything at once.
- **Two entries.** `src/core.ts` (`/core`) must stay runtime-agnostic: no `node:*`, `Buffer`, `process`, `tsx` or
  `esbuild` in anything it imports (`test/core.test.ts` bundles it for a neutral platform; `test/workerd.test.ts` runs
  it in workerd). Node-only code lives in `src/node/`, `src/dev/`, `src/evals*.ts`, `src/load.ts` and `src/cli.ts`;
  the Node host (`src/node/host.ts`) registers disk files and tool description via `registerHost`.
- Schemas import `zod/v3` (works with zod 3.25 and 4). Bytes are `Uint8Array`; hashing is `@noble/hashes`; gzip is `fflate`.
- Keep ID derivation stable (`hex16(agentId, 'skill'|'task', name)`, `alnum16(...)`): existing packages and
  deployed agents depend on it. The SHA-256 must stay byte-identical.
- Anything that reads a package (`pull`, `fromPackage`) validates it first: packages can be hostile.
- `npm test` must pass; `npx tsc --noEmit` must be clean. Commit only when the test command exits 0.
- **Releases:** bump `version` and add the CHANGELOG entry, then `npm publish` (public npm registry,
  `@subworkflow/n8n-agents-sdk`; `prepublishOnly` type-checks, builds and tests). MIT licensed: keep `LICENSE` and the `license` field.
  npm may take a few minutes to list a new version. Once `npm view` shows it, tag the published commit
  (`git tag -a vX.Y.Z -m "X.Y.Z: …"`, then push the tag), create the GitHub release (title `X.Y.Z`, body: the CHANGELOG
  entry and the install line), and run the docs workflow (`gh workflow run docs.yml`).
- **Docs** (`docs/`, VitePress, for GitHub Pages via `.github/workflows/docs.yml`, manual only for now). The site and
  the repo are public: write for outside readers. Every code sample is a file in `docs/examples/` included with
  `<<< @/…`, and `test/docs.test.ts` runs it and checks what the page claims. Push/pull examples run against a fetch
  stub (`test/fixtures/docs-fetch-stub.mts`), never a real instance. Write claims from observed output, not memory.
  Never put instance IDs, hosts, keys or private names anywhere in the repo: `npm run docs:check` (also in the tests)
  fails on secrets, plus any patterns in `scripts/private-patterns.local.txt` (gitignored).
  `DOCS_DRAFT=1` allows dead links while drafting; the real build fails on them, and TypeDoc fails on warnings.
- `skills/n8n-agents-sdk` is generated in part from the docs: after changing an included example, the cheatsheet or
  troubleshooting, run `npm run skill:sync` (the tests fail otherwise).
