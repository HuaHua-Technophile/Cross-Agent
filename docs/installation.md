# Agent-managed installation

Use Node.js 24.13+ on Windows and the signed-in vendor clients. WorkBuddy requires Python 3.11+ and PowerShell 7. The release CLI includes both native adapters and an optional workspace client. No service starts during installation.

1. Obtain the CLI tarball and checksum file from the same stable [GitHub release](https://github.com/HuaHua-Technophile/Cross-Agent/releases/latest). Verify SHA-256 before installation. Avoid untrusted PR builds.
2. In a dedicated tool directory run `pnpm add --ignore-scripts ./cross-agent-cli-0.3.0.tgz` or `npm install --ignore-scripts ./cross-agent-cli-0.3.0.tgz`. The registry name is `@cross-agent/cli`. Check availability before using the registry. Never substitute a similarly named package.
3. Run `pnpm exec cross-agent guide` and `pnpm exec cross-agent discover`. Read the [agent contract](../packages/cli/AGENTS.md). Approve the selected models and scope before live dispatch.
4. With WorkBuddy closed, a host may explicitly run `cross-agent extension workbuddy install --live`. Preserve incompatible extensions. The adapter uses a supported local extension path and never patches the client binary.
5. Before removing the CLI, close WorkBuddy and run `cross-agent extension workbuddy uninstall --live` only if this installation manages that extension. Then use `pnpm remove @cross-agent/cli` or `npm uninstall @cross-agent/cli`. Native history, project files, preferences and independent workspaces remain.

## Migration from 0.2 previews

Do not overwrite a private development deployment. The old Chat launchers were removed in 0.3. Use the original preview archive for its own stop or removal actions after backing up data. Keep it if you want to retain that local deployment. The new connector never adopts an old installation. Legacy `node setup.cjs` remains for source-only adapter management. Its copied CLI omits the optional workspace integration. Use the release tarball for the complete CLI.
