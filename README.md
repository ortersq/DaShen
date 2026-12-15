# Hyperliquid 余额自适应跟单台 (v6.3 最终无瑕版)

基于 Hyperliquid 主网双核大神（`#15` 加密全 Taker 常青树 + `#7` 美股 7 连胜蜕变猎手）的实时跟单引擎与 Web 控制台：

- **全程真实链上数据**：未配置主钱包公开地址与私钥时，个人账户与持仓严格保持空状态（绝不展示任何虚假持仓或模拟数据），仅直连 Hyperliquid Info API 实时拉取大神的真实链上净值、持仓与最新成交。
- **滞回自适应权重**：净值 `>= $600` 自动切入双核（70% `#15` + 30% `#7`）；跌破 `$500` 后先对 `#7` 只平不开平稳收尾，平完自动切回 100% 单核 `#15`。
- **v6.3 极致防踩坑**：
  1. 12 秒 REST 补漏仅在全部大神成功时推进 `last_rest_poll`，断网多久恢复后都 100% 补单。
  2. 暂停/收尾状态在计算平仓增量前预先清空遗留同向待攒碎单 `pend`。
  3. WebSocket 与 REST 并发入队前严格按 `(time, tid)` 正序排序，防止同秒先开后平乱序。
  4. Bark 推送路径参数采用全量 URL 编码，避免 `/` 截断。

## 重要安全说明（交易引擎修复分支）

当前交易安全修复正在独立分支验证，**不要直接将该分支视为已完成实盘认证**。在完整运行测试、模拟 IOC 部分成交/拒单/超时测试、重启恢复测试和主网小额验证前，不建议无人值守实盘运行。

- Node/TypeScript 引擎正在改造为持久化订单意图、客户端订单 ID（cloid）追踪、未知结果暂停、部分成交记账、待执行数量重试和紧急平仓链上复核。
- REST 补单对达到 2,000 笔上限的时间窗进行递归拆分；若遇到请求/分页上限或无法完整确认，会暂停新增风险订单，而不是推进补单游标。
- Hyperliquid 的 `userFillsByTime` 每次最多返回 2,000 笔，且接口只提供最近 10,000 笔历史。超过接口可查询范围的中断无法仅靠该接口保证完整恢复，必须人工对账或接入外部历史数据源。
- Python 独立版尚未完成同等订单生命周期和恢复保护，本修复分支中已阻止它以 `DRY_RUN=false` 启动；它目前只适合模拟/研究，不应作为实盘执行器。

---

## 一、服务器一键部署命令（Ubuntu / Debian VPS）

登录你的云服务器终端，直接复制并运行**这一行命令**：

```bash
git clone https://github.com/ortersq/DaShen.git hl-copy-bot && cd hl-copy-bot && bash deploy.sh
```

该脚本会自动：
1. 检测并安装 Node.js 22 LTS、git、构建工具；
2. 安装项目依赖并完成预编译；
3. 交互式引导生成 `.env`（填写主钱包地址、API 私钥与网页访问密码）；
4. 使用 PM2 在后台常驻运行，并配置服务器开机自启动守护。

部署完成后直接在浏览器访问：`http://你的服务器IP:3000`

---

## 二、服务器一键无损更新命令（更新不影响正在跑的策略）

当你向 GitHub 推送了新代码、想要在服务器上更新最新版本时，**复制并运行下面这一行命令**：

```bash
cd hl-copy-bot && bash update.sh
```

### 为什么更新 100% 不影响正在跑的策略？
1. **自动备份保护密钥与账本**：脚本在拉取代码前先将 `.env`（私钥配置）、`copy_state_*.json`（名下虚拟持仓、待执行碎单蓄水池、已处理成交 TID 记录）与 `console_auth.json` 自动打包备份。
2. **不停机预编译**：新代码在后台运行 `npm run build` 进行预编译，期间当前在线的跟单进程仍在不间断监听行情与下单。
3. **PM2 热重载平滑接续**：编译通过后通过 `pm2 reload` 实现秒级热重载，新引擎启动时无缝读取现有账本，并从上一个成功的 `last_rest_poll` 毫秒时间戳继续增量补单，分毫不差、绝不漏单。

---

## 三、本地代码首次推送到你的 GitHub 仓库

如果你在本地或者想把当前代码上传到你的 GitHub 仓库，执行以下命令：

```bash
git init
git add .
git commit -m "feat: hyperliquid adaptive copy trading console v6.3"
git branch -M main
git remote add origin https://github.com/ortersq/DaShen.git
git push -u origin main
```

> 提示：`.gitignore` 已预设严格排除 `.env`、`console_auth.json` 与 `copy_state_*.json`，绝不会将你的私钥或状态文件上传到 GitHub。

---

## 四、常用运维管理命令

```bash
pm2 logs hl-copy-bot        # 实时查看跟单引擎运行日志
pm2 restart hl-copy-bot     # 修改 .env 密钥后重启
pm2 stop hl-copy-bot        # 暂停服务
cd hl-copy-bot && bash update.sh  # 一键无损更新
```
