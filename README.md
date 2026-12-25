![Cross-Agent 桌面 AI 协作网络](assets/banner.svg)

# Cross-Agent · 跨品牌原生桌面智能体互操作框架

Cross-brand Native Desktop Agent Interoperability Framework

[🌐 项目官网](https://crossagent.hua31.com/) · [GitHub Pages](https://huahua-technophile.github.io/Cross-Agent/) · [English](README.en.md) · [⬇️ 下载最新版本](https://github.com/HuaHua-Technophile/Cross-Agent/releases/latest) · [安装与卸载](#-安装与卸载) · [接入 MCP](#-接入-mcp) · [安全与隐私](SECURITY.md) · [变更记录](CHANGELOG.md)

**从命令行或 MCP 客户端向腾讯 WorkBuddy、商汤小浣熊派单，在原来的桌面会话里继续交流。** 你可以让一个助手检查代码，再把筛选过的结论交给另一个助手复核。每个产品保留各自的工作目录、会话和模型。

横幅展示 ChatGPT、Antigravity、Claude Desktop、Grok Build 和国内七款桌面 AI 应用。**v0.2.0 仅提供下表两款适配器**，其他图标不代表已接入或获得厂商背书。

| Windows 桌面客户端 | 接入方式 | 首版边界 |
| --- | --- | --- |
| [腾讯 WorkBuddy](packages/workbuddy/README.md) 5.13.2 | 本机开发扩展与签名请求 | 支持普通工作区、原会话续聊。首次安装后重启一次，首次唤醒可能打开扩展页 |
| [商汤小浣熊](packages/raccoon/README.md) 1.3.7 | 本机 Box Agent 1.0.10 与 ACP | 按已安装版本校验，写入原生历史。列表未更新时可切页刷新 |

这是非官方 Windows 预览版。请使用自己的桌面客户端和账号。真实任务可能消耗额度，也可能调用客户端工具。首次使用请先备份客户端数据，并选择不含敏感资料的测试目录。

## 💬 一键启动 OpenAgents 群聊

从 [GitHub Releases](https://github.com/HuaHua-Technophile/Cross-Agent/releases) 下载包含 `Chat.cmd` 的主分支自动编译版 Windows ZIP，核对校验和后完整解压。v0.2.0 的稳定包尚未包含这个入口。请保留解压目录，后续配置和卸载需要其中的脚本。

在 Windows x64 上，先安装并登录想参与的桌面产品。首次接入 WorkBuddy 时，请从托盘退出它，避免扩展文件被占用。**双击 [Chat.cmd](Chat.cmd)**，按提示选择产品、模型和发言上限。确认自动应答后，安装器在本机启动 OpenAgents，打开浏览器。再次双击会复用已启动的服务。

点“新建会话”，勾选成员。消息开头输入 `@` 选择成员。例如，`@raccoon 请检查这条建议` 只叫醒小浣熊。发送 `@workbuddy 自主讨论：如何避免重复扣费？` 则允许成员选择下一位发言人。输入 `停止讨论` 结束接力。

关闭网页后监听器仍在运行。双击 [Chat-Stop.cmd](Chat-Stop.cmd) 停止后台服务。[配置、卸载和数据保留说明](integrations/openagents/README.md#本机群聊安装与卸载)

## 📦 安装与卸载

需要 Windows、Node.js 24.13 或更新版本。WorkBuddy 另需 Python 3.11+、PowerShell 7 和已登录的客户端。先从官方渠道安装表中的客户端。源码和适配包均不含厂商软件。

在解压后的仓库根目录运行以下命令。无需管理员权限，也无需安装 npm 依赖。安装或移除 WorkBuddy 扩展前请先从托盘退出客户端。

```powershell
node setup.cjs install all
node setup.cjs status
$ca = (node setup.cjs status | ConvertFrom-Json).cli
```

只用一种产品时，将 `all` 换成 `workbuddy` 或 `raccoon`。安装器会显示 CLI 的绝对路径，不修改 PATH。装好后打开所需的桌面客户端，确认已登录。

```powershell
node $ca doctor workbuddy
node $ca doctor raccoon
node $ca models workbuddy
node $ca models raccoon
```

WorkBuddy 的 `extension` 应为 `installed`，小浣熊的 `compatible` 应为 `true`。发现同名扩展、外来文件或版本不匹配时，请先核对来源，不要强行覆盖。请保留本版源码包，以便从原目录卸载。

```powershell
node setup.cjs uninstall workbuddy
node setup.cjs uninstall all
```

卸载会移除所选程序、该安装器登记的扩展和对应签名密钥，保留客户端、原生对话和项目文件。小浣熊的防重记录保留在本机，详见[安装说明](docs/installation.md)。

## 🎛️ 选择模型和参数

第一次向某款产品派单前，先打开该客户端，在终端运行对应的配置向导。只安装一款时只需配置该产品。向导不会发送模型任务。

```powershell
node $ca configure workbuddy
node $ca configure raccoon
```

按列表依次选择模型、思考强度和上下文窗口，核对后输入 `y` 保存。窗口按 token 计，与单次最大输出分开。模型没有开放某个参数时，向导会跳过该项，由客户端管理。取消或未完成配置时，新任务不会投递。

运行 `node $ca models workbuddy` 或 `node $ca models raccoon`，查看 `configured`、`saved` 和可用选项。小浣熊列出本机托管配置，不能保证远端服务和额度可用。默认值失效时需重新配置。

小浣熊的 `runtimeSettingsCheck` 显示运行记录能证实的范围。以 100 万 token 配置为例，本机一次实测的输入预算为 78.4 万，实际输入约 1.7 万。回执会分别列出窗口、输入预算和用量。观察到推理内容也无法据此判定服务端采用了哪个思考档位。详见[运行证据说明](packages/raccoon/README.md)。

后续任务直接沿用该产品的偏好。单次覆盖不改变默认值。只有明确要求更新时才传 `remember=true`，成功回读后再保存。已有会话沿用原设置。用 `node $ca forget workbuddy` 或 `node $ca forget raccoon` 清除偏好，下次新建任务前需重新配置。

## 🚀 先核对目录，再派单

下面的工作目录取自当前终端，请先切换到隔离测试目录。`resolve` 不会发送模型消息。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$dir = (Get-Location).Path
@{cwd=$dir} | ConvertTo-Json -Compress | node $ca resolve workbuddy
```

下面使用已确认的 WorkBuddy 偏好。两次 `send --live` 会执行真实任务。每轮先生成并保存唯一的请求 ID。第二轮只给增量，用来验证它记住了第一轮的数字。

```powershell
$job = @{
  cwd=$dir
  title='续聊测试'
  task='只心算 12 加 7，回复数字，不调用工具。'
  requestId=[guid]::NewGuid().ToString()
}
$first = $job | ConvertTo-Json -Compress | node $ca send workbuddy --live | ConvertFrom-Json
if ($LASTEXITCODE -or !$first.runId) { throw '先查桌面历史，禁止自动重发' }
$first.answer

$job.Remove('title')
$job.requestId = [guid]::NewGuid().ToString()
$job.sessionId = $first.sessionId
$job.after = $first.runId
$job.task = '把上轮结果加 3，只回复数字，不调用工具。'
$job | ConvertTo-Json -Compress | node $ca send workbuddy --live
```

第一轮应得 19，第二轮应得 22。使用小浣熊时，把产品名换为 `raccoon`，先确认小浣熊的偏好已保存。也可用 `project` 指定已登记的项目名，不能与 `cwd` 同时传入。桌面手动续聊后，先用 `last` 查询新轮次，不能继续沿用旧的 `after`。

```powershell
@{cwd=$dir;sessionId=$first.sessionId} | ConvertTo-Json -Compress | node $ca last workbuddy
```

## 🔌 接入 MCP

将 `node` 和安装器返回的 CLI 路径配置给支持 stdio MCP 的客户端，例如 Codex。默认开放兼容性自检和模型查询。需要派单时才传 `--live --allow-dir`，并将目录限制在你已授权的项目。它会固定工作目录，无法限制桌面客户端自带工具的全部权限。

```powershell
node $ca mcp
# 需要派单时，改用下一行启动服务
node $ca mcp --live --allow-dir $dir
```

参见 [MCP 集成说明](docs/integration.md)。

## 💬 OpenAgents 共享工作区

主分支提供[可选的双向适配](integrations/openagents/README.md)。团队成员在同一讨论串里提出任务、补充要求、复核结果。操作者选定一条消息，核对原文后，通过 MCP 调用本机的 Cross-Agent。回传时可以只分享结论，桌面会话和工作目录留在本机。

[群聊调度](integrations/openagents/README.md#群聊调度)支持指名讨论、交叉审计和并行会审等六种模式。批准分享后，桥接账号把各产品的发言写回同一讨论串。可限制轮次和调用次数，也可人工停止。

如需在界面里直接点名，可在专用单人工作区接入[原生成员监听器](integrations/openagents/README.md#原生成员与自主讨论)。WorkBuddy、小浣熊和 Codex 各自注册和发言。Codex 通过独立 CLI 临时会话参与讨论。首次运行 Chat.cmd 时确认是否启用自动应答。

仅使用 CLI 或 MCP 时无需安装 OpenAgents。

## 🛠️ 参与开发

- [统一 CLI](packages/cli/README.md) 与两个适配包使用 pnpm workspace 管理。各包可单独打包。
- `pnpm test` 运行离线测试，`pnpm run test:desktop` 还需兼容的小浣熊安装，使用测试账号目录和模拟进程。
- [贡献指南](CONTRIBUTING.md) · [本地发布检查](docs/release.md) · [Apache-2.0](LICENSE)

产品名及商标归各自权利人所有。[横幅](assets/banner.svg)用 SVG 绘制，豆包、商汤小浣熊、千问办公、Trae CN、AStudio、CodeArts Agent 和 WorkBuddy 使用各自 Windows 客户端的原图标，其余品牌图标取自 [Lobe Icons](https://github.com/lobehub/lobe-icons)，详见[图标许可](assets/icons-LICENSE.txt)。英文产品名使用 [Inter 字体](assets/inter-LICENSE.txt) 转曲。
