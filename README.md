# Yunxiao Release (`v1.0.1`)

跨端通用的阿里云云效单 MR 与环境发布 **CLI + 共享 Skills** 工具集，原生支持 **Codex、Gemini / Antigravity、Claude Code 和 Orca**，零第三方依赖（纯 Node.js 20+）。

源码地址：<https://github.com/FlyAboveGrass/yunxiao-release-plugin>

---

## v1.0.0 Breaking Change 说明

`1.0.0` 彻底移除了 Codex / Claude 双端私有插件壳（`.codex-plugin`、`.claude-plugin`、`.mcp.json`、`marketplace.json`）及各宿主单独注册 MCP Server 的机制，统一升级为 **全局 CLI (`yunxiao-release`) + `~/.agents/skills/` 共享 Skills** 模式：

- **零 MCP 客户端配置**：`yunxiao-release mcp` 内置一次性官方 MCP 客户端（自动完成 `initialize` → `notifications/initialized` → `tools/list` / `tools/call` 握手并输出干净 JSON），任意支持 Shell 的 Agent 均可直接调用。
- **跨端共享同一套 Skills**：全部 7 个 `yunxiao-release-*` Skills 统一安装至 `~/.agents/skills/`（若检测到 `~/.claude` 或 `$CLAUDE_CONFIG_DIR` 目录存在，自动创建 `skills/` 并建立软链同步），Codex、Gemini / Antigravity、Claude Code、Orca 共用同一份工具与文档。
- **零重新配置平滑升级**：完全兼容既有本机配置与凭据路径（`~/.config/yunxiao-release/credentials.env`、`global-defaults.json`、`global-repositories.json`、`member.json` 以及项目级 `.agents/yunxiao-release.json` / `.codex/yunxiao-release.json`），老用户无需重配 Token 或仓库配置。

---

## 能力边界

- 支持任意云效组织、代码库、Git remote 和目标分支。
- 创建当前分支的单个 MR；已有开启中 MR 时停止，可选同步并处理 Review 评论、更新版本文件和发版公告。
- 按项目/全局配置发布测试分支并触发流水线或 Webhook，支持单仓 `merge-only` 隔离合入提测，以及多仓前后端 FAT 联动发布。
- 正式环境发布前强制核验合并前准备，并返回人工发布入口。
- 不合并 MR，也不绕过审批、流水线、冲突或保护分支。

---

## 安装与迁移

前置条件：Git、Node.js 20+（多仓 FAT 流水线编排另需 Python 3），以及云效个人访问令牌（获取地址：<https://account-devops.aliyun.com/settings/personalAccessToken>）。

### 新成员一键安装

```bash
curl -fsSL https://raw.githubusercontent.com/FlyAboveGrass/yunxiao-release-plugin/main/install.sh | bash
```

或者克隆仓库后从本地安装：

```bash
git clone https://github.com/FlyAboveGrass/yunxiao-release-plugin.git
bash yunxiao-release-plugin/install.sh
```

安装完成后：

1. 若 `~/.local/bin` 不在 `PATH` 中，按安装输出提示将其加入 `~/.zshrc` 或 `~/.bashrc`：
   ```bash
   export PATH="$HOME/.local/bin:$PATH"
   ```
2. 配置云效个人访问令牌（安全写入 `~/.config/yunxiao-release/credentials.env`，权限 `600`）：
   ```bash
   yunxiao-release token
   ```
3. 验证安装与连通性：
   ```bash
   yunxiao-release --version
   yunxiao-release token --check
   yunxiao-release mcp call get_current_user --json '{}'
   ```

### 老用户（0.x 插件版）清理旧插件并升级到 1.0.0

使用 `--clean-legacy` 一次完成**清理旧版 Codex / Claude 插件残留 + 安装 1.0.0 CLI 与共享 Skills**（**绝不删除** `~/.config/yunxiao-release/` 下的 Token、成员与全局仓库配置）：

```bash
curl -fsSL https://raw.githubusercontent.com/FlyAboveGrass/yunxiao-release-plugin/main/install.sh | bash -s -- --clean-legacy
```

本地仓库目录安装同样支持：

```bash
bash install.sh --clean-legacy
```

`--clean-legacy` 会安全执行：

