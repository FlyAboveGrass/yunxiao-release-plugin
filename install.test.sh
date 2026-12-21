#!/usr/bin/env bash

set -euo pipefail

readonly ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
readonly TEST_DIR="$(mktemp -d)"
trap 'rm -rf "$TEST_DIR"' EXIT

# 1. 校验版本号格式、旧插件壳已彻底清理及 7 个共享 Skills 结构完整性。
readonly EXPECTED_VERSION="$(node -e 'const pkg=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); if(!/^\d+\.\d+\.\d+$/.test(pkg.version)) process.exit(1); console.log(pkg.version);' "$ROOT_DIR/package.json")"

for removed_path in \
  "$ROOT_DIR/.agents" \
  "$ROOT_DIR/.claude-plugin" \
  "$ROOT_DIR/plugins" \
  "$ROOT_DIR/install-codex.sh" \
  "$ROOT_DIR/install-claude.sh"; do
  if [[ -e "$removed_path" ]]; then
    echo "1.0.0 不应保留旧插件壳路径: $removed_path" >&2
    exit 1
  fi
done

if ! grep -Fq '用户名称（真实名字）：' "$ROOT_DIR/skills/yunxiao-release-01-configure/SKILL.md"; then
  echo '成员配置必须明确提示用户名称（真实名字）' >&2
  exit 1
fi

readonly EXPECTED_SKILLS=(
  yunxiao-release-01-configure
  yunxiao-release-02-prepare-mr
  yunxiao-release-03-sync-comments
  yunxiao-release-04-fix-review-comments
  yunxiao-release-05-finalize
  yunxiao-release-deploy-environment
  yunxiao-release-deploy-multi-repository
)

actual_skill_count="$(find "$ROOT_DIR/skills" -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
if [[ "$actual_skill_count" -ne "${#EXPECTED_SKILLS[@]}" ]]; then
  echo "Skill 数量与阶段清单不一致: $actual_skill_count" >&2
  exit 1
fi

for skill_name in "${EXPECTED_SKILLS[@]}"; do
  skill_file="$ROOT_DIR/skills/$skill_name/SKILL.md"
  if [[ ! -f "$skill_file" ]] || ! grep -Fqx "name: $skill_name" "$skill_file"; then
    echo "Skill 阶段名称或目录不匹配: $skill_name" >&2
    exit 1
  fi
  if grep -Eq 'plugins/yunxiao-release|\.\./\.\./references|<plugin-root>|<插件路径>' "$skill_file"; then
    echo "Skill 仍包含旧版插件相对路径: $skill_file" >&2
    exit 1
  fi
done

# 2. 在隔离 HOME 中测试本地安装（无 ~/.claude 目录时不创建、PATH 提示、Token 检测）。
FAKE_HOME="$TEST_DIR/home"
mkdir -p "$FAKE_HOME/.config/yunxiao-release" "$FAKE_HOME/.agents/skills/unrelated-skill"
printf 'YUNXIAO_ACCESS_TOKEN=test-token\n' >"$FAKE_HOME/.config/yunxiao-release/credentials.env"

install_output="$(
  HOME="$FAKE_HOME" \
  XDG_DATA_HOME="$FAKE_HOME/.local/share" \
  XDG_CONFIG_HOME="$FAKE_HOME/.config" \
  PATH="/usr/bin:/bin:$(dirname "$(command -v node)")" \
  bash "$ROOT_DIR/install.sh"
)"

grep -Fq "yunxiao-release v${EXPECTED_VERSION} 已安装" <<<"$install_output"
grep -Fq '不在当前 PATH 中' <<<"$install_output"
grep -Fq '检测到 YUNXIAO_ACCESS_TOKEN 已配置' <<<"$install_output"

[[ -L "$FAKE_HOME/.local/bin/yunxiao-release" ]]
[[ ! -e "$FAKE_HOME/.claude" ]]
[[ "$("$FAKE_HOME/.local/bin/yunxiao-release" --version)" == "$EXPECTED_VERSION" ]]
for skill_name in "${EXPECTED_SKILLS[@]}"; do
  [[ -f "$FAKE_HOME/.agents/skills/$skill_name/SKILL.md" ]]
done

# 写入旧版残留文件，验证升级覆盖后会被清理。
touch "$FAKE_HOME/.local/share/yunxiao-release/stale-file.txt"

