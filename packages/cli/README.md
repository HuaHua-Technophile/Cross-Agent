# @cross-agent/cli

Before first dispatch, run `cross-agent configure PRODUCT` in a terminal. A standalone adapter accepts `configure` with JSON on stdin. Include the exact model, supported thinking level and context window, plus `confirmed: true`. Missing or invalid preferences stop new tasks. Continue existing sessions with their original bindings.


Windows command-line and stdio MCP host for the WorkBuddy and Raccoon adapters. Install at least one sibling adapter in the same project. Node.js 24.13+.

Run `cross-agent doctor workbuddy` or `cross-agent doctor raccoon`. Commands `resolve`, `send --live` and `last` read one JSON object from stdin. The order is `cross-agent send workbuddy --live`. New requests need a UUID requestId, optional model, task, title and either cwd or project. For continuations, replace title with sessionId and after. Inspect real desktop history before retrying.

`cross-agent mcp` runs an offline-capable stdio endpoint with diagnostics and model discovery. Enable real sends with `cross-agent mcp --live --allow-dir ABSOLUTE_PATH`. Live tasks may reach model providers and consume credits.
