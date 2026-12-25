# Integrations

## MCP over stdio

Use an absolute path to the installed CLI. The following PowerShell prints a configuration fragment without touching your editor settings. Merge it into your MCP host if it uses this format.

```powershell
$ca = (Resolve-Path './node_modules/@cross-agent/cli/index.cjs').Path
@{mcpServers=@{'cross-agent'=@{command='node';args=@($ca,'mcp')}}} | ConvertTo-Json -Depth 6
```

The default server exposes `cross_agent_discover` with no arguments, plus `cross_agent_doctor` and `cross_agent_models` with `agent` set to `raccoon` or `workbuddy`. A live host must explicitly add `--live`, `--allow-dir` and one absolute directory to the argument array. Live mode includes `cross_agent_progress` for compact Raccoon progress reads. It also adds `cross_agent_wake` for an authorized product. The live tool `cross_agent_send` accepts `agent`, `task`, optional `model`, `thinking`, `contextWindow` and `remember`, a UUID `requestId` and either `title` or the original `sessionId` and `after`. The model cannot choose another directory through tool arguments. Directory selection does not restrict native tool permissions.

Set host timeouts high enough for the desktop to finish. Each server processes one request at a time. A disconnected host does not establish that a task was cancelled. Inspect the desktop before retrying. Use the CLI for latest-turn reads. Keep commands and private transcripts out of issue reports.

[Model Context Protocol specification](https://modelcontextprotocol.io/specification/2025-06-18)

## OpenAgents and other orchestrators

See the [optional workspace bridge](../integrations/openagents/README.md) for explicit message approval, replies and existing-workspace checks. The host owns routing, grants and channel membership. Cross-Agent exposes CLI JSON and stdio MCP. On a host that can launch a CLI, pass one approved request on stdin, capture stdout as JSON, then send only the necessary answer to the next worker. Keep each product's session and run IDs separate, even within one discussion. Check returned models and files before marking the overall task complete.

The local preview does not include a hosted workspace, the private OpenAgents database or a registered upstream adapter. No upstream dependency is required. The host example in [examples](../examples/review.cjs) shows a two-stage handoff with explicit opt-in.

## Model selection

Query `cross_agent_models` with `agent` equal to `workbuddy` or `raccoon`. Match an available ID and use only the thinkingLevels and contextWindows on that row. Context is counted in tokens, separately from maxOutputTokens. The WorkBuddy catalog is returned by the desktop SDK. Raccoon reports local hosted profiles, which do not guarantee remote availability. The public CLI and MCP server require neither MCACP nor acpx.

Before any new task use the interactive `configure` command or, in live MCP mode, call `cross_agent_configure` separately with `agent`, `model`, `thinking`, `contextWindow` and `confirmed: true`. Confirm the actual choices with the user first. Omit a dimension only when its option list is empty. A saved choice is required even if the first task specifies a model. The CLI also accepts the same JSON object without `agent` on stdin for `configure PRODUCT`. Configuration alone creates no conversation. Missing or stale settings stop dispatch. Set `remember=true` only when the user asks. Use `cross-agent forget workbuddy` or `cross-agent forget raccoon` to clear stored choices. A continuation uses its original settings. Changing the model or window requires a new session. Raccoon records the requested thinking level and profile window. These fields do not prove provider-side enforcement.
