# @cross-agent/cli

Cross-Agent is a Windows bridge for a host agent. The audited CLI tarball includes the WorkBuddy and SenseTime Raccoon adapters. Installation runs no hooks and starts no services. Node.js 24.13+ is required. WorkBuddy also requires Python 3.11+ and PowerShell 7.

Start with `cross-agent guide`, then `cross-agent discover`. Use `doctor`, `wake`, `models`, `configure`, `resolve`, `send` and `last` for a selected desktop product. Run `cross-agent mcp` for the default read-only stdio tools. Use `cross-agent mcp --live --allow-dir ABSOLUTE_PATH` only after granting access to that project.

The Doubao CLI route is opt-in and cannot verify desktop history. The optional OpenAgents connector uses an existing workspace and does not include the workspace application or SDK. Read the [project guide](https://github.com/HuaHua-Technophile/Cross-Agent) for details.
