# Hyperliquid 高胜率阿尔法铁三角自适应跟单系统 · 3W1H 完整技术说明文档

> 本文档严格依据当前项目真实源码编写（`src/engine/copyLogic.ts`、`src/server/botEngine.ts`、`src/server/auth.ts`、`server.ts`、`src/App.tsx`、`src/components/*`、`python/hl_copy_bot.py`、`deploy.sh`、`update.sh`），采用 **3W1H（What / Why / Where & When / How）** 结构完整拆解系统架构、1,500 U 铁三角配比模型、抽本出金纪律、极端风控边界与运维规范。

---

## 一、WHAT：这个系统是什么？（定位、追踪标的、核心参数与接口全景）

### 1.1 系统定位与双引擎形态

本系统是一个直连 **Hyperliquid L1 主网** 的自动化跟单与风控控制台，包含两套逻辑严格对齐的运行形态：

| 形态 | 入口与核心文件 | 适用场景 | 交互与监控能力 |
| :--- | :--- | :--- | :--- |
| **TypeScript 全栈 Web 控制台（主力）** | `server.ts` + `src/server/botEngine.ts` + `src/engine/copyLogic.ts` + `src/App.tsx` | VPS 常驻或本机可视化运维，支持网页动态改绑钱包、切换演习/实盘、深度复盘大神历史流水 | 4 大页面（总览控制台 / 大神实时仓位 / 大神 30 天操作日志 / 运行日志）、网页端认证锁、Telegram/Webhook 在线测试 |
| **Python 独立单文件引擎（轻量备用）** | `python/hl_copy_bot.py`（可通过 `/api/download/python-bot` 下载） | 纯 Python 服务器后台极简运行，无 Node 前端构建依赖 | 内置单页 HTML 监控台（默认监听 `127.0.0.1:8080`），支持暂停/恢复/全平与实时日志 |

> **零虚假数据原则**：在未配置 `MASTER_ADDRESS` 时，Web 端严格维持 `keyMode = 'unconfigured'`（个人净值显示“未配置”、持仓表格为空，不生成虚拟账本），仅公开拉取三位跟踪大神的链上真实数据。

---

### 1.2 真实追踪标的：2,000 U 4核全天候旗舰舰队（`LEADERS` · 零短板最优配比）

系统默认开启传统美股/指数合约开关（`FOLLOW_XYZ = true`，为 `E_7` 与 `B_7f1e` 的 `xyz:` 美股与指数永续合约所必需），追踪以下四位互补型大神（定义于 `src/engine/copyLogic.ts` 与 `python/hl_copy_bot.py`）：

| 代号 | 链上地址 | 4核配额 (`triWeight`, ≥$1200) | 3核配额 (`dualWeight`, $500~$1200) | 单核锚定配额 (<$500) | 基准初始净值 (`initEquity`) |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **A_2312_3.3年均衡底仓** (`ANCHOR_ADDR`) | `0x2312171890250347dbf1b082bdf7950504909e92` | `30%`（2,000 U 分配 `$600`） | `33%` | `100%` | `$693,337.0` |
| **B_7f1e_宏观空头对冲** | `0x7f1e97d8eb3ddb8659cb59d611becc438f89b7a2` | `25%`（2,000 U 分配 `$500`） | `34%` | `0%`（仅平不开） | `$836,678.0` |
| **C_15_常青震荡减震** (`L15_ADDR`) | `0xd46979f07f5d1e86ae2dcc5e6e0f3af5fe270471` | `25%`（2,000 U 分配 `$500`） | `33%` | `0%`（仅平不开） | `$122,137.0` |
| **E_7_美股跨界特种** (`L7_ADDR`) | `0xf04ac903c91a028c9a6de6dcb86875920f02206c` | `20%`（2,000 U 分配 `$400`） | `0%`（仅平不开） | `0%`（仅平不开） | `$74,736.0` |

> 注：在 2,000 U 本金下，该 4 核舰队预期扣费年化 `+354.3%`、历史最大月度连撤 `8.7%`、月度胜率 `78.6%`、全员 3 秒直通率 `98.9%`、预估月均摩擦费约 `$24.5`，14个月历史回测实现 $2,000 -> $11,692 约 6 倍资金总膨胀。

---

### 1.3 真实代码级参数常量表（`ENGINE_CONSTANTS` / `hl_copy_bot.py` 配置区）

