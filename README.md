# Codex CLI for DeepSeek Harness · Windows 内测版

0.3.0 面向原版 DSH 0.3.0-rc.4 和本机 Codex CLI 0.179.0。**纯插件，无需核心补丁。** 每个已连接会话使用独立的 `codex app-server --stdio`，关闭后通过线程 ID 恢复。

## 安装

在原版客户端「插件 → 从本地安装」选择本项目目录或解包后的 package 目录。替换旧版后，确认版本为 0.3.0 并启用，按客户端提示重启。不要再使用旧版预设或应用 core 目录的历史补丁。

插件通过 `llm.registerAdapter` 注册模型提供商，从 CLI `model/list` 读取可见模型和推理强度，缓存一分钟。原生 Agent 循环保留，只有当前新用户输入进入 Codex，不转发 DSH 系统提示、工具或其他模型的旧消息。切回其他模型后，DSH 仍保留会话内已记录的消息。建议为 Codex 新建专用会话，并检查新会话是否沿用上次模型。

## 使用

选择 Codex CLI 模型后，可直接在 DSH 输入框发送消息。Codex 的命令执行和文件变更审批使用 DSH 原生审批卡片，并遵循当前会话的审批策略。仅在仅允许本地访问的部署中提交审批，超时、取消或无法安全取得答复时结束请求。

1. 先用 `codex login status` 核实登录。默认查找 PATH 或 npm 安装的原生程序；可在 Host 插件配置 `cli` 指定 codex.exe 的绝对路径。需要 Git；实际推送并创建 PR 还需已登录的 GitHub CLI 与正确的 origin。
2. 新建普通会话，选仓库根目录。点击输入框附近的模型名，在「Codex CLI」分组选择模型和推理强度。
3. 在原生输入框发送、排队或停止。Codex 完成后将回复写回会话。Default 和 Plan 模式都可以提问。普通问题优先使用 DSH 原生问答卡片，需要隐藏答案的输入使用密码字段。
4. 模型选择旁显示 Codex 剩余额度，例如 `5h 68%`。点击可查看各时间窗口的余额和本地重置时间。

可在「设置 → 模型」页底部打开「Codex CLI 模型 → 管理显示」，取消勾选不常用的模型并保存。默认显示全部，偏好按本机 DSH profile 保存，不影响其他提供商。可以全部隐藏；需要恢复时，在同一位置勾选模型或选择「全部显示」，再保存。隐藏不会删除会话或改写已保存的模型选择；隐藏的模型及其推理强度不再由原生选择器提供。

## 限制和数据

- Windows 受限令牌、workspace-write、on-request、人工审批。校验线程返回策略和目录，启动模型前用独立临时文件验证越界写入被拒绝。网络关闭是 CLI 策略，不宣称防火墙级断网。外部 MCP、插件及 hooks 默认关闭，不提供账号切换和 MCP 登录。不要在不信任的仓库启用 Host Git 操作；Git 提交和推送不是 Codex 沙箱命令。
- CLI 保存原始历史。绑定、未决标记和 Git 树 ID 存在本机 LocalAppData/dsh-codex-cli 下按 profile 分区的 SQLite，禁用不删除。插件丢弃 CLI stderr；实际对话、工具输出、diff 仍可能有敏感内容。自动检查点限 Git 根目录，包含非忽略的未跟踪文件，不涵盖忽略文件或嵌套仓库内部；有本地 clean/process 过滤器时不自动捕获。Git 回收不可达对象后旧检查点可能失效。长历史目前整段读取，活动期间按版本轮询。
- 状态未知且无法匹配回合时保守阻止发送。先核对 CLI 历史、文件和进程，再决定是否需要新会话。已断线期间的修改不能安全归属到某一轮，不补造文件检查点。

## 验证（源码目录）

```powershell
npm test
# 隔离 Web 冒烟测试：先将 npm pack 的包解到 X:\lab\node_modules\@local\dsh-codex-cli
# 第二个参数是临时 profile 的父目录，必须能向上解析插件。保留测试目录供排查。
node test/web.cjs 'X:\build\node_modules\@deepseek-ai\dsh' 'X:\lab'
# 下两项使用真实登录、消耗额度，均不 push，遇到审批一律拒绝
$env:CODEX_LIVE_TEST='1'; node --test test/transport.test.js
node test/live.cjs
```

交互联调：在 PowerShell 7 运行下面的命令（使用与上面相同的两个目录）。默认由 DSH 打开浏览器；加 `-NoOpen` 仅输出本机入口。不要分享带登录凭证的启动链接。用 Ctrl+C 停止，再执行同一命令以复用 `X:\lab\codex-web-manual` 下的独立配置。新建会话时另选测试仓库，不要把配置目录作为工作目录。

```powershell
pwsh -NoProfile -File ./test/manual-web.ps1 -Build 'X:\build\node_modules\@deepseek-ai\dsh' -Lab 'X:\lab'
```

Web 测试通过独立 profile 三次启动原版构建，验证加载、不加载、重新加载时的认证入口、页面清单及实际下发的脚本。测试探针读取原生模型目录，选择 Codex 模型，验证重启后选择恢复。有其他提供商时还会切回。设置 CODEX_LIVE_TEST=1 会发送一条真实消息并校验原生回复，消耗额度。它不执行浏览器交互，也不测试运行时热禁用。

真实测试保留随机临时仓库供重启检查；按输出执行 `--inspect` 只读取恢复状态。确认上一轮结果并检查测试目录后，改用 `--resume` 明确发送行评、验证测试输出并在临时仓库本地提交。不要对不受信任的路径运行。它验证后端，不代替 Desktop 端到端验收。完整验收还需要隔离构建中的真实新建、批准一次已审阅的无害命令、页面刷新、重启、行评、测试、提交、授权测试远端上的实际 PR 及禁用检查。
