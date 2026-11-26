#!/usr/bin/env bash
# 一键启动 Avatar Studio 开发模式（Vite :5180 + Tauri 桌面窗口）。
# macOS 上双击本文件即可运行。
set -euo pipefail

cd "$(dirname "$0")"

log() { printf '\033[36m[启动]\033[0m %s\n' "$*"; }
die() { printf '\033[31m[启动]\033[0m %s\n' "$*" >&2; exit 1; }

command -v node >/dev/null 2>&1 || die "未找到 node，请先安装 Node.js 20+"
command -v npm >/dev/null 2>&1 || die "未找到 npm"
command -v cargo >/dev/null 2>&1 || die "未找到 cargo，请先安装 Rust：https://rustup.rs"

if [ ! -d node_modules ]; then
  log "首次运行，安装前端依赖"
  npm install
fi

if lsof -nP -iTCP:5180 -sTCP:LISTEN >/dev/null 2>&1; then
  die "端口 5180 已被占用，请先关闭占用的进程：lsof -nP -iTCP:5180 -sTCP:LISTEN"
fi

log "启动开发模式（首次编译 Rust 会稍慢，请耐心等待窗口出现）"
exec npm run dev