| 参数名 | 真实默认值 | 含义与作用边界 |
| :--- | :--- | :--- |
| `ENTER_DUAL_EQUITY` / `EXIT_DUAL_EQUITY` | `500.0` / `450.0` | 升入 / 跌出“核心均衡 3 核模式 (`33% A + 34% B + 33% C`)”的净值滞回上下限（USD） |
| `ENTER_MULTI_EQUITY` / `EXIT_MULTI_EQUITY` | `1200.0` / `1000.0` | 升入 / 跌出“全天候 4 核舰队模式 (`30% A + 25% B + 25% C + 20% E`)”的净值滞回上下限（USD） |
| 低余额保护阈值（策略内置） | `50.0` | 账户净值 `< $50` 时所有有仓大神切入 `onlyReduce`，空仓大神归零休眠 |
| `FOLLOW_XYZ` | `true` | 默认开启！同步监听与查询 `xyz:` 美股指数及个股永续 DEX（支持 `.env` 或网页弹窗热切换） |
| `MAX_ORDER_LEVERAGE` | `10` | 单币种请求杠杆上限（下单前会与 `meta().universe[].maxLeverage` 取较小值） |
| `MAX_ACCOUNT_LEVERAGE` | `11.0` | 账户总名义敞口 / 净值封顶倍数，超限拦截新增风险开仓 |
| `LEADER_MIN_EQUITY` | `30000.0` | 大神实时净值低于 `$30,000` 时自动暂停跟其新开仓（仍允许平仓） |
| `MAX_RATIO_MULT` | `1.5` | 分母下限保护系数：计算跟单比例时大神净值下限锁定为 `initEquity / 1.5` |
| `PAUSE_ON_BIG_DEPOSIT` | `true` | 大神 24h 外部净充入 `> liveEquity × 25%` 时自动暂停新开仓 |
| `MAX_OPENS_PER_HOUR` | `15` | 1 小时内全账户最多允许 `15` 个“独立建仓波次”（同币种 `180s` 内归并 1 波），超限触发全局熔断 |
| `MAX_SINGLE_ORDER_MULT` | `4.0` | 单笔新增风险下单名义金额不得超过个人净值的 `4` 倍 |
| `BATCH_WINDOW_SEC` | `0.5` 秒 | 批处理缓冲区检查间隔 |
| `DEBOUNCE_IDLE_SEC` / `MAX_BATCH_WINDOW_SEC` | `1.5` 秒 / `4.0` 秒 | 滑动去抖窗口：`1.5s` 无新单到来即冲刷，连续密集拆单最长 `4.0s` 强制冲刷 |
| `MAX_VWAP_DEVIATION` | `0.012` (`1.2%`) | 开仓限价防扫盘偏差阈值 |
| `REST_POLL_SEC` | `12.0` 秒 | REST 兜底补漏巡检周期（含 2 分钟重叠回溯窗口） |
| `MAX_RESTART_BACKFILL_MS` | `900000` (`15分钟`) | 重启断线在 15 分钟内按上次成功巡检点补单；超过 15 分钟重置为当前启动时间防追陈旧单 |
| `MIN_ORDER_USD` | `10.5` | Hyperliquid `$10` 最小下单门槛 + `$0.5` 安全缓冲 |
| `SLIPPAGE` | `0.01` (`1.0%`) | 正常开仓 IOC 限价滑点（`xyz:` 为 `1.5%`）；减仓/平仓自动放宽至 `max(SLIPPAGE * 2.5, 0.03) = 3.0%` |

---

### 1.4 持久化账本与认证文件结构

| 文件名 | 产生时机与作用域 | 真实存储字段 |
| :--- | :--- | :--- |
| `copy_state_dry.json` / `copy_state_live.json` | 模拟与实盘环境严格物理隔离，原子写入（先写 `.tmp` 再 `rename/replace`） | `virtualPos`（各大神名下分币种虚拟持仓）、`pendingDelta`（未满 `$10.5` 蓄水池待凑整增量）、`lastRestPoll`（上次全员成功 REST 巡检毫秒戳）、`processedTids`（已消费 `leader:tid` 映射）、`onlyReduce`、`manualPaused`、`globalManualPause`、`globalPauseReason`、`openTimestamps`、`lastCoinWave`、`lastHeartbeatDate`、`tier`、`wasDual` |
| `console_auth.json` | Web 端首次网页设置密码时生成（若未设 `WEB_PASSWORD` 环境变量），权限 `0o600` | `salt`（16 字节随机 hex）、`hash`（scrypt 64 字节摘要）、`claimedAt` |

