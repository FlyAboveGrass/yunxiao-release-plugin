#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

import { deployEnvironment, planEnvironmentDeployment } from './deploy-environment.mjs';
import { planEnvironmentRelease } from './environment-release-planner.mjs';
import { resolveReleaseConfiguration } from './release-configuration.mjs';

const root = mkdtempSync(resolve(tmpdir(), 'yunxiao-merge-only-test-'));
const repo = resolve(root, 'repo');
const remote = resolve(root, 'remote.git');
const env = { ...process.env, XDG_CONFIG_HOME: resolve(root, 'config') };
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const configPath = resolve(repo, '.agents/yunxiao-release.json');
const config = {
  organizationId: 'org', repositoryId: 'repo', remoteName: 'origin', targetBranch: 'main',
  reviewerMode: 'ask', reviewerUserIds: [], versionFile: null, announcementFile: null,
  localConfigFile: '.agents/member.json', runtimeFile: '.agents/runtime/mr.json',
  commentsFile: '.agents/runtime/comments.md', validationCommands: ['git diff --check'],
  environments: {},
};

// 每次配置变更均提交到临时仓库，预检面对真实干净工作区和 bare remote。
const configure = (environment) => {
  config.environments = { fat: environment };
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  git(repo, ['add', '.']);
  git(repo, ['commit', '--allow-empty', '-m', 'configure test environment']);
};
const assertUnchanged = (head, branch = 'feature/example') => {
  assert.equal(git(repo, ['rev-parse', 'HEAD']), head);
  assert.equal(git(repo, ['branch', '--show-current']), branch);
  assert.equal(git(repo, ['status', '--porcelain']), '');
  assert.equal(git(repo, ['worktree', 'list', '--porcelain']).match(/^worktree /gm)?.length, 1);
};
const options = {
  env,
  fetchImpl: () => { throw new Error('must not trigger webhook'); },
  executePipelinePlan: () => { throw new Error('must not trigger pipeline'); },
};

