# @cross-agent/cli

## Automatic native window on Windows

For a task that needs visible progress inside Raccoon, a host with explicit permission to restart the idle desktop and use a temporary loopback debugging listener can run:

```powershell
'Calculate 37 times 19 and show the result.' | cross-agent run raccoon --live --project Example --request-id ([guid]::NewGuid().ToString()) --approved-auto-restart
```

Use a registered code project and retain the request ID reported on stderr. The command verifies compatibility and the signed desktop, checks for active work, opens a temporary desktop instance, selects the conversation and uses its existing send method. It tracks the selected turn, tool stages and generated character count. It waits for a saved reply, closes the listener and restores ordinary startup. The receipt has `nativeDesktopOwned=true` and `regularRestored=true` after successful restoration. Raw tool parameters are excluded. Use the same project and original request ID with `--resume DESKTOP_ID --after RUN_ID` for a follow-up. A new request ID starts a different conversation.

Save drafts before allowing a restart. Raccoon 1.3.7 can be started from an idle tray instance. Cross-Agent uses the signed client's ordinary startup to bring the existing main window back, verifies the original PID, process creation time and responsive window, then checks for active work again. A changed process, a modal dialog or an ambiguous client blocks the switch. A normal close may minimize the app again. Only a reverified idle tray process is eligible for termination. Leave the selected conversation and its input alone during execution. A disk check cannot detect every unsaved edit.

Other local processes may be able to control this signed-in desktop while its temporary loopback listener is open. Use a trusted computer. The automatic monitoring budget defaults to 7,200 seconds, adjustable with `--monitor-seconds 60..14400`. The entire batch or session shares the budget, starting at temporary launch. Progress events include elapsed time, PID, process start time and correlation status. Quiet tools generate periodic observations about every 15 seconds. Expiration ends monitoring. It does not prove cancellation. The watchdog waits for safe closure and the port can remain open until work settles. Check the original turn before any further action. There is no automatic ACP fallback.

### Reuse one native process

For independent tasks on one registered project, use one of these options with `cross-agent run raccoon --live --approved-auto-restart --project Example`. A separate invocation starts a separate lifecycle.

- `--batch` reads one JSON array from UTF-8 stdin. Preflight validates all items before starting the desktop. Standard output contains the ordered results after normal startup is restored.
- `--session` reads one JSON object per line from a host process. End each line with a newline. The first valid item starts the desktop. Read the JSON line with `event=result` before deciding what to send next. Closing stdin, 60 seconds of idle input, a near-expired budget or reaching 20 tasks ends intake. Wait for `event=session-closed` and `regularRestored=true` before handing over. An item result alone does not imply restoration.

Each item has exactly `requestId` (a unique lowercase UUIDv4), `title` and `task`. Keep the IDs for recovery. Both modes support up to 20 tasks. Each task opens a fresh conversation. A changed selection, pending input, invalid request or failed verification stops the sequence. Never replay the batch after an uncertain result. For continuation of existing history, use the single-turn resume path instead.

```powershell
$items = @(
  @{ requestId = [guid]::NewGuid().ToString(); title = 'Sum'; task = 'Calculate 36 + 8.' }
  @{ requestId = [guid]::NewGuid().ToString(); title = 'Product'; task = 'Calculate 36 * 8.' }
)
$items | ConvertTo-Json -Compress | cross-agent run raccoon --live --project Example --approved-auto-restart --batch
```

The native desktop selects its own context window. If the stored preference differs, no prompt is sent and an empty conversation may remain. Supply an approved per-run override using `--context-window TOKENS` only when it matches the native model. Saved preferences are unchanged.

## Automatic PC dispatch with live progress

After sign-in and initial model configuration, the host can run a task from UTF-8 stdin with `cross-agent run raccoon --live --project NAME --request-id UUID`. An absolute `--cwd DIR` can replace the project. Use a fresh UUID per task and persist it before dispatch. When omitted, the runner generates and reports one. To continue, include `--resume SESSION_ID --after RUN_ID` and the original directory. A continuation retains the original binding.

The host starts the ordinary client if needed, reuses an open client, and sends once through the installed Box Agent. No phone, manually started chat, debug listener or client restart is required. Standard error carries line-delimited JSON progress events with request and turn identifiers, elapsed time, tool status and character counts. Only enable `--stream-text` when the caller may receive and log answer text. Neither mode forwards raw tool arguments, outputs or private reasoning as progress fields. Treat answer text as sensitive.

Standard output contains the verified JSON receipt. A `stopped` event precedes verification. If the receipt is missing, inspect the original request with `cross-agent progress raccoon` before any further action. A false `handoffReady` means release of the session is unconfirmed. This route reports `executionSource=external-acp` and `nativeDesktopOwned=false`. The host receives live events even when Raccoon's own desktop view is stale.

Cross-Agent is a Windows bridge for a host agent. The audited CLI tarball includes the WorkBuddy and SenseTime Raccoon adapters. Installation runs no hooks and starts no services. Node.js 24.13+ is required. WorkBuddy also requires Python 3.11+ and PowerShell 7.

Start with `cross-agent guide`, then `cross-agent discover`. Use `doctor`, `wake`, `models`, `configure`, `resolve`, `send` and `last` for a selected desktop product. Run `cross-agent mcp` for the default read-only stdio tools. Use `cross-agent mcp --live --allow-dir ABSOLUTE_PATH` only after granting access to that project.

With explicit approval, `send doubao --cli-only --live --desktop-view` can open the reply in the desktop app and check local render events. Execution stays with the CLI. To send from a trusted CodeArts folder through its logged-in terminal, see [local CLI options](https://github.com/HuaHua-Technophile/Cross-Agent/blob/main/docs/integration.md#local-cli-options). See [Orca setup](https://github.com/HuaHua-Technophile/Cross-Agent/blob/main/docs/orca.md) for the separate integration. Read the [project guide](https://github.com/HuaHua-Technophile/Cross-Agent) for details.
