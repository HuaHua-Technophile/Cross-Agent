# Integrations

## MCP over stdio

Use an absolute path to the installed CLI. The following PowerShell prints a configuration fragment without touching your editor settings. Merge it into your MCP host if it uses this format.

```powershell
$ca = (Resolve-Path './node_modules/@cross-agent/cli/index.cjs').Path
@{mcpServers=@{'cross-agent'=@{command='node';args=@($ca,'mcp')}}} | ConvertTo-Json -Depth 6
```

The default server exposes `cross_agent_discover` with no arguments, plus `cross_agent_doctor` and `cross_agent_models` with `agent` set to `raccoon`, `workbuddy`, `doubao`, `codearts`, `trae-cn`, `qwenwork` or `astudio`. A live host must explicitly add `--live`, `--allow-dir` and one absolute directory to the argument array. Live mode includes `cross_agent_progress` for compact WorkBuddy and Raccoon progress reads. It also adds `cross_agent_wake` for an authorized product. The live tool `cross_agent_send` accepts `agent`, `task`, optional `model`, `thinking`, `contextWindow` and `remember`, a UUID `requestId` and either `title` or the original `sessionId` and `after`. The model cannot choose another directory through tool arguments. Directory selection does not restrict native tool permissions.

## Long desktop tasks

For each live `cross_agent_send`, record the UUID before starting. The two adapters wait up to two hours for a turn. Allow additional time for startup and receipt checks. Desktop permissions, the agent and the caller can impose shorter limits. A timeout never authorizes a replay.

- **Read progress.** Call `cross_agent_progress` with `agent` and the original `requestId`. From a separate process, pipe a JSON object with `cwd` and `requestId` to `cross-agent progress workbuddy` or `cross-agent progress raccoon`. Use a physical local directory. You can instead select the latest turn with `sessionId`. Optional `after` must match the current run ID. A new session may not have a verifiable request link until the first native turn is recorded. For old WorkBuddy links without an input digest use the known session and run IDs.
- **Receive changes.** Clients supporting [MCP progress](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities/progress) may include a unique string or integer `_meta.progressToken` in the outer `tools/call` params for the send. The server checks the current request about every five seconds and sends `notifications/progress` on observed counter or status changes. The number counts updates, without a total or a completion percentage. Short turns may produce no notifications. A host may discard notifications or serialize tool calls.
- **Interpret evidence.** WorkBuddy reports tool calls, results and assistant message records in this turn. A recorded result can be an error. Raccoon reports external ACP tool states. Progress excludes prompt text, commands and replies. A stale or missing sample is inconclusive. Verify the final send receipt and deliverables separately.

Serialize dispatches on one server. While either desktop turn runs, the stdio server accepts progress reads and pings but rejects further sends, configuration changes and wake requests. A disconnected host does not establish that a task was cancelled. Inspect the desktop before retrying. Use the CLI for latest-turn reads. Keep commands and private transcripts out of issue reports.

[Model Context Protocol specification](https://modelcontextprotocol.io/specification/2025-06-18)

## External hosts

The [Orca connector](orca.md) ships separately. The host controls routing and grants. Before enabling live mode, restrict [Orca MCP access](https://orca.dev/docs/agents/mcp-servers) to the intended agents and workspaces. Check whether future workspaces inherit access. Cross-Agent exposes CLI JSON and stdio MCP. On a host that can launch a CLI, pass one approved request on stdin, capture stdout as JSON, then send only the necessary answer to the next worker. Keep each product's session and run IDs separate, even within one discussion. Check returned models and files before marking the overall task complete.

The host example in [examples](../examples/review.cjs) shows a two-stage handoff with explicit opt-in.

## Model selection

Query `cross_agent_models` with `agent` equal to `workbuddy` or `raccoon`. Match an available ID and use only the thinkingLevels and contextWindows on that row. Context is counted in tokens, separately from maxOutputTokens. The WorkBuddy catalog is returned by the desktop SDK. Raccoon reports local hosted profiles, which do not guarantee remote availability. The public CLI and MCP server require neither MCACP nor acpx.

Before any new task use the interactive `configure` command or, in live MCP mode, call `cross_agent_configure` separately with `agent`, `model`, `thinking`, `contextWindow` and `confirmed: true`. Confirm the actual choices with the user first. Omit a dimension only when its option list is empty. A saved choice is required even if the first task specifies a model. The CLI also accepts the same JSON object without `agent` on stdin for `configure PRODUCT`. Configuration alone creates no conversation. Missing or stale settings stop dispatch. Set `remember=true` only when the user asks. Use `cross-agent forget workbuddy` or `cross-agent forget raccoon` to clear stored choices. A continuation uses its original settings. Changing the model or window requires a new session. Raccoon records the requested thinking level and profile window. These fields do not prove provider-side enforcement.

## Opt-in CLI work via MCP

Use `cross-agent mcp --live --allow-dir ABSOLUTE_PATH --allow-cli-only` only with approval for CLI history. This adds `cross_agent_cli_send` for Doubao and TRAE CN. Provide `agent`, a UUID `requestId`, `model`, `task` and `cliOnly: true`. Only Doubao accepts `thinking`. Changing the directory in the request is prohibited. CLI receipts are scoped to the local directory, report the requested model and leave model execution unverified. The ordinary desktop tool never switches to a CLI-only product.

CodeArts accepts `cross-agent models codearts --cwd ABSOLUTE_PATH` for an already trusted location. This command does not grant trust. Office checks may contact the vendor for CLI login status. A missing CLI login does not identify the desktop account.

## Local CLI options

Only direct CLI commands and the matching standalone executables accept these options. An MCP request cannot enable them. Pipe one UTF-8 JSON object to each command.

* CodeArts CLI 26.12.7 on Windows requires Python 3.11+ on PATH with `pywinpty==3.1.2` installed in the selected environment. Sign in through the official terminal and trust only the intended directory. Run `cross-agent models codearts --tui` with `{"cwd":"C:/example"}`. Entries come from the local cache. Add the exact provider-qualified `model` to the input for `cross-agent probe codearts --tui`. The probe opens a dedicated terminal, checks the displayed selection and sends no prompt. For one approved task add a fresh UUID `requestId` and a single-line `task`, then run `cross-agent send codearts --tui --cli-only --live`. The adapter checks the terminal's history for the request, workspace, model and final reply. If the 120-second response deadline expires or approval is needed, inspect that session before any further action. No automatic approvals or retries.
* Doubao CLI 2.41.1 accepts `--desktop-view` on the approved local send command. This requires signed router 2.41.16 and desktop build 147.0.7727.149. Opening the message link can foreground the app. The connector reads newly appended frontend log entries locally to check the conversation, message and text length. `desktopView.listObservedBeforeResult` tracks list rendering before the CLI result. `finalMessageMatched` records a matching completion event. Neither proves incremental text visibility, desktop execution or durable sidebar history. A missing match is no reason to repeat a completed task.
