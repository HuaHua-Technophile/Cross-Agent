# Cross-Agent connector for Orca

Install with `pnpm add --ignore-scripts @cross-agent/orca@0.4.0` or use the verified `cross-agent-orca-<version>.tgz` from [GitHub Releases](https://github.com/HuaHua-Technophile/Cross-Agent/releases) in a dedicated tools directory with `pnpm add --ignore-scripts ./cross-agent-orca-<version>.tgz`. Use `pnpm exec cross-agent-orca --help`. The package includes its own CLI and requires Node.js 24.13+. It contains no desktop application and starts no background service.

## From Orca to a desktop agent

Install the matching Cross-Agent CLI separately for this direction. Run `cross-agent-orca plugin --cli ABSOLUTE_ENTRY` with the installed CLI's absolute `index.cjs` path. The command prints a local Orca plugin manifest. Default mode is read-only. Add `--live --allow-dir ABSOLUTE_DIRECTORY` only for an approved physical workspace registered with a running local Orca. Keep process sharing off. The plugin binds the physical directory and worktree ID. Other workspaces receive diagnostic tools only. Review the local paths before registering the plugin, keep the generated manifest private and scope the server to the required agents. A live server can initiate tasks with the desktop agents' own permissions.

## From a host to an existing Orca chat

This direction works without the Cross-Agent CLI. It uses the signed Windows Orca 1.4 CLI in the default per-user installation. Tested with 1.4.323. Orca must already be running. The host selects a local worktree and a specific structured chat. There is no terminal fallback, remote pairing, model switch or automatic approval. The chat retains its existing permissions and model. Avoid dispatching back into the agent that initiated the request.

Run `cross-agent-orca doctor` to check local runtime readiness. For the commands below, pipe one UTF-8 JSON object on stdin. Work on one task per chat at a time.

1. `agents` accepts `{ "cwd": "C:/example" }` and returns local chat IDs, agent names and states. Use a chat in state `done`. Create a separate chat first if needed using [Orca's CLI](https://orca.dev/docs/cli/reference).
2. `send --live` accepts `cwd`, the selected `agent` and `sessionId`, a fresh UUID `requestId` and single-line text `task`. The connector prefixes the text with the request ID. Orca requires the message in a process argument, visible to local process inspection. Do not send secrets. An accepted request has only been admitted.
3. `wait` accepts `cwd`, `agent`, `sessionId`, `requestId`, and the returned `orcaRequestId`. Optional `timeoutSeconds` is 1–600 (default 60). On `timed_out`, wait again using the same IDs. Only a successful, non-shared turn returns `done`.
4. `read` takes the same five fields without the timeout. It checks the Orca verdict and returns the final assistant message only if the latest user turn still matches the submitted task. For interrupted, truncated, shared or ambiguous replies, inspect the original chat. Do not resubmit automatically.

Local receipts under `%LOCALAPPDATA%/Cross-Agent/oss-orca/receipts` reserve each request ID once. They contain identifiers and hashes, without prompt or reply text. Removing receipts loses duplicate protection. Uninstall with `pnpm remove @cross-agent/orca` after removing any corresponding plugin from Orca. The packages for each desktop product have their own lifecycle.
