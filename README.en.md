![Cross-Agent desktop interoperability](assets/banner.svg)

# Cross-Agent · Cross-brand Native Desktop Agent Interoperability Framework

[中文](README.md) · [Release](https://github.com/HuaHua-Technophile/Cross-Agent/releases/latest) · [Host guide](packages/cli/AGENTS.md) · [Security](SECURITY.md)

A host agent discovers installed Windows harnesses, checks the selected adapter and wakes the requested product. WorkBuddy and SenseTime Raccoon support native desktop sessions and continuation. Doubao is an opt-in CLI-only route. Discovery of other programs does not imply dispatch support.

Install the verified CLI tarball from GitHub Releases in a dedicated tool directory. It includes both native adapters and uses no install hooks. Node.js 24.13+ is required. WorkBuddy also needs Python 3.11+ and PowerShell 7.

```powershell
pnpm add --ignore-scripts ./cross-agent-cli-0.3.0.tgz
pnpm exec cross-agent guide
pnpm exec cross-agent discover
```

Use [CLI or MCP](docs/integration.md) without an orchestrator, or connect an [existing OpenAgents workspace](integrations/openagents/README.md). No workspace server or GUI is distributed. Real work consumes the target provider's allowance. Verify the output and return only the necessary context to the caller.

[Installation and removal](docs/installation.md) · [Compatibility](README.md) · [Contributing](CONTRIBUTING.md)
