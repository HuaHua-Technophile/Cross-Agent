# Orca on Windows

Install `pnpm add --ignore-scripts @cross-agent/cli@0.4.0 @cross-agent/orca@0.4.0` in a dedicated tools directory or verify the archives from the same [GitHub release](https://github.com/HuaHua-Technophile/Cross-Agent/releases) against `SHA256SUMS.txt`. Neither package includes Orca. The standalone connector can send to an existing chat without installing the desktop adapters.

## Orca to WorkBuddy and Raccoon

Install the signed StablyAI.Orca desktop application and start it. The steps below use PowerShell 7 in a dedicated tools directory with both packages installed. The Orca CLI comes with the app. On Windows its launcher is under `Programs/Orca/resources/bin` in local application data.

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

## Bind one workspace and monitor tasks

In Orca, register the intended local folder or worktree first. Keep **Share one process** off. For the same tools directory and plugin folder as above, set `$workspace` to its physical absolute path. Do not use a drive root, junction, UNC path or a parent of the intended project.

```powershell
$manifest = pnpm exec cross-agent-orca plugin --cli $cli --live --allow-dir $workspace
if ($LASTEXITCODE) { throw 'Workspace registration failed' }
$manifest | Set-Content "$plugin/orca-plugin.json" -Encoding utf8
& $orca plugin validate $plugin --json
& $orca plugin inspect $plugin --json
& $orca plugin install $plugin --environment local --json
```

Approve only the reviewed fingerprint and start a new chat. The plugin compares the launch directory, filesystem identity and local Orca workspace ID. A different launch directory gets diagnostics only. Replacing or re-registering a workspace invalidates the grant. Generate and approve a fresh manifest to bind it again. End existing sessions when revoking access. No per-task credential is stored in the manifest. This scope governs this MCP route, not other programs running as the same Windows user.

Call `cross_agent_progress` with `agent` and the original `requestId`. It reads native WorkBuddy history or external Raccoon ACP history. Hosts that supply `_meta.progressToken` can receive changes as MCP progress notifications. Display depends on the host. A completed turn can report a failed tool, so check the reply and deliverables before accepting the work.

## Cross-Agent to Orca

Use the [standalone connector](../integrations/orca/README.md) with a running local Orca instance. Select an existing idle chat from `agents`. A new empty chat may appear only after its first turn. The connector checks the workspace and chat before sending and distinguishes an accepted request from a completed reply. Never route a task back to its originating agent. Keep credentials out of prompts, since Orca passes the message as a process argument.
