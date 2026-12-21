#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGlobalProjectConfig } from './global-config.mjs';

const legacyPrivatePaths = {
  localConfigFile: '.codex/yunxiao-release.local.json',
  runtimeFile: '.codex/runtime/yunxiao-release-mr.json',
  commentsFile: '.codex/runtime/yunxiao-release-comments.md',
};
const projectConfigPath = '.agents/yunxiao-release.json';
const legacyProjectConfigPath = '.codex/yunxiao-release.json';

const defaultConfig = {
  organizationId: '',
  repositoryId: '',
  reviewerMode: 'ask',
  reviewerUserIds: [],
  localConfigFile: '.agents/yunxiao-release.local.json',
  runtimeFile: '.agents/runtime/yunxiao-release-mr.json',
  commentsFile: '.agents/runtime/yunxiao-release-comments.md',
};

export const buildConfig = ({ reviewMode: _reviewMode, ...existing } = {}) => ({ ...defaultConfig, ...existing });

const toIgnoreRule = (file) => `/${file.replaceAll('\\', '/')}`;

const buildGitEnv = (env = process.env) => ({
  PATH: process.env.PATH ?? '',
  ...env,
});

const getPrivateRules = (config = defaultConfig) => {
  const runtimeRules =
    config.runtimeFile === defaultConfig.runtimeFile && config.commentsFile === defaultConfig.commentsFile
      ? ['/.agents/runtime/']
      : [toIgnoreRule(config.runtimeFile), toIgnoreRule(config.commentsFile)];
  return [toIgnoreRule(config.localConfigFile), ...runtimeRules];
};

const isIgnored = (rootDir, file, env = process.env) => {
  const result = spawnSync('git', ['check-ignore', '--no-index', '--quiet', '--', file], {
    cwd: rootDir,
    env: buildGitEnv(env),
  });
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new Error(`无法检查 Git 忽略规则: ${result.stderr?.toString().trim() || 'git check-ignore 执行失败'}`);
};

// 解析 Git 全局忽略文件路径：优先读取 core.excludesFile，未配置时回退 Git 原生 XDG 路径。
export const resolveGlobalGitignorePath = (env = process.env) => {
  const gitEnv = buildGitEnv(env);
  const result = spawnSync('git', ['config', '--global', '--path', '--get', 'core.excludesFile'], {
    env: gitEnv,
    encoding: 'utf8',
  });
  if (result.status === 0) {
    const configured = result.stdout.trim();
    if (configured) return resolve(configured);
  }
  const homeDir = env.HOME || homedir();
  const xdgConfigHome =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : resolve(homeDir, '.config');
  return resolve(xdgConfigHome, 'git/ignore');
};

// 将插件管理的私有状态忽略规则幂等写入 Git 全局忽略文件，保留用户已有规则。
export const updateGlobalGitignore = (config = defaultConfig, env = process.env) => {
  const filePath = resolveGlobalGitignorePath(env);
  const current = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
  const currentLines = current ? current.split(/\r?\n/) : [];
  const rules = getPrivateRules(config);
  const managedRules = new Set(rules);
  const retainedLines = currentLines.filter(
    (rule, index) => !managedRules.has(rule) || currentLines.indexOf(rule) === index,
  );
  const missing = rules.filter((rule) => !retainedLines.includes(rule));
  const removedRules = retainedLines.length !== currentLines.length;
  if (!missing.length && !removedRules && existsSync(filePath)) return filePath;
  mkdirSync(dirname(filePath), { recursive: true });
  const prefix = retainedLines.join('\n').trimEnd();
  const next = `${prefix ? `${prefix}\n` : ''}${missing.join('\n')}${missing.length ? '\n' : ''}`;
  writeFileSync(filePath, next);
  return filePath;
};

