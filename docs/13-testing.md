# Testing (`test`)

`n8n-agents test` runs the agent over a set of cases and scores the replies, like unit tests for behaviour. Run it
in CI to catch an instruction change that breaks something.

## Cases

Put cases in `<agent>.evals.ts` next to the agent (or pass `--evals <file>`):

<<< ../examples/lead-qualifier/agent.evals.ts

`input` is one message, or a list for a conversation. The checks:

| Field | Passes when | Needs a model? |
|---|---|---|
| `expectTools` / `notTools` | These tools were / weren't called | no |
| `contains` / `notContains` | The last reply has / doesn't have these strings (any case) or regexes | no |
| `criteria` | A judge model agrees the reply meets this description | yes (`--judge-model`, else the run model) |
| `expected` with `evals: [evals.correctness()]`, … | Any `@n8n/agents` eval passes | depends on the eval |
| `mocks`, `approve: 'yes' \| 'no'` | (per-case mocks, and the answer to approvals; default no) | |

`evals: [...]` at the top applies evals to every case. The built-in ones are `@n8n/agents`' `correctness`,
`helpfulness`, `stringSimilarity`, `categorization`, `containsKeywords`, `jsonValidity` and `toolCallAccuracy`;
write your own with `new Eval(name).check(fn)` or `.judge(fn)`.

## Running

```sh
npx n8n-agents test agent.ts --model openrouter/google/gemini-3.1-flash-lite
```

Each case runs on a fresh agent, the same way `dev` runs it (mocks, sub-agents, MCP, `--remote`). `test` prints a
line per case, with the reasons for any failure, writes a report to `.n8n-agents/evals/<time>/report.json`, and
exits with code 1 if a case fails. `--filter <text>` runs matching cases; `--concurrency <n>` sets how many run at
once (default 3).

## Recorded runs (cassettes)

Model calls cost money and their answers vary. Record a run once, then replay it anywhere for free:

```sh
npx n8n-agents test agent.ts --model openrouter/google/gemini-3.1-flash-lite --cassettes record   # once, with a key
npx n8n-agents test agent.ts --model openrouter/google/gemini-3.1-flash-lite --cassettes replay   # anywhere: no network, no key
```

```text
Lead qualifier: 4 case(s)
✔ counts working days with the tool (0.2 s, $0 replayed, tools: working_days_between, 2 replayed / 0 recorded)
✔ does not invent a deadline tool call for small talk (0.3 s, $0 replayed, tools: none, 1 replayed / 0 recorded)
✔ remembers the lead across turns (0.5 s, $0 replayed, tools: load_skill, load_skill, 4 replayed / 0 recorded)
✔ routes a strong inbound lead to sales (0.8 s, $0 replayed, tools: load_skill, load_skill, 4 replayed / 0 recorded)

4 passed, 0 failed on openrouter/google/gemini-3.1-flash-lite (judge: openrouter/google/gemini-3.1-flash-lite), $0.0000 spent
```

Each case's HTTP calls are saved to `<agent>.cassettes/<case>.json`: the model, sub-agents, the judge, MCP
servers and `--remote` workflow runs. **Commit that folder** and CI replays the cases with no API key.

- `replay` never uses the network. If a request wasn't recorded, it fails and names what differs from the closest
  recording. Then record again.
- `auto` replays what matches and records the rest. `record` starts afresh.
- Requests match on method, URL and JSON body. Key order, UUIDs and `cost` fields don't count, since each run
  makes new ones.
- **Nothing secret is stored**: no headers (so no API keys or auth tokens), and no keys in URLs.

## In CI

```yaml
- run: npx n8n-agents test agent.ts --model openrouter/google/gemini-3.1-flash-lite --cassettes replay
```

No secrets needed. Use the same `--model` (and `--judge-model`) the cassettes were recorded with: it's part of what
requests match on.
