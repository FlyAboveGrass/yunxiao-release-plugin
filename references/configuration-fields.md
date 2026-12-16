# 云效发版配置字段

本文是配置字段的维护入口。工具代码只负责校验和执行，不内置组织、仓库、分支、项目类型或流水线映射。

## 配置来源与选择规则

| 来源 | 路径 | 作用 |
|---|---|---|
| 全局默认 | `${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/global-defaults.json` | 跨仓库一致的组织、存储路径和执行参数 |
| 全局仓库 | `${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/global-repositories.json` | 没有项目配置时使用的完整仓库配置；项目配置缺省 `environments` 时也作为 `environments` 整块回退来源 |
| 项目配置 | `.agents/yunxiao-release.json` | 存在时优先于该仓库的全局仓库配置（缺省 `environments` 时仅 `environments` 整块回退全局同仓库项） |

解析规则是 `全局默认 + (项目配置或全局仓库配置)`。项目配置存在时其余字段必须自包含，仅当未声明 `environments`（且无旧版项目级 `testDeployments` / `fatFlow` 覆盖）时，整块回退读取全局同仓库项的 `environments`；项目配置显式声明 `environments` 时完全以项目配置为准。项目配置与全局仓库配置以及 `environments` 内部都不做逐字段或递归合并，对象和数组也不做深合并。

## 全局默认字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `schemaVersion` | `1` | 是 | 文件格式版本，不进入运行 Profile |
| `organizationId` | string | 是 | 云效组织 ID |
| `localConfigFile` | string | 是 | 项目成员身份文件的项目内相对路径 |
| `runtimeFile` | string | 是 | MR 状态文件的项目内相对路径 |
| `commentsFile` | string | 是 | MR 评论工作文件的项目内相对路径 |
| `releaseExecution` | object | 有 pipeline 时 | 流水线轮询和各阶段等待参数 |

全局默认禁止仓库 ID、remote、分支、评审人、版本文件、验证命令和环境发布步骤。

## 完整仓库配置字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `organizationId` | string | 条件必填 | 项目配置需脱离全局使用时提供；否则可由全局默认提供 |
| `repositoryId` | string | MR 流程必填 | 云效代码库数字 ID；已有值直接使用，缺失时配置流程按 remote 查询、核实并持久化 |
| `remoteName` | string | 是 | Git remote 名称，例如 `origin` |
| `targetBranch` | string | 是 | MR 目标分支，不是环境分支 |
| `reviewerMode` | `ask\|fixed` | 是 | 评审人选择方式 |
| `reviewerUserIds` | string[] | 是 | 评审人用户 ID 白名单 |
| `versionFile` | string\|null | 是 | 合并前更新的版本文件；`null` 表示跳过 |
| `announcementFile` | string\|null | 是 | 发版公告文件；`null` 表示跳过 |
| `localConfigFile` | string | 条件必填 | 项目内相对路径；可由全局默认提供 |
| `runtimeFile` | string | 条件必填 | 项目内相对路径；可由全局默认提供 |
| `commentsFile` | string | 条件必填 | 项目内相对路径；可由全局默认提供 |
| `validationCommands` | string[] | 是 | 创建 MR 和合并前准备执行的非空命令列表 |
| `commitMessagePattern` | string | 否 | Git 提交信息正则规则；未配置或为空时，FAT 发布跳过提交信息校验 |
| `environments` | object | 否 | 以环境名为键的发布配置；项目配置缺省时整块回退全局同仓库项（不合并） |
| `releaseExecution` | object | 否 | 项目文件需要脱离全局配置独立工作时提供；同一次多仓发布中必须完全一致 |

`repositoryId` 缺失不阻止只使用 Git 和流水线的 FAT 发布，但创建、查询或维护 MR 前必须解析成功。
全局仓库条目通常复用全局默认的 `releaseExecution`；随仓库提交的完整项目配置可复制该字段，保证其他使用者没有全局配置时也能执行。多仓计划发现执行参数不一致时会在触发前拒绝执行。

## `environments`

环境名没有内置枚举。`fat`、`uat`、`production` 和其他名称均由配置决定。发布命令通过 `--environment fat` 或 `--environment uat` 选择 `environments` 的键；流水线参数 `params.envs.envName` 是独立业务参数，必须分别填写项目流水线约定的值，不能用同一个 `default` 替代环境区分。

