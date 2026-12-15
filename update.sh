#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  Hyperliquid 跟单台 · 无损安全一键更新脚本"
echo "  (保证正在运行的跟单策略、仓位账本与 API 私钥 100% 不受影响)"
echo "============================================================"

# 确保在项目根目录运行
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

BACKUP_DIR=".backup_$(date +%Y%m%d_%H%M%S)"
mkdir -p "${BACKUP_DIR}"

echo "[1/5] 备份当前核心状态文件与密钥配置..."
# 严格备份 .env、运行账本、管理员密码
if [ -f ".env" ]; then
  cp -a .env "${BACKUP_DIR}/.env"
fi
if [ -f "console_auth.json" ]; then
  cp -a console_auth.json "${BACKUP_DIR}/console_auth.json"
fi
for f in copy_state_*.json; do
  if [ -f "$f" ]; then
    cp -a "$f" "${BACKUP_DIR}/$f"
  fi
done

echo "[2/5] 拉取 GitHub 最新代码..."
# 暂存本地非跟踪修改，确保 pull 顺畅
git stash >/dev/null 2>&1 || true
git fetch origin main
git pull origin main

# 恢复密钥与账本（防止任何 git 操作意外覆盖）
if [ -f "${BACKUP_DIR}/.env" ]; then
  cp -a "${BACKUP_DIR}/.env" .env
fi
if [ -f "${BACKUP_DIR}/console_auth.json" ]; then
  cp -a "${BACKUP_DIR}/console_auth.json" console_auth.json
fi
for f in "${BACKUP_DIR}"/copy_state_*.json; do
  if [ -f "$f" ]; then
    cp -a "$f" ./
  fi
done

echo "[3/5] 安装最新依赖..."
npm install --legacy-peer-deps

echo "[4/5] 预编译新版本 (旧版本进程期间仍在继续运行)..."
npm run build

echo "[5/5] 热重载服务 (PM2 进程平滑切换，自动接续上次 last_rest_poll 时间戳)..."
if command -v pm2 >/dev/null 2>&1; then
  pm2 reload hl-copy-bot || pm2 restart hl-copy-bot
  pm2 save
else
  echo "提示：未检测到 PM2 命令，请手动重启服务: npm start"
fi

# 保留最近 5 个备份目录，清理过旧备份
ls -dt .backup_* 2>/dev/null | tail -n +6 | xargs rm -rf 2>/dev/null || true

echo "============================================================"
echo "  恭喜！已平滑完成无损更新！"
echo "  - 策略账本 (copy_state): 已完整保留并接续"
echo "  - 钱包私钥 (.env): 未被改动"
echo "  - 查看实时日志: pm2 logs hl-copy-bot"
echo "============================================================"
