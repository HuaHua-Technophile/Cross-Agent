# @cross-agent/raccoon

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
