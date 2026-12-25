# @cross-agent/workbuddy

Before first dispatch, run `cross-agent configure PRODUCT` in a terminal. A standalone adapter accepts `configure` with JSON on stdin. Include the exact model, supported thinking level and context window, plus `confirmed: true`. Missing or invalid preferences stop new tasks. Continue existing sessions with their original bindings.


Unofficial Windows adapter for Tencent WorkBuddy 5.13.2. Requires Node.js 24.13+, Python 3.11+ and PowerShell 7. Uses the installed desktop client, no independent CodeBuddy CLI or scheduling bridge.

Close the desktop app. Run `cross-agent-workbuddy install` once for a package-only installation. Restart WorkBuddy and sign in. Verify with `cross-agent-workbuddy doctor`. The first request may show the local extension page. It uses a per-user signed inbox and the vendor guest SDK. No debug endpoint is needed. Do not share the key or local inbox. Older installations with the same extension ID are preserved.

For `resolve`, send a JSON object with a project name or absolute cwd on stdin. For `send --live`, provide a UUID requestId, title, task, a model ID returned by `cross-agent-workbuddy models` and the target. For a continuation replace title with sessionId and after. For `last`, provide the target and sessionId. Native model usage may incur charges. Confirm compatible builds and authorized projects first.

Close WorkBuddy and run `cross-agent-workbuddy uninstall` before removing a package-only installation. If you used the repository installer, manage the extension exclusively through that installer.
