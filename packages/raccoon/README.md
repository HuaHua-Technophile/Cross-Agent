# @cross-agent/raccoon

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

Before first dispatch, run `cross-agent configure PRODUCT` in a terminal. A standalone adapter accepts `configure` with JSON on stdin. Include the exact model, supported thinking level and context window, plus `confirmed: true`. Missing or invalid preferences stop new tasks. Continue existing sessions with their original bindings.


Unofficial Windows adapter for SenseTime Raccoon 1.3.7 and Box Agent 1.0.10. Requires Node.js 24.13+ and the matching, signed-in desktop application. No client executable or vendor module is redistributed.

Run `cross-agent-raccoon doctor` before use. `cross-agent-raccoon models` lists local model profiles. `resolve` accepts a JSON object with an absolute cwd or registered project on stdin. Add a local model ID if overriding the saved or desktop default, task, title and UUID requestId for `send --live`. For a continuation replace title with sessionId and after. Query the latest answer with `last` using the directory and sessionId.

The adapter uses ACP, loads local modules only after hash checks and writes native desktop history. A stale writer can block continuation. Never delete locks or force a resend. Back up your profile before use. The list may need a manual refresh. Removing the adapter does not remove desktop history. No balance or billing API is included.

## Runtime evidence

New sessions and continuations pass the thinking switch and level during ACP initialization. The adapter pairs main model requests and responses for the same native turn in local Box Agent logs. The receipt reports counts and flags, without returning the reasoning text, raw log or provider identifiers.

- `runtimeSettingsCheck: matched-local` means the requested thinking switch and window agree with local runtime records, and the local input budget agrees across records. A mismatch blocks successful delivery. Check the existing conversation before taking further action. Missing or incomplete records yield `unverified`.
- `runtimeEvidence.reasoningObserved` indicates whether a response included a nonempty thinking field. A short answer may have none. `reasoningTokens: null` means no separate count was available. Completion tokens include more than just reasoning.
- `contextWindow` is the session window, `inputBudget` the runtime input allowance and `maxPromptTokens` the largest metered prompt for this turn. A service request ID alone cannot verify a maximum. `serverThinkingLevel` and `serverContextWindow` remain unverified without independent provider evidence.

## Long-running sessions

`cross-agent progress raccoon` reads a snapshot without dispatching. Supply JSON with the authorized cwd or project and either a sessionId or a new Cross-Agent requestId. Optional after pins the run ID. Use a second process while send blocks. A missing link is not permission to resend. The compact receipt omits message text, paths and raw arguments. In live MCP mode use `cross_agent_progress` with the permitted directory already bound.

Compare tool counts and update times across samples. The owner check only tests whether the stored PID exists. A stale PID, a busy writer or a single status alone cannot prove progress. Failed tool attempts do not imply a failed turn. The desktop can classify a running external ACP turn as interrupted when its own host is idle. desktopReplayPaused reflects a persisted client flag. Do not resume, delete locks or reissue work on this evidence alone.

New turns save text and tools in arrival order, including calls beyond the previous 80-item limit. Consecutive tools are grouped and collapsed by the client. Expand the group to see per-call metadata. Existing processes do not hot-reload the writer. Desktop refresh and recovery still depend on the client. desktopWorkspaceEvidence reports a selected workspace only when the corresponding local checks pass. An absolute path alone grants no desktop permissions.

## Ordered desktop history

Every first-seen ACP tool call records its position in the public reply. Updates reuse the original position. At completion, a matching native log can supply tool names and timings. Reconstruction requires exact text, session and turn IDs, matching visible tool IDs in order, and complete results. A missing, oversized (over 64 MiB) or inconsistent log leaves the live ACP order intact. Reasoning, shell arguments, raw output and file contents are excluded from the new cards. The adapter reassembles the original text before continuation.

### Repair of older completed conversations

The separate maintenance entry `node raccoon-history.cjs --check` reads a JSON object from stdin. Its `targets` array contains one object per selected session with `sid` (ACP session ID), `cwd` (absolute directory) and `runs` (all original run IDs in order). Only complete Cross-Agent user/assistant pairs are supported. It refuses ambiguous history, an active writer, pending edits, unmatched tools and uncertain text. Never use it to force a suspended task to resume.

Check counts against an isolated copy before changing a live database. Only after explicit authorization for those exact records, provide an absolute, unused `backupFile` ending in .json and choose `--apply`. This backs up the original display stages, verifies the backup, and replaces only the selected assistant stages using a single guarded transaction. **The backup contains private conversation text.** Store it outside the repository and never attach it to issues. Keep a separate normal backup of your desktop profile.

For reversal, pass the same targets and trusted original backup using `--rollback`. This checks the current rows against the saved digests and does not require the execution logs. Subsequent messages or edits can prevent rollback. Neither mode sends a prompt or changes permissions. An open client may keep its own cached view until the conversation is reopened.

## Desktop-owned turns (experimental)

Use `cross-agent-raccoon-native` for a visible turn in an explicitly selected code project. With a source checkout, substitute `node raccoon-native.cjs` from the adapter directory. The existing ACP and OpenAgents paths still use external execution. A desktop may label external work interrupted or display stale text while the external writer is running. Check the original run before attempting any continuation.