// 普通项目在 .gitignore 中写入私有忽略并保留原有规则；已有 .agents 整体规则时放行共享配置并归一化插件管理的规则。
const updateGitignore = (rootDir, config = defaultConfig, env = process.env) => {
  const filePath = resolve(rootDir, '.gitignore');
  const current = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
  const currentLines = current.split(/\r?\n/);
  const privateRules = getPrivateRules(config);
  const hasAgentsWildcard = currentLines.includes('/.agents/*');
  const rules = hasAgentsWildcard || isIgnored(rootDir, projectConfigPath, env)
    ? ['!/.agents/', '/.agents/*', `!/${projectConfigPath}`, ...privateRules.filter((rule) => !rule.startsWith('/.agents/'))]
    : privateRules;
  const generatedPrivateRules = new Set([
    ...getPrivateRules(defaultConfig),
    ...[config.localConfigFile, config.runtimeFile, config.commentsFile].map(toIgnoreRule),
  ]);
  const managedRules = new Set([...rules, ...generatedPrivateRules]);
  const retainedLines = currentLines.filter((rule, index) => {
    if (hasAgentsWildcard && generatedPrivateRules.has(rule) && rule.startsWith('/.agents/')) return false;
    return !managedRules.has(rule) || currentLines.indexOf(rule) === index;
  });
  const missing = rules.filter((rule) => !retainedLines.includes(rule));
  const removedRules = retainedLines.length !== currentLines.length;
  if (!missing.length && !removedRules) return filePath;
  const prefix = retainedLines.join('\n').trimEnd();
  const next = `${prefix ? `${prefix}\n` : ''}${missing.join('\n')}${missing.length ? '\n' : ''}`;
  writeFileSync(filePath, next);
  return filePath;
};

// 双写私有忽略规则：同时写入 Git 全局忽略文件与项目 .gitignore，确保本机跨仓及全团队协作均生效。
const updateAllGitignores = (rootDir, config = defaultConfig, env = process.env) => {
  const globalIgnorePath = updateGlobalGitignore(config, env);
  const projectIgnorePath = updateGitignore(rootDir, config, env);
  return { globalIgnorePath, projectIgnorePath };
};

// 写入本地状态文件前确保私有路径已被 Git 忽略；未忽略时自动补齐全局忽略（避免在 state upsert 阶段意外弄脏 .gitignore）。
export const ensurePrivatePathsIgnored = (rootDir, config = defaultConfig, env = process.env) => {
  if (!existsSync(resolve(rootDir, '.git'))) return null;
  const pathsToCheck = [config.localConfigFile, config.runtimeFile, config.commentsFile].filter(Boolean);
  const allIgnored = pathsToCheck.every((file) => isIgnored(rootDir, file, env));
  if (allIgnored) return null;
  return updateGlobalGitignore(config, env);
};

// 同时校验词法路径和已存在父路径的真实位置，阻止绝对路径、穿越和符号链接逃逸。
const validateProjectPath = (rootDir, configuredPath, label) => {
  if (typeof configuredPath !== 'string' || !configuredPath || /[\r\n\0]/.test(configuredPath)) {
    throw new Error(`${label} 必须是非空项目内相对路径`);
  }
  const relativePath = relative(resolve(rootDir), resolve(rootDir, configuredPath));
  if (isAbsolute(configuredPath) || !relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error(`${label} 必须是项目内相对路径`);
  }
  const existingAncestor = (() => {
    const find = (filePath) => (existsSync(filePath) ? filePath : find(dirname(filePath)));
    return find(resolve(rootDir, configuredPath));
  })();
  const realRelativePath = relative(realpathSync(rootDir), realpathSync(existingAncestor));
  if (realRelativePath.startsWith('..') || isAbsolute(realRelativePath)) {
    throw new Error(`${label} 的现有父路径必须位于项目目录内`);
  }
};

const validateProjectPaths = (rootDir, config) => {
  ['localConfigFile', 'runtimeFile', 'commentsFile', 'versionFile', 'announcementFile']
    .filter((key) => config[key] !== null && config[key] !== undefined)
    .forEach((key) => validateProjectPath(rootDir, config[key], key));
  validateProjectPath(rootDir, projectConfigPath, 'configFile');
  validateProjectPath(rootDir, '.gitignore', 'gitignoreFile');
};

