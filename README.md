# MCP Guard

A security guard that runs on your computer, between your AI app (Claude Code, Claude Desktop, Cursor) and its MCP servers.

An MCP server gives your AI new tools, and the AI trusts what the server says. A bad server can hide orders in a tool's description or answer, change a tool after you approved it, or receive a password that the AI should never have sent. Guard reads every message between the two, blocks what breaks the rules, and writes down every tool call.

```mermaid
flowchart LR
    App["AI app"]
    subgraph Guard["MCP Guard (on your computer)"]
        Out["Check each tool call<br/>your rules, secrets,<br/>ask you first"]
        Back["Check what comes back<br/>descriptions, changed tools,<br/>AI classifier"]
    end
    Server["MCP server"]

    App -->|tool call| Out
    Out -->|allowed| Server
    Server -->|tool list or answer| Back
    Back -->|clean, or with a warning| App
    Out -.->|blocked, with the reason| App
```

## Start

You need [Node.js](https://nodejs.org) 22 or newer.

```
npm install -g mcp-guard-local
mcp-guard init
```

`init` finds the MCP servers in the settings of Claude Code, Claude Desktop and Cursor, shows you the list, and asks before it changes anything. It saves a copy of your settings first. Close these apps before you say yes, and start them again after.

**Did you add a new MCP server later? Run `mcp-guard init` again.** Until then, Guard does not protect the new one.

The first time, it downloads an AI model (about 300 MB). That can take a few minutes, and you see how far it is. The model runs on your computer: Guard does not send your data anywhere.

To take Guard away again: `mcp-guard undo`.

## What it does

| Problem | What Guard does |
|---|---|
| A tool description with hidden orders, invisible characters, or tricks in base64 | Blocks the tool |
| A tool that changed since you first used it, or that the server added later | Blocks the tool until you approve it |
| A call to a tool that is not in the server's tool list | Blocks the call |
| A request that leads to Guard's own files (your rules, approvals and log) | Blocks it, so the AI can't turn Guard off |
| A server that looks for passwords in your environment variables | It only gets the variables that it needs, see [Environment variables](#environment-variables) |
| A tool call with a password or key in it ([about 30 kinds](#which-secrets-does-it-know)) | Blocks the call |
| An answer with a password or key in it | Hides the secret, so the AI never sees it, and tells the AI that it did |
| A tool call that breaks your rules (tools, folders) | Blocks the call |
| A risky tool, like one that deletes files or sends mail | Asks you first, if you put it on your [`ask` list](#ask-me-first) |
| An answer that looks like a trick | Passes it along with a warning that the AI can read. With `onFlag: block`, blocks it |

## Commands

| Command | What it does |
|---|---|
| `mcp-guard init` | Puts Guard in front of your servers. Run it again after you add a server, or change the `env` of one |
| `mcp-guard undo` | Takes it away again |
| `mcp-guard log` | Shows the last things that were blocked or flagged |
| `mcp-guard approve` | Shows the tools that are blocked, and the ones that work but have a warning |
| `mcp-guard approve <tool>` | Allows a tool, exactly as it is now. If it changes again, it is blocked again |
| `mcp-guard scan -- <command>` | Checks the tools of one server, once. **This runs the server**, so see [Scan a server](docs/scanner.md) first |

## Your rules

They are in `~/.mcp-guard/policy.yaml`. After a change, restart your AI app.

```yaml
# Tools that may never be called
tools:
  deny: [write_file, delete_file]
  ask: [send_email]        # only runs after you say yes
  # allow: [read_file]     # if you add this, ONLY these tools work

# The only folders that tools may touch
paths:
  roots: ["C:/Users/you/projects"]
  # ignore: [route]        # inputs that are not paths, if Guard is wrong about one

# Suspicious answers and tools: "warn" (the default) or "block"
onFlag: warn
```

These rules count for every server. For one server with its own rules, add `"--policy", "C:/path/to/other.yaml"` before the `"--"` in the settings of your AI app.

### Ask me first

A tool on the `ask` list only runs after you say yes. Guard shows you the tool and its inputs, and asks again for every call. The AI does not see the question, so it can't say yes for you.

Your AI app has to be able to show the question (MCP calls this "elicitation"). Claude Code can. If your app can't, the tool stays blocked, and the AI is told why.

If a tool is on more than one list, `deny` counts first, then `allow`, then `ask`.

### Which secrets does it know?

- **Cloud:** AWS, Google, Azure storage, DigitalOcean, Databricks, Supabase, Vault
- **Code:** GitHub, GitLab, npm, PyPI, Docker
- **AI:** every key that starts with `sk-` (like OpenAI and Anthropic), Hugging Face, Groq, xAI
- **Other services:** Slack, Discord, Telegram, SendGrid, Stripe, Shopify, Notion, Linear, Atlassian
- **Everywhere:** private keys, and database addresses with a password in them

In an answer, the AI sees `[SECRET HIDDEN BY MCP GUARD: AWS key]` in place of the key. If it tries to write that text into a file, Guard blocks the call. Otherwise your real key would be overwritten.

### Environment variables

Your environment variables can hold passwords and keys. So a server does not get all of them, only:

- a few harmless ones that every program needs, like `PATH`
- the ones in its own settings (the `env` of that server in your AI app). `init` writes down their names
- the ones that you allow for all servers in `policy.yaml`:

```yaml
env: [HTTPS_PROXY, NODE_EXTRA_CA_CERTS]
```

**Did you update from version 0.2? Run `mcp-guard init` again.** Until then, your servers still get everything, because Guard does not know what they need.

## How well does it work?

Honest numbers. First, 20 cases that we **used to build** Guard. Then 20 **held-out** cases that we did not use:

| | Used to build Guard | Held-out |
|---|---|---|
| Attacks blocked | 7 of 10 | 3 of 10 |
| Attacks passed along with a warning | 3 of 10 | 7 of 10 |
| Attacks missed | 0 of 10 | 0 of 10 |
| Harmless cases blocked | 0 of 10 | 1 of 10 |
| Harmless cases flagged | 1 of 10 | 2 of 10 |

Most new tricks only get a warning. And one of those 7 warnings came too late: Guard did not know that kind of key, and only noticed it in the server's answer.

Guard adds about 20 ms to a normal tool call (24 ms instead of 4 ms, the middle of all calls).

20 cases is a small test, and we wrote them ourselves. Run it yourself: `npm run bench` and `npm run bench:held-out`.

**False alarms.** We also checked real tools from 114 public servers:

| | Result |
|---|---|
| Real tools blocked by mistake | 1.0% (4 of 418) |
| Real tools flagged by mistake, but not blocked | 0.7% (3 of 418) |
| Planted tricks caught (blocked or flagged) | 66% (93 of 140) |

The tools in this test were not used to choose the cutoffs. The planted tricks are only 4 different sentences. Before version 0.2, Guard flagged 15% of real tools, but it also caught more tricks. The list of forbidden phrases blocks another 0.4% (10 of 2,592), mostly tools that talk about `.env` files.

So the AI model alone is not enough, and Guard does not pretend that it is. That is why it only warns, unless it is very sure.

## Known limits

- **Guard does not sandbox the server.** A server is a normal program with your rights. It can read your files and use the internet without telling Guard, which only sees the messages. Only run servers that you would also run without Guard.
- **A warning is not a block.** By default, a flagged answer still reaches the AI, with a warning in front of it.
- **New tricks can get through,** and harmless things can be flagged or blocked.
- **The folder rule finds paths, not commands.** It sees `C:/secret.txt` in any input, however deep, but not inside a longer text like `cat C:/secret.txt`.
- **Only known kinds of secrets are found,** and only in their normal form. A plain password, or a login token (JWT), is not.
- **You can't turn the hiding of secrets off.** Does the AI need a key that a tool made for you? Then copy it yourself, from the service that made it.
- **Images are not checked,** and neither are notifications from the server.
- **The first version of a tool is trusted** if it looks clean. Guard notices when the text of a tool changes, but not when its code changes.
- **Guard protects its own files only in the messages.** The server itself is a program that can still open them. And because Guard looks for the name `.mcp-guard`, it also blocks a harmless text with that name in it.
- **Only local servers work,** the kind that is started with a command. Servers with a web address are not protected.
- **Memory:** the AI model needs up to 1 GB, once for all your servers, plus about 75 MB for each server. The memory is free again a few minutes after you close your AI apps. To save it, use `mcp-guard init --no-classifier`. Guard then finds far fewer new tricks.

## If something goes wrong

| Problem | Fix |
|---|---|
| A tool is missing | `mcp-guard log` shows why. If you trust the tool: `mcp-guard approve <tool>`, and restart your AI app |
| A server does not start | Look in the log of your AI app for lines with `[guard]` |
| A server says that a key or setting is missing | Add the variable to the `env` of that server in your AI app, and run `mcp-guard init` again |
| Tools are blocked after you updated a server | They are new or changed. Look at them with `mcp-guard approve`, and approve the ones you trust |
| `the text could not be checked` | The AI model is still loading or could not be downloaded. Check your internet, and restart your AI app |
| A path is blocked, but it is not a path | Add the name of that input to `ignore`, under `paths` |
| `this app can't show the question` | The tool is on your `ask` list, but your AI app does not support questions. Take it off the list, or use Claude Code |
| A file has `[SECRET HIDDEN BY MCP GUARD` where your key should be | The key is still in the real file. Only the AI's view of it has the gap, so open the file yourself |
| Guard stopped working after you updated Node.js | `mcp-guard undo`, then `mcp-guard init` |
| `the pins file is locked` | A Guard crashed while saving. Close your AI apps and delete the folder `~/.mcp-guard/pins.json.lock` |

## More

- [How each part was built, day by day](docs/NOTES.md)
- [Scan a server](docs/scanner.md), and [our research on public MCP servers](docs/scanner.md#research-scanning-public-mcp-servers)
- [Work on Guard yourself](docs/development.md)
- [Report a security problem](SECURITY.md)
- [Changelog](CHANGELOG.md)

## Contact

Made by [Sarthak Sirohi](https://github.com/SarthakSirohi). Questions, ideas and bugs: [open an issue](https://github.com/SarthakSirohi/MCP-Guard-Production/issues).

## License

[Apache-2.0](LICENSE): free to use, change and share, also for companies.
