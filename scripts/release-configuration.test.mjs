#!/usr/bin/env node

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';

import { resolveReleaseConfiguration, resolveReleaseConfigurationForProject } from './release-configuration.mjs';

const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

const createFixture = ({
  defaults = {},
  repository = {},
  project = null,
  projectPath = '.agents/yunxiao-release.json',
  legacy = false,
  writeGlobal = true,
} = {}) => {
  const root = mkdtempSync(resolve(tmpdir(), 'yunxiao-release-profile-'));
  const configHome = resolve(root, 'config');
  const repositoryRoot = resolve(root, 'repo');
  mkdirSync(repositoryRoot);
  execFileSync('git', ['init', '-q'], { cwd: repositoryRoot });
  execFileSync('git', ['remote', 'add', 'origin', 'git@example.com:team/backend-app.git'], { cwd: repositoryRoot });
  if (writeGlobal) {
    mkdirSync(resolve(configHome, 'yunxiao-release'), { recursive: true });
    const repositories = repository === null ? {} : { 'example.com/team/backend-app': repository };
    if (legacy) {
      writeJson(resolve(configHome, 'yunxiao-release/projects.json'), {
        defaults,
        repositories,
      });
    } else {
      writeJson(resolve(configHome, 'yunxiao-release/global-defaults.json'), { schemaVersion: 1, ...defaults });
      writeJson(resolve(configHome, 'yunxiao-release/global-repositories.json'), {
        schemaVersion: 1,
        repositories,
      });
    }
  }
  if (project) {
    const projectFile = resolve(repositoryRoot, projectPath);
    mkdirSync(dirname(projectFile), { recursive: true });
    writeJson(projectFile, project);
  }
  return { root, repositoryRoot, env: { HOME: root, XDG_CONFIG_HOME: configHome } };
};

const common = {
  organizationId: 'org-1',
  repositoryId: 'repo-1',
  remoteName: 'origin',
  targetBranch: 'release',
  reviewerMode: 'ask',
  reviewerUserIds: [],
  versionFile: null,
  announcementFile: null,
  localConfigFile: '.agents/yunxiao-release.local.json',
  runtimeFile: '.agents/runtime/yunxiao-release-mr.json',
  commentsFile: '.agents/runtime/yunxiao-release-comments.md',
  validationCommands: ['git diff --check'],
};