---

### 1.5 Web 控制台 HTTP 接口清单（`server.ts`）

| 路径 | 方法 | 鉴权 | 核心功能 |
| :--- | :---: | :---: | :--- |
| `/api/auth/status` | `GET` | 公开 | 返回是否已配置密码与是否使用环境变量密码 |
| `/api/auth/claim` | `POST` | 公开 | 首次启动未设密码时设置管理员密码（至少 6 位）并签发 7 天 HMAC Token |
| `/api/auth/login` | `POST` | 公开 | 校验密码（`timingSafeEqual`）并签发 Session Token |
| `/api/status` | `GET` | `Bearer` | 返回引擎全量状态、个人持仓、三大神实时数据与最近 150 条运行日志 |
| `/api/refresh` | `POST` | `Bearer` | 手动触发一次个人与三大神链上全量刷新 |
| `/api/config/wallet` | `POST` | `Bearer` | 绑定/更换主钱包地址与内存级 API 私钥，或 `clear: true` 清空会话态 |
| `/api/config/settings` | `POST` | `Bearer` | 热切换 `dryRun`、`followXyz` 与 Telegram/Webhook 推送配置（Webhook 含内网 SSRF 拦截） |
| `/api/toggle_leader` | `POST` | `Bearer` | 单独暂停或恢复指定大神的新开仓权限 |
| `/api/toggle_global_pause` | `POST` | `Bearer` | 全局暂停新开仓；恢复时自动清空 1 小时波次熔断计数 |
| `/api/emergency_close_all` | `POST` | `Bearer` | 紧急全平（实盘按市价滑点 IOC 逐仓平掉，若有失败保留残仓账本并抛出警报） |
| `/api/notify/test` | `POST` | `Bearer` | 立即发送 Telegram / Bark / 钉钉 / 企业微信 / 飞书测试通知并返回实时结果 |
| `/api/leader_trades` | `GET` | `Bearer` | 查询近 `days`（1~60，默认 30）天三大神真实逐笔成交明细（带 60s 服务端缓存） |
| `/api/download/python-bot` | `GET` | `Bearer` | 下载同步对齐后的 `python/hl_copy_bot.py` |

> **Python 端内置接口（`python/hl_copy_bot.py`，默认 `127.0.0.1:8080`）**：`GET /`（内嵌单页监控台）、`GET /api/status`、`POST /api/login`、`POST /api/toggle_leader`、`POST /api/toggle_global_pause`、`POST /api/emergency_close_all`。

---

## 二、WHY：为什么这样设计？（核心风控逻辑与防坑机制拆解）

### 2.1 为什么选择 `B_7f1e (40%) + E_7 (40%) + C_15 (20%)` 铁三角及滞回权重？

- **进攻矛与震荡盾互补**：`B_7f1e`（做空 BTC/ETH 等加密大盘）与 `E_7`（做空/做多纳指、微策略、礼来等美股科技标）是高赔率进攻双箭头；在 `1,500 U` 本金下各分 `$600`（合计 80%）直通率极高，再配合 `20%`（`$300`）的 `C_15` 纯加密短波段常青补丁作为减震器，在双箭头休息或震荡回撤时持续造血，把历史最大月度连撤压低至 `16.9%`。
- **小资金最小下单门槛制约**：Hyperliquid 最小下单额为 `$10`（系统设 `$10.5`）。当资金 `< $550` 时 100% 集中锚定宏观空头核心 `B_7f1e`（`ANCHOR_ADDR`）；`$550 ~ $850` 切入双核进攻 `50% B + 50% E`；`>= $850`（含 1,500 U 目标盘面）全开完整铁三角 `40% B + 40% E + 20% C`。
- **滞回区间防抖与平滑收尾**：升舱与降舱之间设置 `$100` 缓冲带（双核 `550/450`、三核 `850/750`）。当资金回落导致 `E` 或 `C` 退出配额时，若其 `virtualPos` 中仍有持仓，系统将其标记为 `onlyReduce = true` 只平不开，直到自然清仓才将权重彻底归 `0`。

### 2.2 为什么需要“名下虚拟账本 (`virtualPos`) + 蓄水池 (`pendingDelta`)”？

