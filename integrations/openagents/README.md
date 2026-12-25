# OpenAgents 共享工作区与桌面任务

这套可选脚本随主仓库源码分发。需要 Node.js 24.13+，以及能访问 OpenAgents Workspace v1 HTTP 接口的账号。桌面派单另需按[安装指南](../../README.md)安装、登录和配置目标产品。脚本从同一份源码启动 MCP，请保留完整仓库。仅使用 Cross-Agent 时无需部署 OpenAgents。

| 方向 | 操作 | 数据边界 |
| --- | --- | --- |
| Cross-Agent → OpenAgents | workspace.cjs 发起讨论、回帖、读取消息 | 新讨论串对工作区全员可见，只提交明确选定的文本 |
| OpenAgents → Cross-Agent | consumer.cjs 核对指定消息，再调用本机 stdio MCP | 操作者指定产品和目录。凭据留在桥接进程，桌面回执仅输出到本机 |
| 讨论串查看 | 在 OpenAgents 里打开对应讨论串，或用 view.cjs 导出单页 HTML | 快照离线只读，包含发言名称、消息正文和标识，转发前需脱敏 |

适配层由本仓库维护，无需向上游注册插件。每次启动只处理一条选定消息。回传内容由操作者决定。工作区原有通知、机器人和第三方集成仍按服务端规则运行。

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

## 验收

离线测试已纳入 pnpm test。独立验收请使用可丢弃的工作区，在上述个人凭据外分别提供 CROSS_AGENT_OA_MEMBER_BEARER 和 CROSS_AGENT_OA_OUTSIDER_BEARER，代表已加入的成员和未受邀者。三者必须为独立测试账号。下面的检查会在工作区留下测试串，通过 MCP 自检验证成员可读写，检查重复回帖和非成员访问是否被拦截。全程不调用模型。

```powershell
node integrations/openagents/workspace-live.cjs --live
```

[OpenAgents Workspace](https://openagents.org/docs/en/workspace/what-is-workspace) · [Cross-Agent MCP](../../docs/integration.md)