// 全局仓库项和完整项目配置均保留仅合并模式，不要求流水线执行参数。
for (const useProject of [false, true]) {
  const environment = {
    mode: 'merge-only',
    branch: { pattern: '^(?:dev|feature)/(.*)$', replacement: 'release/$1' },
    baseBranch: 'main',
    steps: [{ type: 'promote-branch' }],
  };
  const repository = { ...common, environments: { fat: environment } };
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository,
    ...(useProject ? { project: repository } : {}),
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.deepEqual(profile.environments.fat, environment);
    assert.deepEqual(profile.execution, {});
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository: {
      ...common,
      repositoryId: 'global-repository',
      environments: { uat: { branch: 'uat', steps: [{ type: 'promote-branch' }] } },
    },
    project: {
      ...common,
      repositoryId: 'project-repository',
      environments: { fat: { branch: 'develop', steps: [{ type: 'promote-branch' }] } },
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.repository.repositoryId, 'project-repository');
    assert.deepEqual(Object.keys(profile.environments), ['fat']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: {
      organizationId: 'org-1',
      releaseExecution: { pollIntervalSeconds: 10, clientInitialWaitSeconds: 60, clientTimeoutSeconds: 600, serverTimeoutSeconds: 1800 },
    },
    repository: {
      ...common,
      environments: {
        fat: {
          branch: 'testing',
          steps: [{ type: 'pipeline', stage: 'server-deploy', pipelineName: 'legacy', pipelineId: '200' }],
        },
      },
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.environments.fat.steps[0].stage, 'backend-server-deploy');
    assert.deepEqual(profile.execution.stages['backend-server-deploy'], {
      initialWaitSeconds: 0,
      timeoutSeconds: 1800,
    });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository: {
      ...common,
      testDeployments: [
        { environment: 'fat', targetBranch: 'develop', hookUrl: 'https://example.com/hook', webUrl: 'https://example.com/flow' },
        { environment: 'production', webUrl: 'https://example.com/production' },
      ],
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.repository.repositoryId, 'repo-1');
    assert.equal(profile.repository.remoteName, 'origin');
    assert.equal(profile.mergeRequest.targetBranch, 'release');
    assert.deepEqual(profile.environments.fat, {
      branch: 'develop',
      steps: [
        { type: 'promote-branch' },
        { type: 'webhook', hookUrl: 'https://example.com/hook', webUrl: 'https://example.com/flow' },
      ],
    });
    assert.deepEqual(profile.environments.production, {
      branch: null,
      steps: [{ type: 'manual-link', webUrl: 'https://example.com/production' }],
    });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: {
      organizationId: 'org-1',
      releaseExecution: { pollIntervalSeconds: 10, clientInitialWaitSeconds: 60, clientTimeoutSeconds: 600, serverTimeoutSeconds: 1800 },
    },
    repository: {
      ...common,
      projectType: 'frontend',
      fatTargetBranch: 'legacy-fat',
      environments: {
        fat: {
          branch: 'testing',
          steps: [
            { type: 'promote-branch' },
            { type: 'pipeline', stage: 'backend-server-deploy', pipelineName: 'canonical', pipelineId: '200', params: { envs: { branch: 'testing' } } },
          ],
        },
      },
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.environments.fat.branch, 'testing');
    assert.deepEqual(profile.environments.fat.steps.map(({ type, pipelineId }) => [type, pipelineId]), [
      ['promote-branch', undefined],
      ['pipeline', '200'],
    ]);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    legacy: true,
    defaults: {
      organizationId: 'org-1',
      fatFlow: {
        clientPackage: {
          defaultEnv: 'fat',
          defaultFeishuId: '',
          skipProjects: [],
          frameworkPipeline: {},
          javaServicePipelines: [
            {
              name: 'client-build-1', pipelineId: '100', projects: ['backend-app'],
              envs: { branch: '{branch}', project: '{project}', env: '{env}' },
            },
            {
              name: 'client-build-2', pipelineId: '101', projects: ['backend-app'],
              envs: { branch: '{branch}', project: '{project}', env: '{env}' },
            },
          ],
        },
        serverDeploy: {
          defaultEnv: 'fat', skipProjects: [],
          projects: { 'backend-app': { name: 'backend-server-deploy', pipelineId: '200', envs: { branch: '{branch}', project: '{project}' } } },
        },
        frontendDeploy: { defaultEnv: 'fat', defaultEnvName: 'default', projects: {} },
        execution: { pollIntervalSeconds: 10, clientInitialWaitSeconds: 60, clientTimeoutSeconds: 600, serverTimeoutSeconds: 1800 },
      },
    },
    repository: {
      ...common,
      projectType: 'backend',
      fatTargetBranch: 'fat/fat',
      commitMessagePattern: '^feat:',
      clientDetection: { mode: 'changed-paths', pathPrefixes: ['client/'] },
      testDeployments: [],
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.environments.fat.branch, 'fat/fat');
    assert.deepEqual(profile.environments.fat.steps.map(({ type, stage }) => [type, stage]), [
      ['promote-branch', undefined],
      ['pipeline', 'backend-client-package'],
      ['pipeline', 'backend-server-deploy'],
    ]);
    assert.deepEqual(profile.environments.fat.steps[1].when, { changedPaths: ['client/'] });
    assert.deepEqual(profile.environments.fat.steps[1].alternatives.map(({ pipelineId }) => pipelineId), ['100', '101']);
    assert.equal(profile.environments.fat.steps[2].pipelineId, '200');
    assert.equal(profile.git.commitMessagePattern, '^feat:');
    assert.equal(resolveReleaseConfigurationForProject('backend-app', fixture.env).environments.fat.branch, 'fat/fat');
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    legacy: true,
    defaults: {
      organizationId: 'org-1',
      fatFlow: {
        clientPackage: { defaultEnv: 'fat', skipProjects: [], frameworkPipeline: {}, javaServicePipelines: [] },
        serverDeploy: { defaultEnv: 'fat', skipProjects: [], projects: {} },
        frontendDeploy: { defaultEnv: 'fat', defaultEnvName: 'default', projects: {} },
        execution: { pollIntervalSeconds: 10, clientInitialWaitSeconds: 60, clientTimeoutSeconds: 600, serverTimeoutSeconds: 1800 },
      },
    },
    repository: {
      ...common,
      projectType: 'backend',
      fatTargetBranch: 'fat/fat',
      clientDetection: { mode: 'always' },
      testDeployments: [],
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.deepEqual(profile.environments.fat.issues.map(({ stage }) => stage), ['backend-client-package', 'backend-server-deploy']);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository: {
      ...common,
      environments: { fat: { branch: 'testing', steps: [{ type: 'pipeline', stage: 'server-depoy', pipelineId: '200' }] } },
    },
  });
  try {
    assert.throws(() => resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env), /stage 不支持: server-depoy/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository: {
      ...common,
      environments: { fat: { branch: 'testing', steps: [{ type: 'pipeline', stage: 'backend-server-deploy', pipelineName: 'server', pipelineId: '200' }] } },
    },
  });
  try {
    assert.throws(() => resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env), /releaseExecution 必须是对象/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1', targetBranch: 'must-not-inherit' },
    repository: { ...common, targetBranch: undefined, testDeployments: [] },
  });
  try {
    assert.throws(
      () => resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env),
      /全局默认配置不能包含仓库差异字段: targetBranch/,
    );
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: {
      organizationId: 'org-1',
      releaseExecution: { pollIntervalSeconds: 1, clientInitialWaitSeconds: 0, clientTimeoutSeconds: 10, serverTimeoutSeconds: 10 },
    },
    repository: {
      ...common,
      environments: {
        fat: {
          branch: 'testing',
          steps: [
            { type: 'pipeline', stage: 'backend-server-deploy', pipelineName: 'server', pipelineId: '200' },
            { type: 'webhook', hookUrl: 'https://example.com/hook' },
          ],
        },
      },
    },
  });
  try {
    assert.throws(() => resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env), /不能同时配置 pipeline 和 webhook/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: {
      organizationId: 'org-1',
      releaseExecution: { pollIntervalSeconds: 1, clientInitialWaitSeconds: 0, clientTimeoutSeconds: 10, serverTimeoutSeconds: 10 },
    },
    repository: {
      ...common,
      environments: { fat: { branch: 'testing', steps: [{ type: 'pipeline', stage: 'backend-server-deploy', pipelineName: 'server', pipelineId: '' }] } },
    },
  });
  try {
    assert.throws(() => resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env), /pipelineId 必须是非空字符串/);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    legacy: true,
    defaults: {
      organizationId: 'org-1',
      fatFlow: {
        frontendDeploy: {
          defaultEnv: 'fat',
          defaultEnvName: 'default',
          projects: { 'backend-app': { name: 'frontend', pipelineId: '300', envs: { branch: '{branch}' } } },
        },
        execution: { pollIntervalSeconds: 10, clientInitialWaitSeconds: 60, clientTimeoutSeconds: 600, serverTimeoutSeconds: 1800 },
      },
    },
    repository: {
      ...common,
      projectType: 'frontend',
      fatTargetBranch: 'develop',
      testDeployments: [{ environment: 'fat', targetBranch: 'develop', hookUrl: 'https://example.com/hook' }],
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.environments.fat.steps.some(({ type }) => type === 'webhook'), false);
    assert.equal(profile.environments.fat.steps.some(({ type }) => type === 'pipeline'), true);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    defaults: {
      organizationId: 'org-1',
      releaseExecution: {
        pollIntervalSeconds: 1,
        stages: {
          'backend-server-deploy': { timeoutSeconds: 30 },
          'frontend-client-deploy': { timeoutSeconds: 20 },
        },
      },
    },
    repository: {
      ...common,
      environments: { fat: { branch: 'testing', steps: [{ type: 'pipeline', stage: 'backend-server-deploy', pipelineName: 'server', pipelineId: '200' }] } },
    },
  });
  try {
    assert.deepEqual(Object.keys(resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env).execution.stages), [
      'frontend-client-deploy', 'backend-server-deploy',
    ]);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

