# Changelog

## 0.4.0

- Publish `@cross-agent/orca` separately. It can send to an existing local Orca chat and read back a completed turn. The desktop CLI and native adapters remain usable without Orca.
- Replace the previous workspace bridge and its CLI routes with an optional Orca MCP plugin. Bind live dispatch to an approved workspace.
- Report WorkBuddy and Raccoon task progress through MCP. Keep Windows environment variables available to the Raccoon worker without forwarding host credentials.

## 0.3.2

- Share request validation, directory checks and receipt handling across CLI drivers.
- Keep model preferences and child process environment rules in one place while preserving standalone adapter packages.
- Consolidate workspace handling and desktop adapter checks.

## 0.3.1

- Add opt-in CodeArts terminal dispatch and Doubao desktop viewing for CLI replies.
- Improve Raccoon monitoring, Windows sandbox checks and office CLI login detection.
- Validate workspace events, MCP requests and task receipts more strictly.
- Include seven standalone product packages and the optional workspace connector alongside the CLI in GitHub Releases. npm distribution covers the CLI, Raccoon and WorkBuddy.

## 0.3.0

- Add local discovery for eight harnesses, CLI and MCP wake-up, and a packaged host guide.
- Ship one self-contained CLI tarball plus two independent desktop adapters.
- Add an explicitly opted-in Doubao CLI route. Desktop session visibility is unverified.
- Connect existing workspaces. Remove the bundled deployment workflow, custom UI patches, graphical snapshots and chat launchers.
- Recheck the live MCP directory and limit inherited credentials.

## 0.2.0

- Query per-product models, supported thinking levels and context windows from CLI or MCP.
- Confirm defaults before the first task. Keep existing session settings for follow-up turns.
- Update the WorkBuddy extension to 1.1.0. Exit WorkBuddy and remove an older managed installation with its original installer before upgrading.
- Build and publish verified Windows bundles on stable version tags.

## 0.1.6

First public Windows preview. Resolve the physical test directory before checking workspace identity on Windows runners. Desktop path validation remains unchanged.

## 0.1.5

Use the Antigravity and Claude Desktop icons and names in the desktop product grid. CLI usage remains unchanged.

## 0.1.4

Grouped four international tools in the first banner row and seven Chinese products in the next two rows. No runtime changes.

## 0.1.3

Switched to a 11-product grid of agent harnesses and desktop assistants. Seven tiles embed original Windows app icons, including Doubao and SenseTime Raccoon. No runtime changes.

## 0.1.2

The project wordmark now leads the banner. All 16 ecosystem icons share one grid, with visible names and a dedicated Doubao portrait and label. Adapter support is unchanged.

## 0.1.1

Redrew the README banner as a standalone SVG with vector lettering, a raccoon illustration and 13 brand glyphs. Both READMEs link to the icon license. No adapter or protocol behavior changed.

## 0.1.0

Local Windows preview. Adds two independent adapters, a CLI and a stdio MCP server. Includes a per-user installer, selective removal, synthetic tests and a public-file scanner. WorkBuddy uses its local development extension. Raccoon uses the installed Box Agent and native history. The release does not bundle desktop clients, workspace services, account data or debug automation.
