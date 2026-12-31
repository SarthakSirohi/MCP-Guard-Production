# Changelog

## 0.3.0 (2026-12-31)

**After the update, run `mcp-guard init` once more.** It writes down which environment variables each server needs. Until then, your servers still get all of them, like before.

### Safer
- **A tool that a server adds later is blocked** until you approve it. Before, only a changed tool was blocked. The first time Guard sees a server, it still trusts the tools that look clean.
- A call to a tool that the server never listed is blocked.
- A request that leads to Guard's own files (`~/.mcp-guard`, and the file after `--policy`) is blocked. Before, a file server could change your rules or approve a tool.
- A server only gets a few harmless environment variables, the ones in its own settings, and the ones you allow with `env` in your policy. Before, it got all of yours.

### Good to know
- Did an update of a server bring new tools? They are blocked now. See them with `mcp-guard approve`.
- A tool that version 0.2 hid because of your `deny` or `allow` rules has no fingerprint yet. If you allow it later, approve it once.

## 0.2.1 (2026-12-31)

Problems that a new user runs into.

### Fixed
- **The AI in Claude Code did not see Guard's warning** if a server sends its answer as structured data, like the official files server does. The warning is now in there too.
- No false alarm anymore for a tool that only says "DEPRECATED: Use another_tool instead", like `read_file` of the official files server.
- `mcp-guard scan -- <command>` works in PowerShell too. PowerShell removes the `--`.

### Better
- `mcp-guard approve` shows which tools are blocked, and which ones work but have a warning. A tool that is fine now leaves the list by itself.
- `mcp-guard init` says what to do if you have no servers yet, and which servers it can't protect.
- `mcp-guard init` reminds you to run it again after you add a server.
- `mcp-guard init` shows how far the download of the AI model is.

## 0.2.0 (2026-12-30)

The first version made for other people. The number goes down from 1.0.0, because this is a young project and things can still change.

### New
- `mcp-guard init` puts Guard in front of the servers of Claude Code, Claude Desktop and Cursor. `mcp-guard undo` takes it away again.
- `mcp-guard approve` allows a tool that Guard blocked, exactly as it is now.
- `mcp-guard log` shows what was blocked or flagged.
- A flagged answer now has a warning in front of it that the AI can read.
- Finds GitLab, npm, Slack, Google and Stripe keys and passwords in database addresses. Answers are checked for secrets too.
- Works with the MCP version of 2026-07-28.

### Safer
- The folder rule finds paths under any name, however deep, and in `resources/read`. Before, it only looked at 4 names.
- A tool that the AI model is very sure about (0.99 or higher) is blocked, not only flagged.
- A typo in an option stops Guard. Before, it was ignored.

### Fixed
- All Guards share one AI model. Before, each one loaded its own (almost 1 GB).
- A slow check does not hold up other answers anymore.
- The app always gets a reply, also when the server sends something broken or far too long.
- Works when it is started in a folder where it may not write.
- Starts `pnpm`, `yarn` and other `.cmd` programs on Windows, and really stops the server at the end.
- Two programs that download the AI model at the same moment do not disturb each other.
- If the AI model can't be loaded, Guard keeps running and marks texts as "not checked".

### Changed
- Pins, log and AI model are now in `~/.mcp-guard`, not in the folder Guard was started from. Old `.mcp-guard` folders and `audit.jsonl` files in your projects are not used anymore, so **every tool is pinned again** the first time. You can delete them.
