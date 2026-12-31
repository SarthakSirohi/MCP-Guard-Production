# Work on Guard yourself

```
git clone https://github.com/SarthakSirohi/MCP-Guard-Production.git MCP-guard
cd MCP-guard
npm install
npm test
```

| Command | What it does |
|---|---|
| `npm test` | Runs the tests. The first time, it downloads the AI model (300 MB) |
| `npm run typecheck` | Checks the types |
| `npm run build` | Makes the JavaScript in `dist/` that users install |
| `npm run inspect:evil` | Guard in front of a fake evil server, in your browser. It does no harm |
| `npm run inspect:guard` | Guard in front of a harmless echo server, with the rules in `policy.example.yaml` |
| `npm run attacks` | Shows that the attacks work **without** Guard |
| `npm run bench` | Runs the benchmark, and replaces `bench/results.json` |
| `npm run bench:held-out` | The same for the held-out cases. Replaces `bench/results-held-out.json` |
| `npm run score` | Shows the scores of the AI model for some sample texts |

On Windows, if `npm test` says that Vitest failed to find the runner, open the folder with a capital drive letter: `cd C:\...`, not `cd c:\...`.

## The parts

| File | What it does |
|---|---|
| `src/cli.ts` | The `mcp-guard` command |
| `src/guard.ts` | Sits between the app and the server, and passes messages along |
| `src/inspect.ts` | Decides about each message |
| `src/policy.ts` | Your rules: tools and folders |
| `src/detectors/` | Hidden orders, changed tools, secrets, and the AI model |
| `src/model/` | The background program that holds the AI model for all Guards |
| `src/ask.ts` | "Ask me first": shows you a question before a tool runs |
| `src/approve.ts` | The waiting list and your approvals |
| `src/init.ts` | `init` and `undo` |

## Settings for special cases

| Variable | What it does |
|---|---|
| `MCP_GUARD_HOME` | Guard's own folder, instead of `~/.mcp-guard` |
| `MCP_GUARD_MODEL_DIR` | The folder of the AI model |
| `MCP_GUARD_OFFLINE=1` | Never download the AI model, only use what is there |

## Make a release

1. Change the version in `package.json` and the date in `CHANGELOG.md`.
2. `git tag v0.2.0` and `git push --tags`. [release.yml](../.github/workflows/release.yml) tests it and puts the package on the release page. It also explains how to publish to npm.
3. Publish it to npm: `npm publish --access public`. npm asks you to approve it in your browser.
