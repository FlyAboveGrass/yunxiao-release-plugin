#!/usr/bin/env bash

set -euo pipefail

readonly REPO_SLUG='FlyAboveGrass/yunxiao-release-plugin'
readonly DEFAULT_REF="${YUNXIAO_RELEASE_REF:-main}"
readonly SKILL_NAMES=(
  yunxiao-release-01-configure
  yunxiao-release-02-prepare-mr
  yunxiao-release-03-sync-comments
  yunxiao-release-04-fix-review-comments
  yunxiao-release-05-finalize
  yunxiao-release-deploy-environment
  yunxiao-release-deploy-multi-repository
)

usage() {
  cat <<'EOF'
Usage:
  install.sh [--ref <git-ref>] [--clean-legacy]
  install.sh --uninstall
  install.sh --help

Options:
  --ref <git-ref>   远端安装或升级时指定 Git 分支或标签（默认 main）
  --clean-legacy    安装前同步清理旧版 Codex / Claude 插件配置与缓存（保留 ~/.config/yunxiao-release/）
  --uninstall       卸载 CLI 与 7 个共享 Skills（保留 ~/.config/yunxiao-release/）
  -h, --help        显示帮助
EOF
}

resolve_install_dir() {
  if [[ -n "${YUNXIAO_RELEASE_INSTALL_DIR:-}" ]]; then
    printf '%s\n' "$YUNXIAO_RELEASE_INSTALL_DIR"
    return
  fi
  local data_home="${XDG_DATA_HOME:-$HOME/.local/share}"
  printf '%s/yunxiao-release\n' "$data_home"
}

resolve_bin_dir() {
  printf '%s\n' "${YUNXIAO_RELEASE_BIN_DIR:-$HOME/.local/bin}"
}

resolve_agents_skills_dir() {
  printf '%s\n' "${YUNXIAO_RELEASE_AGENTS_SKILLS_DIR:-$HOME/.agents/skills}"
}

resolve_claude_skills_dir() {
  if [[ -n "${YUNXIAO_RELEASE_CLAUDE_SKILLS_DIR:-}" ]]; then
    printf '%s\n' "$YUNXIAO_RELEASE_CLAUDE_SKILLS_DIR"
    return
  fi
  local claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
  printf '%s/skills\n' "$claude_home"
}

canonical_existing_dir() {
  local dir="$1"
  [[ -d "$dir" ]] || return 1
  (cd "$dir" && pwd -P)
}

check_node_version() {
  command -v node >/dev/null || { echo '缺少命令：node（需要 Node.js 20 或更高版本）' >&2; exit 1; }
  node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 20 ? 0 : 1)" || {
    echo '需要 Node.js 20 或更高版本' >&2
    exit 1
  }
}

# 优先使用本地仓库源码；显式传入 --ref、从已安装目录触发自升级或通过 curl 管道执行时下载远端归档包。
resolve_source_dir() {
  local ref="$1" explicit_ref="$2" temporary_dir="$3"
  local install_dir install_real candidate_dir candidate_real
  install_dir="$(resolve_install_dir)"
  install_real="$(canonical_existing_dir "$install_dir" 2>/dev/null || true)"

  if [[ "$explicit_ref" -eq 0 ]]; then
    if [[ -n "${YUNXIAO_RELEASE_SOURCE_DIR:-}" && -f "$YUNXIAO_RELEASE_SOURCE_DIR/bin/yunxiao-release.mjs" ]]; then
      candidate_real="$(canonical_existing_dir "$YUNXIAO_RELEASE_SOURCE_DIR")"
      if [[ -z "$install_real" || "$candidate_real" != "$install_real" ]]; then
        printf '%s\n' "$candidate_real"
        return
      fi
    fi
    local source_path="${BASH_SOURCE[0]:-}"
    if [[ -n "$source_path" && -f "$source_path" ]]; then
      candidate_dir="$(cd "$(dirname "$source_path")" && pwd -P)"
      if [[ -f "$candidate_dir/bin/yunxiao-release.mjs" && -d "$candidate_dir/skills" ]]; then
        if [[ -z "$install_real" || "$candidate_dir" != "$install_real" ]]; then
          printf '%s\n' "$candidate_dir"
          return
        fi
      fi
    fi
  fi

  command -v curl >/dev/null || { echo '缺少命令：curl' >&2; exit 1; }
  command -v tar >/dev/null || { echo '缺少命令：tar' >&2; exit 1; }
  local archive_url="https://github.com/$REPO_SLUG/archive/${ref}.tar.gz"
  local extract_dir="$temporary_dir/extracted"
  mkdir -p "$extract_dir"
  curl -fsSL "$archive_url" | tar -xz -C "$extract_dir"
  local unpacked_dir
  unpacked_dir="$(find "$extract_dir" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [[ -z "$unpacked_dir" || ! -f "$unpacked_dir/bin/yunxiao-release.mjs" ]]; then
    echo "下载的归档包结构无效：$archive_url" >&2
    exit 1
  fi
  printf '%s\n' "$unpacked_dir"
}

