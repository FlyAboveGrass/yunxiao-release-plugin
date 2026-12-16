#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const legacyMarketplace = 'yunxiao-release-community';
const legacyPluginIds = new Set([
  'yunxiao-release@yunxiao-release-community',
  'yunxiao-release@personal',
]);

const resolveHome = (env = process.env) =>
  [env.HOME, env.USERPROFILE].find((value) => value && isAbsolute(value)) || homedir();

// 按 TOML 词法解析表头（[table] 或 [[array]]），允许引号内含 ] 并忽略引号外 # 行尾注释。
const parseTomlTableHeader = (line) => {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith('[')) return null;
  const isArray = trimmed.startsWith('[[');
  const openLen = isArray ? 2 : 1;
  let quote = null;
  let escaped = false;
  let closeIndex = -1;

  for (let i = openLen; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return null;
    } else if (ch === ']') {
      if (isArray) {
        if (trimmed[i + 1] !== ']') return null;
        closeIndex = i;
        break;
      }
      closeIndex = i;
      break;
    }
  }

  if (closeIndex < 0) return null;
  const trailing = trimmed.slice(closeIndex + openLen).trimStart();
  if (trailing && !trailing.startsWith('#')) return null;

  const rawHeader = trimmed.slice(0, closeIndex + openLen);
  const inner = trimmed.slice(openLen, closeIndex).trim();
  if (!inner) return null;
  return { rawHeader, inner, isArray };
};

// 将 TOML 点分表头键路径拆分为去引号后的键名数组，用于精确匹配插件/marketplace 配置段。
const parseTomlKeySegments = (inner) => {
  const segments = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i >= inner.length) break;
    let value = '';
    if (inner[i] === '"') {
      let raw = '"';
      i += 1;
      let escaped = false;
      while (i < inner.length) {
        const ch = inner[i++];
        raw += ch;
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') break;
      }
      try { value = JSON.parse(raw); } catch { value = raw.slice(1, -1); }
    } else if (inner[i] === "'") {
      i += 1;
      while (i < inner.length && inner[i] !== "'") value += inner[i++];
      if (i < inner.length && inner[i] === "'") i += 1;
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== '.' && !/\s/.test(inner[i])) i += 1;
      value = inner.slice(start, i);
    }
    segments.push(value);
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i < inner.length && inner[i] === '.') i += 1;
  }
  return segments;
};

const isLegacyCodexTomlHeader = (header) => {
  const segments = parseTomlKeySegments(header.inner);
  if (segments[0] === 'marketplaces' && segments[1] === legacyMarketplace) return true;
  if (segments[0] === 'plugins' && legacyPluginIds.has(segments[1])) return true;
  return false;
};

// 从 Codex config.toml 中安全剔除旧版 yunxiao-release 相关表段，完整保留其余配置与项目信任记录。
export const stripLegacyCodexToml = (content) => {
  const lines = content.split(/\r?\n/);
  const kept = [];
  const removedHeaders = [];
  let skipping = false;

  for (const line of lines) {
    const header = parseTomlTableHeader(line);
    if (header) {
      if (isLegacyCodexTomlHeader(header)) {
        skipping = true;
        removedHeaders.push(header.rawHeader);
        continue;
      }
      skipping = false;
    }
    if (!skipping) kept.push(line);
  }

  const normalized = kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '');
  const nextContent = normalized ? `${normalized.trimEnd()}\n` : '';
  return { content: nextContent, removedHeaders };
};

// 使用随机临时文件原子替换目标文件，并保留原文件权限位（如 0600）。
const writeFileAtomic = (filePath, content) => {
  const originalMode = existsSync(filePath) ? statSync(filePath).mode & 0o777 : 0o600;
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporaryPath, content, { encoding: 'utf8', flag: 'wx', mode: originalMode });
    chmodSync(temporaryPath, originalMode);
    renameSync(temporaryPath, filePath);
  } catch (error) {
    rmSync(temporaryPath, { force: true });
    throw error;
  }
};

