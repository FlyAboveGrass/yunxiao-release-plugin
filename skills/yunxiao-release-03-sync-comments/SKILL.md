---
name: yunxiao-release-03-sync-comments
description: 可选地同步当前云效 MR 的全局评论、行内评论和回复，并生成可重复更新的临时评论文档。用户要求同步 MR 评论、查看 Review 意见或刷新评论状态时使用。
---

# 同步云效 MR 评论

先阅读 `~/.local/share/yunxiao-release/references/release-contract.md` 和 `~/.local/share/yunxiao-release/references/mcp-capability-matrix.md`。未要求 Review 时不要自动运行。

所有云效 MCP 调用均通过 `yunxiao-release mcp call <tool> --json '<json>'` 执行，核对真实 Schema 使用 `yunxiao-release mcp tools --name <tool>`；本地 MR 状态通过 `yunxiao-release state` 读取。

## 流程

1. 运行 `yunxiao-release state current <repo-root> <source-branch>` 从运行状态定位当前分支最新 MR，并通过 `yunxiao-release mcp call get_change_request` 校验仓库、分支、MR ID 和链接。
2. 通过 `yunxiao-release mcp call list_change_request_patch_sets` 获取全部 patch sets，确定评论查询所需的真实版本标识。
3. 通过 `yunxiao-release mcp call list_change_request_comments` 分别查询全局/行内、未解决/已解决评论；只使用 `yunxiao-release mcp tools --name list_change_request_comments` 返回的真实 Schema 支持的筛选参数。
4. 检查分页、游标、数量和截断信息。无法证明完整读取时停止，不覆盖旧评论文档。
5. 按评论唯一 ID 合并回复关系和状态，重复执行时更新原条目，不重复追加。
6. 写入共享配置的 `commentsFile`，保留 MR、同步时间、文件、行号、原文、作者、状态和讨论 ID。
7. 将 Agent 分析、计划修改、实际修改和验证结果保留为可更新字段。
8. 保留已有“执行记录”，不得因评论重新同步而删除已记录的 commit、push 或回复；评论状态只能读取和记录，禁止传入 `resolved` 修改。
9. 输出评论同步完整性、未解决评论数量和阻塞项摘要。

## 输出分区

- 待处理评论
- 已处理但等待确认
- 已解决评论
- 执行记录

评论文档不得提交，不得包含 Token。评论无法对应代码、要求冲突或返回不完整时进入 `blocked`。

本 skill 只同步评论及其状态，不解决或重开评论；如需更新评论内容不得传入 `resolved`，评论提出人负责解决评论。回复评论使用 `yunxiao-release mcp call create_change_request_comment` 并传入 `parent_comment_biz_id`。