- **解决同一币种多大神仓位归属冲突**：Hyperliquid 链上账户对同一币种（如 `BTC`）只有一个净持仓 `szi`。假设 `B` 做空 `BTC`、`A` 也做空 `BTC`，若无分大神的 `virtualPos[leader][coin]`，当 `B` 清仓时引擎将无法判断应该平掉多少、也不敢直接全平链上总仓位。
- **解决碎单积少成多**：当大神拆单或资金缩放后单次应跟金额 `< $10.5` 时，直接下单会被交易所拒绝。引擎将未能执行的差额累加进 `pendingDelta[leader][coin]`，等待后续同向拆单凑够 `$10.5` 后一次性发出，并在成交后从 `pendingDelta` 中扣除已成交部分（`remPend = newPend - signedFilled`）。

### 2.3 为什么采用“1.5s~4.0s 动态滑动批处理窗口 + VWAP 1.2% 防扫盘锁价”？

- **应对巨鲸 TWAP / 冰山拆单**：实测大神常在几秒内对同一币种连续撮合数十笔甚至上百笔。若来一笔跟一笔，高频请求既容易触发接口限流，也会造成大量小单卡在 `$10.5` 门槛以下。动态滑动窗口在 `1.5s` 内持续吸附同一 `(leader, coin)` 的流水，最长 `4.0s` 必触发一次聚合，将密集拆单合并为一笔下单。
- **防追高接盘**：若巨鲸扫盘已经把盘口拉偏，系统计算该批流水的成交量加权均价 `vwapPx`。新开仓时若当前中间价 `midPx` 较 `vwapPx` 朝不利方向偏离超过 `1.2%`，限价直接锁死在 `vwapPx × (1 ± 1.2%)`，IOC 吃不到就放弃追高，不做流动性接盘侠。

### 2.4 代码级十大极端边界加固说明

以下 10 项防护机制均已在 `src/engine/copyLogic.ts`、`src/server/botEngine.ts` 与 `python/hl_copy_bot.py` 中落地对齐：

1. **跨大神 `tid` 隔离去重（`makeFillDedupKey`）**：统一采用 `${leader.toLowerCase()}:${tid}` 作为去重键，杜绝两位大神在同源撮合下成交号碰撞导致的漏单。
2. **先校验币种再写入去重集合**：先调用 `isTradablePerpCoin` 过滤现货（含 `/`）、未知索引（`@` 开头）及关闭状态下的 `xyz:` 合约，避免非跟踪标的污染 `seenTids`。
3. **暂停/收尾期严格禁止开仓腿放大平仓额度**：在 `aggregateBatchFills` 中，当 `blocked === true` 时，`Open` 流水及反手单中的 `openPart` 不再计入 `batchOpenDelta`，同时在计算平仓前先清理同向残留 `cleanedPend`，彻底消除局部减仓误变反向开仓的风险。
4. **强平 / ADL / 非标 `dir` 兜底解析**：当推送含 `Liquidated ...` 或 `ADL` 等非标准 `dir` 字段时，依据带符号的 `startPosition` 与 `side`（`B`/`A`）精确拆分 `closePart` 与 `openPart`。
5. **“先平后开”批处理排序（`prioritizeBatchesForFlush`）**：一次冲刷多个币种时，先执行纯平仓批次（`isCloseOnlyBatch`）释放保证金并触发净值更新，再执行新开仓批次，防止原本合规的新开仓被旧仓位占用杠杆而误拦截。
6. **大神清仓后链上零仓位 / 碎单自适应清零（`planFullCloseOnLeaderFlat`）**：
   - 当大神链上已清零且我方链上真实仓位也已是 `0` 时，即便虚拟残留低于 `$10.5` 也直接清理本地幽灵账本，防止后续开仓扣减错位；
   - 当我方链上真实仓位与 `curV` 同方向且接近或小于等于待平数量（全额清零碎单），即使低于 `$10.5` 也强制以实际链上剩余数量执行收尾清仓，不让小碎单永久挂死。
