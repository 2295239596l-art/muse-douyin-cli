#!/usr/bin/env bash
set -euo pipefail

INSTALL_ROOT="${DOUYIN_CLI_INSTALL_DIR:-$HOME/.local/share/muse-douyin-cli}"
BIN_DIR="${HOME}/.local/bin"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

echo "[1/5] 检查 Node.js 环境..."
if ! command -v node >/dev/null 2>&1; then
  echo "未检测到 Node.js，尝试自动安装 Node.js 20..."
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y && sudo apt-get install -y curl ca-certificates gnupg
    curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
    sudo apt-get install -y nodejs
  else
    echo "错误: 请先在云电脑中安装 Node.js (>= 18.18)" >&2
    exit 1
  fi
fi

echo "[2/5] 检查 ffmpeg (用于 AI 看视频抽帧与提音频，可选但强烈推荐)..."
if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    sudo apt-get update -y && sudo apt-get install -y ffmpeg || true
  fi
fi

echo "[3/5] 部署 muse-douyin-cli 到 ${INSTALL_ROOT}..."
mkdir -p "${INSTALL_ROOT}" "${BIN_DIR}"
cp -r "${SRC_DIR}/package.json" "${SRC_DIR}/bin" "${SRC_DIR}/src" "${SRC_DIR}/skill" "${INSTALL_ROOT}/"

cd "${INSTALL_ROOT}"
npm install --omit=dev

echo "[4/5] 安装 Playwright Chromium 内核与系统运行库..."
npx playwright install --with-deps chromium || npx playwright install chromium

chmod +x "${INSTALL_ROOT}/bin/douyin.mjs"
ln -sf "${INSTALL_ROOT}/bin/douyin.mjs" "${BIN_DIR}/douyin"
if [ -w /usr/local/bin ]; then
  ln -sf "${INSTALL_ROOT}/bin/douyin.mjs" /usr/local/bin/douyin
elif command -v sudo >/dev/null 2>&1; then
  sudo ln -sf "${INSTALL_ROOT}/bin/douyin.mjs" /usr/local/bin/douyin || true
fi

echo "[5/5] 安装 douyin-cli Skill..."
for SKILL_BASE in "$HOME/.muse/skills" "$HOME/.claude/skills" "$HOME/.agents/skills"; do
  mkdir -p "${SKILL_BASE}/douyin-cli"
  cp -f "${INSTALL_ROOT}/skill/douyin-cli/SKILL.md" "${SKILL_BASE}/douyin-cli/SKILL.md"
done

if ! echo "$PATH" | grep -q "${BIN_DIR}"; then
  export PATH="${BIN_DIR}:$PATH"
  if [ -f "$HOME/.bashrc" ] && ! grep -q 'HOME/.local/bin' "$HOME/.bashrc"; then
    echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
  fi
fi

echo ""
echo "部署完成! 版本校验:"
"${BIN_DIR}/douyin" --help | head -n 5
