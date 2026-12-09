# Multies Bridge (`@multies/bridge`)

Zero-dependency Node 22 ESM CLI connecting a workstation's allowlisted read-only directory roots to Multies Mnet Device Bridge (`GET /api/mnet/devices`, `POST /api/mnet/check`).

## Capabilities & Security Boundaries
- **Zero runtime dependencies**: uses Node 22 built-ins (`node:fs`, `node:path`, `fetch`) only.
- **List-only**: inspects directory names, sizes, and modification timestamps without modifying files or executing arbitrary commands.
- **Strict root isolation**: canonicalizes paths via `fs.realpathSync`, rejecting `..` traversal, NUL bytes, and symlinks pointing outside allowlisted `--root` directories.

## Quick Usage
```bash
node bin/multies-bridge.mjs check-roots --root ./docs
node bin/multies-bridge.mjs list . --root ./docs --json
node bin/multies-bridge.mjs status --server https://preview.multies.si
```
