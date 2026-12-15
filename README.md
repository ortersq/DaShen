# Hyperliquid 余额自适应跟单台 (v6.3)

基于 Hyperliquid 主网双核大神（`#15` 加密全 Taker 常青树 + `#7` 美股 7 连胜蜕变猎手）的实时跟单引擎与 Web 控制台：

- **全程真实链上数据**：未配置个人钱包私钥时，仅直连 Hyperliquid Info API 拉取公开大神的真实净值、持仓与成交；绝不展示任何虚假个人余额或模拟持仓。
- **滞回双核/单核自适应**：净值 `>= $600` 自动切入双核（70% `#15` + 30% `#7`）；跌破 `$500` 后先对 `#7` 只平不开收尾，平完自动切回 100% 单核 `#15`。
- **v6.3 全套风控补丁**：
  1. 12 秒 REST 补漏仅在所有大神轮询均成功时才推进 `last_rest_poll`，断网恢复 100% 补齐。
  2. 暂停/收尾状态在计算平仓增量前先清空遗留同向待攒碎单 `pend`。
  3. WebSocket 与 REST 并发入队前严格按 `(time, tid)` 排序。
  4. Bark 推送路径参数采用全量 URL 编码（防止 `/` 截断）。

---

## 一、上传到 GitHub

```bash
git init
git add .
git commit -m "init: hyperliquid adaptive copy trading console v6.3"
git branch -M main
git remote add origin https://github.com/你的用户名/你的仓库名.git
git push -u origin main
```

> `.gitignore` 已自动排除 `.env`、`console_auth.json` 与 `copy_state_*.json`，不会把私钥和状态文件推上 GitHub。

---

## 二、服务器一键部署（Ubuntu / Debian VPS）

SSH 登录你的服务器后，执行下面**这一行命令**即可完成 Node.js 22 安装、编译、`.env` 配置引导与 PM2 开机自启守护：

```bash
git clone https://github.com/你的用户名/你的仓库名.git hl-copy-bot && cd hl-copy-bot && bash deploy.sh
```

常用运维命令：

```bash
pm2 logs hl-copy-bot      # 查看实时运行日志
pm2 restart hl-copy-bot   # 修改 .env 后重启生效
pm2 stop hl-copy-bot      # 停止服务
```