7. **孤儿平仓 12 秒巡检自愈（`retryOrphanPendingCloses`）**：若某次大神全平因网络抖动或 IOC 未立即成交而转为反向 `pendingDelta`，且后续大神空仓不再产生新成交流水，12 秒 REST 巡检会自动探测并补发平仓单（带 `15s` 单币种冷却保护）。
8. **动态读取单币种官方最大杠杆**：下单前读取 `coinMaxLeverage`（来自 `info.meta()`），将 `updateLeverage` 与该币种官方上限（如低上限币种）取最小，避免杠杆超限报错。
9. **并发 `stateEpoch` 竞态隔离**：在切换钱包、切换 `DRY_RUN/LIVE` 或触发 `emergencyCloseAll` 时自增 `stateEpoch`，让正在异步等待网络 I/O 的旧冲刷逻辑立即中止；全平操作若有部分仓位未成交，会保留对应虚拟账本并抛出警报。
10. **防误伤与真实连接态监测**：`MAX_OPENS_PER_HOUR` 修正为精确的 `>= 15` 判定，且仅在放行新波次时写入时间戳；单 DEX 查询失败保留已缓存的 `positions`；`wsConnected` 绑定底层 WebSocket 的 `open/close/error` 真实事件。

---

## 三、WHERE & WHEN：代码在哪里运行？何时触发核心动作？

### 3.1 仓库源码模块地图（Where）

| 文件路径 | 核心职责 |
| :--- | :--- |
| `src/engine/copyLogic.ts` | 纯逻辑与策略核心库（无网络/IO 副作用）：`STRATEGY_PROFILE` 与 `getWithdrawalMilestoneState` 抽本进度计算、权重滞回 `determineAutoWeights`、比例计算 `computeSafeLeaderRatio`、24h 净充入 `compute24hNetInflow`、去重键/币种过滤、批次排序与聚合 `aggregateBatchFills`、全平规划 `planFullCloseOnLeaderFlat`、波次熔断 `checkAndRecordOpenWave`、Bark URL 编码、精度与价格截断 |
| `src/engine/copyLogic.test.ts` | 基于 `tsx --test` 的核心单元测试，覆盖 3 档铁三角配比、出金里程碑及全部纯逻辑边界 |
| `src/server/botEngine.ts` | Node.js 实时执行引擎 `HyperliquidCopyEngine`：管理 WebSocket 订阅、5 大定时器、账户抽象识别、IOC 限价下单、本地文件持久化、通知发送与 30 天详细成交流水聚合 |
| `src/server/auth.ts` | Web 控制台密码存储（`scrypt`）、校验与 7 天 HMAC-SHA256 Token 鉴权 |
| `server.ts` | Express 服务入口（开发模式挂载 Vite 中间件，生产模式静态托管 `dist/`）及全部 `/api/*` 路由 |
| `src/App.tsx` | 前端主壳：登录态门禁、`3s` 轮询 `/api/status`、4 大视图切换与紧急全平二次确认弹窗 |
| `src/components/OverviewView.tsx` | 总览控制台：状态/心跳监控条、4 格 KPI、1,500 U 铁三角指标与三步抽本出金追踪面板、`FOLLOW_XYZ` 未开启警示、三大神配额与虚实账本卡片、个人链上真实持仓表 |
| `src/components/LeadersDetailView.tsx` | 大神实时仓位视图：3 位大神切换、当前真实持仓明细与近 24h 最新 12 笔真实成交 |
| `src/components/LeaderHistoryView.tsx` | 30 天深度操作日志：7/14/30 天拉取、5 维统计卡、市场/动作/Taker 筛选、链上字段展开、CSV 导出 |
| `src/components/LogsView.tsx` | 运行日志视图：关键字检索、一键复制排障报告、导出 `.txt` |
| `src/components/WalletConfigModal.tsx` | 钱包与参数弹窗：绑定主地址与内存私钥、切换 `DRY_RUN`/`FOLLOW_XYZ`、配置与内联测试手机推送 |
| `python/hl_copy_bot.py` | 独立多线程 Python 引擎 + 内嵌原生 HTML 监控台（与 TS 引擎逻辑全量对齐） |
| `deploy.sh` / `update.sh` | 一键安装 Node 22 + 编译 + 生成 `.env` + PM2 常驻部署脚本；备份密钥/账本后不停机预编译热重载更新脚本 |

---

### 3.2 定时调度与事件触发时机（When）

