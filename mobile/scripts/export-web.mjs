import { spawnSync } from "node:child_process";

const run = spawnSync("npx", ["expo", "export", "--platform", "web"], {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, EXPO_PUBLIC_SAMPLE_ONLY: "1" },
});
if (run.error) throw run.error;
process.exit(run.status ?? 1);