// 安全删除 JSON 对象中的指定键，仅在确实发生变更时原子写回文件。
const cleanJsonKeys = (filePath, selectContainer, keysToRemove, { dryRun }) => {
  if (!existsSync(filePath)) return [];
  const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
  const container = selectContainer(parsed);
  if (!container || typeof container !== 'object' || Array.isArray(container)) return [];
  const removed = [];
  for (const key of keysToRemove) {
    if (Object.hasOwn(container, key)) {
      delete container[key];
      removed.push(key);
    }
  }
  if (removed.length > 0 && !dryRun) {
    writeFileAtomic(filePath, `${JSON.stringify(parsed, null, 2)}\n`);
  }
  return removed;
};

// 清理旧版 Codex / Claude 插件配置与缓存，严禁触碰 ~/.config/yunxiao-release/ 下的用户数据与 Token。
export const cleanLegacyPlugins = ({ env = process.env, dryRun = false } = {}) => {
  const home = resolveHome(env);
  const codexHome = env.CODEX_HOME && isAbsolute(env.CODEX_HOME) ? env.CODEX_HOME : resolve(home, '.codex');
  const claudeHome = env.CLAUDE_CONFIG_DIR && isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : resolve(home, '.claude');

  const summary = {
    dryRun,
    codex: { configFile: null, removedSections: [], removedPaths: [] },
    claude: { updatedFiles: [], removedPaths: [] },
  };

  const codexConfigPath = resolve(codexHome, 'config.toml');
  if (existsSync(codexConfigPath)) {
    const original = readFileSync(codexConfigPath, 'utf8');
    const { content, removedHeaders } = stripLegacyCodexToml(original);
    if (removedHeaders.length > 0) {
      summary.codex.configFile = codexConfigPath;
      summary.codex.removedSections = removedHeaders;
      if (!dryRun) writeFileAtomic(codexConfigPath, content);
    }
  }

  const codexPaths = [
    resolve(codexHome, 'plugins/cache', legacyMarketplace),
    resolve(codexHome, 'plugins/cache/personal/yunxiao-release'),
    resolve(codexHome, 'plugins/marketplaces', legacyMarketplace),
  ];
  for (const target of codexPaths) {
    if (existsSync(target)) {
      summary.codex.removedPaths.push(target);
      if (!dryRun) rmSync(target, { recursive: true, force: true });
    }
  }

  const claudeJsonTargets = [
    {
      path: resolve(claudeHome, 'settings.json'),
      select: (data) => data?.enabledPlugins,
      keys: [...legacyPluginIds],
    },
    {
      path: resolve(claudeHome, 'plugins/installed_plugins.json'),
      select: (data) => data?.plugins,
      keys: [...legacyPluginIds],
    },
    {
      path: resolve(claudeHome, 'plugins/known_marketplaces.json'),
      select: (data) => data,
      keys: [legacyMarketplace],
    },
  ];
  for (const target of claudeJsonTargets) {
    const removedKeys = cleanJsonKeys(target.path, target.select, target.keys, { dryRun });
    if (removedKeys.length > 0) {
      summary.claude.updatedFiles.push({ path: target.path, removedKeys });
    }
  }

  const claudePaths = [
    resolve(claudeHome, 'plugins/cache', legacyMarketplace),
    resolve(claudeHome, 'plugins/marketplaces', legacyMarketplace),
  ];
  for (const target of claudePaths) {
    if (existsSync(target)) {
      summary.claude.removedPaths.push(target);
      if (!dryRun) rmSync(target, { recursive: true, force: true });
    }
  }

  return summary;
};

const main = () => {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`Usage:
  yunxiao-release clean-legacy [--dry-run]

清理旧版 Codex / Claude 的 yunxiao-release 插件配置与缓存（不会删除 ~/.config/yunxiao-release/）。`);
    return;
  }
  const dryRun = args.includes('--dry-run');
  if (args.some((arg) => arg !== '--dry-run')) {
    throw new Error(`未知参数: ${args.find((arg) => arg !== '--dry-run')}`);
  }
  const summary = cleanLegacyPlugins({ dryRun });
  console.log(JSON.stringify(summary, null, 2));
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