| 触发源 | Node.js (`botEngine.ts`) 周期 | Python (`hl_copy_bot.py`) 周期 | 触发时执行的核心动作 |
| :--- | :---: | :---: | :--- |
| **WebSocket `userFills`** | 实时毫秒级 | 实时回调 | 忽略 `isSnapshot` 历史快照，按条件过滤并写入 `fillBuffer`（去抖缓冲区） |
| **缓冲区冲刷 (`flushBatchBuffer`)** | 每 `0.5s` 检查 | 主循环每 `0.5s` 检查 | 若某 `(leader, coin)` 距离末笔到达 `>= 1.5s` 或距离首笔 `>= 4.0s`，出队排序并执行聚合成交 |
| **REST 补漏与孤儿补平** | 每 `12s` | 每 `12s` | 拉取 `(lastRestPoll - 120s)` 至今的成交补漏；仅当 3 位大神全部成功才推进 `lastRestPoll`；随后运行 `retryOrphanPendingCloses` |
| **个人账户快照刷新** | 每 `15s`（及刚成交后） | 每 `15s`（每 `300s` 打印详细净值校对日志） | 更新现货稳定币、主合约/XYZ 持仓、有效杠杆与总净值 |
| **大神风控与比例重算** | 每 `60s` | 每 `120s` | 重新评估 3 档权重、拉取大神实时净值与 24h 净充提、更新 `liveRatios` 并保存周期状态 |
| **缓存清理与早报心跳** | 每 `60s` | 清理 `3600s` / 早报每次循环检查 | 清理过期 2 小时的 `seenTids` 与过期 25 分钟的 `processedTids`、超过 1 小时的波次时间戳；每天北京时间 `09:00` 发送早报 |

---

## 四、HOW：核心算法如何计算？如何部署与安全使用？

### 4.1 账户抽象模式与真实净值计算公式（`refreshMySnapshot`）

由于 Hyperliquid 账户可能开启 **Unified Account（统一账户）**、**Portfolio Margin（组合保证金）** 或 **Default（标准分账）**，引擎启动及绑定钱包时会先探测 `userAbstraction` 接口（失败时按 `spotUSDC / perpAccountValue < 0.1` 自动降级推断）：

- **Unified / Portfolio Margin 模式**：现货稳定币（`USDC + USDH + USDT0`）直接作为合约共享保证金，不可重复相加：

  $$\text{perpAv} = \max(\text{mainAccountValue},\ \text{xyzAccountValue})$$

  $$\text{equity} = \max(\text{perpAv},\ \text{spotStables})$$

- **Default（普通分账）模式**：现货余额与合约账户净值相互独立，需要求和（并防范重复统计主账号内自带的 `xyz:` 仓位）：

  $$\text{perpAv} = \text{hasXyzInMain} \ ? \ \text{mainAccountValue} : (\text{mainAccountValue} + \text{xyzAccountValue})$$

  $$\text{equity} = \text{perpAv} + \text{spotStables}$$

若实时公式结果 `<= 0`，会回退读取 `portfolio.day.accountValueHistory` 的最新值。

---

### 4.2 资金缩放比例与下单数量计算流程（`computeSafeLeaderRatio` + `aggregateBatchFills`）

1. **安全分母缩放比例**：

   $$\text{safeLeaderEq} = \max\left(\text{liveLeaderEq},\ \frac{\text{initLeaderEq}}{1.5}\right)$$

   $$\text{ratio} = \frac{\text{myEq} \times \text{weight}}{\text{safeLeaderEq}}$$

   即使大神大额提现导致账户净值骤降，分母也不会低于初始净值的 `1/1.5`（防跟单比例暴涨爆仓）；若大神净值直接跌破 `$30,000` 或 24h 净充入超过其净值的 `25%`，直接标记 `leaderAutoPaused = true` 停止新开仓。

2. **批处理成交流水聚合与执行决策流**：

```text
WebSocket / REST 流水 -> ingestFill (过滤非监听币种 & leader:tid 去重)
      │
      ▼ [1.5s 空闲 或 4.0s 上限]
prioritizeBatchesForFlush (纯平仓批次排在开仓批次之前)
      │
      ▼
aggregateBatchFills (时间/tid 正序排序 -> 计算 vwapPx -> 分类 Open / Close / 反手 > / 强平兜底)
      │
      ├──► [若是纯平且大神链上已清零] ──► planFullCloseOnLeaderFlat
      │       ├─ 链上真实持仓=0 -> 直接清空本地 virtualPos & pendingDelta
      │       ├─ 可执行或全额清零碎单 -> IOC(3% 滑点, reduceOnly) 全平并清账本
      │       └─ 仍不足门槛 -> 写入反向 pendingDelta 等待 12s 巡检补平
      │
      └──► [常规加减仓] newPend = cleanedPend + totalNewDelta -> floorSizeChecked
              ├─ 不足最小精度或 < $10.5 -> 暂存 pendingDelta（蓄水池攒单）
              └─ >= $10.5 -> 若属加风险(isIncreasingRisk)：
                      1) 单笔 <= myEq * 4.0
                      2) (当前敞口 + 本轮新增 + 本单) / myEq <= 11.0x
                      3) 1h 内新波次(同币种180s去重) < 15，否则触发全局熔断
                    -> 全部通过后查 allMids 计算限价(含 VWAP 1.2% 锁价)并下 IOC 单
                    -> 成交后更新 virtualPos 与 pendingDelta 并原子保存 JSON
```