# 卸载运行时目录、可执行软链及全部共享 Skill，绝不触碰 ~/.config/yunxiao-release/。
uninstall_release() {
  local install_dir bin_dir agents_skills_dir claude_skills_dir skill
  install_dir="$(resolve_install_dir)"
  bin_dir="$(resolve_bin_dir)"
  agents_skills_dir="$(resolve_agents_skills_dir)"
  claude_skills_dir="$(resolve_claude_skills_dir)"

  if [[ -L "$bin_dir/yunxiao-release" || -f "$bin_dir/yunxiao-release" ]]; then
    rm -f "$bin_dir/yunxiao-release"
  fi
  if [[ -d "$install_dir" ]]; then
    rm -rf "$install_dir"
  fi
  for skill in "${SKILL_NAMES[@]}"; do
    rm -rf "$agents_skills_dir/$skill"
    if [[ -L "$claude_skills_dir/$skill" || -e "$claude_skills_dir/$skill" ]]; then
      rm -rf "$claude_skills_dir/$skill"
    fi
  done

  echo "已卸载 yunxiao-release CLI 与 ${#SKILL_NAMES[@]} 个共享 Skills。"
  echo "已保留用户配置与 Token：${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/"
}

INSTALL_TEMP_DIR=''
INSTALL_STAGING_DIR=''