# 3. 模拟仅存在 ~/.claude（尚无 ~/.claude/skills）的 Claude 0.x 插件用户执行 --clean-legacy 迁移。
mkdir -p \
  "$FAKE_HOME/.claude/plugins/cache/yunxiao-release-community" \
  "$FAKE_HOME/.claude/plugins/marketplaces/yunxiao-release-community" \
  "$FAKE_HOME/.codex/plugins/cache/yunxiao-release-community"
cat >"$FAKE_HOME/.codex/config.toml" <<'EOF'
[marketplaces.yunxiao-release-community]
source_type = "git"

[plugins."yunxiao-release@yunxiao-release-community"]
enabled = true

[plugins."other@bundled"]
enabled = true
EOF
cat >"$FAKE_HOME/.claude/settings.json" <<'EOF'
{
  "enabledPlugins": {
    "yunxiao-release@yunxiao-release-community": true,
    "keep-me@market": true
  }
}
EOF

upgrade_output="$(
  HOME="$FAKE_HOME" \
  XDG_DATA_HOME="$FAKE_HOME/.local/share" \
  XDG_CONFIG_HOME="$FAKE_HOME/.config" \
  PATH="$FAKE_HOME/.local/bin:/usr/bin:/bin:$(dirname "$(command -v node)")" \
  bash "$ROOT_DIR/install.sh" --clean-legacy
)"

if grep -Fq '不在当前 PATH 中' <<<"$upgrade_output"; then
  echo 'PATH 已包含 ~/.local/bin 时不应提示缺少 PATH' >&2
  exit 1
fi
[[ ! -e "$FAKE_HOME/.local/share/yunxiao-release/stale-file.txt" ]]
[[ ! -e "$FAKE_HOME/.codex/plugins/cache/yunxiao-release-community" ]]
[[ ! -e "$FAKE_HOME/.claude/plugins/cache/yunxiao-release-community" ]]
[[ ! -e "$FAKE_HOME/.claude/plugins/marketplaces/yunxiao-release-community" ]]
if grep -Fq 'yunxiao-release-community' "$FAKE_HOME/.codex/config.toml"; then
  echo '--clean-legacy 未清理 Codex config.toml 残留' >&2
  exit 1
fi
grep -Fq 'other@bundled' "$FAKE_HOME/.codex/config.toml"

# 仅有 ~/.claude 目录时也应自动创建 ~/.claude/skills 并同步全部 7 个软链。
[[ -d "$FAKE_HOME/.claude/skills" ]]
for skill_name in "${EXPECTED_SKILLS[@]}"; do
  link_path="$FAKE_HOME/.claude/skills/$skill_name"
  [[ -L "$link_path" ]]
  [[ "$(readlink "$link_path")" == "$FAKE_HOME/.agents/skills/$skill_name" ]]
done

# 4. 验证自定义 CLAUDE_CONFIG_DIR（同样不含 skills 子目录）也能自动创建软链。
CUSTOM_CLAUDE_DIR="$TEST_DIR/custom-claude"
mkdir -p "$CUSTOM_CLAUDE_DIR"
HOME="$FAKE_HOME" \
XDG_DATA_HOME="$FAKE_HOME/.local/share" \
XDG_CONFIG_HOME="$FAKE_HOME/.config" \
CLAUDE_CONFIG_DIR="$CUSTOM_CLAUDE_DIR" \
PATH="$FAKE_HOME/.local/bin:/usr/bin:/bin:$(dirname "$(command -v node)")" \
bash "$ROOT_DIR/install.sh" >/dev/null
for skill_name in "${EXPECTED_SKILLS[@]}"; do
  [[ -L "$CUSTOM_CLAUDE_DIR/skills/$skill_name" ]]
  [[ "$(readlink "$CUSTOM_CLAUDE_DIR/skills/$skill_name")" == "$FAKE_HOME/.agents/skills/$skill_name" ]]
done

# 5. 验证显式 --ref 与从已安装目录触发 `yunxiao-release install` 自升级都会走远端归档下载。
MOCK_ARCHIVE_SRC="$TEST_DIR/remote-pkg/yunxiao-release-plugin-remote"
mkdir -p "$MOCK_ARCHIVE_SRC"
cp "$ROOT_DIR/package.json" "$ROOT_DIR/install.sh" "$ROOT_DIR/README.md" "$ROOT_DIR/LICENSE" "$MOCK_ARCHIVE_SRC/"
cp -R "$ROOT_DIR/bin" "$ROOT_DIR/scripts" "$ROOT_DIR/references" "$ROOT_DIR/skills" "$MOCK_ARCHIVE_SRC/"
node -e 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));j.version="1.0.99-remote";fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n");' "$MOCK_ARCHIVE_SRC/package.json"
MOCK_TARBALL="$TEST_DIR/remote-release.tar.gz"
tar -czf "$MOCK_TARBALL" -C "$TEST_DIR/remote-pkg" yunxiao-release-plugin-remote