```json
{
  "fat": {
    "branch": "develop",
    "steps": [
      { "type": "promote-branch" },
      {
        "type": "pipeline",
        "stage": "frontend-client-deploy",
        "pipelineName": "前端 FAT",
        "pipelineId": "100",
        "params": { "envs": { "branch": "develop", "project": "web", "envName": "default" } }
      }
    ]
  }
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `branch` | string\|object\|null | 环境目标分支；`merge-only` 还支持 `{ pattern, replacement }` 正则规则；纯人工入口为 `null` |
| `steps` | object[] | 按顺序声明的环境动作 |
| `mode` | string | 可选；`merge-only` 表示仅隔离合并与推送；不填时保持原有发布行为 |
| `baseBranch` | string | 仅 `merge-only` 使用，远端目标分支不存在时必须提供的远端创建基线 |

### 仅合并代码提测

在 `environments` 的环境项设置 `mode: "merge-only"`，`steps` 只允许一个 `promote-branch`。固定分支示例：

```json
{
  "fat": {
    "mode": "merge-only",
    "branch": "fat",
    "baseBranch": "main",
    "steps": [{ "type": "promote-branch" }]
  }
}
```

正则替换分支示例：

```json
{
  "fat": {
    "mode": "merge-only",
    "branch": { "pattern": "^(?:dev|feature)/(.*)$", "replacement": "release/$1" },
    "baseBranch": "main",
    "steps": [{ "type": "promote-branch" }]
  }
}
```

`dev/xxx` 或 `feature/xxx` 得到 `release/xxx`；将 `replacement` 改为 `$1` 得到 `xxx`。`pattern` 是不带 `/.../` 定界符的 JavaScript 正则，`replacement` 使用 JavaScript 替换语法。未匹配、结果无效或结果与当前分支相同时停止。

远端目标分支已存在时以它为起点；不存在时从显式配置的远端 `baseBranch` 创建。示例中的 `main` 必须换成项目确认的基线；工具不推断默认分支，也不使用同名本地分支覆盖远端。合并在临时 detached worktree 中完成，推送创建或更新远端目标分支，不保留本地目标分支。该模式不修改当前开发 HEAD 或文件、不触发流水线或 webhook，只发布已提交代码，仍要求工作区干净。成功与失败均清理 worktree；冲突或推送失败时停止并报告。仅支持单仓 `yunxiao-release deploy`，多仓编排会拒绝执行。

## Step 字段

### `promote-branch`

在环境分支合入当前发布代码并非强制推送。pipeline/webhook 模式先把 MR 目标分支合入当前分支；`merge-only` 模式直接在隔离 worktree 合入当前 HEAD。

```json
{ "type": "promote-branch" }
```

### `pipeline`

```json
{
  "type": "pipeline",
  "stage": "backend-server-deploy",
  "pipelineName": "服务端 FAT",
  "pipelineId": "200",
  "params": { "envs": {} },
  "when": { "changedPaths": ["client/"] }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---:|---|
| `stage` | string | 是 | `frontend-client-deploy`、`backend-client-package` 或 `backend-server-deploy` |
| `pipelineName` | string | 是 | 展示和诊断名称 |
| `pipelineId` | string | 是 | 云效流水线 ID |
| `params` | object | 是 | 传给云效流水线 API 的参数 |
| `when.changedPaths` | string[] | 否 | 仅在指定路径前缀有改动时执行；`when` 不接受其他字段 |
| `candidates` | object[] | 否 | 等价流水线候选；Planner 按当前计划负载选择一个 |

同一个项目、同一个环境、同一实际流水线只能选择 `pipeline` 或 `webhook` 一种触发方式。需要查询结果、超时控制或多仓编排时使用 `pipeline`。

### `webhook`

```json
{ "type": "webhook", "hookUrl": "https://example.com/hook", "webUrl": "https://example.com/run" }
```

仅用于无法通过 Pipeline API 执行的系统。`hookUrl` 用于触发；可选 `webUrl` 用于查看。

### `manual-link`

```json
{ "type": "manual-link", "webUrl": "https://example.com/production" }
```

只返回人工发布入口，不修改环境分支或触发流水线。

## `releaseExecution`

```json
{
  "pollIntervalSeconds": 10,
  "stages": {
    "frontend-client-deploy": { "initialWaitSeconds": 0, "timeoutSeconds": 1800 },
    "backend-client-package": { "initialWaitSeconds": 60, "timeoutSeconds": 600 },
    "backend-server-deploy": { "initialWaitSeconds": 0, "timeoutSeconds": 1800 }
  }
}
```

`pollIntervalSeconds` 是流水线状态查询间隔。每个实际使用的 pipeline stage 必须提供 `timeoutSeconds`；`initialWaitSeconds` 缺省为 `0`。

## 成员与凭据

成员配置位于项目 `localConfigFile` 或用户级 `${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/member.json`，字段为 `displayName`、`userId` 和可选 `feishuId`。项目成员配置优先。

Token 固定存放在 `${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/credentials.env` 的 `YUNXIAO_ACCESS_TOKEN`，不进入上述 JSON、Git 或日志。

## 向后兼容

读取边界继续接受 `testDeployments`、旧 `fatFlow`、`projectType`、`fatTargetBranch`、`clientDetection`、旧阶段名 `frontend-deploy`/`client-package`/`server-deploy` 和旧 `releaseExecution` 字段。规范化后的 Profile 与新写入配置只使用本文格式。
