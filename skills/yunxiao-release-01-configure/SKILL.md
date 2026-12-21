---
name: yunxiao-release-01-configure
description: 初始化、更新或检查任意 Git 项目的云效发版配置、成员身份和 MR 评审人。用户提到初始化云效、配置 Token、检查 MCP 认证、切换成员、目标分支、评审人或发版配置缺失时使用。
---

# 云效发版配置

先阅读 `~/.local/share/yunxiao-release/references/release-contract.md`、`~/.local/share/yunxiao-release/references/configuration-fields.md` 和 `~/.local/share/yunxiao-release/references/mcp-capability-matrix.md`（若设置了 `XDG_DATA_HOME`，则为 `$XDG_DATA_HOME/yunxiao-release/references/`）。

所有云效 MCP 查询与配置操作均通过全局 `yunxiao-release` CLI 执行（禁止查找目标仓库同名脚本或依赖旧版插件相对路径）：

- 校验本机 CLI 与 Token：`yunxiao-release --version`、`yunxiao-release token --check`
- 查询 MCP 工具与 Schema：`yunxiao-release mcp tools --names-only`、`yunxiao-release mcp tools --name <tool>`
- 调用 MCP 工具：`yunxiao-release mcp call <tool> --json '<json>'`

## 流程

1. 确认当前目录是 Git 仓库，读取 remote 和适用的项目规则。项目尚无共享配置且当前仓库已命中用户级全局仓库配置时，直接复用全局来源，不创建 `.agents/yunxiao-release.json`；只有未命中全局仓库配置时，才询问本仓库使用“随仓库提交的完整项目配置”还是“用户级全局仓库配置”。不要同时新建两份。用户可提供任意当前会话能够读取的格式，配置流程负责规范化。
2. 读取项目共享配置、用户级 `global-defaults.json`、`global-repositories.json` 和当前 Git remote。项目共享配置存在时优先使用它；仅在项目配置未声明 `environments`（且无旧版项目级环境覆盖）时，整块回退读取该仓库全局仓库项的 `environments`；项目文件不存在时使用全局仓库项。最终配置是“全局默认 + 选中的仓库配置”，两种仓库来源及 `environments` 内部均不逐字段或递归合并。全局默认配置只允许跨仓库一致的组织级、存储和执行字段，禁止写入仓库 ID、remote、分支、评审人、发版文件、验证命令或环境步骤；工具不补组织或项目策略默认值。
3. 全局文件缺失、不完整，或用户要求导入配置时，先询问是否配置全局信息。用户可提供任意当前会话可读取的文件、目录、JSON、YAML、Markdown 表格或普通文本；读取后规范化为 `defaults` 和 `repositories`，不得要求用户转换格式。未同意配置时继续检查当前项目，并把全局缺失列入最终结果。
4. 确认本机已安装 `yunxiao-release` CLI，并运行 `yunxiao-release token --check` 与 `yunxiao-release mcp tools --names-only` 验证云效官方 MCP 连通性；调用具体工具前可用 `yunxiao-release mcp tools --name <tool>` 核对真实 Schema。
5. 缺少 `organizationId` 时通过 `yunxiao-release mcp call get_current_organization_info --json '{}'` 和 `yunxiao-release mcp call get_user_organizations --json '{}'` 查询。已有 `repositoryId` 时直接使用并核验；缺失时从标准化 remote 提取完整仓库路径，用 `yunxiao-release mcp call get_repository --json '...'` 精确核实。当前来源是全局仓库配置时，通过 `yunxiao-release migrate-global --repository-key <标准化 remote> --resolve-repository-ids --apply` 只持久化当前全局仓库项；当前来源是项目配置时，写回完整项目配置，不创建同仓库的全局项。不得从 remote 猜 ID，也不得在后续流程重复查询已经持久化的有效 ID。
   MR 目标分支、环境目标分支、提交规则、流水线及路径触发条件均从输入来源核实后显式写入仓库配置的 `environments`；工具不根据项目名称或类型推断这些值。仅合并提测使用环境 `mode: "merge-only"`、固定或正则 `branch`、唯一 `promote-branch` 步骤；目标不存在时的 `baseBranch` 必须从输入核实，不推断默认分支。读取旧配置时可保留旧字段，由兼容层转换；用户要求把已核实全局仓库配置同步到保留的项目文件时，使用 `yunxiao-release migrate-global --project <repo-root>`，不删除项目文件。