This opt-in path uses the installed 1.3.7 renderer's private controller to create, select and send a conversation. Raccoon owns the runtime, history and stream. It requires Windows, Python 3.10+, a matching client and configured hosted model with a numbered thinking level. Check compatibility again after updates. No permanent changes to the client are required.

1. Get approval for live usage and the temporary debugging window. Other local processes can control this signed-in desktop during that window. Use a trusted machine. Finish pending work, save drafts and exit Raccoon fully.
2. Start `cross-agent-raccoon-native --approved-temporary-debug --seconds 300` and keep the watchdog running. Wait for readiness. Leave the client idle on Home. Use a separate process for the next steps.
3. Generate a fresh UUID v4 for the conversation. Pipe the prompt as UTF-8 stdin to `cross-agent-raccoon-native --live --project NAME --request-id UUID --title TITLE`. Keep that conversation open. For a follow-up use the same UUID and replace the title option with `--resume DESKTOP_ID --after RUN_ID`. The adapter verifies the selected conversation and previous completion. It reserves each predecessor once under local Cross-Agent application data.
4. The client selects the initial context window. A mismatch stops before sending and can leave an empty conversation. Specify `--context-window TOKENS` only for an approved, supported per-call change matching the desktop. This leaves global preferences intact.
5. After completion use `cross-agent-raccoon-native --finish`. Check the watchdog's restoration result. The ticket expires after 60–900 seconds. If the client is busy or cannot be verified idle, the listener can remain open until safe shutdown. Keep monitoring it. Use this route for short interactive work.

A receipt includes the desktop and run IDs, answer, local settings, running sample count and whether two positive text lengths increased during execution. These samples describe controller state. They do not verify pixels, server-side inference settings or output quality. Fast turns can finish between samples. Losing selection, a timeout or a missing acknowledgement leaves the outcome uncertain. Inspect the original conversation and never automatically resend or fall back to ACP.

## Ordinary startup and ACP cancellation

With Raccoon 1.3.7 already running, ACP and OpenAgents can use the bundled Box Agent without restarting the desktop or opening a debug port. Receipts identify this path with `executionSource=external-acp` and `nativeDesktopOwned=false`. It shares saved history. The desktop may show a stale conversation or offer to resume a task that is still running. Consult the original run before taking any action.

The packaged send adapter allows 7,200 seconds for a turn. The direct CLI retains its own timeout. The host or group scheduler can impose a shorter deadline. Use `cross_agent_progress` on the same live MCP connection with the original request ID. ACP updates include a turn ID. Activity, output and usage markers are excluded from tool totals. Tools without a status stay unknown until the agent reports one.

Send ACP `session/cancel` as a notification with the active session ID. Include `_meta.turnId` from the current update to reject stale cancellations. Wait for the original prompt's stop reason. A cancelled turn can contain failed tools. A disconnected transport may still leave partial files. The adapter requests cancellation on disconnect and waits up to ten seconds for confirmation before marking an unresolved turn interrupted. Check the saved status and output files before deciding whether to continue.

## Optional legacy MCP inbox

This optional inbox lets a running Raccoon desktop receive one task from Cross-Agent during a conversation. It requires a user-initiated turn, for example through the vendor's paired mobile app. There is no unattended mobile login, phone automation or third-party relay SDK in this package.

1. On the desktop, run `cross-agent-raccoon-inbox config`. Add only the resulting `cross_agent_inbox` entry in Raccoon's user MCP settings. Keep other servers intact. Verify that the desktop lists `cross_agent_claim`. The 1.3.7 client can reload this entry while running.
2. On the same Windows account and in the same temporary directory environment, pipe the authorized task as UTF-8 stdin to `cross-agent-raccoon-inbox offer --live`. Add `--progress` to request Chinese step reports before and after tools. The command only prepares an encrypted ten-minute offer. It does not start inference or submit anything to a phone.
3. Confirm the intended paired computer, model, workspace and access limits. Send the returned trigger in the official remote conversation with the approved scope. A new mobile conversation may use the default mobile workspace instead of a selected code project. Avoid project-sensitive work where the target cannot be verified. The code is a single-use bearer capability. Anyone able to invoke that local server with the code can claim the task. Keep it out of shared channels, secrets and unrelated conversations.
4. To withdraw an unclaimed task, pipe only the code into `cross-agent-raccoon-inbox revoke`. Expiration prevents delivery but an unused encrypted file can remain until revoked or removed by temporary file cleanup. Revocation cannot cancel a claimed task. A lost response consumes the code. Check the original conversation before considering another offer.
5. For local history metadata, pipe only the code to `cross-agent-raccoon-inbox inspect`. The command looks for a unique mobile request in desktop history, then matches the generated reply by session and run. It does not print the task or answer. History status alone cannot prove tool success, receipt by a specific device or rendering. Verify the actual work independently.
6. Remove just this MCP entry when finished. A new terminal or client restart is unnecessary if the desktop confirms the hot reload.

In a paired mobile 1.1.4 and desktop 1.3.7 test, the phone displayed live tool rows. The desktop stored a generated text response and a change summary. The desktop did not retain individual expandable command cards in that conversation. Step reports are model-generated text and can be joined together by the client. External ACP and OpenAgents sends remain separate. This inbox never falls back to those transports.
