# DSH TermCode

[English](README.md)

**DSH TermCode**（项目名 `dsh-termcode`，命令 `dtc`）是 DeepSeek Harness（DSH）Web 的非官方终端客户端。它将定制的 OpenCode **v2.4.4** 终端界面接入正在运行的 **DSH Web 0.2.2-rc.5** Host。你可以在终端发起对话，回到 Web 继续，也可以直接从项目目录打开已有的 Web 会话。

智能体运行、模型调用、权限检查和会话存储都由 DSH 负责。TermCode 通过本地适配器转接终端界面与 Host，不会另起一套智能体引擎，也不直接写入 DSH 数据库。

![首页：选择 DSH 模型、工作模式和权限](docs/images/home.png)

![会话页：查看消息和活动详情](docs/images/session.png)

两张截图均来自隔离的测试环境。

## 从源码安装

发布前请使用源码安装。运行环境为 **Linux x64**、**Node.js >= 24.9** 和 npm。初始化需要 Bash、`curl`、`tar`、`sha256sum`、网络连接和可写的源码目录。无需同级 `dtu-minimal` 仓库，也无需全局安装 `opencode`。

使用 Git 克隆仓库，在仓库根目录链接命令并初始化：

```sh
git clone https://github.com/VectorWang2015/dsh-termcode.git
cd dsh-termcode
npm link
dtc setup
```

`npm link` 会注册 `dtc`、`dsh-termcode` 和兼容命令 `dtu-oc`。链接后请保留源码目录。如果找不到 `dtc`，请检查 `$(npm prefix -g)/bin` 是否在 `PATH` 中。

`dtc setup` 会在本地准备 Bun、指定版本的 OpenCode 源码、DSH 界面改动和相关依赖。它**不会**安装或启动 DSH Web。请另行启动 Host，并在 DSH 中配置模型服务。

## 连接与恢复会话

进入**希望 DSH 操作的项目目录**，而不是固定在 TermCode 源码目录运行。按需选择一条命令：

```sh
dtc                                       # 默认连接本机 DSH Web 的 3080 端口
dtc --attach 3080                         # 显式指定 Host 端口
dtc -s "$DSH_SESSION_ID" --cwd "$PWD"    # 恢复当前工作区的会话
```

使用最后一条命令前，将 `DSH_SESSION_ID` 设为 **DSH 中的真实会话 ID**，不要使用终端界面生成的别名，也不要额外添加 `ses_` 前缀。`--cwd` 默认为当前目录。在其他目录启动时，可用它指定会话所属的工作区根目录。

`--attach` 接受端口号或 `http://127.0.0.1:3080` 这样的回环地址。看到不回显的认证提示后，粘贴该 DSH Web Host 的启动链接或令牌。这里需要的**不是**模型服务商的 API 密钥。需要非交互认证时，可通过 `DSH_TUI_TOKEN` 仅向本次启动传入令牌。认证失败时，请核对端口，并使用对应 Host 当前有效的凭据。

**找不到会话？** 打开 **Ctrl+P → Switch session**，按 **Ctrl+A** 在当前工作区与全部工作区间切换。可按标题、会话 ID 或工作区名称搜索。列表不含已归档会话和子代理；打开其他工作区的会话不会移动它。新会话的界面别名仅在当前进程有效。

## 无需启动 TUI，直接给会话发消息

`dtc ls` 列出各工作区未归档的根会话。请使用完整 ID，不用标题或短前缀。这两个命令只需 Node 和已启动的 Host，无需 `dtc setup`。

```sh
dtc ls --json
dtc send "$DSH_SESSION_ID" "Please report your progress" --queue --json
printf '%s\n' 'Review the latest changes' | dtc send "$DSH_SESSION_ID" -
```

自动化时通过环境变量 `DSH_TUI_TOKEN` 提供认证，或加 `--token-stdin` 从标准输入读取令牌或启动链接（不能同时从标准输入读取消息）。不要把令牌放到命令行参数里。目标空闲时发起新一轮，忙时默认插话；`--queue` 则让目标在下一轮处理。命令在 Host 确认接收后退出，不等待执行完成。`[dtc send …]` 是转发标记，不是经过验证的发信人身份。Host 按用户提示处理，可能调用模型和工具，只向可信调用方提供 Host 令牌。

## 终端操作

| 目的 | 操作 |
| --- | --- |
| 新建会话 | 在首页发送第一条消息。首页选择的设置用于下一次新建会话。 |
| 发送图片 | 粘贴 PNG、JPEG、GIF 或 WebP 图片，可附上文字，按 **Enter** 发送。每条至多 20 张，合计不超过 20 MiB；还受 Host 与模型限制。 |
| 在运行中补充指令 | DSH 仍在处理时，输入补充内容并按 **Enter**，请求调整当前轮次。 |
| 切换或重命名会话 | **Ctrl+P** → **Switch session** 或 **Rename session**。 |
| 选择工作模式 | 首轮开始前使用 `/mode` 或 **Alt+M**。开始后模式锁定。 |
| 调整权限 | 使用 `/permission` 或 **Shift+Tab**。提升权限时请核对确认提示。 |
| 选择模型 | 使用 `/models`，支持的模型还可选择推理强度。DSH 可能将所选模型保存为默认值。 |
| 使用技能 | 在会话中用 `/skills` 插入技能名，补全提示后发送。 |
| 执行 Host 命令 | 在会话中用 `/dsh` 查看可用命令，核对命令与参数后确认。 |
| 查看工具活动 | 工具启动时逐条显示用途，点击可展开参数与结果预览。上下文注入仅显示来源，不显示正文。 |

## 限制与安全

- 这是实验性客户端。一次只跟踪一个会话，最多载入最近 **400 条事件**，并非完整记录。非图片附件、更早的历史及未支持的操作请使用 DSH Web。其他版本的 Host 或终端界面可能不兼容。
- 适配器只监听本机回环地址上的随机端口，每次启动生成独立密码。请勿对外暴露该端口。终端界面使用临时主目录，本地偏好不会持久化。**这并不会隔离智能体**：消息、审批和命令会影响真实的 Host 和工作区。
- 启动链接与令牌都属于敏感信息。优先使用不回显的提示输入，避免写入命令历史。不要提交凭据、运行时配置或未经检查的日志。工具预览的脱敏并不保证覆盖所有敏感内容，分享截图或终端录像前请自行检查。
- 如果发送消息或批准操作后连接中断，请先到 Web 核对会话状态，再决定是否重试，以免重复执行。

## 测试

在仓库根目录运行适配器测试：

```sh
node --test *.test.mjs
```

真实 Host 测试默认跳过。要启用它，请将环境变量 `DSH_TEST_CHECKOUT` 指向**已构建的 DSH Web 0.2.2-rc.5 源码目录**（不是在线 Host 地址），确认 `pnpm` 可用于启动 DSH，导出变量后重新运行上述命令。完成 `dtc setup` 后，还可在同一环境中用 Python 3 驱动终端，连接隔离的 Host 和本地模拟模型：

```sh
python3 integration-smoke.py
```

该冒烟测试覆盖终端输入、同轮补充指令，并通过第二个客户端核对会话标题变更。无需提供日常使用的 Web 令牌或模型服务凭据。

## 许可证

项目许可见 [LICENSE](LICENSE)，第三方软件归属及许可条款见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
