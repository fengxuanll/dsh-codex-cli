# Codex CLI for DeepSeek Harness · Windows 内测版

面向 DSH 0.3.0-rc.4 和本机 Codex CLI 0.179.0。**需配套核心补丁，不能仅安装插件。** 不是 `codex exec` 或终端。每个已连接会话使用独立的 `codex app-server --stdio`，关闭后通过线程 ID 恢复。

## 接入隔离的 DSH 构建

DSH 的 `agents.setFactory` 是单例，预设本身不能选择第二个驱动。`core/patch.cjs` 只向新目录生成覆盖文件，不修改原包。对独立的同版本 DSH 构建，分别以两个包的根目录为输入：

```powershell
node core/patch.cjs 'X:\build\node_modules\@deepseek-ai\dsh-agent-loop' '.\loop-overlay'
node core/patch.cjs 'X:\build\node_modules\@deepseek-ai\dsh-api-session-controller' '.\controller-overlay'
```

把两个输出目录内的 `src` 和 `lib` 分别合入对应包，保留原包其余文件及 ESM 清单，重新构建或打包该测试版。不要直接覆盖运行中 Desktop 的 ASAR。第一个补丁保留归档拦截、收件箱、取消与原生历史，在进入模型调用前按 `codex-cli` 分流；第二个仅跳过无关 DSH 模型对 Codex 图片输入能力的判断，保留附件准入。版本、文件结构不匹配或重复打补丁会报错。

在已打补丁的独立测试版中通过「插件 → 添加插件」选择本目录（或解包后的 package 目录）。检查预设出现；无路由标记时插件不会注册预设。禁用后重新启用可继续使用原线程。未获真实 Desktop 安装、重启和卸载验证，不建议在生产配置上试用。

## 使用

1. 先用 `codex login status` 核实登录。默认查找 PATH 或 npm 安装的原生程序；可在 Host 插件配置 `cli` 指定 codex.exe 的绝对路径。需要 Git；实际推送并创建 PR 还需已登录的 GitHub CLI 与正确的 origin。
2. 新建会话，选「Codex CLI」和仓库根目录。**首次发送前**选择「工作树」输入新分支，或「导入」选择当前目录、账号的已有线程。直接发送使用现目录，共享目录没有隔离。一个线程只绑定一个会话。不要在另一个客户端同时写同一线程。
3. 在原生输入框发送、排队或停止。面板「设置」读取 Codex 可用模型、强度、版本和用量；DSH 默认模型和权限按钮不控制 Codex。执行中可立即补充指令。面板显示流式内容、命令、计划、文件变化及审批。只有本机所有者能在面板答复。审批只允许本次，可能越过沙箱；五分钟超时拒绝。重新连接时选「设置 → 重新同步」，未知结果不会自动重发。
4. 「审查」打开逐轮差异，点击代码行写行评，加入原生草稿再发送。「执行记录 → 回退对话」调用 `thread/revert`，不动文件或 DSH 审计记录。「还原文件」单独预览，HEAD、暂存区、工作树在检查点后发生变化时拒绝。选路径提交时每行一个相对文件名；留空只提交暂存区。推送并创建 PR 另行预览确认；推送成功而创建失败时先核对远端，不要盲目重复操作。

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
# DSH 提供的 Electron 和安装目录环境变量，仅当前 PowerShell 进程
$env:ELECTRON_RUN_AS_NODE='1'
& $env:DSH_NODE_EXECUTABLE core/test.cjs | Out-String
# 下两项使用真实登录、消耗额度，均不 push，遇到审批一律拒绝
$env:CODEX_LIVE_TEST='1'; node --test test/transport.test.js
node test/live.cjs
```

交互联调：在 PowerShell 7 运行下面的命令（使用与上面相同的两个目录）。默认由 DSH 打开浏览器；加 `-NoOpen` 仅输出本机入口。不要分享带登录凭证的启动链接。用 Ctrl+C 停止，再执行同一命令以复用 `X:\lab\codex-web-manual` 下的独立配置。新建会话时另选测试仓库，不要把配置目录作为工作目录。

```powershell
pwsh -NoProfile -File ./test/manual-web.ps1 -Build 'X:\build\node_modules\@deepseek-ai\dsh' -Lab 'X:\lab'
```

Web 测试通过独立 profile 三次启动同一个打过补丁的构建，验证加载、不加载、重新加载时的认证入口、页面清单及实际下发的脚本。测试探针通过原生控制器创建 Codex 和普通会话，再用同一会话 ID 验证第三次启动时的预设投影和 Agent 恢复。它不发送模型请求，不执行浏览器交互，也不测试运行时热禁用。

真实测试保留随机临时仓库供重启检查；按输出执行 `--inspect` 只读取恢复状态。确认上一轮结果并检查测试目录后，改用 `--resume` 明确发送行评、验证测试输出并在临时仓库本地提交。不要对不受信任的路径运行。它验证后端，不代替 Desktop 端到端验收。完整验收还需要隔离构建中的真实新建、批准一次已审阅的无害命令、页面刷新、重启、行评、测试、提交、授权测试远端上的实际 PR 及禁用检查。
