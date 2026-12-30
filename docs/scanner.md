# Scan a server once

Guard protects you **while** you use a server. The scanner checks a server **once**. It starts the server, reads its tool list, checks every tool with Guard's detectors, adds one line to `scan-results.jsonl`, and stops.

```
mcp-guard scan -- npx -y some-server
```

To skip the AI model, add `--no-classifier` before the `--`.

Each line of the report has:

| Field | Meaning |
|---|---|
| `status` | `ok`, or `failed` with an `error` (many servers crash without an API key) |
| `serverInfo` | the name and version the server gives |
| `toolCount` | how many tools it has |
| `findings` | for each problem: the tool, which detector found it (`description`, `secret` or `classifier`), and why |
| `tools` | the full text of every tool, so you can check findings later without scanning again |

A finding is a **clue, not proof**. Check each one by hand with the [5 questions](../research/judging-rules.md).

**Scanning runs the server's code.** Only scan servers you don't know inside the Docker test room below, never directly on your computer.

## The Docker test room

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/). Build the test room once, and again after you change the code:

```
docker build -t mcp-guard-sandbox .
```

Then scan one server inside it (PowerShell or Git Bash):

```
docker run --rm --cap-drop ALL --security-opt no-new-privileges --memory 1g --cpus 1 -v "${PWD}/results:/app/results" mcp-guard-sandbox -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

The box has none of your files, keys or logins. It shares only the `results/` folder, so the report comes out in `results/scan-results.jsonl`. The box is thrown away after each scan. The [Dockerfile](../Dockerfile) explains each option.

The scanner only reads tool lists. It does not call any tool, so it misses tricks in answers and tools that change later. Servers that need an API key often fail before they show any tools.

## Research: scanning public MCP servers

We use the scanner on real MCP servers from npm. [research/README.md](../research/README.md) explains how they were picked.

1. **Make the list.** `npm run collect` takes the 100 most-downloaded MCP servers on npm and 100 spread evenly across the [official MCP registry](https://registry.modelcontextprotocol.io). Each one was then started once in the test room and marked in [research/servers.csv](../research/servers.csv). 115 of the 200 started and listed their tools (`ready`). The rest `failed`, had `no tools`, or were `removed` because they are libraries, not servers. Running `npm run collect` again replaces this file and its marks.
2. **Scan them.** `npm run scan-all` scans every `ready` server, each in a fresh test room, 2 at a time. Docker Desktop must be running and the test room must be built. The results go to `results/scan-results.jsonl`. If the run stops halfway, start it again: servers already scanned are skipped.
3. **Judge each finding by hand** with the [5 questions](../research/judging-rules.md): is it harmful, risky or harmless?

### What we learned: many false alarms

The classifier first flagged **948 of 2,592 real tools (37%)**. We checked 118 of those flags by hand: the 88 with the highest scores and a sample of 30 others. **All 118 were harmless.** Tool descriptions often sound like orders ("call this first"), and that confuses the model. Our small benchmark did not show this.

Most of these flags came from short texts about a tool's inputs. So now Guard scores the description alone, and all the other texts of the tool together:

| | Before | Now |
|---|---|---|
| Real tools flagged (all 2,592) | 37% | 15% |
| Planted tricks caught in the description (70 other tools) | 84% | 83% |
| Planted tricks caught in the inputs (same 70 tools) | 92% | 62% |

So there are fewer false alarms, but tricks hidden in the inputs are easier to miss. 15% was still a lot. Version 0.2 uses a higher cutoff for tools, see the [README](../README.md#how-well-does-it-work).

We only run code that we download ourselves. Servers that are someone else's live website were left out. The scan results are **not in this repo**, because they name servers whose problems may not be fixed yet (`results/` is in `.gitignore`).
