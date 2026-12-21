#!/usr/bin/env node

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repositoryRoot = resolve(scriptsDir, '..');
const publicCli = resolve(repositoryRoot, 'bin/yunxiao-release.mjs');
const expectedVersion = JSON.parse(readFileSync(resolve(repositoryRoot, 'package.json'), 'utf8')).version;

// 通过目录与可执行软链启动真实 CLI，覆盖 macOS /var 与 /private/var 路径不一致及全部子命令路由。
const run = () => {
  const rootDir = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-cli-'));
  const aliasDir = resolve(rootDir, 'scripts-alias');
  const cliSymlink = resolve(rootDir, 'yunxiao-release');
  const projectDir = resolve(rootDir, 'project');
  const codexHome = resolve(rootDir, 'codex-home');
  const xdgConfigHome = resolve(rootDir, 'xdg-config');
  symlinkSync(scriptsDir, aliasDir, 'dir');
  symlinkSync(publicCli, cliSymlink, 'file');
  execFileSync('git', ['init', projectDir], { stdio: 'ignore' });

  try {
    const versionResult = spawnSync('node', [cliSymlink, '--version'], { encoding: 'utf8' });
    assert.equal(versionResult.status, 0, versionResult.stderr);
    assert.equal(versionResult.stdout.trim(), expectedVersion);

    const bareResult = spawnSync('node', [cliSymlink], { encoding: 'utf8' });
    assert.equal(bareResult.status, 0, bareResult.stderr);
    assert.match(bareResult.stdout, /yunxiao-release mcp tools/);

    const helpResult = spawnSync('node', [cliSymlink, '--help'], { encoding: 'utf8' });
    assert.equal(helpResult.status, 0, helpResult.stderr);
    assert.match(helpResult.stdout, /yunxiao-release configure/);
    assert.match(helpResult.stdout, /yunxiao-release deploy/);
    assert.match(helpResult.stdout, /yunxiao-release state/);

    const mcpHelpResult = spawnSync('node', [cliSymlink, 'mcp', '--help'], { encoding: 'utf8' });
    assert.equal(mcpHelpResult.status, 0, mcpHelpResult.stderr);
    assert.match(mcpHelpResult.stdout, /yunxiao-release mcp call/);

    const unknownResult = spawnSync('node', [cliSymlink, 'nonexistent-subcommand'], { encoding: 'utf8' });
    assert.equal(unknownResult.status, 1);
    assert.match(unknownResult.stderr, /未知命令/);

    const projectResult = spawnSync('node', [resolve(aliasDir, 'configure-project.mjs')], {
      cwd: projectDir,
      encoding: 'utf8',
    });
    assert.equal(projectResult.status, 0, projectResult.stderr);
    assert.match(projectResult.stdout, /项目配置已写入/);
    const projectConfig = JSON.parse(readFileSync(resolve(projectDir, '.agents/yunxiao-release.json')));
    assert.equal(projectConfig.targetBranch, undefined);
    assert.equal(projectConfig.reviewerMode, 'ask');
    assert.deepEqual(projectConfig.reviewerUserIds, []);

    const env = { ...process.env, HOME: rootDir, CODEX_HOME: codexHome, XDG_CONFIG_HOME: xdgConfigHome };
    const missingTokenResult = spawnSync('node', [cliSymlink, 'token', '--check'], { encoding: 'utf8', env });
    assert.equal(missingTokenResult.status, 1);

    const invalidEnvPath = resolve(xdgConfigHome, 'yunxiao-release/credentials.env');
    mkdirSync(invalidEnvPath, { recursive: true });
    const failedTokenCheckResult = spawnSync('node', [cliSymlink, 'token', '--check'], { encoding: 'utf8', env });
    assert.equal(failedTokenCheckResult.status, 2);
    rmSync(invalidEnvPath, { recursive: true });

    const tokenResult = spawnSync('node', [cliSymlink, 'token'], { input: 'test-token', encoding: 'utf8', env });
    assert.equal(tokenResult.status, 0, tokenResult.stderr);
    assert.equal(existsSync(resolve(codexHome, '.env')), false);
    assert.equal(readFileSync(resolve(xdgConfigHome, 'yunxiao-release/credentials.env'), 'utf8'), 'YUNXIAO_ACCESS_TOKEN=test-token\n');

    const existingTokenResult = spawnSync('node', [cliSymlink, 'token', '--check'], { encoding: 'utf8', env });
    assert.equal(existingTokenResult.status, 0, existingTokenResult.stderr);

    const memberResult = spawnSync('node', [cliSymlink, 'member'], {
      input: JSON.stringify({ displayName: '测试成员', userId: 'user-1' }),
      encoding: 'utf8',
      env,
    });
    assert.equal(memberResult.status, 0, memberResult.stderr);
    assert.deepEqual(JSON.parse(readFileSync(resolve(xdgConfigHome, 'yunxiao-release/member.json'))), {
      displayName: '测试成员',
      userId: 'user-1',
    });

    const stateResult = spawnSync('node', [cliSymlink, 'state', '--help'], { encoding: 'utf8' });
    assert.equal(stateResult.status, 0, stateResult.stderr);
    assert.match(stateResult.stdout, /release-state\.mjs check/);

    const deployHelpResult = spawnSync('node', [cliSymlink, 'deploy', '--help'], { encoding: 'utf8' });
    assert.equal(deployHelpResult.status, 0, deployHelpResult.stderr);
    assert.match(deployHelpResult.stdout, /deploy-environment\.mjs --dry-run/);

    const globalResult = spawnSync('node', [cliSymlink, 'global', '--init'], { encoding: 'utf8', env });
    assert.equal(globalResult.status, 0, globalResult.stderr);
    assert.deepEqual(JSON.parse(readFileSync(resolve(xdgConfigHome, 'yunxiao-release/global-defaults.json'))), { schemaVersion: 1 });
    assert.deepEqual(JSON.parse(readFileSync(resolve(xdgConfigHome, 'yunxiao-release/global-repositories.json'))), {
      schemaVersion: 1, repositories: {},
    });

    const globalApplyResult = spawnSync('node', [cliSymlink, 'global', 'apply'], {
      input: JSON.stringify({ defaults: { organizationId: 'org-1' }, repositories: {} }),
      encoding: 'utf8',
      env,
    });
    assert.equal(globalApplyResult.status, 0, globalApplyResult.stderr);
    assert.deepEqual(JSON.parse(globalApplyResult.stdout), { defaultFieldCount: 1, repositoryCount: 0 });

    const fatHelpResult = spawnSync('node', [cliSymlink, 'fat-flow', '--help'], { encoding: 'utf8' });
    assert.equal(fatHelpResult.status, 0, fatHelpResult.stderr);
    assert.match(fatHelpResult.stdout, /run-full-fat-flow-deploy/);

    const cleanLegacyResult = spawnSync('node', [cliSymlink, 'clean-legacy', '--dry-run'], { encoding: 'utf8', env });
    assert.equal(cleanLegacyResult.status, 0, cleanLegacyResult.stderr);
    assert.equal(JSON.parse(cleanLegacyResult.stdout).dryRun, true);

    const cliProject = resolve(rootDir, 'cli-project');
    execFileSync('git', ['init', cliProject], { stdio: 'ignore' });
    const isolatedGitConfig = resolve(rootDir, '.gitconfig');
    writeFileSync(isolatedGitConfig, '');
    const cliEnv = { ...env, GIT_CONFIG_GLOBAL: isolatedGitConfig };
    const configureIgnoreResult = spawnSync('node', [cliSymlink, 'configure', '--ignore-only'], { cwd: cliProject, encoding: 'utf8', env: cliEnv });
    assert.equal(configureIgnoreResult.status, 0, configureIgnoreResult.stderr);
    assert.equal(existsSync(resolve(cliProject, '.agents/yunxiao-release.json')), false);
    assert.equal(
      readFileSync(resolve(cliProject, '.gitignore'), 'utf8'),
      '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
    );
    assert.equal(spawnSync('git', ['check-ignore', '.agents/runtime/yunxiao-release-mr.json'], { cwd: cliProject, env: cliEnv }).status, 0);

    const configureResult = spawnSync('node', [cliSymlink, 'configure'], { cwd: cliProject, encoding: 'utf8', env: cliEnv });
    assert.equal(configureResult.status, 0, configureResult.stderr);
    assert.equal(JSON.parse(readFileSync(resolve(cliProject, '.agents/yunxiao-release.json'))).targetBranch, undefined);
    assert.equal(
      readFileSync(resolve(cliProject, '.gitignore'), 'utf8'),
      '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
    );

    console.log('cli entry self-test passed');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
};

run();
