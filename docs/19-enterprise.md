# Enterprise environments

Teams on n8n Enterprise usually run several instances (dev, staging, prod) and move work between them through Git,
often with a protected, read-only prod instance. n8n's own tools for this cover workflows but not agents. This page
explains what's missing, how to deploy agents with the SDK in the meantime, and what you still can't do.

::: warning Before n8n 3.3, not a complete production lifecycle
Up to 3.2, n8n's public API can create, update, publish and unpublish an agent (all through a package import), but it
**can't delete or list one**. An agent retired in source stays on every instance until someone deletes it in the UI,
and a protected instance hides that button. n8n 3.3 adds an agents API, and `n8n-agents delete` and `list` use it
(*observed on 3.4.0*). On older instances, plan for a manual step to retire agents (see
[Retiring an agent](#retiring-an-agent)).
:::

Unlike the rest of these docs, most of this page isn't checked by our tests: we have no Enterprise instance with
protection turned on. Claims are marked *read from n8n's source* (3.2.2, and n8n's development branch as of
2026-11-12), *observed* (seen on an instance) or *untested*. n8n Agents is still in Preview, so any of this can change.

## How workflows move between environments

n8n Enterprise's **Source control & environments** feature connects each instance to one Git repository, each to its
own branch (for example dev → `dev`, prod → `main`):

1. **Push from dev.** Someone picks the changes and pushes them from the dev instance. n8n writes workflows, folders,
   projects, tags, data tables, and stubs for credentials and variables as files on the branch.
2. **Review in Git.** A pull request from `dev` to `main` is the approval step.
3. **Pull into prod.** Someone clicks Pull on prod, or CI calls `POST /api/v1/source-control/pull` after the merge.
4. **Secrets stay put.** Credential stubs keep the name, the type and any `{{ }}` expressions. Other text values are
   blanked, and OAuth tokens are dropped, so each instance fills in its own values. Variables travel as names only.
5. **Protected prod.** A setting makes the instance read-only, so prod changes only through a pull.
6. **Same IDs everywhere.** A workflow keeps its ID across instances, so references between workflows still work.

## What doesn't cover agents

- **Source control & environments doesn't include agents.** It doesn't write agents or skills to Git, and a pull
  doesn't create them. *Read from n8n's source.*
- **Promotions (beta) leaves agents out on purpose.** n8n 3.2.2 adds a beta Promotions API (`promotePackage`,
  `applyPackage`, …) that moves whole projects through Git as packages. It builds those packages without agents, and
  excludes agents and skills from what it writes to the branch. *Read from n8n's source.*
- **Up to 3.2, the public API has no agent endpoints besides packages.** n8n 3.3 adds `GET`, `POST` and `DELETE`
  `/api/v1/agents`, 3.4 adds `PUT`, and 3.4.1 adds `publish`, `unpublish`, `archive` and `unarchive`. Creating
  through that API can't set the agent's ID, skills or schedules, so `push` still imports packages. *Observed
  on 3.4.0 and 3.4.1; the read routes also on 3.3.0.* n8n 3.5 adds routes for an agent's versions and runs, and 3.6 adds a
  skills API. *Observed on 3.6.8, except stopping a run in progress and creating a skill through the API.*
- **A protected instance blocks agent editing in the UI only.** The agent editor hides create, edit, delete and
  publish when the instance is read-only. The package import endpoint doesn't check the setting, so an import through
  the API should still work. *Read from n8n's source, untested.* Try one import on your protected instance before you
  rely on it.

## Deploying agents from CI

This is the recommended setup. Keep the agents' source in the same repository as the workflows, for example in an
`agents/` folder, and let CI push them. n8n's Git sync keeps handling the workflows.

On a merge to `main` (or a release tag), CI runs:

```sh
npx n8n-agents validate agents/support/agent.ts
npx n8n-agents test agents/support/agent.ts --cassettes replay   # no API keys needed
npx n8n-agents push agents/support/agent.ts --conflict new-version --credentials must-preexist --publish match-source
```

- `N8N_API_URL` and `N8N_API_KEY` come from CI secrets. The key needs `agent:import`, plus `agent:export` if you also
  run drift checks (see the FAQ).
- `--credentials must-preexist` stops the import if prod lacks a credential, instead of creating an empty one.
- Choose `--publish` deliberately. Everything in the package follows the policy, including packaged workflows and
  sub-agents. See [Push and pull](./10-push-and-pull#push).
- Run the same job against dev on merges to `dev`.

This needs CI to be able to reach prod's API, and it keeps a prod API key in CI.

## Importing from a workflow on prod

Use this when CI can't reach prod, or when the prod API key must stay inside n8n. Prod pulls the agents instead of CI
pushing them:

1. CI builds the package (`npx n8n-agents build agents/support/agent.ts`) and publishes the `.n8np` file, for
   example as a release asset.
2. A workflow on prod, which reaches prod through n8n's normal Git sync like any other workflow:
   - starts from a webhook that CI calls, or a schedule that checks for a new release
   - downloads the package
   - sends it to `POST /api/v1/n8n-packages/import` as multipart form data: the file as `package`, plus
     `conflictPolicy`, `publishingPolicy` and the credential policies. The API key is stored as an n8n credential.
   - reports the result, including channels that show `setup-required` and blocked publishes
3. Protection blocks only manual runs, so triggered runs of this workflow still work on a protected instance. *Read
   from n8n's source, untested.*

The workflow can't build packages itself: Code nodes can't load the SDK. So CI still validates, tests and builds.
This setup has two moving parts instead of one, and import failures are handled inside a workflow.

## Lifecycle

| Step | How | Status |
|---|---|---|
| Create, update | Import with `--conflict new-version` | Observed |
| Publish | Import with `--publish publish-all` or `match-source`, or `n8n-agents publish <agentId>` (3.4.1+) | Observed |
| Unpublish | `n8n-agents unpublish <agentId>` (3.4.1+), or import with `--publish unpublish-all` | Observed on 3.4.1 and 3.0.1 |
| Archive, restore | `n8n-agents archive` / `unarchive <agentId>` (3.4.1+) | Observed on 3.4.1 |
| Delete | `n8n-agents delete <agentId>` (n8n 3.3+). Before 3.3: the UI | Observed on 3.4.0 |
| Find what's on an instance | `n8n-agents list` (n8n 3.3+, scope `agent:list`). Before 3.3: keep a record of what you deployed | Observed on 3.3.0 and 3.4.0 |
| Drift check | `pull <agentId>` from prod and compare it with the source | Observed |

### Retiring an agent

1. Push a package that holds only that agent with `--publish unpublish-all`. It then has no live version.
   (Stopping its channels and schedules follows from that, *untested*.) The policy covers everything in the package,
   including its packaged workflows and sub-agents, so check what else the package contains first.
2. Delete it: `n8n-agents delete <agentId>` on n8n 3.3 or later. Whether that works on a protected instance is
   *untested*. On older instances, delete it in the UI. On a protected instance an admin has to turn protection off
   briefly: do it in the same change window as the deploy, and turn protection back on straight away.
3. Remove it from source. Do this last, so CI doesn't push it again.

## FAQ

**Does the SDK need n8n Enterprise?**
No. It uses only n8n's public API (package import and export), which isn't an Enterprise feature. This page matters
when you run several instances and move agents between them.

**Will an agent have the same ID in dev and prod?**
Yes. The SDK derives IDs from the source, and n8n's import keeps the IDs from the package (`source` is the only ID
policy it accepts). *Observed.* A `new-version` push to prod updates the same agent each time.

**How are credentials handled per environment?**
The same way as n8n's Git sync: by name and type. Create a credential with the same name and type on each instance,
or use `--credentials create-with-values` with `={{ $secrets.… }}` expressions so each instance resolves its own
values through its secrets store. Packages never carry secret values. See
[Push and pull](./10-push-and-pull#credentials).

**Do channels carry over?**
No. A Slack, Teams, Telegram or WhatsApp channel shows `setup-required` after the first import, and someone has to
connect it once on each instance. Later `new-version` imports keep the connection. *Observed.*

**My agent calls a workflow by ID. Will that work in prod?**
Yes, if the workflow reaches prod through n8n's Git sync, since workflow IDs stay the same across instances.
Otherwise, put the workflow in the agent's package (see [Workflows](./07-workflows)), or the import fails with
`agent-dependency-unresolved`.

**Can CI delete an agent, or list the agents on an instance?**
On n8n 3.3 or later, yes: `n8n-agents delete <agentId>` and `n8n-agents list`. The key needs `agent:delete` and
`agent:list`, and a key created before the upgrade lacks `agent:list`. Comparing `list` with the agent IDs in your
source shows what to retire. Older versions have no routes for either. See [Retiring an agent](#retiring-an-agent).

**Can someone still change an agent on prod by hand?**
On a protected instance the editor hides the controls, but anyone who turns protection off can. To catch changes made
by hand, export the agent from prod in CI (`pull <agentId>`, needs `agent:export`) and compare it with the source.

**Why not wait for Promotions to support agents?**
If you can wait, do. Promotions has a review flow, previews and conflict checks that a CI push doesn't. But it's in
beta, and in 3.2.2 it deliberately leaves agents out. The SDK fills the gap until it supports them, and its packages
use n8n's own package format.
