# Orca on Windows

Use the same [main build](https://github.com/HuaHua-Technophile/Cross-Agent/releases) for both packages. Check the commit in `build.json` and verify each archive against `SHA256SUMS.txt`. The v0.3.2 stable release predates this connector. Neither archive includes Orca. The standalone connector can send to an existing chat without installing the desktop adapters.

## Orca to WorkBuddy and Raccoon

Install the signed StablyAI.Orca desktop application and start it. The steps below use PowerShell 7 in a dedicated tools directory with both verified archives installed via `pnpm add --ignore-scripts`. The Orca CLI comes with the app. On Windows its launcher is under `Programs/Orca/resources/bin` in local application data.

```powershell
$orca = Join-Path $env:LOCALAPPDATA "Programs/Orca/resources/bin/orca.exe"
$cli = (Resolve-Path ./node_modules/@cross-agent/cli/index.cjs).Path
$plugin = (New-Item -ItemType Directory ./orca-local).FullName
pnpm exec cross-agent-orca plugin --cli $cli | Set-Content "$plugin/orca-plugin.json" -Encoding utf8
& $orca plugin validate $plugin --json
& $orca plugin inspect $plugin --json
& $orca plugin install $plugin --environment local --json
```

Check the source, executable, arguments and requested access. If approval is required, repeat the install command with `--approve <fingerprint>` using the exact fingerprint returned for that local folder. Keep the manifest private. Moving Node or the CLI requires regenerating it.

1. Confirm `cross-agent.bridge` and its command server in `orca mcp list --environment local --json`. In a new structured Codex chat, call `cross_agent_doctor` for each product. Check the WorkBuddy extension, Raccoon compatibility and saved model preferences using the [host guide](../packages/cli/AGENTS.md).
2. The default manifest supports diagnostics. For authorized dispatch, restrict [MCP server access](https://orca.dev/docs/agents/mcp-servers) to the intended agents and workspaces, turn off future-workspace inheritance and shared processes, then regenerate the manifest with `--live --allow-dir` followed by one physical absolute directory. Review and approve the changed manifest. Verify the scope again before launching new chats. If scope cannot be enforced, use an isolated host for the test and remove the live plugin afterwards. The directory pins the task destination. It does not sandbox vendor tools or authorize callers.
3. Call `cross_agent_models`, then `cross_agent_send` once with the approved agent, a fresh UUID requestId, title and task. Run one dispatch at a time. On uncertainty, inspect the original receipt and native history. Use the returned sessionId and runId to check the result in the same directory. Raccoon uses external ACP here, so its desktop may show stale progress. WorkBuddy uses its installed extension.
4. End active turns before removing the plugin. `orca plugin uninstall cross-agent.bridge --environment local --json` removes this plugin and its saved data. Check the server list again and start fresh sessions to retire inherited grants.

## Cross-Agent to Orca

Use the [standalone connector](../integrations/orca/README.md) with a running local Orca instance. Select an existing idle chat from `agents`. A new empty chat may appear only after its first turn. The connector checks the workspace and chat before sending and distinguishes an accepted request from a completed reply. Never route a task back to its originating agent. Keep credentials out of prompts, since Orca passes the message as a process argument.
