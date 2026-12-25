# @cross-agent/raccoon

Before first dispatch, run `cross-agent configure PRODUCT` in a terminal. A standalone adapter accepts `configure` with JSON on stdin. Include the exact model, supported thinking level and context window, plus `confirmed: true`. Missing or invalid preferences stop new tasks. Continue existing sessions with their original bindings.


Unofficial Windows adapter for SenseTime Raccoon 1.3.7 and Box Agent 1.0.10. Requires Node.js 24.13+ and the matching, signed-in desktop application. No client executable or vendor module is redistributed.

Run `cross-agent-raccoon doctor` before use. `cross-agent-raccoon models` lists local model profiles. `resolve` accepts a JSON object with an absolute cwd or registered project on stdin. Add a local model ID if overriding the saved or desktop default, task, title and UUID requestId for `send --live`. For a continuation replace title with sessionId and after. Query the latest answer with `last` using the directory and sessionId.

The adapter uses ACP, loads local modules only after hash checks and writes native desktop history. A stale writer can block continuation. Never delete locks or force a resend. Back up your profile before use. The list may need a manual refresh. Removing the adapter does not remove desktop history. No balance or billing API is included.
