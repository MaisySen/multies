#!/usr/bin/env node
import { listSafeDirectory, normalizeRoots } from "../src/roots.mjs";
import { MultiesBridgeClient } from "../src/client.mjs";

function parseArgs(argv) {
  const args = { roots: [], server: process.env.MULTIES_SERVER ?? "", token: process.env.MULTIES_MNET_TOKEN ?? "", workspace: process.env.MULTIES_WORKSPACE ?? "", json: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--json") args.json = true;
    else if (a === "--root" && argv[i + 1]) args.roots.push(argv[++i]);
    else if (a === "--server" && argv[i + 1]) args.server = argv[++i];
    else if (a === "--token" && argv[i + 1]) args.token = argv[++i];
    else if (a === "--workspace" && argv[i + 1]) args.workspace = argv[++i];
    else positional.push(a);
  }
  return { args, cmd: positional[0] ?? "help", target: positional[1] ?? "." };
}

function usage() {
  console.log(`multies-bridge - zero-dependency list-only device bridge for Multies Mnet

Usage:
  multies-bridge check-roots --root <dir> [--root <dir2>]
  multies-bridge list [relPath] --root <dir> [--json]
  multies-bridge status --server <url> [--token <bearer>] [--workspace <id>]
  multies-bridge devices --server <url> --token <bearer>

Security: Read/list only within explicit --root directories; traversal and escaping symlinks are rejected.`);
}

async function main() {
  const { args, cmd, target } = parseArgs(process.argv.slice(2));
  if (args.help || cmd === "help") {
    usage();
    return;
  }

  if (cmd === "check-roots") {
    const roots = normalizeRoots(args.roots);
    if (!roots.length) throw new Error("No valid directory roots provided");
    console.log(JSON.stringify({ ok: true, roots }, null, 2));
    return;
  }

  if (cmd === "list") {
    const result = listSafeDirectory(args.roots, target);
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else for (const item of result.entries) console.log(`${item.kind === "dir" ? "[DIR] " : "      "}${item.name}`);
    return;
  }

  if (cmd === "status") {
    const client = new MultiesBridgeClient({ serverUrl: args.server, token: args.token });
    const cfg = await client.getConfig();
    const out = { mnetDeviceBridge: !!cfg?.mnetDeviceBridge, appUrl: cfg?.appUrl ?? null };
    if (args.token && args.workspace) {
      out.check = await client.checkCapability(args.workspace);
    }
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === "devices") {
    const client = new MultiesBridgeClient({ serverUrl: args.server, token: args.token });
    console.log(JSON.stringify(await client.listDevices(), null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