// 验证固定目标、新建目标、正则替换、冲突与推送失败均不改变开发工作区。
try {
  git(root, ['init', '--bare', remote]);
  git(remote, ['config', 'core.hooksPath', 'hooks']);
  git(root, ['init', '-b', 'main', repo]);
  git(repo, ['config', 'user.name', 'Test']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['remote', 'add', 'origin', remote]);
  mkdirSync(resolve(repo, '.agents'));
  writeFileSync(resolve(repo, 'base.txt'), 'base\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'base']);
  git(repo, ['push', 'origin', 'main']);
  git(repo, ['branch', 'fat']);
  git(repo, ['push', 'origin', 'fat']);
  git(repo, ['switch', '-c', 'feature/example']);
  writeFileSync(resolve(repo, 'feature.txt'), 'feature\n');
  configure({ mode: 'merge-only', branch: 'fat', steps: [{ type: 'promote-branch' }] });
  let head = git(repo, ['rev-parse', 'HEAD']);
  const beforeRefs = git(repo, ['ls-remote', '--heads', 'origin']);
  assert.equal(planEnvironmentDeployment(repo, 'fat', env).mode, 'merge-only');
  assert.equal(git(repo, ['ls-remote', '--heads', 'origin']), beforeRefs);
  assertUnchanged(head);
  const result = await deployEnvironment(repo, 'fat', options);
  assert.equal(result.sourceCommit, head);
  assert.equal(result.targetCommit, head);
  assert.equal(result.webhookTriggered, undefined);
  assert.equal(result.pipelineTriggered, undefined);
  assert.equal(git(repo, ['show', `${result.targetCommit}:feature.txt`]), 'feature');
  assertUnchanged(head);

  // 远端 main 单独前进，证明新分支包含基线，而当前开发 HEAD 不会合入它。
  git(repo, ['switch', 'main']);
  writeFileSync(resolve(repo, 'main-only.txt'), 'main only\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'advance base']);
  git(repo, ['push', 'origin', 'main']);
  git(repo, ['switch', 'feature/example']);
  configure({ mode: 'merge-only', branch: { pattern: '^(?:dev|feature)/(.*)$', replacement: 'release/$1' }, baseBranch: 'main', steps: [{ type: 'promote-branch' }] });
  head = git(repo, ['rev-parse', 'HEAD']);
  assert.equal(planEnvironmentDeployment(repo, 'fat', env).targetExists, false);
  const created = await deployEnvironment(repo, 'fat', options);
  assert.equal(created.targetBranch, 'release/example');
  assert.equal(git(repo, ['show', `${created.targetCommit}:main-only.txt`]), 'main only');
  assertUnchanged(head);
  assert.equal(planEnvironmentDeployment(repo, 'fat', env).targetExists, true);
  await deployEnvironment(repo, 'fat', options);
  assertUnchanged(head);

  git(repo, ['switch', '-c', 'dev/sample']);
  configure({ mode: 'merge-only', branch: { pattern: '^(?:dev|feature)/(.*)$', replacement: '$1' }, baseBranch: 'main', steps: [{ type: 'promote-branch' }] });
  head = git(repo, ['rev-parse', 'HEAD']);
  assert.equal((await deployEnvironment(repo, 'fat', options)).targetBranch, 'sample');
  assertUnchanged(head, 'dev/sample');
  git(repo, ['switch', 'feature/example']);

  const invalidCases = [
    [{ branch: 'missing' }, /必须配置 baseBranch/],
    [{ branch: 'missing', baseBranch: 'absent' }, /远端分支不存在/],
    [{ branch: 'feature/example' }, /当前分支不能是测试目标分支/],
    [{ branch: { pattern: '^dev/', replacement: 'release/' } }, /未匹配/],
    [{ branch: { pattern: '[', replacement: '' } }, /不是有效正则/],
    [{ branch: { pattern: '^feature/(.*)$', replacement: 'invalid branch' } }, /不是合法 Git 分支名/],
    [{ branch: 'fat', steps: [{ type: 'promote-branch' }, { type: 'manual-link', webUrl: 'https://example.com' }] }, /只允许一个/],
  ];
  for (const [extra, expected] of invalidCases) {
    configure({ mode: 'merge-only', steps: [{ type: 'promote-branch' }], ...extra });
    assert.throws(() => planEnvironmentDeployment(repo, 'fat', env), expected);
  }

  configure({ mode: 'merge-only', branch: 'fat', steps: [{ type: 'promote-branch' }] });
  const profile = resolveReleaseConfiguration(repo, env);
  assert.match(planEnvironmentRelease({ environment: 'fat', repositories: [{ profile, sourceBranch: 'feature/example' }] }).unresolved[0], /单仓发布/);
  writeFileSync(resolve(remote, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  head = git(repo, ['rev-parse', 'HEAD']);
  const previousTarget = git(repo, ['ls-remote', '--heads', 'origin', 'refs/heads/fat']);
  await assert.rejects(() => deployEnvironment(repo, 'fat', options), /git push 失败/);
  assert.equal(git(repo, ['ls-remote', '--heads', 'origin', 'refs/heads/fat']), previousTarget);
  assertUnchanged(head);
  rmSync(resolve(remote, 'hooks/pre-receive'));

  git(repo, ['switch', 'main']);
  writeFileSync(resolve(repo, 'base.txt'), 'remote conflict\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'remote conflict']);
  git(repo, ['push', 'origin', 'HEAD:refs/heads/conflict']);
  git(repo, ['switch', 'feature/example']);
  writeFileSync(resolve(repo, 'base.txt'), 'local conflict\n');
  configure({ mode: 'merge-only', branch: 'conflict', steps: [{ type: 'promote-branch' }] });
  head = git(repo, ['rev-parse', 'HEAD']);
  await assert.rejects(() => deployEnvironment(repo, 'fat', options), /git merge 失败/);
  assertUnchanged(head);
  assert.equal(readFileSync(resolve(repo, 'base.txt'), 'utf8'), 'local conflict\n');
  writeFileSync(resolve(repo, 'dirty.txt'), 'dirty\n');
  assert.throws(() => planEnvironmentDeployment(repo, 'fat', env), /工作区干净/);
  console.log('merge-only deployment self-test passed');
} finally {
  rmSync(root, { recursive: true, force: true });
}