- **Codex**：从 `~/.codex/config.toml` 移除 `[marketplaces.yunxiao-release-community]`、`[plugins."yunxiao-release@yunxiao-release-community"*]`、`[plugins."yunxiao-release@personal"*]` 配置段，并删除 `~/.codex/plugins/cache/yunxiao-release-community`（及 `personal/yunxiao-release`）。
- **Claude Code**：清理 `~/.claude/settings.json`、`~/.claude/plugins/installed_plugins.json`、`~/.claude/plugins/known_marketplaces.json` 中对应条目，并删除 `~/.claude/plugins/cache/yunxiao-release-community` 与 `~/.claude/plugins/marketplaces/yunxiao-release-community`。
- **保留用户数据**：`~/.config/yunxiao-release/` 完整保留，升级后可直接运行 `yunxiao-release mcp call get_current_user --json '{}'` 验证。

### 直接发给 AI 的一键安装 / 迁移提示词

将下面这段话直接发给 **Codex / Gemini / Antigravity / Claude Code / Orca** 即可自动完成安装或从 0.x 迁移：

```text
请帮我把本机安装/升级到 yunxiao-release 1.0.0（CLI + 共享 Skills 模式）：
1. 执行 `curl -fsSL https://raw.githubusercontent.com/FlyAboveGrass/yunxiao-release-plugin/main/install.sh | bash -s -- --clean-legacy`（切勿删除 `~/.config/yunxiao-release/` 下的任何配置文件或 Token）。
2. 检查 `~/.local/bin` 是否已在 PATH 中；如果不在，告诉我需要添加到 shell 配置的 export 命令。
3. 验证 `command -v yunxiao-release`、`yunxiao-release --version`、`~/.agents/skills/yunxiao-release-*`（7 个 Skill）以及（如果存在 `~/.claude/skills`）其软链是否就绪。
4. 运行 `yunxiao-release token --check`：
   - 如果已配置 Token，执行只读验证 `yunxiao-release mcp call get_current_user --json '{}'` 确认远端连通（汇报时严禁输出任何 Token 原文）。
   - 如果未配置 Token，提示我自行在终端运行 `yunxiao-release token` 完成配置。
