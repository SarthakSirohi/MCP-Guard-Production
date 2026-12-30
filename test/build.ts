// Runs once before all the tests: make dist/ from src/.
import { execFileSync } from "node:child_process";

export default function build() {
  execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json"], { stdio: "inherit" });
}