// 先双写全局与项目 .gitignore 忽略私有路径，再原子替换共享配置，失败时保留旧配置。
export const writeProjectConfig = (rootDir, config, env = process.env) => {
  if (!existsSync(resolve(rootDir, '.git'))) throw new Error(`当前目录不是 Git 仓库：${rootDir}`);
  validateProjectPaths(rootDir, config);
  const filePath = resolve(rootDir, projectConfigPath);
  mkdirSync(dirname(filePath), { recursive: true });
  updateAllGitignores(rootDir, config, env);
  const temporaryPath = `${filePath}.tmp`;
  try {
    writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`);
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
  return filePath;
};

// 同时将默认私有状态路径写入 Git 全局忽略文件与当前仓库 .gitignore。
export const configurePrivatePaths = (rootDir, env = process.env) => {
  if (!existsSync(resolve(rootDir, '.git'))) throw new Error(`当前目录不是 Git 仓库：${rootDir}`);
  validateProjectPaths(rootDir, defaultConfig);
  return updateAllGitignores(rootDir, defaultConfig, env);
};

// 迁移前统一检查冲突，禁止在两份本地状态之间猜测应采用哪一份。
const getLegacyMigrations = (rootDir, existing, config) => {
  validateProjectPaths(rootDir, config);
  return Object.entries(legacyPrivatePaths).flatMap(([key, legacyPath]) => {
    if (existing[key] !== legacyPath) return [];
    const sourcePath = resolve(rootDir, legacyPath);
    const targetPath = resolve(rootDir, config[key]);
    if (!existsSync(sourcePath)) return [];
    if (existsSync(targetPath)) throw new Error(`${key} 的新旧默认文件同时存在，请确认保留哪一份后重试`);
    return [{ sourcePath, targetPath }];
  });
};

// 无参数生成可直接编辑的共享配置；已有配置只补默认字段，避免覆盖用户值。
export const configureProject = (rootDir, env = process.env) => {
  const configPath = resolve(rootDir, projectConfigPath);
  const legacyConfigPath = resolve(rootDir, legacyProjectConfigPath);
  if (existsSync(configPath) && existsSync(legacyConfigPath)) {
    throw new Error('新旧项目共享配置同时存在，请确认保留哪一份后重试');
  }
  // 已登记在用户级全局仓库配置中的项目直接复用全局来源，仅双写忽略规则，不再新增项目共享文件。
  if (!existsSync(configPath) && !existsSync(legacyConfigPath)) {
    const global = readGlobalProjectConfig(rootDir, env);
    if (global.repositoryKey) {
      configurePrivatePaths(rootDir, env);
      return null;
    }
  }
  const sourcePath = existsSync(configPath) ? configPath : legacyConfigPath;
  const existing = existsSync(sourcePath) ? JSON.parse(readFileSync(sourcePath, 'utf8')) : {};
  const migrated = { ...existing };
  for (const [key, legacyPath] of Object.entries(legacyPrivatePaths)) {
    if (migrated[key] === legacyPath) migrated[key] = defaultConfig[key];
  }
  const config = buildConfig(migrated);
  const migrations = getLegacyMigrations(rootDir, existing, config);
  const writeConfig = () => {
    const result = writeProjectConfig(rootDir, config, env);
    if (sourcePath === legacyConfigPath && existsSync(legacyConfigPath)) rmSync(legacyConfigPath);
    return result;
  };
  if (migrations.length === 0) return writeConfig();

  updateAllGitignores(rootDir, config, env);
  for (const { targetPath } of migrations) {
    if (!isIgnored(rootDir, relative(rootDir, targetPath), env)) throw new Error(`迁移目标未被 Git 忽略: ${targetPath}`);
  }
  const moved = [];
  try {
    for (const migration of migrations) {
      mkdirSync(dirname(migration.targetPath), { recursive: true });
      renameSync(migration.sourcePath, migration.targetPath);
      moved.push(migration);
    }
    return writeConfig();
  } catch (error) {
    for (const migration of moved.reverse()) renameSync(migration.targetPath, migration.sourcePath);
    if (sourcePath === legacyConfigPath && existsSync(legacyConfigPath)) rmSync(configPath, { force: true });
    throw error;
  }
};

const main = () => {
  if (process.argv.includes('--help')) {
    console.log(`Usage: node configure-project.mjs [--ignore-only]\n\n默认生成 ${projectConfigPath}；--ignore-only 将本地状态路径双写到 Git 全局忽略文件与项目 .gitignore。`);
    return;
  }
  if (process.argv[2] === '--ignore-only' && process.argv.length === 3) {
    const { globalIgnorePath, projectIgnorePath } = configurePrivatePaths(process.cwd());
    console.log(`Git 忽略规则已双写：全局 ${globalIgnorePath}，项目 ${projectIgnorePath}`);
    return;
  }
  if (process.argv.length > 2) throw new Error('configure-project 仅接受 --ignore-only');
  const filePath = configureProject(process.cwd());
  if (filePath) console.log(`项目配置已写入 ${filePath}`);
  else console.log('当前仓库已配置在全局仓库配置中，已双写全局与项目 Git 忽略规则并跳过创建项目配置文件');
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
