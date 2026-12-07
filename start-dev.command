#!/usr/bin/env bash
# 一键启动 Avatar Studio 开发环境（Vite :5180 + Tauri 桌面窗口）。
# 用法：在 Finder 中双击本文件，或在终端执行 ./start-dev.command
set -euo pipefail

cd "$(dirname "$0")"

log() { printf '\033[36m[启动]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[启动]\033[0m %s\n' "$*" >&2; exit 1; }

# 依赖检查
command -v node >/dev/null 2>&1 || die "未找到 node，请先安装 Node.js 20+：https://nodejs.org"
command -v npm >/dev/null 2>&1 || die "未找到 npm"
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || die "Node.js 版本过低（当前 $(node -v)），需要 20+"
command -v cargo >/dev/null 2>&1 || die "未找到 cargo，请先安装 Rust：https://rustup.rs"

# 首次运行或依赖不完整时安装
if [ ! -d node_modules ] || [ ! -x node_modules/.bin/tauri ]; then
  log "安装前端依赖"
  npm install
fi

# 清理上次残留的开发服务器
if lsof -nP -iTCP:5180 -sTCP:LISTEN >/dev/null 2>&1; then
  PIDS="$(lsof -t -nP -iTCP:5180 -sTCP:LISTEN)"
  if ps -o command= -p $PIDS | grep -qiE 'vite|node'; then
    log "端口 5180 被残留的开发进程占用，正在关闭（PID: $PIDS）"
    kill $PIDS 2>/dev/null || true
    sleep 1
  fi
  if lsof -nP -iTCP:5180 -sTCP:LISTEN >/dev/null 2>&1; then
    die "端口 5180 被其他程序占用：$(ps -o command= -p $(lsof -t -nP -iTCP:5180 -sTCP:LISTEN) | head -1)"
  fi
fi

log "启动开发模式（首次编译 Rust 会稍慢，请耐心等待窗口出现）"
exec npm run dev
