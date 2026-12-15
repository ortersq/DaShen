#!/usr/bin/env bash
set -euo pipefail

echo "============================================================"
echo "  Hyperliquid 余额自适应跟单台 · 服务器一键部署脚本"
echo "============================================================"

# 1. 检查/安装 Node.js 22+
NEED_NODE=0
if ! command -v node >/dev/null 2>&1; then
  NEED_NODE=1
else
  NODE_MAJOR=$(node -v | sed 's/^v//' | cut -d. -f1)
  if [ "${NODE_MAJOR:-0}" -lt 22 ]; then
    NEED_NODE=1
  fi
fi

if [ "$NEED_NODE" -eq 1 ]; then
  echo "[1/5] 安装 Node.js 22 LTS..."
  if command -v apt-get >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y nodejs git build-essential
  elif command -v yum >/dev/null 2>&1; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
    sudo yum install -y nodejs git
  else
    echo "请先手动安装 Node.js >= 22 再重新运行本脚本。"
    exit 1
  fi
else
  echo "[1/5] 检测到 Node.js $(node -v)，跳过安装。"
fi

# 2. 安装依赖并编译构建
echo "[2/5] 安装项目依赖并编译构建..."
npm install --legacy-peer-deps
npm run build

# 3. 初始化 .env 环境变量文件
if [ ! -f ".env" ]; then
  echo "[3/5] 生成 .env 配置文件..."
  cp .env.example .env
  if [ -t 0 ]; then
    read -r -p "请输入主钱包公开地址 MASTER_ADDRESS (可留空稍后在网页/手改 .env): " INPUT_MASTER
    read -r -s -p "请输入 API Wallet 私钥 AGENT_PRIVATE_KEY (可留空只读): " INPUT_KEY
    echo ""
    read -r -s -p "请设置 Web 控制台登录密码 WEB_PASSWORD (建议必填): " INPUT_PWD
    echo ""
    read -r -p "是否先开启模拟演习 DRY_RUN? [Y/n]: " INPUT_DRY
    DRY_VAL="true"
    if [[ "${INPUT_DRY:-Y}" =~ ^[Nn]$ ]]; then
      DRY_VAL="false"
    fi

    # 安全写入 .env
    python3 -c '
import pathlib, sys
p = pathlib.Path(".env")
text = p.read_text(encoding="utf-8")
repl = {
  "MASTER_ADDRESS=": f"MASTER_ADDRESS={sys.argv[1]}",
  "AGENT_PRIVATE_KEY=": f"AGENT_PRIVATE_KEY={sys.argv[2]}",
  "WEB_PASSWORD=": f"WEB_PASSWORD={sys.argv[3]}",
  "DRY_RUN=true": f"DRY_RUN={sys.argv[4]}",
}
for k, v in repl.items():
  lines = text.splitlines()
  lines = [v if ln.startswith(k) else ln for ln in lines]
  text = "\n".join(lines) + "\n"
p.write_text(text, encoding="utf-8")
' "${INPUT_MASTER}" "${INPUT_KEY}" "${INPUT_PWD}" "${DRY_VAL}" 2>/dev/null || {
      sed -i "s|^MASTER_ADDRESS=.*|MASTER_ADDRESS=${INPUT_MASTER}|" .env
      sed -i "s|^AGENT_PRIVATE_KEY=.*|AGENT_PRIVATE_KEY=${INPUT_KEY}|" .env
      sed -i "s|^WEB_PASSWORD=.*|WEB_PASSWORD=${INPUT_PWD}|" .env
      sed -i "s|^DRY_RUN=.*|DRY_RUN=${DRY_VAL}|" .env
    }
  fi
  chmod 600 .env
else
  echo "[3/5] 检测到已有 .env，保留现有密钥配置。"
fi

# 4. 安装并使用 PM2 守护进程启动
echo "[4/5] 配置 PM2 后台守护进程..."
if ! command -v pm2 >/dev/null 2>&1; then
  sudo npm install -g pm2
fi

pm2 delete hl-copy-bot >/dev/null 2>&1 || true
pm2 start npm --name "hl-copy-bot" -- start
pm2 save

echo "[5/5] 配置开机自启..."
pm2 startup | tail -n 1 | bash >/dev/null 2>&1 || true

PUBLIC_IP=$(curl -fsSL https://api.ipify.org 2>/dev/null || echo "你的服务器IP")
echo "============================================================"
echo "  部署完成！"
echo "  访问地址: http://${PUBLIC_IP}:3000"
echo "  查看日志: pm2 logs hl-copy-bot"
echo "  重启服务: pm2 restart hl-copy-bot"
echo "  无损更新: cd hl-copy-bot && bash update.sh"
echo "  修改密钥: nano .env && pm2 restart hl-copy-bot"
echo "============================================================"
