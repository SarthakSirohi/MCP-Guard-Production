import * as os from "node:os";
import * as path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: "test/build.ts", // some tests use dist/, like a real user does
    env: {
      // Never touch your own .mcp-guard folder. Only the AI model is shared,
      // or every run would download it again.
      MCP_GUARD_HOME: path.join(os.tmpdir(), "mcp-guard-tests"),
      MCP_GUARD_MODEL_DIR: process.env.MCP_GUARD_MODEL_DIR ?? path.join(os.homedir(), ".mcp-guard", "models"),
      MCP_GUARD_HELPER_IDLE_MS: "1000", // the model helper stops soon after a test
    },
  },
});
