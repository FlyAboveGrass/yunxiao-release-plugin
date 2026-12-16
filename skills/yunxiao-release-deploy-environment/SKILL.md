---
name: yunxiao-release-deploy-environment
description: 将当前单个 Git 仓库发布到指定测试环境，或在完成 MR 合并前准备后返回生产环境人工发布入口。用户要求发布当前仓库、发布单个项目、推送测试分支、触发构建、发布线上或打开生产发布页面时使用；两个及以上仓库使用 yunxiao-release-deploy-multi-repository。
---

# 云效环境发布

先阅读 `~/.local/share/yunxiao-release/references/release-contract.md`。本 Skill 不合并 MR，也不自动执行生产发布。

## 流程

1. 仅在用户明确要求执行发布时继续；询问发布方式、查看配置或排查问题不触发发布。先确认用户要发布测试环境还是正式环境；不得仅凭“发版”“上线”“发布”等词猜测环境。
2. 用户意图是正式环境时，先执行 `yunxiao-release-05-finalize` 的全部要求，按配置更新版本号和发版公告并完成合并前准备。每次根据当前 Git、MR 和远端状态重新校验；已满足时不重复修改或提交。合并前准备未完成时停止，不返回生产发布入口。
3. 正式环境的合并前准备完成后，通过 `yunxiao-release config get --repo <repo-root> --field environments` 读取“全局默认 +（项目配置或全局仓库配置）”并规范化后的有效 `environments`；项目配置文件可以不存在，存在时优先使用项目配置，仅在项目配置缺省 `environments`（且无旧版项目级环境覆盖）时整块回退该仓库全局仓库项的 `environments`（不做环境内合并）。该环境缺失时，到此结束并说明未配置生产发布入口；不执行环境发布命令，也不要求补充配置。旧 `testDeployments` 由兼容层转换，不作为新的配置模型。
4. 测试环境请求同样读取规范化后的 `environments`。用户明确环境时按键精确匹配；未明确且无法唯一匹配时展示候选并只让用户选择一个，禁止猜测。正式环境请求也必须匹配唯一的 `manual-link` 步骤，不能根据环境名称猜测。
5. 使用全局 CLI 执行预检：`yunxiao-release deploy --dry-run <repo-root> <environment>`。禁止查找或执行目标仓库中的同名脚本。
6. 预检返回 `mode=manual` 时，只输出 `[打开 <environment> 发布页面](<webUrl>)`。不调用 webhook，不自动打开浏览器，不要求副作用确认。
7. 预检返回 `mode=automatic-pipeline` 或 `mode=automatic-webhook` 时，输出 source、配置的远端源分支、测试目标分支、push 和触发方式后直接执行 `yunxiao-release deploy <repo-root> <environment>`，不再要求确认。命令负责拉取配置的远端分支、将其合入当前分支、通过临时 worktree 更新测试分支、非强制推送、验证远端提交、通过统一 Planner/Executor 触发 pipeline 或 webhook，并清理 worktree。
8. 预检返回 `mode=merge-only` 时，展示当前分支与源提交、解析后的测试目标分支、是否新建目标分支及创建基线、非强制推送目标，然后直接执行 `yunxiao-release deploy <repo-root> <environment>`。只在临时 detached worktree 中合并当前 HEAD 并推送；目标已存在时以远端目标为起点，不存在时使用显式 `baseBranch`。不向当前开发分支合入任何代码，不触发 pipeline 或 webhook。
9. 成功时输出环境、源提交、远端测试提交和可选流水线链接。失败时原样区分合并、推送、清理和“代码已推送，但构建未触发”，不得宣称回滚远端。

## 约束

- 每次只处理一个环境；不得批量发布。
- 自动发布要求工作区干净。pipeline/webhook 模式当前分支不能是 MR 目标分支或测试目标分支；merge-only 模式当前分支不能与解析后的测试目标分支相同。
- `merge-only` 仅用于单仓发布；保留当前开发分支、HEAD 和工作区内容，只发布已提交代码。分支名、正则未匹配或缺失创建基线时停止，不猜测分支。
- 生产环境只提供人工入口；返回入口前必须完成合并前准备，MR 是否已合并仍由现有 MR 流程和用户确认。
- 不输出 `feishuId`，不读取或打印 Token。