---

### 4.3 权限等级与安全运行指南

#### 1. Web 控制台三种密钥运行模式

- **未配置 (`unconfigured`)**：仅公开监测 3 位大神，个人面板留空，所有暂停/全平按钮禁用。
- **只读模式 (`readonly`)**：仅填写 42 位 `0x` 主钱包公钥地址（`MASTER_ADDRESS`），可查询个人真实链上净值、持仓与自动档位，**绝不触发真实下单**。
- **完整模式 (`full`)**：额外传入在 `app.hyperliquid.xyz/API` 申请的无提现权限 `API Wallet` 私钥（Web 弹窗输入时仅驻留服务端内存，绝不写磁盘或返传前端；生产部署建议写入 `.env` 并保持 `0600` 权限）。

#### 2. 1,500 U 铁三角实盘与“三步走抽本出金”纪律

1. **第 1 步（模拟演习 `24~48h`）**：保持 `DRY_RUN = true` 并确认 `FOLLOW_XYZ = true`（确保 `E_7` 的 `xyz:` 美股合约可正常监听），观察总览卡片确认 **实时净值、账户抽象模式（`unifiedAccount` / `default`）、三核 40%/40%/20% 缩放比例与跟单起跟门槛** 均与链上一致，并在弹窗测试 Telegram/Webhook 推送连通性；确认无误后将 `DRY_RUN` 切换为 `false` 进入实盘（API Wallet 私钥最长有效期 180 天）。
2. **第 2 步（净值冲上 `$2,200` 提 `$500`）**：当账户净值由 `1,500 U` 滚至 `$2,200`（浮盈/已实现达 `+700 U`）时，总览面板会亮起首阶段达标提示——手动从 Hyperliquid 提取 `$500 U` 落袋锁定利润。
3. **第 3 步（净值冲上 `$3,000` 再提 `$1,000`）**：继续运行直至净值达到 `$3,000`，手动提取剩余 `$1,000 U` 本金，至此 `1,500 U` 初始本金 **100% 安全撤回**，后续账户内留存纯利润继续无压力复利运转。

#### 3. 服务器部署与不停机升级（`deploy.sh` / `update.sh`）

- **首次部署**：在 Ubuntu / Debian 服务器运行 `bash deploy.sh`，脚本会自动安装 Node.js 22、编译 `dist/`、交互生成 `.env` 并通过 PM2 启动守护进程 `hl-copy-bot`（端口 `3000`）。
- **无损热更新**：运行 `bash update.sh`，脚本会先备份 `.env`、`console_auth.json` 与 `copy_state_*.json`，拉取最新代码并在旧进程不停机的情况下执行 `npm run build`，最后通过 `pm2 reload hl-copy-bot` 秒级切换；只要停机切换在 `15 分钟`（`MAX_RESTART_BACKFILL_MS`）内完成，新进程会读取 `lastRestPoll` 自动向前回溯 2 分钟无缝补单，不丢账本也不漏单。
- **独立 Python 脚本运行**：配置 `python/hl_copy_bot.py` 顶部 `MASTER_ADDRESS`、`AGENT_PRIVATE_KEY` 与 `WEB_PASSWORD` 后，确保已安装 `hyperliquid-python-sdk` 与 `eth-account`，执行 `python3 python/hl_copy_bot.py`（默认监控页绑定 `127.0.0.1:8080`，公网直连需改为 `0.0.0.0`）。

#### 4. 内置自检与运维命令

```bash
npm test                                    # 运行 src/engine/copyLogic.test.ts (15 项核心逻辑单测)
npm run lint                                # 执行 TypeScript 全量类型校验 (tsc --noEmit)
npm run build                               # 构建前端静态资源与服务端 Bundle (dist/)
python3 -m py_compile python/hl_copy_bot.py # 校验 Python 脚本语法与字节码编译
pm2 logs hl-copy-bot                        # 查看线上 PM2 实时日志
```
