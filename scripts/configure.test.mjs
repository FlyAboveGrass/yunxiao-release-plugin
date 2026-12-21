#!/usr/bin/env node

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import {
  buildConfig,
  configurePrivatePaths,
  configureProject,
  resolveGlobalGitignorePath,
  writeProjectConfig,
} from './configure-project.mjs';
import {
  readMemberFromEnvContent,
  readUserMember,
  resolveUserMemberPath,
  writeUserMember,
} from './configure-member.mjs';
import { hasConfiguredToken, migrateLegacyToken, resolveCodexEnvPath, resolveCredentialPath, syncCodexToken, upsertToken, writeToken } from './configure-token.mjs';

const makeIsolatedGitEnv = (baseDir, customExcludesFile = null) => {
  const xdgConfigHome = resolve(baseDir, 'xdg-config');
  const gitConfigGlobal = resolve(baseDir, '.gitconfig');
  mkdirSync(xdgConfigHome, { recursive: true });
  writeFileSync(
    gitConfigGlobal,
    customExcludesFile ? `[core]\n\texcludesFile = ${customExcludesFile}\n` : '',
  );
  return {
    ...process.env,
    HOME: baseDir,
    XDG_CONFIG_HOME: xdgConfigHome,
    GIT_CONFIG_GLOBAL: gitConfigGlobal,
  };
};

