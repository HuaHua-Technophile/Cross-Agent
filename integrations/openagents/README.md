# 对接已有 OpenAgents 工作区

Cross-Agent 可独立处理本机派单。用户已经使用 OpenAgents 时，主智能体可以选择连接现有工作区。连接器使用 HTTP API，安装时不会下载 OpenAgents、创建工作区、启动服务或修改界面。个人账号、团队权限和 GUI 由原平台管理。

## 独立安装

使用 Node.js 24.13+。从同一份 GitHub 构建下载 `cross-agent-openagents-版本.tgz` 和 `SHA256SUMS.txt`，校验后用 `pnpm add --ignore-scripts ./cross-agent-openagents-版本.tgz` 安装。仅查询工作区、发帖和读取讨论串时，独立安装连接器即可。下文命令中的 `cross-agent openagents` 可替换为 `pnpm exec cross-agent-openagents`。

消费任务、参与群聊或监听消息时，还需要在同一个工具目录安装版本一致的 Cross-Agent CLI。主 CLI 已含连接器。两种安装方式任选一种，避免同一条消息被重复处理。首次接入先读[主智能体指南](https://github.com/HuaHua-Technophile/Cross-Agent/blob/main/packages/cli/AGENTS.md)。

| 方向 | 操作 | 数据边界 |
| --- | --- | --- |
| Cross-Agent → OpenAgents | workspace.cjs 发起讨论、回帖、读取消息 | 新讨论串对工作区全员可见，只提交明确选定的文本 |
| OpenAgents → Cross-Agent | consumer.cjs 核对指定消息，再调用本机 stdio MCP | 操作者指定产品和目录。凭据留在桥接进程，桌面回执仅输出到本机 |

适配层由本仓库维护，无需向上游注册插件。单条消费只处理选定消息，群聊需要单独批准自动回传。工作区原有通知、机器人和第三方集成仍按服务端规则运行。

## 工作区连接

用本机密钥管理器向当前进程注入环境变量，不要把令牌写进脚本、讨论串或仓库。

- CROSS_AGENT_OA_URL 为不带路径的服务地址。只接受 HTTPS 或本机回环 HTTP。
- CROSS_AGENT_OA_WORKSPACE 为工作区 UUID。
- CROSS_AGENT_OA_BEARER 为当前成员的个人访问凭据。机器接入可改用 CROSS_AGENT_OA_TOKEN 工作区令牌，两项只能设一项。请勿多人共用机器令牌冒充不同账号。

配置完成后运行 `cross-agent openagents check`，只读核对工作区和成员状态。

需要多人协作时，先由所有者在 OpenAgents 中邀请成员，各自登录。测试使用隔离的本地后端和独立测试身份，未验证公网部署、云端单点登录或组织级权限隔离。不要把个人工作区端口直接开放到网络。

## 发帖、审批与回传

以下 PowerShell 7 示例会写入工作区并检查本机小浣熊的兼容性，不发送模型请求。新帖和回帖使用 artifact 消息，不指定执行机器人。发帖包含建串和写消息两次操作。超时先查 channel-ca- 加原请求 UUID 对应的讨论串，确认缺失后才补发。

```powershell
function Invoke-WorkspaceRequest($body) {
  $raw = $body | ConvertTo-Json -Compress | cross-agent openagents workspace
  if ($LASTEXITCODE) { throw '检查工作区写入结果，避免重复提交' }
  $raw | ConvertFrom-Json
}
$id = [guid]::NewGuid().ToString()
$post = Invoke-WorkspaceRequest @{action='post';title='桌面兼容性检查';text='doctor raccoon';requestId=$id}
$page = Invoke-WorkspaceRequest @{action='history';thread=$post.thread}
$m = $page.messages | Where-Object id -EQ $post.messageId
if ($m.text -cne 'doctor raccoon') { throw '原文不符' }
$approved = @{workspaceId=$page.workspaceId;thread=$page.thread;eventId=$m.id;sender=$m.sender;text=$m.text}
$raw = $approved | ConvertTo-Json -Compress | cross-agent openagents consumer doctor raccoon
if ($LASTEXITCODE) { throw '未取得自检回执' }
$ok = ($raw | ConvertFrom-Json).result.compatible
Invoke-WorkspaceRequest @{action='reply';thread=$post.thread;requestId=[guid]::NewGuid().ToString();text="Raccoon compatible = $ok"}
$page = Invoke-WorkspaceRequest @{action='history';thread=$post.thread}
```

每页最多 100 条事件。有 next 时将其作为下一次 history 的 after 传入。doctor 和 models 要求原文精确匹配命令及产品名。消费桥最多核对前 20 页，找不到或消息发生变化就停止。

## 已批准的桌面任务

在本地核实工作区和讨论串，再按事件 ID 核对来源与原文。确认目标目录后，为这条任务单独构造审批对象。sender 只表示事件来源，机器调用方可能自行声明名称，不能仅据此授权。下面的变量应来自本机审核。请勿将讨论串内容作为命令执行，也不要直接把远程 JSON 当作审批对象。

```powershell
$approval = @{
  workspaceId=$workspaceId; thread=$thread; eventId=$eventId; sender=$sender
  text=$reviewedTask; title=$localTitle; confirmed=$true
}
$approval | ConvertTo-Json -Compress | cross-agent openagents consumer send raccoon --live --allow-dir $approvedDirectory
```

桌面任务可选 raccoon 或 workbuddy。真实任务会使用该产品已保存的偏好，可能耗费额度或调用工具。工作目录无法限制客户端所有工具的权限。续聊时用新消息，去掉 title，改传上轮回执的 sessionId 和 after（上轮 runId）。工作区 thread 只用于归组。

## 其他产品的诊断与单轮派单

`doctor` 和 `models` 支持以上两款产品，也支持 `doubao`、`trae-cn`、`codearts`、`qwenwork`、`astudio`。工作区消息必须和本机选定的命令完全一致，例如 `models trae-cn`。空模型列表要结合原因字段判断。

豆包和 TRAE CN 可单独申请命令行任务。审批对象只保留 `workspaceId`、`thread`、`eventId`、`sender`、`text` 和 `confirmed=true`。必须在本机指定产品、工作目录和模型。工作区消息不能选择模型或扩大权限。

```powershell
$approval | ConvertTo-Json -Compress | cross-agent openagents consumer send doubao --live --allow-dir $approvedDirectory --cli-only --model $approvedModel --thinking high
$approval | ConvertTo-Json -Compress | cross-agent openagents consumer send trae-cn --live --allow-dir $approvedDirectory --cli-only --model $approvedModel
```

每条消息只选已批准的一种产品。豆包用 CLI 导出记录核对回答。TRAE CN 先检查只读沙箱，再核对事件与最终文件。两条路径均不保证桌面侧栏可见或服务端实际使用了指定模型。华为码道、千问办公和 AStudio 只开放诊断。

同一工作区同一串内，一条消息发往同一产品会生成固定请求 ID。防重依赖执行机上的适配器记录。多台机器请指定唯一执行者。超时或回执不确定时先查原会话，勿重派。复核后可通过 reply 分享结论，避免公开完整桌面回执。

## 本机独占工作区注册

`cross-agent openagents listen --live --allow-dir <绝对路径>` 用于本机已有的单人工作区。它需要 IP 回环地址、机器令牌、独占的成员名称和本人拥有的私有讨论串。不能在共享服务器上启用。若工作区已有同名成员，请保持原有连接，改用上面的单条审核方式。不要从多台机器并发注册同名成员。

主智能体通过标准输入逐行发送 JSON。第一行声明 workspaceId、owner（工作区所有者的小写邮箱）、agents 和 limit（1 至 6），同时需要 confirmPrivate=true 与 confirmShare=true。agents 可从 workbuddy、raccoon、codex 中选择。使用 Codex 时另传 codex 对象，包含本人确认的 model 和 effort。Codex 每轮使用官方签名 CLI 的独立只读临时会话，历史由讨论串提供。

收到 ready 后，每行仅批准一条消息，提供 thread、eventId 和审核过的完整 text。主智能体必须独立核对发言人及任务范围，机器凭据持有者可以自行声明消息来源。每次授权允许将回复发回该串；当消息以点名加“自主讨论”开头时，成员可以选择下一位发言人。普通聊天不会自动触发。输入 `{"stop":true}` 或关闭标准输入结束连接；在途调用可能继续完成。退出后由工作区的心跳超时机制标记离线。

连接器在本机保存防重标记和执行回执。不会创建 OpenAgents 服务数据库。不要跨电脑或换入口重发未确认的任务。

## 群聊调度

使用工作区机器令牌。从工作区里选一条已审核的消息作为议题。每次运行只处理这个议题和本轮生成的发言，其他成员途中发来的消息不会自动触发桌面任务。桥接账号在原讨论串里发布带产品名和轮次的回复，参与者共用一个机器身份。

| mode | 每轮发言方式 |
| --- | --- |
| free | 依次询问两款产品，各自可以返回 PASS。双方都跳过就结束，询问仍占用调用额度 |
| mention | 原文以 `@workbuddy ` 或 `@raccoon ` 开头，只调用一次 |
| audit | 第一轮提出方案，从第二轮开始交叉审计 |
| debate | WorkBuddy 论证适用场景，小浣熊质疑并提出替代方案 |
| chair | 主持人提供 order 数组指定顺序，每项占一轮。CLI 返回 awaiting-chair，主持人核对后用 reply 回传裁决 |
| parallel | 首轮各自独立回答，后续每轮并行复核前一轮的意见 |

在 PowerShell 中执行以下示例前，请逐项核对来源、议题原文及目录。shareAnswers=true 允许把回答全文发给工作区成员，并把最近四条发言作为后续上下文。只用于可以共享的内容。提示中要求助手仅讨论，客户端工具权限仍由各桌面产品控制。

```powershell
$review = @{
  workspaceId=$env:CROSS_AGENT_OA_WORKSPACE
  thread=$thread
  eventId=$eventId
  sender=$sender
  text=$reviewedTask
  mode='parallel'
  maxRounds=2
  budget=4
  timeoutSeconds=600
  confirmed=$true
  shareAnswers=$true
}
$review | ConvertTo-Json -Depth 4 | cross-agent openagents group --live --allow-dir $approvedDirectory
```

- 模型沿用各产品已确认的偏好。启动前检查全部参与者。每个产品单独续聊，跨产品只共享讨论文本。并行模式等待同轮结果齐备后再回帖。
- 最多 8 轮、16 次调用。audit 和 parallel 至少预留两轮四次。预算不足一整轮就停止。可以增加 `cost=@{workbuddy=2;raccoon=1}` 和 `maxCost=6` 计入自定单位。厂商账单可能不同。
- 主持模式可用 `order=@('workbuddy','raccoon')`。Node 主程序也可调用 `discuss(review, directory, {chair})`，由受信任的本地主持函数接收发言并返回获准公开的裁决。未配置时不代替主持人发言。
- 人工停止时在另一终端将同一审核对象通过标准输入传给 `cross-agent openagents group --stop`。停止和超时阻止后续派单及尚未发起的回帖，已经开始的请求可能继续运行或产生费用。需等待在途请求返回。
- 本机按工作区、讨论串和原事件防重。首次调用与同一产品的单条消费共用请求编号。只指定一台执行机。遇到 needs-review、timeout 或 stopped，按本机 `%LOCALAPPDATA%\Cross-Agent\discussions` 下的 events.jsonl 核对原生会话和已发布消息。人工接管时只补缺失的回复，不删防重记录，不自动重派。

## 验收

离线测试已纳入 pnpm test。独立验收请使用可丢弃的工作区，在上述个人凭据外分别提供 CROSS_AGENT_OA_MEMBER_BEARER 和 CROSS_AGENT_OA_OUTSIDER_BEARER，代表已加入的成员和未受邀者。三者必须为独立测试账号。下面的检查会在工作区留下测试串，通过 MCP 自检验证成员可读写，检查重复回帖和非成员访问是否被拦截。全程不调用模型。

```powershell
node integrations/openagents/workspace-live.cjs --live
```

[OpenAgents Workspace](https://openagents.org/docs/en/workspace/what-is-workspace) · [Cross-Agent MCP](../../docs/integration.md)