MOCK_BIN="$TEST_DIR/mock-bin"
MOCK_CURL_LOG="$TEST_DIR/curl-urls.log"
mkdir -p "$MOCK_BIN"
cat >"$MOCK_BIN/curl" <<EOF
#!/usr/bin/env bash
set -euo pipefail
printf '%s\n' "\${@: -1}" >>"$MOCK_CURL_LOG"
cat "$MOCK_TARBALL"
EOF
chmod +x "$MOCK_BIN/curl"

# 5a. 从本地仓库显式传 --ref v1.0.99 必须走远端下载而非复用本地目录。
HOME="$FAKE_HOME" \
XDG_DATA_HOME="$FAKE_HOME/.local/share" \
XDG_CONFIG_HOME="$FAKE_HOME/.config" \
PATH="$MOCK_BIN:$FAKE_HOME/.local/bin:/usr/bin:/bin:$(dirname "$(command -v node)")" \
bash "$ROOT_DIR/install.sh" --ref v1.0.99 >/dev/null

[[ "$("$FAKE_HOME/.local/bin/yunxiao-release" --version)" == '1.0.99-remote' ]]
grep -Fqx 'https://github.com/FlyAboveGrass/yunxiao-release-plugin/archive/v1.0.99.tar.gz' "$MOCK_CURL_LOG"

# 5b. 将已安装目录版本改为旧值，再通过 `yunxiao-release install` 触发自升级，验证走远端 main 下载。
: >"$MOCK_CURL_LOG"
node -e 'const fs=require("fs");const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,"utf8"));j.version="1.0.0-old";fs.writeFileSync(p,JSON.stringify(j,null,2)+"\n");' "$FAKE_HOME/.local/share/yunxiao-release/package.json"
[[ "$("$FAKE_HOME/.local/bin/yunxiao-release" --version)" == '1.0.0-old' ]]

HOME="$FAKE_HOME" \
XDG_DATA_HOME="$FAKE_HOME/.local/share" \
XDG_CONFIG_HOME="$FAKE_HOME/.config" \
PATH="$MOCK_BIN:$FAKE_HOME/.local/bin:/usr/bin:/bin:$(dirname "$(command -v node)")" \
"$FAKE_HOME/.local/bin/yunxiao-release" install >/dev/null

[[ "$("$FAKE_HOME/.local/bin/yunxiao-release" --version)" == '1.0.99-remote' ]]
grep -Fqx 'https://github.com/FlyAboveGrass/yunxiao-release-plugin/archive/main.tar.gz' "$MOCK_CURL_LOG"

# 6. 测试 --uninstall：清理 CLI 与全部 7 个 Skill 及 Claude 软链，保留无关 Skill 与 ~/.config/yunxiao-release/。
HOME="$FAKE_HOME" \
XDG_DATA_HOME="$FAKE_HOME/.local/share" \
XDG_CONFIG_HOME="$FAKE_HOME/.config" \
bash "$ROOT_DIR/install.sh" --uninstall >/dev/null

[[ ! -e "$FAKE_HOME/.local/bin/yunxiao-release" ]]
[[ ! -e "$FAKE_HOME/.local/share/yunxiao-release" ]]
[[ -d "$FAKE_HOME/.agents/skills/unrelated-skill" ]]
[[ "$(<"$FAKE_HOME/.config/yunxiao-release/credentials.env")" == 'YUNXIAO_ACCESS_TOKEN=test-token' ]]
for skill_name in "${EXPECTED_SKILLS[@]}"; do
  [[ ! -e "$FAKE_HOME/.agents/skills/$skill_name" ]]
  [[ ! -e "$FAKE_HOME/.claude/skills/$skill_name" && ! -L "$FAKE_HOME/.claude/skills/$skill_name" ]]
done

# 7. 验证管道执行模式可正确进入主流程。
piped_help="$(sed 's/^  main "$@"$/  main --help/' "$ROOT_DIR/install.sh" | bash)"
grep -Fq 'install.sh --uninstall' <<<"$piped_help"

printf 'install tests passed\n'