// 项目配置缺省 environments 时整块回退全局同仓库 environments，其余字段仍以项目配置为准。
for (const { projectPath, legacy } of [
  { projectPath: '.agents/yunxiao-release.json', legacy: false },
  { projectPath: '.codex/yunxiao-release.json', legacy: false },
  { projectPath: '.agents/yunxiao-release.json', legacy: true },
]) {
  const fixture = createFixture({
    legacy,
    projectPath,
    defaults: {
      organizationId: 'org-1',
      releaseExecution: {
        pollIntervalSeconds: 5,
        stages: { 'backend-server-deploy': { initialWaitSeconds: 0, timeoutSeconds: 120 } },
      },
    },
    repository: {
      ...common,
      repositoryId: 'global-repository',
      targetBranch: 'release',
      validationCommands: ['echo global'],
      environments: {
        fat: {
          branch: 'testing',
          steps: [
            { type: 'promote-branch' },
            { type: 'pipeline', stage: 'backend-server-deploy', pipelineName: 'server', pipelineId: '200', params: { envs: { branch: 'testing' } } },
          ],
        },
        uat: { branch: 'uat', steps: [{ type: 'promote-branch' }] },
      },
    },
    project: {
      ...common,
      repositoryId: 'project-repository',
      targetBranch: 'master',
      validationCommands: ['npm test'],
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.repository.repositoryId, 'project-repository');
    assert.equal(profile.mergeRequest.targetBranch, 'master');
    assert.deepEqual(profile.validationCommands, ['npm test']);
    assert.deepEqual(Object.keys(profile.environments), ['fat', 'uat']);
    assert.equal(profile.environments.fat.steps[1].pipelineId, '200');
    assert.equal(profile.environments.uat.branch, 'uat');
    assert.equal(profile.execution.pollIntervalSeconds, 5);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

// 项目配置显式声明 environments（含空对象）时不与全局同仓库 environments 合并或回退。
{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository: {
      ...common,
      environments: { uat: { branch: 'uat', steps: [{ type: 'promote-branch' }] } },
    },
    project: {
      ...common,
      environments: {},
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.deepEqual(profile.environments, {});
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

// 项目配置存在旧版 testDeployments 或 fatFlow 覆盖时，不回退全局 environments。
{
  const fixture = createFixture({
    defaults: { organizationId: 'org-1' },
    repository: {
      ...common,
      environments: { uat: { branch: 'uat', steps: [{ type: 'promote-branch' }] } },
    },
    project: {
      ...common,
      testDeployments: [{ environment: 'fat', targetBranch: 'develop', hookUrl: 'https://example.com/hook' }],
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.deepEqual(Object.keys(profile.environments), ['fat']);
    assert.equal(profile.environments.fat.branch, 'develop');
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

{
  const fixture = createFixture({
    legacy: true,
    defaults: {
      organizationId: 'org-1',
      fatFlow: {
        serverDeploy: {
          defaultEnv: 'fat',
          skipProjects: [],
          projects: { 'backend-app': { name: 'legacy-server', pipelineId: '301', envs: { branch: '{branch}' } } },
        },
        clientPackage: { defaultEnv: 'fat', skipProjects: ['backend-app'], frameworkPipeline: {}, javaServicePipelines: [] },
        execution: { pollIntervalSeconds: 10, clientInitialWaitSeconds: 60, clientTimeoutSeconds: 600, serverTimeoutSeconds: 1800 },
      },
    },
    repository: {
      ...common,
      environments: { uat: { branch: 'uat', steps: [{ type: 'promote-branch' }] } },
    },
    project: {
      ...common,
      projectType: 'backend',
      fatTargetBranch: 'fat/fat',
    },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.deepEqual(Object.keys(profile.environments), ['fat']);
    assert.equal(profile.environments.fat.branch, 'fat/fat');
    assert.equal(profile.environments.fat.steps[1].pipelineId, '301');
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

// 项目配置缺省 environments 且全局缺失、无匹配仓库或全局无 environments 时，正常解析为空环境。
for (const scenario of [
  { writeGlobal: false, repository: null },
  { writeGlobal: true, repository: null },
  { writeGlobal: true, repository: { ...common } },
]) {
  const fixture = createFixture({
    writeGlobal: scenario.writeGlobal,
    defaults: { organizationId: 'org-1' },
    repository: scenario.repository,
    project: { ...common, repositoryId: 'project-only' },
  });
  try {
    const profile = resolveReleaseConfiguration(fixture.repositoryRoot, fixture.env);
    assert.equal(profile.repository.repositoryId, 'project-only');
    assert.deepEqual(profile.environments, {});
    assert.deepEqual(profile.execution, {});
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

console.log('release configuration self-test passed');
