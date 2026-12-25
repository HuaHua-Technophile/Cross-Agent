# OpenAgents 共享工作区与桌面任务

这套可选脚本随主仓库源码分发。需要 Node.js 24.13+，以及能访问 OpenAgents Workspace v1 HTTP 接口的账号。桌面派单另需按[安装指南](../../README.md)安装、登录和配置目标产品。脚本从同一份源码启动 MCP，请保留完整仓库。仅使用 Cross-Agent 时无需部署 OpenAgents。

| 方向 | 操作 | 数据边界 |
| --- | --- | --- |
| Cross-Agent → OpenAgents | workspace.cjs 发起讨论、回帖、读取消息 | 新讨论串对工作区全员可见，只提交明确选定的文本 |
| OpenAgents → Cross-Agent | consumer.cjs 核对指定消息，再调用本机 stdio MCP | 操作者指定产品和目录。凭据留在桥接进程，桌面回执仅输出到本机 |
| 讨论串查看 | 在 OpenAgents 里打开对应讨论串，或用 view.cjs 导出单页 HTML | 快照离线只读，包含发言名称、消息正文和标识，转发前需脱敏 |

适配层由本仓库维护，无需向上游注册插件。单条消费只处理选定消息，群聊需要单独批准自动回传。工作区原有通知、机器人和第三方集成仍按服务端规则运行。

## 工作区连接

从仓库根目录运行。用本机密钥管理器向当前进程注入环境变量，不要把令牌写进脚本、讨论串或仓库。

- CROSS_AGENT_OA_URL 为不带路径的服务地址。只接受 HTTPS 或本机回环 HTTP。
- CROSS_AGENT_OA_WORKSPACE 为工作区 UUID。
- CROSS_AGENT_OA_BEARER 为当前成员的个人访问凭据。机器接入可改用 CROSS_AGENT_OA_TOKEN 工作区令牌，两项只能设一项。请勿多人共用机器令牌冒充不同账号。

需要多人协作时，先由所有者在 OpenAgents 中邀请成员，各自登录。测试使用隔离的本地后端和独立测试身份，未验证公网部署、云端单点登录或组织级权限隔离。不要把个人工作区端口直接开放到网络。

## 发帖、审批与回传

以下 PowerShell 7 示例会写入工作区并检查本机小浣熊的兼容性，不发送模型请求。新帖和回帖使用 artifact 消息，不指定执行机器人。发帖包含建串和写消息两次操作。超时先查 channel-ca- 加原请求 UUID 对应的讨论串，确认缺失后才补发。

```powershell
$oa = './integrations/openagents'
function Invoke-WorkspaceRequest($body) {
  $raw = $body | ConvertTo-Json -Compress | node "$oa/workspace.cjs"
  if ($LASTEXITCODE) { throw '检查工作区写入结果，避免重复提交' }
  $raw | ConvertFrom-Json
}
$id = [guid]::NewGuid().ToString()
$post = Invoke-WorkspaceRequest @{action='post';title='桌面兼容性检查';text='doctor raccoon';requestId=$id}
$page = Invoke-WorkspaceRequest @{action='history';thread=$post.thread}
$m = $page.messages | Where-Object id -EQ $post.messageId
if ($m.text -cne 'doctor raccoon') { throw '原文不符' }
$approved = @{workspaceId=$page.workspaceId;thread=$page.thread;eventId=$m.id;sender=$m.sender;text=$m.text}
$raw = $approved | ConvertTo-Json -Compress | node "$oa/consumer.cjs" doctor raccoon
if ($LASTEXITCODE) { throw '未取得自检回执' }
$ok = ($raw | ConvertFrom-Json).result.compatible
Invoke-WorkspaceRequest @{action='reply';thread=$post.thread;requestId=[guid]::NewGuid().ToString();text="Raccoon compatible = $ok"}
$page = Invoke-WorkspaceRequest @{action='history';thread=$post.thread}
$page | ConvertTo-Json -Depth 6 | node "$oa/view.cjs" (Join-Path $env:TEMP "thread-$id.html")
```

每页最多 100 条事件。有 next 时将其作为下一次 history 的 after 传入。快照只显示传入的一页，拒绝覆盖已有文件。doctor 和 models 要求原文精确匹配命令及产品名。消费桥最多核对前 20 页，找不到或消息发生变化就停止。

## 已批准的桌面任务

在本地核实工作区和讨论串，再按事件 ID 核对来源与原文。确认目标目录后，为这条任务单独构造审批对象。sender 只表示事件来源，机器调用方可能自行声明名称，不能仅据此授权。下面的变量应来自本机审核。请勿将讨论串内容作为命令执行，也不要直接把远程 JSON 当作审批对象。

```powershell
$approval = @{
  workspaceId=$workspaceId; thread=$thread; eventId=$eventId; sender=$sender
  text=$reviewedTask; title=$localTitle; confirmed=$true
}
$approval | ConvertTo-Json -Compress | node "$oa/consumer.cjs" send raccoon --live --allow-dir $approvedDirectory
```

产品参数可选 raccoon 或 workbuddy。真实任务会使用该产品已保存的偏好，可能耗费额度或调用工具。工作目录无法限制客户端所有工具的权限。续聊时用新消息，去掉 title，改传上轮回执的 sessionId 和 after（上轮 runId）。工作区 thread 只用于归组。

同一工作区同一串内，一条消息发往同一产品会生成固定请求 ID。防重依赖执行机上的适配器记录。多台机器请指定唯一执行者。超时或回执不确定时先查原会话，勿重派。复核后可通过 reply 分享结论，避免公开完整桌面回执。

## 原生成员与自主讨论

