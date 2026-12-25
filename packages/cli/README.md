# @cross-agent/cli

## Automatic native window on Windows

For a task that needs visible progress inside Raccoon, a host with explicit permission to restart the idle desktop and use a temporary loopback debugging listener can run:

```powershell
'Calculate 37 times 19 and show the result.' | cross-agent run raccoon --live --project Example --request-id ([guid]::NewGuid().ToString()) --approved-auto-restart
```

Use a registered code project and retain the request ID reported on stderr. The command verifies compatibility and the signed desktop, checks for active work, opens a temporary desktop instance, selects the conversation and uses its existing send method. It tracks the selected turn, tool stages and generated character count. It waits for a saved reply, closes the listener and restores ordinary startup. The receipt has `nativeDesktopOwned=true` and `regularRestored=true` after successful restoration. Raw tool parameters are excluded. Use the same project and original request ID with `--resume DESKTOP_ID --after RUN_ID` for a follow-up. A new request ID starts a different conversation.

This opt-in route is experimental and version-specific. It can close the idle main window and terminate its verified tray process. Save drafts before authorizing it. Other local processes could access the signed-in client while the listener is open. A busy, ambiguous or already hidden client blocks automatic switching. Leave the target conversation selected during execution. Monitoring is limited to ten minutes. The watchdog waits for active work to settle before closing even if monitoring expires. Missing confirmation does not authorize resubmission. There is no automatic ACP fallback.

The native desktop selects its own context window. If the stored preference differs, no prompt is sent and an empty conversation may remain. Supply an approved per-run override such as `--context-window 512000` only when it matches the native model. Saved preferences are unchanged.

## Automatic PC dispatch with live progress

After sign-in and initial model configuration, the host can run a task from UTF-8 stdin with `cross-agent run raccoon --live --project NAME --request-id UUID`. An absolute `--cwd DIR` can replace the project. Use a fresh UUID per task and persist it before dispatch. When omitted, the runner generates and reports one. To continue, include `--resume SESSION_ID --after RUN_ID` and the original directory. A continuation retains the original binding.

The host starts the ordinary client if needed, reuses an open client, and sends once through the installed Box Agent. No phone, manually started chat, debug listener or client restart is required. Standard error carries line-delimited JSON progress events with request and turn identifiers, elapsed time, tool status and character counts. Only enable `--stream-text` when the caller may receive and log answer text. Neither mode forwards raw tool arguments, outputs or private reasoning as progress fields. Treat answer text as sensitive.

Standard output contains the verified JSON receipt. A `stopped` event precedes verification. If the receipt is missing, inspect the original request with `cross-agent progress raccoon` before any further action. A false `handoffReady` means release of the session is unconfirmed. This route reports `executionSource=external-acp` and `nativeDesktopOwned=false`. The host receives live events even when Raccoon's own desktop view is stale.

Cross-Agent is a Windows bridge for a host agent. The audited CLI tarball includes the WorkBuddy and SenseTime Raccoon adapters. Installation runs no hooks and starts no services. Node.js 24.13+ is required. WorkBuddy also requires Python 3.11+ and PowerShell 7.

Start with `cross-agent guide`, then `cross-agent discover`. Use `doctor`, `wake`, `models`, `configure`, `resolve`, `send` and `last` for a selected desktop product. Run `cross-agent mcp` for the default read-only stdio tools. Use `cross-agent mcp --live --allow-dir ABSOLUTE_PATH` only after granting access to that project.

The Doubao CLI route is opt-in and cannot verify desktop history. The optional OpenAgents connector uses an existing workspace and does not include the workspace application or SDK. Read the [project guide](https://github.com/HuaHua-Technophile/Cross-Agent) for details.
