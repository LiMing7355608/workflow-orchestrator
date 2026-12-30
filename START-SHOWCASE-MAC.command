#!/bin/zsh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

# 补充常见 Node / pnpm / Homebrew 路径，避免从 Finder 双击时 PATH 缺失
for candidate in \
  "$HOME/.nvm/current/bin" \
  "$SCRIPT_DIR/../workflow-orchestrator/.tmp/codex-pnpm" \
  "$HOME/.local/share/pnpm" \
  "/opt/homebrew/bin" \
  "/usr/local/bin"
do
  if [ -d "$candidate" ] && [[ ":$PATH:" != *":$candidate:"* ]]; then
    export PATH="$candidate:$PATH"
  fi
done

if ! command -v node >/dev/null 2>&1 && [ -d "$HOME/.nvm/versions/node" ]; then
  latest_node="$(ls -1d "$HOME/.nvm/versions/node/"*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$latest_node" ] && [ -d "$latest_node" ]; then
    export PATH="$latest_node:$PATH"
  fi
fi

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 Node.js，请先安装 Node.js 20+ 后重试。"
  read -r "?按回车键退出..."
  exit 1
fi

if [ ! -f "packages/server/dist/portable/portable-demo.js" ] || [ ! -f "packages/web/dist/index.html" ]; then
  if ! command -v pnpm >/dev/null 2>&1; then
    echo "未找到 pnpm 10，请先安装 pnpm 后重试。"
    read -r "?按回车键退出..."
    exit 1
  fi
  if [ ! -d "node_modules/.pnpm" ]; then
    echo "首次启动：正在安装锁定依赖..."
    pnpm install --frozen-lockfile
  fi
  echo "首次准备展示前端与本地服务..."
  pnpm --filter @orchestrator/core build
  pnpm --filter @orchestrator/planner build
  pnpm --filter @orchestrator/web build
  pnpm --filter @orchestrator/server exec tsup src/portable-demo.ts --format esm --out-dir dist/portable
fi

echo "正在启动「智慧图书馆管理系统」成果展台（历史全流程监控 + macOS 实时可交互预览）..."
echo "提示：关闭此终端窗口或按 Ctrl+C 即可停止展台。"

opened=0
node packages/server/dist/portable/portable-demo.js | while IFS= read -r line; do
  echo "$line"
  if [ "$opened" -eq 0 ] && [[ "$line" == *"http://127.0.0.1:"*"/showcase"* ]]; then
    url="$(echo "$line" | sed -n 's#.*\(http://127\.0\.0\.1:[0-9]*/showcase\).*#\1#p')"
    if [ -n "$url" ]; then
      opened=1
      open "$url" >/dev/null 2>&1 || true
    fi
  fi
done