```

---

## CLI 命令一览

```bash
yunxiao-release --version                                         # 查看版本号
yunxiao-release --help                                            # 查看帮助
yunxiao-release mcp tools [--name <tool>] [--names-only] [--raw]  # 列出云效官方 MCP 工具或单个工具 Schema
yunxiao-release mcp call <tool> [--json '<json>' | --json-file <path|->] [--raw]  # 调用官方 MCP 工具
yunxiao-release token [--check]                                   # 配置或检查全局 Token
yunxiao-release member                                            # 通过 stdin 写入用户级成员配置
yunxiao-release configure [--ignore-only]                         # 初始化项目配置或仅双写全局与项目 Git 忽略规则
yunxiao-release global [--init|--check|apply]                     # 初始化、校验或写入全局配置
yunxiao-release migrate-global <args>                             # 迁移并核实拆分全局配置
yunxiao-release state <check|upsert|current> <args>               # 检查或读写 MR 运行状态
yunxiao-release deploy [--dry-run] <repo-root> <environment>      # 单仓库环境发布预检或执行
yunxiao-release config <get|has-client-stage|needs-client> <args> # 查询规范化后的发布配置
yunxiao-release fat-flow <args>                                   # 执行多仓库 FAT 环境发布
yunxiao-release clean-legacy [--dry-run]                          # 清理旧版 Codex / Claude 插件残留
yunxiao-release install [args]                                    # 重新安装或升级
yunxiao-release uninstall                                         # 卸载 CLI 与共享 Skills（保留配置）
```

---

## 共享 Skills 使用方式

发版步骤 Skill 使用 `01–05` 编号辅助排序和识别；环境发布不使用编号。测试环境发布可独立调用；正式环境发布必须先完成 `05` 合并前准备。

| 编号 | 操作 | Codex | Gemini / Antigravity / Orca / Claude Code | 用途 |
|---|---|---|---|---|
| 01 | 配置项目 | `$yunxiao-release-01-configure` | `/yunxiao-release-01-configure` | 初始化或检查项目配置、成员身份、MCP 认证和评审人。 |
| 02 | 云效 MR 创建 | `$yunxiao-release-02-prepare-mr` | `/yunxiao-release-02-prepare-mr` | 验证当前分支并创建 MR；已有开启中 MR 时停止。 |
| 03 | 同步评论 | `$yunxiao-release-03-sync-comments` | `/yunxiao-release-03-sync-comments` | 完整同步当前 MR 的全局评论、行内评论和回复。 |
| 04 | 处理评论 | `$yunxiao-release-04-fix-review-comments` | `/yunxiao-release-04-fix-review-comments` | 分析未解决评论，修复、推送并回复；不解决评论。 |
| 05 | 云效 MR 合并前准备 | `$yunxiao-release-05-finalize` | `/yunxiao-release-05-finalize` | 按配置更新版本号、发版资料，验证并推送到同一 MR，等待人工合并。 |
| — | 单仓库环境发布 | `$yunxiao-release-deploy-environment` | `/yunxiao-release-deploy-environment` | 发布当前单个仓库到指定环境，或返回其生产环境人工发布入口。 |
| — | 多仓库 FAT 发布 | `$yunxiao-release-deploy-multi-repository` | `/yunxiao-release-deploy-multi-repository` | 编排两个及以上仓库的分支推进及前后端 FAT 流水线。 |

---

## 配置模型与文件位置

仓库配置以项目配置优先：项目 `.agents/yunxiao-release.json` 存在时使用项目配置，项目文件不存在时使用全局仓库配置；仅当项目配置缺省 `environments`（且无旧版项目级环境覆盖）时，整块回退读取全局同仓库项的 `environments`，其余项目字段仍以项目配置为准。最终配置是“全局默认 + 选中的仓库配置”，项目配置与全局仓库配置以及 `environments` 内部都不做逐字段或递归合并。

详细字段定义与兼容规则见：

- [发版契约](references/release-contract.md)
- [配置字段](references/configuration-fields.md)
- [MCP 能力矩阵](references/mcp-capability-matrix.md)

用户级文件位置（`${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/`）：

- `credentials.env`：云效访问令牌（`YUNXIAO_ACCESS_TOKEN=...`，权限 `600`）
- `member.json`：用户级成员身份（`displayName`、`userId`、可选 `feishuId`）
- `global-defaults.json`：跨仓库一致的组织级、存储路径和执行参数
- `global-repositories.json`：按标准化 Git remote 区分的仓库配置

项目级文件位置：

- `.agents/yunxiao-release.json`：随仓库提交的共享配置（兼容读取旧 `.codex/yunxiao-release.json`）
- `.agents/yunxiao-release.local.json`：项目级成员身份覆盖（双写 Git 全局忽略与项目 `.gitignore`）
- `.agents/runtime/yunxiao-release-mr.json`：MR 运行状态（双写 Git 全局忽略与项目 `.gitignore`）
- `.agents/runtime/yunxiao-release-comments.md`：MR 评论工作文档（双写 Git 全局忽略与项目 `.gitignore`）

运行时与安装文件位置：

- `~/.local/share/yunxiao-release/`：CLI 运行时脚本、Skills 源与参考文档
- `~/.local/bin/yunxiao-release`：全局可执行软链
- `~/.agents/skills/yunxiao-release-*`：7 个共享 Skills
- `~/.claude/skills/yunxiao-release-*`：检测到 `~/.claude`（或 `$CLAUDE_CONFIG_DIR`）存在时自动创建的软链

---

## 更新与卸载

### 更新到最新版

重新执行安装命令即可覆盖升级（保留 `~/.config/yunxiao-release/`）：

```bash
curl -fsSL https://raw.githubusercontent.com/FlyAboveGrass/yunxiao-release-plugin/main/install.sh | bash
```

### 卸载

```bash
yunxiao-release uninstall
```

或使用远端脚本卸载：

```bash
curl -fsSL https://raw.githubusercontent.com/FlyAboveGrass/yunxiao-release-plugin/main/install.sh | bash -s -- --uninstall
```

卸载会移除 `~/.local/share/yunxiao-release`、`~/.local/bin/yunxiao-release`、`~/.agents/skills/yunxiao-release-*` 以及 `~/.claude/skills/yunxiao-release-*`，**不会删除** `~/.config/yunxiao-release/` 或任何项目配置文件。

---

## 常见问题

### `yunxiao-release: command not found`

确认 `~/.local/bin` 已加入 `PATH` 并重新加载终端：

```bash
export PATH="$HOME/.local/bin:$PATH"
command -v yunxiao-release
```

### Token 配置后仍返回 401/403

重新运行 `yunxiao-release token` 更新个人访问令牌，并确认令牌具备目标组织、代码库或流水线所需权限。

### `allRequirementsPass` 为 `false`

表示云效仍有审批、流水线、分支保护或其他门禁，需先在云效页面满足后人工合并。

## 运行限制

- 安装脚本支持 macOS、Linux 和 WSL，暂不支持原生 Windows PowerShell。
- 运行时依赖 Node.js 20+、Git 和阿里云云效官方 MCP（多仓流水线编排另需 Python 3）。

## 许可证

本项目采用 [MIT License](LICENSE)。
