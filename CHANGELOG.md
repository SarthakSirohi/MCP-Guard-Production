# Changelog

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
