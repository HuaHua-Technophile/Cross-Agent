![Cross-Agent desktop interoperability](https://cdn.jsdelivr.net/gh/HuaHua-Technophile/Cross-Agent@main/assets/banner.svg)

<h1 align="center"><a name="cross-agent--cross-brand-native-desktop-agent-interoperability-framework"></a>🔗 Cross-Agent · Cross-brand Native Desktop Agent Interoperability Framework</h1>

<div align="center">
  <a href="#guide-1"><img alt="Windows" src="https://img.shields.io/badge/Windows-6252ac?style=flat-square"></a>
  <a href="#guide-1"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-087c90?style=flat-square"></a>
  <a href="#guide-1"><img alt="CLI" src="https://img.shields.io/badge/CLI-7250bd?style=flat-square"></a>
  <a href="#guide-2"><img alt="MCP" src="https://img.shields.io/badge/MCP-4263a9?style=flat-square"></a>
</div>

<div align="center">

[中文](README.md) · [Release](https://github.com/HuaHua-Technophile/Cross-Agent/releases/latest) · [Host guide](packages/cli/AGENTS.md) · [Orca setup](docs/orca.md) · [Security](SECURITY.md)

</div>

<div align="center">

A host agent discovers installed Windows harnesses, checks the selected adapter and wakes the requested product. WorkBuddy and SenseTime Raccoon support native desktop sessions and continuation. Doubao and TRAE CN support explicitly approved CLI-only requests. TRAE requires a working read-only sandbox. CodeArts supports [opt-in terminal dispatch](docs/integration.md#local-cli-options) in an already trusted folder. Doubao can also open the CLI reply in its desktop client. Qwen Work and AStudio provide diagnostics.

</div>

<a name="guide-1"></a>

## 📦 Installation

> For [Orca setup](docs/orca.md), install `@cross-agent/cli@0.4.0` and `@cross-agent/orca@0.4.0`. Register one physical workspace for live dispatch. Query `cross_agent_progress` with the agent and request ID during a long turn.

GitHub builds include standalone packages for seven products. Check the release manifest before installing. Install the verified CLI tarball from GitHub Releases in a dedicated tool directory. It includes both native adapters and uses no install hooks. Node.js 24.13+ is required. WorkBuddy also needs Python 3.11+ and PowerShell 7.

```powershell
pnpm add --ignore-scripts ./cross-agent-cli-0.4.0.tgz
pnpm exec cross-agent guide
pnpm exec cross-agent discover
```

<a name="guide-2"></a>

## 🔌 Integration

Use [CLI or MCP](docs/integration.md) directly or add the separate [Orca connector](integrations/orca/README.md) from a GitHub build that includes it. Real work consumes the target provider's allowance. Verify the output and return only the necessary context to the caller.

[Installation and removal](docs/installation.md) · [Compatibility](README.md) · [Contributing](CONTRIBUTING.md)
