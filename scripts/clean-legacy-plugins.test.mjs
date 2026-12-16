#!/usr/bin/env node

import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

import { cleanLegacyPlugins, stripLegacyCodexToml } from './clean-legacy-plugins.mjs';

const sampleCodexToml = `model = "gpt-5"

[marketplaces.openai-primary-runtime]
source_type = "local"

[marketplaces.yunxiao-release-community] # legacy unquoted
source_type = "git"
source = "https://github.com/FlyAboveGrass/yunxiao-release-plugin.git"

[marketplaces."yunxiao-release-community"]
source_type = "git"

[marketplaces.'yunxiao-release-community'.nested]
flag = true

[marketplaces.other] # keep comment
source_type = "git"

[plugins."yunxiao-release@personal"]
enabled = false

[plugins."yunxiao-release@personal".mcp_servers.yunxiao.tools.get_current_user]
approval_mode = "approve"

[plugins."yunxiao-release@yunxiao-release-community"]
enabled = true

[plugins."yunxiao-release@yunxiao-release-community".mcp_servers.yunxiao.tools.create_change_request]
approval_mode = "approve"

[plugins."browser@openai-bundled"] # trailing comment must not swallow section
enabled = true

[plugins."yunxiao-release@personal".extra]
enabled = false

[projects."/Users/example/work[1]/repo"] # bracket inside quotes
trust_level = "trusted"

[plugins."yunxiao-release@yunxiao-release-community".tail]
enabled = false

[[mcp_servers]] # array-of-tables must stop skipping
name = "keep-server"

[projects."/Users/example/orca/yunxiao-release-plugin"]
trust_level = "trusted"
`;

// 验证旧版 Codex/Claude 插件清理的表头边界解析、权限保留与零误删行为。
const run = () => {
  const stripped = stripLegacyCodexToml(sampleCodexToml);
  assert.equal(stripped.removedHeaders.length, 9);
  assert.doesNotMatch(stripped.content, /marketplaces\.["']?yunxiao-release-community/);
  assert.doesNotMatch(stripped.content, /plugins\."yunxiao-release@/);
  assert.match(stripped.content, /\[marketplaces\.other\] # keep comment/);
  assert.match(stripped.content, /\[plugins\."browser@openai-bundled"\] # trailing comment must not swallow section/);
  assert.match(stripped.content, /\[projects\."\/Users\/example\/work\[1\]\/repo"\] # bracket inside quotes/);
  assert.match(stripped.content, /\[\[mcp_servers\]\] # array-of-tables must stop skipping/);
  assert.match(stripped.content, /name = "keep-server"/);
  assert.match(stripped.content, /\[projects\."\/Users\/example\/orca\/yunxiao-release-plugin"\]/);

  const root = mkdtempSync(resolve(tmpdir(), 'yunxiao-clean-legacy-'));
  const env = { HOME: root };
  try {
    mkdirSync(resolve(root, '.codex/plugins/cache/yunxiao-release-community'), { recursive: true });
    mkdirSync(resolve(root, '.codex/plugins/cache/personal/yunxiao-release'), { recursive: true });
    mkdirSync(resolve(root, '.codex/plugins/cache/other-plugin'), { recursive: true });
    const codexConfigPath = resolve(root, '.codex/config.toml');
    writeFileSync(codexConfigPath, sampleCodexToml, { mode: 0o600 });
    chmodSync(codexConfigPath, 0o600);

    mkdirSync(resolve(root, '.claude/plugins/cache/yunxiao-release-community'), { recursive: true });
    mkdirSync(resolve(root, '.claude/plugins/marketplaces/yunxiao-release-community'), { recursive: true });
    mkdirSync(resolve(root, '.claude/plugins/cache/claude-hud'), { recursive: true });
    const claudeSettingsPath = resolve(root, '.claude/settings.json');
    writeFileSync(claudeSettingsPath, JSON.stringify({
      theme: 'light',
      enabledPlugins: {
        'yunxiao-release@yunxiao-release-community': true,
        'claude-hud@claude-hud': true,
      },
    }, null, 2), { mode: 0o600 });
    chmodSync(claudeSettingsPath, 0o600);

    writeFileSync(resolve(root, '.claude/plugins/installed_plugins.json'), JSON.stringify({
      version: 2,
      plugins: {
        'yunxiao-release@yunxiao-release-community': [{ scope: 'user' }],
        'claude-hud@claude-hud': [{ scope: 'user' }],
      },
    }, null, 2));
    writeFileSync(resolve(root, '.claude/plugins/known_marketplaces.json'), JSON.stringify({
      'yunxiao-release-community': { source: { source: 'github' } },
      'claude-hud': { source: { source: 'github' } },
    }, null, 2));

    mkdirSync(resolve(root, '.config/yunxiao-release'), { recursive: true });
    writeFileSync(resolve(root, '.config/yunxiao-release/credentials.env'), 'YUNXIAO_ACCESS_TOKEN=keep-me\n');

    const dry = cleanLegacyPlugins({ env, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.codex.removedSections.length, 9);
    assert.equal(dry.codex.removedPaths.length, 2);
    assert.equal(dry.claude.updatedFiles.length, 3);
    assert.equal(dry.claude.removedPaths.length, 2);
    assert.equal(existsSync(resolve(root, '.codex/plugins/cache/yunxiao-release-community')), true);
    assert.equal(existsSync(resolve(root, '.claude/plugins/cache/yunxiao-release-community')), true);

    const applied = cleanLegacyPlugins({ env, dryRun: false });
    assert.equal(applied.dryRun, false);
    assert.equal(statSync(codexConfigPath).mode & 0o777, 0o600);
    assert.equal(statSync(claudeSettingsPath).mode & 0o777, 0o600);
    assert.equal(existsSync(resolve(root, '.codex/plugins/cache/yunxiao-release-community')), false);
    assert.equal(existsSync(resolve(root, '.codex/plugins/cache/personal/yunxiao-release')), false);
    assert.equal(existsSync(resolve(root, '.codex/plugins/cache/other-plugin')), true);
    assert.equal(existsSync(resolve(root, '.claude/plugins/cache/yunxiao-release-community')), false);
    assert.equal(existsSync(resolve(root, '.claude/plugins/marketplaces/yunxiao-release-community')), false);
    assert.equal(existsSync(resolve(root, '.claude/plugins/cache/claude-hud')), true);

    const claudeSettings = JSON.parse(readFileSync(claudeSettingsPath, 'utf8'));
    assert.deepEqual(claudeSettings.enabledPlugins, { 'claude-hud@claude-hud': true });
    const claudeInstalled = JSON.parse(readFileSync(resolve(root, '.claude/plugins/installed_plugins.json'), 'utf8'));
    assert.deepEqual(Object.keys(claudeInstalled.plugins), ['claude-hud@claude-hud']);
    const claudeMarketplaces = JSON.parse(readFileSync(resolve(root, '.claude/plugins/known_marketplaces.json'), 'utf8'));
    assert.deepEqual(Object.keys(claudeMarketplaces), ['claude-hud']);

    assert.equal(readFileSync(resolve(root, '.config/yunxiao-release/credentials.env'), 'utf8'), 'YUNXIAO_ACCESS_TOKEN=keep-me\n');

    // 幂等验证：二次清理应无残留变更
    const second = cleanLegacyPlugins({ env, dryRun: false });
    assert.deepEqual(second.codex.removedSections, []);
    assert.deepEqual(second.codex.removedPaths, []);
    assert.deepEqual(second.claude.updatedFiles, []);
    assert.deepEqual(second.claude.removedPaths, []);
    console.log('clean-legacy-plugins self-test passed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

run();
