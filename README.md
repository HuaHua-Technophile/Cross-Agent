![Cross-Agent 桌面智能体互操作](https://cdn.jsdelivr.net/gh/HuaHua-Technophile/Cross-Agent@main/assets/banner.svg)

<h1 align="center"><a name="cross-agent--跨品牌原生桌面智能体互操作框架"></a>🔗 Cross-Agent · 跨品牌原生桌面智能体互操作框架</h1>

<div align="center">
  <a href="#guide-2"><img alt="Windows" src="https://img.shields.io/badge/Windows-6252ac?style=flat-square"></a>
  <a href="#guide-3"><img alt="Node.js" src="https://img.shields.io/badge/Node.js-087c90?style=flat-square"></a>
  <a href="#guide-5"><img alt="CLI" src="https://img.shields.io/badge/CLI-7250bd?style=flat-square"></a>
  <a href="#guide-6"><img alt="MCP" src="https://img.shields.io/badge/MCP-4263a9?style=flat-square"></a>
</div>

<div align="center">

Cross-brand Native Desktop Agent Interoperability Framework

</div>

<div align="center">

[官网](https://crossagent.hua31.com/) · [English](README.en.md) · [GitHub Release](https://github.com/HuaHua-Technophile/Cross-Agent/releases/latest) · [主智能体操作指南](packages/cli/AGENTS.md) · [Orca 接入](docs/orca.md) · [安全与隐私](SECURITY.md) · [更新记录](CHANGELOG.md)

</div>

<div align="center">

把任务交给主智能体，它可以通过 CLI 或 MCP 检测本机产品，唤醒指定客户端，核对模型和工作目录，再把结果带回来。WorkBuddy 和商汤小浣熊支持在原桌面会话里继续交流。

</div>

## 💬 给主智能体的一句话

> 帮我安装 HuaHua-Technophile/Cross-Agent，检查这台电脑上有哪些可用的助手。把当前项目的测试失败原因交给小浣熊分析，只允许读文件，最后给我结论和证据。

主智能体应先读取 [AGENTS.md](packages/cli/AGENTS.md)。首次使用产品时，请确认模型、思考强度和上下文窗口。以后沿用已保存的选择。将大任务拆给其他助手可能减少主模型处理的上下文，但每个产品有自己的用量和费用。只传必要材料，要求返回短结论或文件路径，再由主智能体复核。

<a name="guide-2"></a>

## 🔍 能力边界

| 产品 | 路径 | 当前范围 |
| --- | --- | --- |
| [腾讯 WorkBuddy](packages/workbuddy/README.md) 5.13.2 | 受管扩展 | 在普通工作区指定项目目录，沿用原会话续聊。首次安装扩展前需完全退出客户端 |
| [商汤小浣熊](packages/raccoon/README.md) 1.3.7 | Box Agent 1.0.10 与 ACP | 原生会话、续聊和本机运行证据。服务端精确思考档位和窗口上限仍未独立验证 |
| 豆包 CLI 2.41.1 | 实验性独立命令行 | 校验签名并列出模型，支持单轮派单与导出核对。可用 `--desktop-view` 打开对应桌面对话，任务仍由 CLI 发起。侧栏留存与实际模型未证实 |
| Codex | 主智能体 | 通过 CLI 或 MCP 检测本机产品，向已授权的适配器派单并核对结果 |
| TRAE CN | 独立 CLI | 查询模型，按只读沙箱预检 ACP 会话。预检通过后才允许单轮派单。Windows 沙箱不可用时停止 |
| 华为码道 | CodeArts CLI | 核对签名、版本和模型。在已信任的目录中，可用 `--tui` 通过已登录的交互终端派发单轮任务 |
| 千问办公 | 客户端内置 CLI | 查询版本、命令和 CLI 登录状态。未开放桌面派单 |
| 讯飞 AStudio | Astron Code | 核对内置程序，检查 MCP 工具、CLI 登录状态与隔离模型目录。未开放派单 |

横幅展示的图标不代表全部已接入。此项目为非官方 Windows 工具。主智能体须尊重授权目录和数据范围，目录参数本身无法隔离桌面工具权限。

<a name="guide-3"></a>

## 📦 安装与卸载

Windows 用户需要 Node.js 24.13+，WorkBuddy 另需 Python 3.11+ 和 PowerShell 7。目标客户端由用户自行安装和登录。CLI 包包含 WorkBuddy 和商汤小浣熊适配器，也提供豆包等产品的命令行入口。安装不修改客户端，不启动服务。

GitHub 构建另提供 7 个独立产品包。按需下载同一次构建中的 `cross-agent-产品名-版本.tgz` 和校验清单。产品名为 `workbuddy`、`raccoon`、`doubao`、`codearts`、`trae-cn`、`qwenwork` 或 `astudio`。安装单个产品包即可运行对应的 `cross-agent-产品名 doctor`。实际调用前必须检查回执中的版本、授权和可用能力。

> **Orca 接入**　使用 `pnpm add --ignore-scripts @cross-agent/cli@0.4.0 @cross-agent/orca@0.4.0` 安装两个包。按[工作区授权指南](docs/orca.md)绑定一个已登记目录，其他目录默认只提供诊断。

主智能体从 [v0.4.0 发布页](https://github.com/HuaHua-Technophile/Cross-Agent/releases/tag/v0.4.0) 下载 `cross-agent-cli-0.4.0.tgz` 和 `SHA256SUMS.txt`，核验后在独立工具目录安装，避免修改业务项目。以下命令在该目录执行。

```powershell
pnpm add --ignore-scripts ./cross-agent-cli-0.4.0.tgz
pnpm exec cross-agent guide
pnpm exec cross-agent discover
```

也可以使用 npm 安装同一份 tgz。从 npm 安装时，在独立目录执行 `pnpm add --ignore-scripts @cross-agent/cli`。单独适配器供开发者集成。卸载步骤见[安装说明](docs/installation.md)。

## 🎛️ 探测与准备

以下示例以已安装的 `cross-agent` 表示 CLI，可用 `pnpm exec cross-agent` 调用。探测不唤醒产品。发现程序不等于已经登录或有可用额度。

```powershell
cross-agent doctor workbuddy
# 仅在受管扩展缺失、已获得授权且客户端完全退出时执行
cross-agent extension workbuddy install --live
cross-agent wake workbuddy --live
cross-agent models workbuddy
```

先确认所选模型支持的参数。将 `model`、`thinking`、`contextWindow` 和 `confirmed=true` 作为 JSON 传给 `configure 产品名`。没有开放的维度省略。临时覆盖不改变默认值，除非用户明确选择记住。禁止替换冲突扩展或擅自换用其他产品。

<a name="guide-5"></a>

## 🚀 派单与续聊

以下示例适用于偏好已配置的测试项目。两个 send 都会触发真实任务。调用前记录请求编号，超时先查原会话。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$dir = (Get-Location).Path
@{cwd=$dir} | ConvertTo-Json -Compress | cross-agent resolve workbuddy
```

第二轮只发送增量，用来验证 WorkBuddy 是否记得第一轮的数字。

```powershell
$job = @{
  cwd=$dir
  title='续聊测试'
  task='只心算 12 加 7，回复数字，不调用工具。'
  requestId=[guid]::NewGuid().ToString()
}
$first = $job | ConvertTo-Json -Compress | cross-agent send workbuddy --live | ConvertFrom-Json
if ($LASTEXITCODE -or !$first.runId) { throw '先查桌面历史，禁止自动重发' }
$first.answer

$job.Remove('title')
$job.requestId = [guid]::NewGuid().ToString()
$job.sessionId = $first.sessionId
$job.after = $first.runId
$job.task = '把上轮结果加 3，只回复数字，不调用工具。'
$job | ConvertTo-Json -Compress | cross-agent send workbuddy --live
```

第一轮应得 19，第二轮应得 22。使用小浣熊时，把产品名换为 `raccoon`，先确认小浣熊的偏好已保存。也可用 `project` 指定已登记的项目名，不能与 `cwd` 同时传入。桌面手动续聊后，先用 `last` 查询新轮次，不能继续沿用旧的 `after`。

```powershell
@{cwd=$dir;sessionId=$first.sessionId} | ConvertTo-Json -Compress | cross-agent last workbuddy
```

用 `cross-agent progress workbuddy` 或 `cross-agent progress raccoon` 查询长任务。MCP 调用方可按产品和 requestId 调用 `cross_agent_progress`。工具返回次数和任务完成状态分别核对。在另一个进程中传入目录和 sessionId，新版派单也可用 requestId 查询。可用 after 锁定当前轮次。比较更新时间和工具计数，避免因侧栏提示“中断”而重复派单。原生桌面的恢复提示可能与外部 ACP 执行状态不同。[进度与权限说明](packages/raccoon/README.md#long-running-sessions)

<a name="guide-6"></a>

## 🔌 可选集成

- 运行 `cross-agent mcp` 提供只读发现、诊断和模型查询。只有显式开启 `--live --allow-dir` 才能唤醒、配置与派单。见 [MCP 接入](docs/integration.md)。
- [Orca 独立包](integrations/orca/README.md) 按需安装。直接通过 CLI 或 MCP 派单无需安装 Orca。
- 豆包使用 `cross-agent models doubao` 探测模型。仅在用户同意独立 CLI 会话后运行 `cross-agent send doubao --cli-only --live`，输入含 cwd、requestId、task 和确切 model 的 JSON，可附 thinking。加 `--desktop-view` 可能将桌面窗口切到前台。连接器用桌面日志核对会话、消息编号和回复长度，无法据此确认正文逐字显示或桌面接管执行。
- 华为码道需使用 Python 3.11 及以上版本并安装 `pywinpty==3.1.2`。先用 `cross-agent models codearts --tui` 查看本地缓存，再用 `cross-agent probe codearts --tui` 核对终端选中的模型。获准后运行 `cross-agent send codearts --tui --cli-only --live`。[输入格式和限制](docs/integration.md#local-cli-options)适用于本机命令行。

## 🛠️ 参与开发

- [统一 CLI](packages/cli/README.md) 与两个适配包使用 pnpm workspace 管理。各包可单独打包。
- `pnpm test` 运行离线测试，`pnpm run test:desktop` 还需兼容的小浣熊安装，使用测试账号目录和模拟进程。
- [贡献指南](CONTRIBUTING.md) · [本地发布检查](docs/release.md) · [Apache-2.0](LICENSE)

产品名及商标归各自权利人所有。[横幅](https://cdn.jsdelivr.net/gh/HuaHua-Technophile/Cross-Agent@main/assets/banner.svg)用 SVG 绘制，豆包、商汤小浣熊、千问办公、Trae CN、AStudio、CodeArts Agent 和 WorkBuddy 使用各自 Windows 客户端的原图标，其余品牌图标取自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，详见[图标许可](assets/icons-LICENSE.txt)。英文产品名使用 [Inter 字体](assets/inter-LICENSE.txt) 转曲。