6. 检查项目成员配置和用户级 `${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/member.json`；项目配置存在时优先使用。旧 Codex `.env` 成员字段仅作为迁移期兼容读取。
7. 初始化或更新配置时，只展示一次表单，集中收集配置范围（全局默认、全局仓库、当前项目）、组织、仓库、remote、目标分支、评审人、发版文件、验证命令、环境发布，以及 `用户名称（真实名字）：`、`用户 ID：`、`飞书 ID（可选）：`。不得拆成逐项确认；发布环境及 URL 不得猜测。
8. 表单返回后统一校验所有字段。缺失或无法唯一匹配时一次性列出全部问题并停止；`feishuId` 留空时不写入，不要求输入 `tokenSource`。
9. 通过 `yunxiao-release mcp call` 调用当前用户、组织、仓库和目标分支的只读工具验证认证与配置；用户输入的 ID 必须与 `get_current_user` 返回的 `userId` 精确一致。
10. 检查评审人配置并逐个核对成员身份、组织和启用状态；名称无法唯一映射到 ID 时停止。
11. 写入前只展示摘要：配置范围、默认字段数、仓库总数、成功匹配数、待处理问题数和实际目标路径；不展示完整配置、Token、`feishuId` 或全部仓库明细。获得一次确认后，全局配置通过 stdin 交给 `yunxiao-release global apply`，项目配置通过 `yunxiao-release configure` 或完整写入项目共享配置；已命中全局仓库配置时只运行 `yunxiao-release configure --ignore-only` 将本地状态忽略规则双写到 Git 全局忽略文件（优先 `core.excludesFile`，未配置时回退 `${XDG_CONFIG_HOME:-~/.config}/git/ignore`）与项目 `.gitignore`（保留项目原有规则，不创建 `.agents/yunxiao-release.json`）；不得同时创建项目配置和同仓库的全局仓库项。用户级成员配置通过 stdin 交给 `yunxiao-release member` 安全写入。
12. `tokenSource` 固定视为 `environment`，不写入新配置；旧项目文件存在该字段时忽略。
13. 输出配置来源、写入摘要、当前仓库匹配结果、项目配置状态、成员与权限验证结果；不得回显完整导入内容或敏感原值。工具不自动迁移或删除项目配置；只有用户明确要求迁移并确认全局条目完整后，才移除原项目共享配置。

## 全局配置校验与同步

- 每次执行本配置 skill，先运行 `yunxiao-release global --check`；该命令校验全部全局仓库配置。发现任何错误时先报告并停止写入。
- 校验本机配置后检查远端一致性。远端仓库、固定 ref 和 `global-defaults.json`、`global-repositories.json` 路径必须来自已登记来源信息或本轮明确输入；来源缺失时询问用户，不猜测。远端文件先取到临时目录，再用临时 `XDG_CONFIG_HOME` 执行 `yunxiao-release global --check`，校验失败则停止。
- 将远端和本机 JSON 规范化后比较；一致则继续，不一致时仅展示差异摘要并询问是否以远端配置替换本机全局配置。用户明确同意后，才用 `yunxiao-release global apply` 和 `mode: replace` 更新；拒绝或任何读取、校验错误都不得更改本机配置。更新后重新运行本机 `yunxiao-release global --check`。
- 远端仅存共享配置。Token、用户级 `member.json` 和个人 `feishuId` 必须留在本机；不得读取或回显 Token，不得将成员文件或个人飞书 ID 上传远端。

## 安全规则

- 不读取、打印或写入 Token 原文。
- 用户输入的用户 ID 只是待核对值，未通过 `get_current_user` 精确匹配前不得写入任何存储。
- 缺少 Token、Token 过期或被撤销时，让用户在终端运行 `yunxiao-release token` 安全写入 `~/.config/yunxiao-release/credentials.env`，不要要求手工编辑凭据文件。
- 只读调用不能证明写权限；将权限分为“已验证”“未验证”“缺失”，不得推断。
- 组织成员查询不能证明代码库权限。评审人白名单必须由用户确认；当前 MCP 无法自动生成“全部有代码库权限的成员”。
- 401、403、身份不匹配或仓库不可见时停止并给出不含认证数据的修复方法。