在专用单人工作区中，[监听器](listen.cjs)通过 OpenAgents 的 joinNetwork 分别注册 workbuddy、raccoon 和 codex。每位成员独立上报在线和忙闲状态，用自己的会话发言。群聊从 OpenAgents 的“新建会话”选择参与者。在线表示连接器能收消息，实际生成仍取决于产品的登录和额度。

| 消息 | 行为 |
| --- | --- |
| `@workbuddy 给出一个建议` | 只由 WorkBuddy 回答 |
| `@raccoon @codex 各提一个风险` | 依次点名两位成员 |
| `@codex 自主讨论：如何避免重复扣费？` | Codex 可以根据话题决定交给群内哪位成员，也可以结束 |
| `停止讨论` | 取消该群待处理的队列，停止后续转交 |

请使用小写成员名，在消息开头连续点名。普通消息不会触发推理。自主讨论要求命令紧跟在点名之后，每个话题最多 6 次发言，每个成员最多 2 次。监听器校验原事件、成员和下一位的收件记录。新话题按顺序处理，重启后不补发离线期间的消息。已经交给桌面客户端的任务可能继续消耗额度。

### 宿主接入

公开代码提供可嵌入的监听器与 [Windows Codex 执行器](codex-chat.cjs)。需要另备自托管的 OpenAgents、配套的官方 WorkspaceClient 以及本地启动程序。产品头像由宿主前端配置。基础安装器不会自动启用后台监听。

只在本机专用工作区使用。对机器令牌模式，能取得令牌的程序可以声明消息来源。请限制令牌访问，禁止暴露公网，勿将此模式用于互不信任的多人环境。启动前确认允许自动回传回答、在产品之间传递讨论内容并消耗额度。工作目录要求独立且不含敏感文件。仅靠提示无法隔离桌面助手自带的工具。

以下代码展示宿主接口。宿主提供的 get 需要请求同一工作区的 v1 接口，仅在本机回环地址使用凭据，拒绝重定向并返回校验过的 data。client(name) 应分别创建指定成员的官方 WorkspaceClient。owner 是该专用工作区中已授权的本地发件人 ID，必须与服务端设置和前端发件人一致。

```js
const {listen} = require('./listen.cjs');
const {createCodex} = require('./codex-chat.cjs');

async function startRoom(host) {
  const codex = createCodex(host.codexPreferences);
  await listen({
    owner: host.owner, workspaceId: host.workspaceId, token: host.token,
    root: host.localStateDirectory, signal: host.abortController.signal,
    client: name => host.client(name),
    get: route => host.get(route),
    readChannel: name => host.get('workspaces/' + host.workspaceId + '/channels/' + name),
    ready: names => host.onRegistered(names),
    check: async name => name === 'codex'
      ? (await codex.check()).compatible
      : host.desktopReady(name),
    run: (name, task, prior, requestId, title) => name === 'codex'
      ? codex.run(task)
      : host.desktopTurn(name, task, prior, requestId, title)
  });
}
```

desktopReady 应预检安装、偏好和已获准的模型。desktopTurn 只在已授权目录派单，核对输入和原生回执后返回 answer、model、sessionId、runId。续聊传 prior.sessionId 与 prior.runId 作为 after。宿主必须保证单实例运行，为状态目录设置访问权限。收到会话撤销时停止，避免抢占另一个客户端。

Codex 使用 Windows 应用自带的签名 CLI，要求 ChatGPT 登录。由宿主提供 model 和 effort。每轮在只读临时会话运行，通过群聊中最近的已核对消息接续上下文，不会向 Codex 桌面侧栏写入新会话。运行日志记录请求的模型，并区分本地生成和原生返回的轮次标识。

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
$review | ConvertTo-Json -Depth 4 | node integrations/openagents/group.cjs --live --allow-dir $approvedDirectory
```

- 模型沿用各产品已确认的偏好。启动前检查全部参与者。每个产品单独续聊，跨产品只共享讨论文本。并行模式等待同轮结果齐备后再回帖。
- 最多 8 轮、16 次调用。audit 和 parallel 至少预留两轮四次。预算不足一整轮就停止。可以增加 `cost=@{workbuddy=2;raccoon=1}` 和 `maxCost=6` 计入自定单位。厂商账单可能不同。
- 主持模式可用 `order=@('workbuddy','raccoon')`。Node 主程序也可调用 `discuss(review, directory, {chair})`，由受信任的本地主持函数接收发言并返回获准公开的裁决。未配置时不代替主持人发言。
- 人工停止时在另一终端将同一审核对象通过标准输入传给 `node integrations/openagents/group.cjs --stop`。停止和超时阻止后续派单及尚未发起的回帖，已经开始的请求可能继续运行或产生费用。需等待在途请求返回。
- 本机按工作区、讨论串和原事件防重。首次调用与同一产品的单条消费共用请求编号。只指定一台执行机。遇到 needs-review、timeout 或 stopped，按本机 `%LOCALAPPDATA%\Cross-Agent\discussions` 下的 events.jsonl 核对原生会话和已发布消息。人工接管时只补缺失的回复，不删防重记录，不自动重派。

## 验收

离线测试已纳入 pnpm test。独立验收请使用可丢弃的工作区，在上述个人凭据外分别提供 CROSS_AGENT_OA_MEMBER_BEARER 和 CROSS_AGENT_OA_OUTSIDER_BEARER，代表已加入的成员和未受邀者。三者必须为独立测试账号。下面的检查会在工作区留下测试串，通过 MCP 自检验证成员可读写，检查重复回帖和非成员访问是否被拦截。全程不调用模型。

```powershell
node integrations/openagents/workspace-live.cjs --live
```

[OpenAgents Workspace](https://openagents.org/docs/en/workspace/what-is-workspace) · [Cross-Agent MCP](../../docs/integration.md)
