#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(realpathSync(fileURLToPath(import.meta.url))), '..');
const scriptsDir = resolve(repositoryRoot, 'scripts');
const packageVersion = JSON.parse(readFileSync(resolve(repositoryRoot, 'package.json'), 'utf8')).version;

const printHelp = () => {
  console.log(`yunxiao-release v${packageVersion}

Usage:
  yunxiao-release --version                                  查看版本号
  yunxiao-release --help                                     查看帮助
  yunxiao-release mcp tools [--name <tool>] [--names-only]   列出云效官方 MCP 工具与 Schema
  yunxiao-release mcp call <tool> [--json '<json>' | --json-file <path|->]  调用云效官方 MCP 工具
  yunxiao-release token [--check]                            配置或检查全局 Token
  yunxiao-release member                                     通过 stdin 写入用户级成员配置
  yunxiao-release configure [--ignore-only]                  初始化项目配置或双写全局与项目 Git 忽略规则
  yunxiao-release global [--init|--check|apply]              初始化、检查或写入全局配置
  yunxiao-release migrate-global <args>                      迁移并核实拆分全局配置
  yunxiao-release state <check|upsert|current> <args>        检查或读写 MR 运行状态
  yunxiao-release deploy [--dry-run] <repo-root> <env>       单仓库环境发布预检或执行
  yunxiao-release config <get|has-client-stage|needs-client> <args>  查询规范化后的项目发布配置
  yunxiao-release fat-flow <args>                            执行多仓库 FAT 环境发布
  yunxiao-release clean-legacy [--dry-run]                   清理旧版 Codex / Claude 插件残留
  yunxiao-release install [args]                             安装或升级 CLI 与共享 Skills
  yunxiao-release uninstall                                  卸载 CLI 与共享 Skills（保留全局配置与 Token）`);
};

const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: process.cwd(), stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
};

// 统一 CLI 路由到内置脚本，屏蔽运行目录位置，供所有 Agent 与用户共用。
const main = () => {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    printHelp();
    return;
  }
  if (command === '--version' || command === '-v' || command === 'version') {
    console.log(packageVersion);
    return;
  }
  const nodeRoutes = {
    mcp: 'yunxiao-mcp-client.mjs',
    token: 'configure-token.mjs',
    member: 'configure-member.mjs',
    configure: 'configure-project.mjs',
    global: 'configure-global.mjs',
    'migrate-global': 'migrate-global-config.mjs',
    state: 'release-state.mjs',
    deploy: 'deploy-environment.mjs',
    config: 'release-configuration-cli.mjs',
    'clean-legacy': 'clean-legacy-plugins.mjs',
  };
  if (Object.hasOwn(nodeRoutes, command)) {
    run(process.execPath, [resolve(scriptsDir, nodeRoutes[command]), ...args]);
    return;
  }
  if (command === 'fat-flow') {
    run('bash', [resolve(scriptsDir, 'fat-flow/run-full-fat-flow-deploy.sh'), ...args]);
    return;
  }
  if (command === 'install') {
    run('bash', [resolve(repositoryRoot, 'install.sh'), ...args]);
    return;
  }
  if (command === 'uninstall') {
    run('bash', [resolve(repositoryRoot, 'install.sh'), '--uninstall', ...args]);
    return;
  }
  throw new Error(`未知命令: ${command}`);
};

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
