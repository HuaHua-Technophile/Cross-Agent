# Installation and removal

Use a Windows user profile with a standard local AppData layout. Open PowerShell 7 in the extracted release directory. Node.js 24.13+ is required. The WorkBuddy adapter calls the local `python` and `pwsh.exe` executables. Use Python 3.11 or newer. The Raccoon adapter uses Node's built-in SQLite support.

| Command | Effect |
|---|---|
| `node setup.cjs status` | Print install locations and presence without changing files |
| `node setup.cjs install workbuddy` | Install CLI, WorkBuddy adapter, extension and a new per-install signing key |
| `node setup.cjs install raccoon` | Install CLI and Raccoon adapter without changing the desktop program |
| `node setup.cjs install all` | Install both adapters |
| `node setup.cjs uninstall workbuddy` | Remove managed WorkBuddy code, registration, key and delivery receipts |
| `node setup.cjs uninstall raccoon` | Remove managed Raccoon adapter code |
| `node setup.cjs uninstall all` | Remove managed adapters and the CLI |

Close WorkBuddy from the tray before changing its extension. Stop your MCP host and wait for all active requests before removal. Restart WorkBuddy normally after installing the extension. The first dispatch can show an extension page. There is no permanent debugging port, scheduler or auto-approval of tool requests.

The CLI and selected adapters live under `%USERPROFILE%\AppData\Local\Cross-Agent\oss\packages`. The extension lives in `%USERPROFILE%\.workbuddy\extensions-dev\cross-agent-local`. Its state lives in `%USERPROFILE%\AppData\Local\Cross-Agent\oss-workbuddy`. The Raccoon request ledger in `%USERPROFILE%\AppData\Local\Cross-Agent\oss-raccoon\receipts` survives uninstall to guard against replay. If you no longer need this protection, check that all tasks have completed and remove only the saved receipt files for those requests. Keep vendor profiles intact.

The installer refuses unmanaged extensions, links, unexpected files and changed contents. It does not migrate a development installation. Use a clean Windows profile to evaluate a release beside a private deployment. Uninstall with the same version that installed the files before upgrading. Do not edit the ownership manifests or replace desktop hashes.

## Separate packages

The source tree is self-contained. The three local tarballs are optional. From the folder containing the tarballs, in a fresh project, install the CLI and any desired adapter side by side.

```powershell
pnpm add ./cross-agent-cli-0.2.0.tgz ./cross-agent-workbuddy-0.2.0.tgz
pnpm exec cross-agent-workbuddy install
pnpm exec cross-agent doctor workbuddy
```

For this package-only path, close WorkBuddy, run `pnpm exec cross-agent-workbuddy uninstall`, then `pnpm remove @cross-agent/workbuddy @cross-agent/cli`. The Raccoon package has no installation hook. Install or remove `@cross-agent/raccoon` with the package manager. Do not mix package-only and managed installs in one profile.

## Local OpenAgents chat

On Windows x64, use the complete extracted Windows ZIP containing Chat.cmd.
Install and sign in to the desktop products you want to use. Exit WorkBuddy
from its tray before changing the extension. Keep the extracted directory
for management and removal.

1. Run Chat.cmd. If a prerequisite is missing, review its WinGet details and
   confirm installation. Select a comma-separated subset of workbuddy,
   raccoon and codex, or accept all three. The source build needs internet
   access to GitHub, npm and PyPI. Use Node 24.13+, PowerShell 7.2+, pnpm and uv.
2. Choose a loopback port (default 17842), a turn limit and product defaults.
   Confirm live use and sharing before the listener starts. Your client logins
   remain local. Desktop inference can use vendor services and incur charges.
3. Select New Thread and add members. Start with @workbuddy, @raccoon or @codex.
   For voluntary handoffs, use a leading mention followed by “discuss together”
   and a topic. Send “stop” to end the discussion. In-flight calls may finish.

Chat-Install, Chat-Configure, Chat-Start, Chat-Status, Chat-Stop and Chat-Uninstall
are separate .cmd entry points. They map to the respective actions under
`node setup.cjs chat`. Use `node setup.cjs chat install --agents codex` for
a Codex-only installation. Model and reasoning choices come from the bundled
Codex catalog. The client manages context size for Codex.

Stop before reconfiguration. Use Chat-Uninstall.cmd from the original archive
before changing the product set or installing a new release. Uninstall preserves
chat-data, existing independent adapters, desktop software, preferences,
native conversations and shared build tools. On file conflicts, check the
reported directory and ownership before continuing. If Windows marks scripts
as downloaded, verify the ZIP against SHA256SUMS.txt and unblock the trusted
archive before extracting it again. Do not lower the system execution policy.
