#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scripts = dirname(fileURLToPath(import.meta.url));

// 使用真实脚本、本地 bare 远端和隔离配置，验证可选规则不会阻断 FAT 分支推送。
for (const { pattern, rejectedBranch } of [
  {}, { pattern: '' }, { pattern: '^(feat:|Merge)' },
  { pattern: '^feat:', rejectedBranch: '源分支' },
  { pattern: '^feat:', rejectedBranch: 'fat' },
]) {
  const root = mkdtempSync(resolve(tmpdir(), 'yunxiao-fat-pattern-'));
  const repo = resolve(root, 'repo');
  const remote = resolve(root, 'remote.git');
  const config = resolve(root, 'config/yunxiao-release');
  const env = { ...process.env, HOME: root, XDG_CONFIG_HOME: resolve(root, 'config'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    mkdirSync(repo);
    mkdirSync(config, { recursive: true });
    execFileSync('git', ['init', '--bare', '-q', remote], { env });
    git('init', '-q', '-b', 'fat');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.com');
    git('config', 'commit.gpgsign', 'false');
    git('config', 'url.' + remote + '.insteadOf', 'https://example.com/team/app.git');
    git('remote', 'add', 'origin', 'https://example.com/team/app.git');
    git('commit', '--allow-empty', '-qm', 'feat: initial');
    git('push', '-u', 'origin', 'fat');
    git('checkout', '-qb', 'feature/test');
    git('commit', '--allow-empty', '-qm', !pattern || rejectedBranch === '源分支' ? 'unrestricted message' : 'feat: change');
    const configuration = {
      schemaVersion: 1,
      repositories: {
        'example.com/team/app': {
          organizationId: 'org-1', repositoryId: 'repo-1', remoteName: 'origin',
          targetBranch: 'release', reviewerMode: 'ask', reviewerUserIds: [],
          versionFile: null, announcementFile: null,
          localConfigFile: '.agents/local.json', runtimeFile: '.agents/runtime.json',
          commentsFile: '.agents/comments.md', validationCommands: ['git diff --check'],
          ...(pattern === undefined ? {} : { commitMessagePattern: pattern }),
          environments: { fat: { branch: 'fat', steps: [{ type: 'promote-branch' }] } },
        },
      },
    };
    writeFileSync(resolve(config, 'global-repositories.json'), JSON.stringify(configuration));
    if (pattern === undefined) {
      const query = (...args) => spawnSync(process.execPath, [resolve(scripts, 'release-configuration-cli.mjs'), 'get', '--repo', repo, ...args], { env, encoding: 'utf8' });
      const missing = query('--field', 'git.commitMessagePattern');
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /配置缺少字段/);
      const optional = query('--field', 'git.commitMessagePattern', '--default', '');
      assert.equal(optional.status, 0, optional.stderr);
      assert.equal(optional.stdout, '\n');
      writeFileSync(resolve(config, 'global-repositories.json'), '{');
      const invalid = query('--field', 'git.commitMessagePattern', '--default', '');
      assert.equal(invalid.status, 2);
      writeFileSync(resolve(config, 'global-repositories.json'), JSON.stringify(configuration));
    }
    const result = spawnSync('bash', [resolve(scripts, 'fat-flow/run-fat-flow.sh'), '--repo', repo, '--branch', 'feature/test', '--verbose'], { env, encoding: 'utf8' });
    if (rejectedBranch) {
      assert.equal(result.status, 1);
      assert.match(result.stderr, new RegExp(`${rejectedBranch} 存在不合规提交信息|${rejectedBranch}存在不合规提交信息`));
      assert.equal(git('branch', '--show-current'), 'feature/test');
    } else {
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /RESULT status=success/);
      const target = git('rev-parse', 'refs/remotes/origin/fat');
      git('merge-base', '--is-ancestor', 'feature/test', target);
      assert.equal(git('branch', '--show-current'), 'feature/test');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

console.log('fat flow optional commit pattern self-test passed');