// 覆盖模板生成、已有配置保留、全局 Git 忽略、路径边界和 Token 安全写入主路径。
const run = () => {
  const rootDir = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-config-'));
  const rootEnv = makeIsolatedGitEnv(resolve(rootDir, 'home'));
  const config = buildConfig();
  assert.equal(config.organizationId, '');
  assert.equal(config.repositoryId, '');
  assert.equal(config.targetBranch, undefined);
  assert.equal(config.remoteName, undefined);
  assert.equal(Object.hasOwn(config, 'reviewMode'), false);
  assert.equal(config.reviewerMode, 'ask');
  assert.deepEqual(config.reviewerUserIds, []);
  assert.equal(config.testDeployments, undefined);
  assert.equal(config.versionFile, undefined);
  assert.equal(buildConfig({ versionFile: null }).versionFile, null);
  assert.equal(Object.hasOwn(buildConfig({ reviewMode: 'skip' }), 'reviewMode'), false);
  assert.equal(buildConfig({ targetBranch: 'main', versionFile: 'VERSION' }).targetBranch, 'main');
  assert.throws(() => writeProjectConfig(rootDir, config, rootEnv), /不是 Git 仓库/);
  execFileSync('git', ['init'], { cwd: rootDir, stdio: 'ignore' });
  writeFileSync(resolve(rootDir, '.gitignore'), '.codex/\n');
  assert.throws(() => writeProjectConfig(rootDir, { ...config, runtimeFile: '../outside.json' }, rootEnv), /项目内相对路径/);
  configureProject(rootDir, rootEnv);
  assert.equal(JSON.parse(readFileSync(resolve(rootDir, '.agents/yunxiao-release.json'))).targetBranch, undefined);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.json'], { cwd: rootDir, env: rootEnv }).status, 1);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.local.json'], { cwd: rootDir, env: rootEnv }).status, 0);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/runtime/state.json'], { cwd: rootDir, env: rootEnv }).status, 0);
  // 双写方案：私有规则同时写入项目 .gitignore（保留原有规则）与 Git 全局忽略文件。
  assert.equal(
    readFileSync(resolve(rootDir, '.gitignore'), 'utf8'),
    '.codex/\n/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  assert.equal(
    readFileSync(resolveGlobalGitignorePath(rootEnv), 'utf8'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );

  // 验证显式配置 core.excludesFile 时双写该全局忽略文件与项目 .gitignore，且幂等去重。
  const simpleRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-simple-ignore-'));
  const customGlobalIgnore = resolve(simpleRoot, 'custom-home/.gitignore_global');
  mkdirSync(resolve(simpleRoot, 'custom-home'), { recursive: true });
  writeFileSync(customGlobalIgnore, '*~\n.DS_Store\n');
  const simpleEnv = makeIsolatedGitEnv(resolve(simpleRoot, 'custom-home'), customGlobalIgnore);
  execFileSync('git', ['init'], { cwd: simpleRoot, stdio: 'ignore' });
  const writtenIgnore = configurePrivatePaths(simpleRoot, simpleEnv);
  assert.equal(writtenIgnore.globalIgnorePath, customGlobalIgnore);
  assert.equal(writtenIgnore.projectIgnorePath, resolve(simpleRoot, '.gitignore'));
  assert.equal(
    readFileSync(resolve(simpleRoot, '.gitignore'), 'utf8'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  assert.equal(
    readFileSync(customGlobalIgnore, 'utf8'),
    '*~\n.DS_Store\n/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.json'], { cwd: simpleRoot, env: simpleEnv }).status, 1);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.local.json'], { cwd: simpleRoot, env: simpleEnv }).status, 0);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/runtime/state.json'], { cwd: simpleRoot, env: simpleEnv }).status, 0);
  assert.equal(spawnSync('git', ['check-ignore', '.codex/other.json'], { cwd: simpleRoot, env: simpleEnv }).status, 1);
  assert.equal(existsSync(resolve(simpleRoot, '.codex')), false);
  assert.equal(existsSync(resolve(simpleRoot, '.agents/yunxiao-release.json')), false);
  writeFileSync(
    resolve(simpleRoot, '.gitignore'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  writeFileSync(
    customGlobalIgnore,
    '*~\n/.agents/yunxiao-release.local.json\n/.agents/runtime/\n/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  configurePrivatePaths(simpleRoot, simpleEnv);
  assert.equal(
    readFileSync(resolve(simpleRoot, '.gitignore'), 'utf8'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  assert.equal(
    readFileSync(customGlobalIgnore, 'utf8'),
    '*~\n/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );

  // 已有仓库 .gitignore 屏蔽 /.agents/ 时，仅补充共享配置放行规则，私有路径继续走全局忽略。
  const ignoredAgentsRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-agents-ignore-'));
  const ignoredAgentsEnv = makeIsolatedGitEnv(resolve(ignoredAgentsRoot, 'home'));
  execFileSync('git', ['init'], { cwd: ignoredAgentsRoot, stdio: 'ignore' });
  writeFileSync(resolve(ignoredAgentsRoot, '.gitignore'), '/.agents/\n');
  configureProject(ignoredAgentsRoot, ignoredAgentsEnv);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.json'], { cwd: ignoredAgentsRoot, env: ignoredAgentsEnv }).status, 1);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.local.json'], { cwd: ignoredAgentsRoot, env: ignoredAgentsEnv }).status, 0);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/runtime/state.json'], { cwd: ignoredAgentsRoot, env: ignoredAgentsEnv }).status, 0);

  const globalConfiguredRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-global-configured-'));
  const globalEnv = makeIsolatedGitEnv(resolve(globalConfiguredRoot, 'home'));
  const globalConfigHome = globalEnv.XDG_CONFIG_HOME;
  mkdirSync(resolve(globalConfigHome, 'yunxiao-release'), { recursive: true });
  execFileSync('git', ['init'], { cwd: globalConfiguredRoot, stdio: 'ignore' });
  execFileSync('git', ['remote', 'add', 'origin', 'git@codeup.aliyun.com:example/global-configured.git'], { cwd: globalConfiguredRoot });
  writeFileSync(resolve(globalConfigHome, 'yunxiao-release/global-defaults.json'), JSON.stringify({ schemaVersion: 1 }));
  writeFileSync(resolve(globalConfigHome, 'yunxiao-release/global-repositories.json'), JSON.stringify({
    schemaVersion: 1,
    repositories: { 'codeup.aliyun.com/example/global-configured': { repositoryId: 'repo-1' } },
  }));
  assert.equal(configureProject(globalConfiguredRoot, globalEnv), null);
  assert.equal(existsSync(resolve(globalConfiguredRoot, '.agents/yunxiao-release.json')), false);
  assert.equal(
    readFileSync(resolve(globalConfiguredRoot, '.gitignore'), 'utf8'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  assert.equal(
    readFileSync(resolveGlobalGitignorePath(globalEnv), 'utf8'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );
  assert.equal(spawnSync('git', ['check-ignore', '.agents/yunxiao-release.local.json'], { cwd: globalConfiguredRoot, env: globalEnv }).status, 0);
  assert.equal(spawnSync('git', ['check-ignore', '.agents/runtime/yunxiao-release-mr.json'], { cwd: globalConfiguredRoot, env: globalEnv }).status, 0);

  const legacyRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-legacy-ignore-'));
  const legacyEnv = makeIsolatedGitEnv(resolve(legacyRoot, 'home'));
  execFileSync('git', ['init'], { cwd: legacyRoot, stdio: 'ignore' });
  const legacyGitignore =
    '.codex/\n!/.codex/\n/.codex/*\n!/.codex/yunxiao-release.json\n/.codex/yunxiao-release.local.json\n/.codex/runtime/yunxiao-release-mr.json\n/.codex/runtime/yunxiao-release-comments.md\n';
  writeFileSync(resolve(legacyRoot, '.gitignore'), legacyGitignore);
  mkdirSync(resolve(legacyRoot, '.codex'));
  writeFileSync(
    resolve(legacyRoot, '.codex/yunxiao-release.json'),
    `${JSON.stringify({
      ...config,
      organizationId: 'org',
      repositoryId: 'repo',
      localConfigFile: '.codex/yunxiao-release.local.json',
      runtimeFile: '.codex/runtime/yunxiao-release-mr.json',
      commentsFile: '.codex/runtime/yunxiao-release-comments.md',
    })}\n`,
  );
  writeFileSync(resolve(legacyRoot, '.codex/yunxiao-release.local.json'), '{"userId":"legacy-user"}\n');
  mkdirSync(resolve(legacyRoot, '.codex/runtime'));
  writeFileSync(resolve(legacyRoot, '.codex/runtime/yunxiao-release-mr.json'), '{"branches":{}}\n');
  configureProject(legacyRoot, legacyEnv);
  const migratedConfig = JSON.parse(readFileSync(resolve(legacyRoot, '.agents/yunxiao-release.json')));
  assert.equal(existsSync(resolve(legacyRoot, '.codex/yunxiao-release.json')), false);
  assert.equal(migratedConfig.localConfigFile, '.agents/yunxiao-release.local.json');
  assert.equal(migratedConfig.runtimeFile, '.agents/runtime/yunxiao-release-mr.json');
  assert.equal(migratedConfig.commentsFile, '.agents/runtime/yunxiao-release-comments.md');
  assert.equal(existsSync(resolve(legacyRoot, '.codex/yunxiao-release.local.json')), false);
  assert.equal(readFileSync(resolve(legacyRoot, '.agents/yunxiao-release.local.json'), 'utf8'), '{"userId":"legacy-user"}\n');
  assert.equal(existsSync(resolve(legacyRoot, '.codex/runtime/yunxiao-release-mr.json')), false);
  assert.equal(readFileSync(resolve(legacyRoot, '.agents/runtime/yunxiao-release-mr.json'), 'utf8'), '{"branches":{}}\n');
  assert.equal(
    readFileSync(resolve(legacyRoot, '.gitignore'), 'utf8'),
    `${legacyGitignore}/.agents/yunxiao-release.local.json\n/.agents/runtime/\n`,
  );
  assert.equal(
    readFileSync(resolveGlobalGitignorePath(legacyEnv), 'utf8'),
    '/.agents/yunxiao-release.local.json\n/.agents/runtime/\n',
  );

  const conflictRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-conflict-'));
  const conflictEnv = makeIsolatedGitEnv(resolve(conflictRoot, 'home'));
  execFileSync('git', ['init'], { cwd: conflictRoot, stdio: 'ignore' });
  mkdirSync(resolve(conflictRoot, '.codex'));
  mkdirSync(resolve(conflictRoot, '.agents'));
  const conflictConfig = {
    ...config,
    organizationId: 'org',
    repositoryId: 'repo',
    localConfigFile: '.codex/yunxiao-release.local.json',
  };
  writeFileSync(resolve(conflictRoot, '.codex/yunxiao-release.json'), `${JSON.stringify(conflictConfig)}\n`);
  writeFileSync(resolve(conflictRoot, '.codex/yunxiao-release.local.json'), '{"userId":"old"}\n');
  writeFileSync(resolve(conflictRoot, '.agents/yunxiao-release.local.json'), '{"userId":"new"}\n');
  assert.throws(() => configureProject(conflictRoot, conflictEnv), /新旧默认文件同时存在/);
  assert.equal(JSON.parse(readFileSync(resolve(conflictRoot, '.codex/yunxiao-release.json'))).localConfigFile, '.codex/yunxiao-release.local.json');
  assert.equal(existsSync(resolve(conflictRoot, '.agents/yunxiao-release.json')), false);
  assert.equal(readFileSync(resolve(conflictRoot, '.codex/yunxiao-release.local.json'), 'utf8'), '{"userId":"old"}\n');
  assert.equal(readFileSync(resolve(conflictRoot, '.agents/yunxiao-release.local.json'), 'utf8'), '{"userId":"new"}\n');
  writeFileSync(resolve(conflictRoot, '.agents/yunxiao-release.json'), `${JSON.stringify(config)}\n`);
  assert.throws(() => configureProject(conflictRoot, conflictEnv), /新旧项目共享配置同时存在/);
  writeFileSync(
    resolve(rootDir, '.agents/yunxiao-release.json'),
    `${JSON.stringify({
      ...config,
      organizationId: 'org',
      repositoryId: 'repo',
      targetBranch: 'release',
      localConfigFile: '.private/member.json',
      runtimeFile: '.runtime/mr.json',
      commentsFile: '.runtime/comments.md',
    })}\n`,
  );
  configureProject(rootDir, rootEnv);
  assert.equal(JSON.parse(readFileSync(resolve(rootDir, '.agents/yunxiao-release.json'))).targetBranch, 'release');
  ['.private/member.json', '.runtime/mr.json', '.runtime/comments.md'].forEach((file) => {
    assert.equal(spawnSync('git', ['check-ignore', file], { cwd: rootDir, env: rootEnv }).status, 0);
  });

  const symlinkRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-symlink-'));
  const outsideRoot = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-outside-'));
  const symlinkEnv = makeIsolatedGitEnv(resolve(symlinkRoot, 'home'));
  execFileSync('git', ['init'], { cwd: symlinkRoot, stdio: 'ignore' });
  symlinkSync(outsideRoot, resolve(symlinkRoot, '.agents'), 'dir');
  assert.throws(() => configureProject(symlinkRoot, symlinkEnv), /现有父路径必须位于项目目录内/);

  const envPath = resolve(rootDir, 'codex-home/.env');
  mkdirSync(resolve(rootDir, 'codex-home'), { recursive: true });
  writeFileSync(envPath, 'OTHER=value\nYUNXIAO_ACCESS_TOKEN=old\n');
  writeToken(envPath, 'new-token');
  assert.equal(readFileSync(envPath, 'utf8'), 'OTHER=value\nYUNXIAO_ACCESS_TOKEN=new-token\n');
  assert.equal(statSync(envPath).mode & 0o777, 0o600);
  assert.equal(resolveCodexEnvPath({ CODEX_HOME: resolve(rootDir, 'codex-home') }), envPath);
  const tokenEnv = { HOME: rootDir, CODEX_HOME: resolve(rootDir, 'codex-home'), XDG_CONFIG_HOME: resolve(rootDir, 'xdg-config') };
  assert.equal(resolveCredentialPath(tokenEnv), resolve(rootDir, 'xdg-config/yunxiao-release/credentials.env'));
  assert.equal(migrateLegacyToken(tokenEnv), resolveCredentialPath(tokenEnv));
  assert.equal(hasConfiguredToken(readFileSync(resolveCredentialPath(tokenEnv), 'utf8')), true);
  assert.equal(syncCodexToken(tokenEnv), true);
  assert.match(upsertToken('', 'token'), /^YUNXIAO_ACCESS_TOKEN=token$/m);
  assert.equal(hasConfiguredToken('YUNXIAO_ACCESS_TOKEN=\n'), false);
  assert.equal(hasConfiguredToken('YUNXIAO_ACCESS_TOKEN=token\n'), true);
  assert.throws(() => upsertToken('', 'bad\ntoken'), /包含换行符/);
  const member = { displayName: '张三', userId: 'user-1' };
  const userEnv = { HOME: rootDir, XDG_CONFIG_HOME: resolve(rootDir, 'xdg-config') };
  const memberPath = resolve(rootDir, 'xdg-config/yunxiao-release/member.json');
  assert.equal(resolveUserMemberPath(userEnv), memberPath);
  assert.equal(resolveUserMemberPath({ HOME: rootDir, XDG_CONFIG_HOME: 'relative-config' }), resolve(rootDir, '.config/yunxiao-release/member.json'));
  writeUserMember(memberPath, member);
  assert.deepEqual(JSON.parse(readFileSync(memberPath, 'utf8')), member);
  assert.deepEqual(readUserMember(userEnv), member);
  assert.equal(statSync(resolve(rootDir, 'xdg-config/yunxiao-release')).mode & 0o700, 0o700);
  assert.equal(statSync(memberPath).mode & 0o777, 0o600);
  writeUserMember(memberPath, { ...member, feishuId: 'feishu-global' });
  writeUserMember(memberPath, { ...member, displayName: '更新成员' });
  assert.equal(JSON.parse(readFileSync(memberPath, 'utf8')).feishuId, 'feishu-global');
  const updatedMember = { displayName: '李四', userId: 'user-2' };
  writeUserMember(memberPath, updatedMember);
  assert.deepEqual(JSON.parse(readFileSync(memberPath, 'utf8')), { ...updatedMember, feishuId: 'feishu-global' });
  writeUserMember(memberPath, { ...updatedMember, feishuId: '' });
  assert.deepEqual(JSON.parse(readFileSync(memberPath, 'utf8')), updatedMember);
  assert.throws(() => writeUserMember(memberPath, { ...member, displayName: '坏\n名称' }), /包含换行符/);
  assert.deepEqual(readMemberFromEnvContent('YUNXIAO_DISPLAY_NAME="旧成员"\nYUNXIAO_USER_ID="legacy-user"\n'), {
    displayName: '旧成员',
    userId: 'legacy-user',
  });
  rmSync(symlinkRoot, { recursive: true, force: true });
  rmSync(outsideRoot, { recursive: true, force: true });
  rmSync(conflictRoot, { recursive: true, force: true });
  rmSync(legacyRoot, { recursive: true, force: true });
  rmSync(ignoredAgentsRoot, { recursive: true, force: true });
  rmSync(globalConfiguredRoot, { recursive: true, force: true });
  rmSync(simpleRoot, { recursive: true, force: true });
  rmSync(rootDir, { recursive: true, force: true });
  console.log('configure self-test passed');
};

run();
