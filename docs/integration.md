# Integrations

## MCP over stdio

Use an absolute path to the installed CLI. The following PowerShell prints a configuration fragment without touching your editor settings. Merge it into your MCP host if it uses this format.

```powershell
$ca = (node setup.cjs status | ConvertFrom-Json).cli
@{mcpServers=@{'cross-agent'=@{command='node';args=@($ca,'mcp')}}} | ConvertTo-Json -Depth 6
```

The default server exposes only `cross_agent_doctor` with `agent` set to `raccoon` or `workbuddy`. A live host must explicitly add `--live`, `--allow-dir` and one absolute directory to the argument array. The live tool `cross_agent_send` accepts `agent`, `task`, `model`, a UUID `requestId` and either `title` or the original `sessionId` and `after`. The model cannot choose another directory through tool arguments. Directory selection does not restrict native tool permissions.

Set host timeouts high enough for the desktop to finish. Each server processes one request at a time. A disconnected host does not establish that a task was cancelled. Inspect the desktop before retrying. Use the CLI for latest-turn reads. Keep commands and private transcripts out of issue reports.

[Model Context Protocol specification](https://modelcontextprotocol.io/specification/2025-06-18)

## OpenAgents and other orchestrators

The host owns routing, grants and channel membership. Cross-Agent exposes CLI JSON and stdio MCP. On a host that can launch a CLI, pass one approved request on stdin, capture stdout as JSON, then send only the necessary answer to the next worker. Keep each product's session and run IDs separate, even within one discussion. Check returned models and files before marking the overall task complete.

The local preview does not include a hosted workspace, the private OpenAgents database or a registered upstream adapter. No upstream dependency is required. The host example in [examples](../examples/review.cjs) shows a two-stage handoff with explicit opt-in.