# 原子同步运行时文件、可执行软链与跨端共享 Skills，并在检测到 Claude 目录存在时自动同步 skills 软链。
install_release() {
  local source_dir="$1" clean_legacy="$2"
  local install_dir bin_dir agents_skills_dir claude_skills_dir claude_parent_dir skill sync_claude_skills=0
  install_dir="$(resolve_install_dir)"
  bin_dir="$(resolve_bin_dir)"
  agents_skills_dir="$(resolve_agents_skills_dir)"
  claude_skills_dir="$(resolve_claude_skills_dir)"
  claude_parent_dir="$(dirname "$claude_skills_dir")"

  if [[ "$clean_legacy" -eq 1 ]]; then
    echo '正在清理旧版 Codex / Claude 插件残留...'
    node "$source_dir/scripts/clean-legacy-plugins.mjs"
  fi

  mkdir -p "$(dirname "$install_dir")" "$bin_dir" "$agents_skills_dir"
  if [[ -d "$claude_skills_dir" || -d "$claude_parent_dir" ]]; then
    mkdir -p "$claude_skills_dir"
    sync_claude_skills=1
  fi

  INSTALL_STAGING_DIR="$(mktemp -d "$(dirname "$install_dir")/.yunxiao-release.staging.XXXXXX")"

  cp "$source_dir/package.json" "$source_dir/install.sh" "$source_dir/README.md" "$source_dir/LICENSE" "$INSTALL_STAGING_DIR/"
  cp -R "$source_dir/bin" "$source_dir/scripts" "$source_dir/references" "$source_dir/skills" "$INSTALL_STAGING_DIR/"
  chmod +x "$INSTALL_STAGING_DIR/bin/yunxiao-release.mjs" "$INSTALL_STAGING_DIR/install.sh"
  chmod +x "$INSTALL_STAGING_DIR/scripts/fat-flow/"*.sh "$INSTALL_STAGING_DIR/scripts/fat-flow/"*.py

  rm -rf "$install_dir"
  mv "$INSTALL_STAGING_DIR" "$install_dir"
  INSTALL_STAGING_DIR=''
  ln -sfn "$install_dir/bin/yunxiao-release.mjs" "$bin_dir/yunxiao-release"

  for skill in "${SKILL_NAMES[@]}"; do
    if [[ ! -f "$install_dir/skills/$skill/SKILL.md" ]]; then
      echo "缺少 Skill 文件：$install_dir/skills/$skill/SKILL.md" >&2
      exit 1
    fi
    rm -rf "$agents_skills_dir/$skill"
    cp -R "$install_dir/skills/$skill" "$agents_skills_dir/$skill"
    if [[ "$sync_claude_skills" -eq 1 ]]; then
      rm -rf "$claude_skills_dir/$skill"
      ln -sfn "$agents_skills_dir/$skill" "$claude_skills_dir/$skill"
    fi
  done

  local version
  version="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).version)' "$install_dir/package.json")"
  echo "yunxiao-release v${version} 已安装："
  echo "  CLI:    $bin_dir/yunxiao-release -> $install_dir/bin/yunxiao-release.mjs"
  echo "  Skills: $agents_skills_dir/yunxiao-release-* (${#SKILL_NAMES[@]} 个)"
  if [[ "$sync_claude_skills" -eq 1 ]]; then
    echo "  Claude: $claude_skills_dir/yunxiao-release-* -> $agents_skills_dir/yunxiao-release-*"
  fi

  case ":${PATH:-}:" in
    *":$bin_dir:"*) ;;
    *)
      echo ""
      echo "提示：$bin_dir 不在当前 PATH 中，请将其加入 shell 配置（例如 ~/.zshrc）："
      echo "  export PATH=\"$bin_dir:\$PATH\""
      ;;
  esac

  local token_status=0
  node "$install_dir/scripts/configure-token.mjs" --check >/dev/null 2>&1 || token_status=$?
  if [[ "$token_status" -eq 0 ]]; then
    echo "检测到 YUNXIAO_ACCESS_TOKEN 已配置：${XDG_CONFIG_HOME:-$HOME/.config}/yunxiao-release/credentials.env"
  else
    echo "尚未配置 YUNXIAO_ACCESS_TOKEN，请运行：yunxiao-release token"
  fi
}

# 统一入口：解析参数并分发到安装/升级或卸载流程。
main() {
  local mode='install'
  local ref="$DEFAULT_REF"
  local explicit_ref=0
  local clean_legacy=0

  while [[ $# -gt 0 ]]; do
    case "$1" in
      --uninstall)
        mode='uninstall'
        shift
        ;;
      --clean-legacy)
        clean_legacy=1
        shift
        ;;
      --ref)
        [[ $# -ge 2 && -n "$2" ]] || { echo '--ref 缺少参数值' >&2; exit 1; }
        ref="$2"
        explicit_ref=1
        shift 2
        ;;
      -h|--help)
        usage
        return 0
        ;;
      *)
        echo "未知参数：$1" >&2
        usage >&2
        exit 1
        ;;
    esac
  done

  if [[ "$mode" == 'uninstall' ]]; then
    uninstall_release
    return 0
  fi

  check_node_version
  local source_dir
  INSTALL_TEMP_DIR="$(mktemp -d)"
  trap 'rm -rf "${INSTALL_TEMP_DIR:-}" "${INSTALL_STAGING_DIR:-}"' EXIT
  source_dir="$(resolve_source_dir "$ref" "$explicit_ref" "$INSTALL_TEMP_DIR")"
  install_release "$source_dir" "$clean_legacy"
}

if [[ -z "${BASH_SOURCE[0]:-}" || "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
