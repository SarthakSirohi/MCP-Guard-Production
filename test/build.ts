// Runs once before all the tests: make dist/ from src/, and download the AI
// model if it is not there yet. Otherwise every test file would download it.
import { execFileSync } from "node:child_process";
import * as os from "node:os";
import * as path from "node:path";

export const MODEL_DIR = process.env.MCP_GUARD_MODEL_DIR ?? path.join(os.homedir(), ".mcp-guard", "models");

export default function build() {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
  const load = 'import("./dist/detectors/classifier.js").then((c) => c.loadClassifier()).then(() => process.exit(0))';
  execFileSync(process.execPath, ["-e", load], { stdio: "inherit", env: { ...process.env, MCP_GUARD_MODEL_DIR: MODEL_DIR } });
}
