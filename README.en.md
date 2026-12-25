![Cross-Agent desktop AI orchestration](assets/banner.svg)

# Cross-Agent · Cross-brand Native Desktop Agent Interoperability Framework

[🌐 Website](https://crossagent.hua31.com/) · [GitHub Pages](https://huahua-technophile.github.io/Cross-Agent/) · [简体中文](README.md) · [⬇️ Latest release](https://github.com/HuaHua-Technophile/Cross-Agent/releases/latest) · [Setup](docs/installation.md) · [MCP](docs/integration.md) · [Security](SECURITY.md)

Use one CLI or stdio MCP server to send tasks to **Tencent WorkBuddy** and **SenseTime Raccoon**. Continue in the same native desktop conversation using its session and turn IDs. A host can coordinate independent sessions and pass selected results between them.

The banner shows 11 desktop AI apps, including ChatGPT, Antigravity, Claude Desktop and Grok Build. This unofficial v0.2.0 preview ships **two adapters only**. No vendor endorsement is implied.

| Adapter | Client compatibility | Delivery |
|---|---|---|
| [WorkBuddy](packages/workbuddy/README.md) | Windows 5.13.2 | Local development extension, normal desktop startup, existing workspace or absolute directory |
| [Raccoon](packages/raccoon/README.md) | Windows 1.3.7, Box Agent 1.0.10 | Native ACP process and desktop history. Refresh the view manually if needed |

## OpenAgents workspace

The [optional integration](integrations/openagents/README.md) on main connects an approved thread message to the local MCP server. Post a task or a reviewed summary to a shared thread and export a local read-only view. Group discussions support directed turns, abstention, peer review, debate, host-selected turns and parallel review. A machine identity posts labeled replies only with explicit sharing approval. An optional [single-operator listener](integrations/openagents/listen.cjs) registers three independent workspace identities with presence and bounded handoffs. On Windows x64, extract a main-branch build with [Chat.cmd](Chat.cmd). Sign in to the selected products and exit WorkBuddy before installing its extension. Double-click Chat.cmd to install, configure and open a local workspace. [Lifecycle and data retention](docs/installation.md#local-openagents-chat). Codex joins through an ephemeral signed Windows CLI session. Standalone use needs no OpenAgents service. The v0.2.0 archive predates this integration.

## 📦 Quick start

Use Node.js 24.13+ on Windows. WorkBuddy also needs Python 3.11+ and PowerShell 7. Install the vendor apps separately, sign in, and back up local data. Exit WorkBuddy fully before changing its extension.

```powershell
node setup.cjs install all
$ca = (node setup.cjs status | ConvertFrom-Json).cli
# Open the desktop products and sign in.
node $ca doctor workbuddy
node $ca doctor raccoon
node $ca models workbuddy
node $ca models raccoon
```

Replace `all` with `workbuddy` or `raccoon` to install one adapter. No dependency download, account import, PATH change or admin access is required. A conflicting installation is preserved. With the original source release available, use `node setup.cjs uninstall all` to remove managed files. Native history and project files remain.

## 🎛️ Model settings

Before the first task, run `node $ca configure workbuddy` or `node $ca configure raccoon` for each product you use. Choose the model, thinking level and context window and confirm with `y`. Unavailable options stay under client control. This sends no prompt. Check `configured` and `saved` with `models`. Missing or stale preferences block new tasks. Existing sessions retain their bindings. See [model selection](docs/integration.md#model-selection).

## 🚀 Send and resume

Choose a disposable directory before testing. The first command below checks the directory. The two live requests may consume credits or use native tools. Save the request ID before sending and inspect the original history on failure.

```powershell
$dir = (Get-Location).Path
@{cwd=$dir} | ConvertTo-Json -Compress | node $ca resolve workbuddy
$job = @{cwd=$dir;title='Continuity check';task='Add 12 and 7. Reply with the number only. No tools.';requestId=[guid]::NewGuid().ToString()}
$first = $job | ConvertTo-Json -Compress | node $ca send workbuddy --live | ConvertFrom-Json
if ($LASTEXITCODE -or !$first.runId) { throw 'Inspect the desktop session before retrying.' }
$job.Remove('title')
$job.requestId = [guid]::NewGuid().ToString()
$job.sessionId = $first.sessionId
$job.after = $first.runId
$job.task = 'Add 3 to the last result. No tools.'
$job | ConvertTo-Json -Compress | node $ca send workbuddy --live
```

For Raccoon, change the adapter name and use an available local model ID. Use `project` or `cwd`, never both. A new turn must reference the last completed run. Run `node $ca last workbuddy` with a JSON object containing `cwd` and `sessionId` on stdin to read the latest reply.

## 🔌 Model Context Protocol

Run `node $ca mcp` for read-only diagnostics. A live server requires `node $ca mcp --live --allow-dir $dir`. See [integration notes](docs/integration.md) for host configuration and scope. The directory is a routing boundary, not a sandbox.

## 🛠️ Development

Run `pnpm test` for offline checks, `pnpm run test:desktop` for isolated client-backed fixtures, and `pnpm run audit:public` before packaging. See [release checks](docs/release.md) and [contributing](CONTRIBUTING.md).

[Apache-2.0](LICENSE). Product names and trademarks belong to their owners. The [SVG banner](assets/banner.svg) embeds the original Doubao, SenseTime Raccoon, Qwen Work, Trae CN, AStudio, CodeArts Agent and WorkBuddy icons from their Windows apps. Other brand marks use [Lobe Icons](https://github.com/lobehub/lobe-icons) under the [MIT license](assets/icons-LICENSE.txt) and outlined [Inter](assets/inter-LICENSE.txt) lettering.
