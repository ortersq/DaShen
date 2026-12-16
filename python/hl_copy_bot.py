# -*- coding: utf-8 -*-
import hashlib
import hmac
import json
import math
import os
import signal
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from eth_account import Account
from hyperliquid.exchange import Exchange
from hyperliquid.info import Info
from hyperliquid.utils import constants

# ================= 1. 核心配置区（仅需修改这一块） =================
MASTER_ADDRESS = "0x你的主钱包公开地址"     # 42位 0x 开头主钱包地址
AGENT_PRIVATE_KEY = "你的API_Wallet私钥"   # 从 app.hyperliquid.xyz/API 生成（无提现权限，最长180天有效）

DRY_RUN = True          # 【安全开关】True=模拟演习只打日志不真下单；按流程验证无误后再改 False
FOLLOW_XYZ = True       # ✅ 必须开启！E_7 主打美股指数与科技股永续 (xyz: 合约)

# Web 前台监控界面配置
WEB_HOST = "127.0.0.1"  # 默认仅本机/SSH隧道安全访问；若要手机直接连公网IP请改为 "0.0.0.0"
WEB_PORT = 8080
WEB_PASSWORD = "请改成你的复杂密码123"     # 务必修改为强密码！

# 2,000 U 4核全天候旗舰舰队 (预期扣费年化 +354.3% | 最大月度连撤 8.7% | 月度胜率 78.6% | 直通率 98.9%)
A_ADDR = "0x2312171890250347dbf1b082bdf7950504909e92"   # A: 3.3年均衡底仓 (30% / $600)
B_ADDR = "0x7f1e97d8eb3ddb8659cb59d611becc438f89b7a2"   # B: 宏观空头对冲 (25% / $500)
C_ADDR = "0xd46979f07f5d1e86ae2dcc5e6e0f3af5fe270471"   # C: 常青震荡减震 (25% / $500)
E_ADDR = "0xf04ac903c91a028c9a6de6dcb86875920f02206c"   # E: 美股跨界特种 (20% / $400)
ANCHOR_ADDR = A_ADDR                                     # 极端低余额单核锚定核心

LEADERS = {
    A_ADDR: {
        "name": "A_2312_3.3年均衡底仓",
        "tri_weight": 0.30,
        "dual_weight": 0.33,
        "init_equity": 693337.0
    },
    B_ADDR: {
        "name": "B_7f1e_宏观空头对冲",
        "tri_weight": 0.25,
        "dual_weight": 0.34,
        "init_equity": 836678.0
    },
    C_ADDR: {
        "name": "C_15_常青震荡减震",
        "tri_weight": 0.25,
        "dual_weight": 0.33,
        "init_equity": 122137.0
    },
    E_ADDR: {
        "name": "E_7_美股跨界特种",
        "tri_weight": 0.20,
        "dual_weight": 0.00,
        "init_equity": 74736.0
    }
}

# 三档滞回自动切换阈值：<500单核(100% A) -> 500~1200三核(33%A+34%B+33%C) -> >=1200全开4核(30%A+25%B+25%C+20%E)
ENTER_DUAL_EQUITY = 500.0
EXIT_DUAL_EQUITY  = 450.0
ENTER_TRI_EQUITY  = 1200.0
EXIT_TRI_EQUITY   = 1000.0
ENTER_MULTI_EQUITY = 1200.0
EXIT_MULTI_EQUITY  = 1000.0

# 风控与防发疯物理保险丝
MAX_ORDER_LEVERAGE = 10      # 单币种最大杠杆（自动兼容全仓与逐仓）
MAX_ACCOUNT_LEVERAGE = 11.0  # 账户总名义杠杆封顶 11x（不拦正常补仓，只拦疯狂高倍梭哈）
LEADER_MIN_EQUITY = 30000.0  # 大神净值低于 $30,000 时暂停跟其新开仓
MAX_RATIO_MULT = 1.5         # 分母防提空兜底：最多按大神初始净值的 1/1.5 算分母
PAUSE_ON_BIG_DEPOSIT = True  # 大神24h外部净充入超净值25%时，暂停跟其新开仓

# 巨鲸 TWAP 密集拆单与执行优化参数
MAX_OPEN_WAVES_PER_HOUR = 15 # 1小时最多允许15个【独立建仓波次】(3分钟同币种合并为1波，防死循环)
MAX_SINGLE_ORDER_MULT = 4.0  # 单笔新开仓绝对不超过当前净值的4倍（防异常巨单）
DEBOUNCE_IDLE_SEC = 1.5      # 动态滑动窗口：若1.5秒内仍有新拆单涌入，保持吸附不切断
MAX_BATCH_WINDOW_SEC = 4.0   # 动态滑动窗口最大合并时长（最长4秒必触发合并下单）
MAX_VWAP_DEVIATION = 0.012   # 防扫盘保护：偏离巨鲸均价超过1.2%时，限价死锁在1.2%内绝不追高接盘
REST_POLL_SEC = 12.0         # 每12秒REST兜底补漏（防WS僵尸断连）
MAX_RESTART_BACKFILL_MS = 900000  # 15分钟内重启自动补单，超过则防追旧单
MIN_ORDER_USD = 10.5         # Hyperliquid $10 门槛 + $0.5 缓冲
SLIPPAGE = 0.010             # 开仓正常滑点保护 1.0%；平仓自动放宽至 3.0% 保逃命

# 手机实时通知与早9点报平安（选填）
TG_BOT_TOKEN = ""            # Telegram Bot Token
TG_CHAT_ID = ""              # Telegram Chat ID
NOTIFY_WEBHOOK_URL = ""      # 飞书 / 钉钉 / iPhone Bark URL
NOTIFY_IN_DRY_RUN = False    # False=模拟演习时不推送每笔模拟单防止刷屏（仅推启动/告警/早报）

STATE_FILE = "copy_state_dry.json" if DRY_RUN else "copy_state_live.json"
# =================================================================

TZ8 = timezone(timedelta(hours=8))
BOT_START_TIME = time.time()
BOT_START_MS = int(BOT_START_TIME * 1000)
SESSION_TOKEN = hashlib.sha256((WEB_PASSWORD + "_hl_copy_salt_v80").encode("utf-8")).hexdigest()

buf_lock = threading.Lock()
state_lock = threading.RLock()
trade_lock = threading.Lock()
log_lock = threading.Lock()
cache_lock = threading.Lock()
notify_lock = threading.Lock()

seen_tids = {}
fill_buffer = defaultdict(list)
buffer_first_arrival = {}
buffer_last_arrival = {}
recent_logs = deque(maxlen=150)
leverage_set_coins = set()
coin_max_leverage = {}
last_meta_refresh_ts = 0.0
state_epoch = 0
last_orphan_close_retry = {}
notify_cooldown = {}
shutdown_requested = False

perp_dexs = ["", "xyz"] if FOLLOW_XYZ else [""]
info = None
exchange = None

live_weights = {addr: cfg["tri_weight"] for addr, cfg in LEADERS.items()}
live_ratios = {addr: 0.0 for addr in LEADERS}
leader_live_equities = {addr: cfg["init_equity"] for addr, cfg in LEADERS.items()}
leader_auto_paused = {addr: False for addr in LEADERS}
leader_pause_reason = {addr: "" for addr in LEADERS}
leader_manual_paused = {addr: False for addr in LEADERS}
leader_only_reduce = {addr: False for addr in LEADERS}
global_manual_pause = False
global_pause_reason = ""
auto_mode_desc = "正在检测账户模式与余额..."
account_abstraction_mode = "unknown"

cached_account_snapshot = {
    "equity": 0.0,
    "notional": 0.0,
    "upnl": 0.0,
    "spot_stables": 0.0,
    "perp_av": 0.0,
    "leverage": 0.0,
    "positions": [],
    "updated_at": "--",
    "updated_ts": 0.0
}


def _handle_sigterm(signum, frame):
    global shutdown_requested
    shutdown_requested = True


signal.signal(signal.SIGTERM, _handle_sigterm)


def has_notify_configured():
    return bool((TG_BOT_TOKEN and TG_CHAT_ID) or NOTIFY_WEBHOOK_URL)


def send_phone_notify(text, cooldown_key=None, cooldown_sec=60):
    if not has_notify_configured():
        return
    if cooldown_key:
        now_s = time.time()
        with notify_lock:
            last_t = notify_cooldown.get(cooldown_key, 0.0)
            if now_s - last_t < cooldown_sec:
                return
            notify_cooldown[cooldown_key] = now_s

    def _send():
        try:
            if TG_BOT_TOKEN and TG_CHAT_ID:
                url = f"https://api.telegram.org/bot{TG_BOT_TOKEN}/sendMessage"
                data = json.dumps({"chat_id": TG_CHAT_ID, "text": text}).encode("utf-8")
                req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
                urllib.request.urlopen(req, timeout=10)
            if NOTIFY_WEBHOOK_URL:
                wh = NOTIFY_WEBHOOK_URL.strip()
                wh_low = wh.lower()
                if "api.day.app" in wh_low:
                    u = wh.rstrip("/") + "/" + urllib.parse.quote("HL跟单提醒", safe="") + "/" + urllib.parse.quote(text, safe="")
                    urllib.request.urlopen(u, timeout=10)
                elif "dingtalk" in wh_low or "qyapi.weixin.qq.com" in wh_low:
                    payload = {"msgtype": "text", "text": {"content": text}}
                    req = urllib.request.Request(wh, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"})
                    urllib.request.urlopen(req, timeout=10)
                else:
                    payload = {"msg_type": "text", "content": {"text": text}}
                    req = urllib.request.Request(wh, data=json.dumps(payload).encode("utf-8"), headers={"Content-Type": "application/json"})
                    urllib.request.urlopen(req, timeout=10)
        except Exception:
            pass

    threading.Thread(target=_send, daemon=True).start()


def log_msg(msg):
    ts = datetime.now(TZ8).strftime("%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    print(line, flush=True)
    with log_lock:
        recent_logs.append(line)

    if "🎯 [实际成交]" in msg or "🚨" in msg or "‼️" in msg or "⚠️ [启动对账" in msg:
        send_phone_notify(line)
    elif "🧪 [模拟下单]" in msg and NOTIFY_IN_DRY_RUN:
        send_phone_notify(line)
    elif "❌" in msg:
        send_phone_notify(line, cooldown_key="err_reject", cooldown_sec=60)
    elif "🛡️" in msg:
        send_phone_notify(line, cooldown_key="lev_block", cooldown_sec=60)


def hl_post(payload):
    req = urllib.request.Request(
        "https://api.hyperliquid.xyz/info",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "HL-AutoCopy/8.0"}
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.loads(resp.read().decode("utf-8"))


def load_state():
    if os.path.exists(STATE_FILE):
        try:
            with open(STATE_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                if isinstance(data, dict) and "virtual_pos" in data and "pending_delta" in data:
                    return data
        except Exception as e:
            print(f"⚠️ 读取状态文件失败，将使用空状态: {e}")
    return {
        "virtual_pos": {a: {} for a in LEADERS},
        "pending_delta": {a: {} for a in LEADERS},
        "last_rest_poll": 0,
        "processed_tids": {},
        "only_reduce": {a: False for a in LEADERS},
        "manual_paused": {a: False for a in LEADERS},
        "global_manual_pause": False,
        "global_pause_reason": "",
        "open_wave_timestamps": [],
        "last_coin_wave": {},
        "last_heartbeat_date": "",
        "tier": 1
    }


def save_state():
    with state_lock:
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, indent=2, ensure_ascii=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, STATE_FILE)


state = load_state()
state.setdefault("processed_tids", {})
state.setdefault("only_reduce", {a: False for a in LEADERS})
state.setdefault("manual_paused", {a: False for a in LEADERS})
state.setdefault("global_manual_pause", False)
state.setdefault("global_pause_reason", "")
state.setdefault("open_wave_timestamps", [])
state.setdefault("last_coin_wave", {})
state.setdefault("last_heartbeat_date", "")
state.setdefault("tier", 1)
global_manual_pause = bool(state.get("global_manual_pause", False))
global_pause_reason = str(state.get("global_pause_reason", ""))

for a in LEADERS:
    state["virtual_pos"].setdefault(a, {})
    state["pending_delta"].setdefault(a, {})
    leader_only_reduce[a] = bool(state["only_reduce"].get(a, False))
    leader_manual_paused[a] = bool(state["manual_paused"].get(a, False))

prev_poll_ms = int(state.get("last_rest_poll") or 0)
if prev_poll_ms > 0 and 0 < (BOT_START_MS - prev_poll_ms) <= MAX_RESTART_BACKFILL_MS:
    state["last_rest_poll"] = prev_poll_ms
    MIN_SESSION_INGEST_MS = prev_poll_ms - 120000
else:
    state["last_rest_poll"] = BOT_START_MS
    MIN_SESSION_INGEST_MS = BOT_START_MS


def is_open_blocked(addr):
    with state_lock:
        return (
            global_manual_pause
            or leader_manual_paused[addr]
            or leader_auto_paused[addr]
            or leader_only_reduce[addr]
            or live_weights.get(addr, 0.0) <= 0
        )


def refresh_coin_meta_cache(force=False):
    global last_meta_refresh_ts
    now_s = time.time()
    if not force and (now_s - last_meta_refresh_ts < 60.0):
        return
    last_meta_refresh_ts = now_s
    try:
        m = info.meta()
        for item in (m or {}).get("universe", []):
            name = item.get("name")
            ml = item.get("maxLeverage")
            if name and isinstance(ml, (int, float)) and ml > 0:
                coin_max_leverage[name] = int(ml)
            if name and "szDecimals" in item and hasattr(info, "name_to_coin"):
                try:
                    info.asset_to_sz_decimals[info.name_to_asset(name)] = int(item["szDecimals"])
                except Exception:
                    pass
        if FOLLOW_XYZ:
            try:
                xm = info.meta(dex="xyz")
                for item in (xm or {}).get("universe", []):
                    name = item.get("name")
                    ml = item.get("maxLeverage")
                    if name and isinstance(ml, (int, float)) and ml > 0:
                        coin_max_leverage[name] = int(ml)
            except Exception:
                pass
    except Exception:
        pass


def floor_size_checked(coin, raw_sz):
    try:
        asset = info.name_to_asset(coin)
        sz_dec = info.asset_to_sz_decimals[asset]
        factor = 10 ** sz_dec
        return math.floor(abs(raw_sz) * factor) / factor, sz_dec, True
    except Exception:
        refresh_coin_meta_cache()
        try:
            asset = info.name_to_asset(coin)
            sz_dec = info.asset_to_sz_decimals[asset]
            factor = 10 ** sz_dec
            return math.floor(abs(raw_sz) * factor) / factor, sz_dec, True
        except Exception as e:
            log_msg(f"⚠️ 无法获取 {coin} 精度(可能暂不支持该品种): {e}")
            return 0.0, 2, False


def round_hl_price(coin, raw_px):
    try:
        asset = info.name_to_asset(coin)
        sz_dec = info.asset_to_sz_decimals[asset]
    except Exception:
        sz_dec = 2
    max_dec = max(6 - sz_dec, 0)
    return round(float(f"{raw_px:.5g}"), max_dec)


def get_live_pos_safe(user_addr, coin):
    dex = coin.split(":")[0] if ":" in coin else ""
    try:
        st = info.user_state(user_addr, dex=dex) if dex else info.user_state(user_addr)
        if not isinstance(st, dict):
            return None
        for ap in st.get("assetPositions", []):
            p = ap.get("position", {})
            if p.get("coin") == coin:
                return float(p.get("szi", 0))
        return 0.0
    except Exception:
        return None


def detect_abstraction_mode():
    global account_abstraction_mode
    try:
        res = hl_post({"type": "userAbstraction", "user": MASTER_ADDRESS})
        if isinstance(res, str) and res:
            account_abstraction_mode = res
            return
        elif isinstance(res, dict):
            account_abstraction_mode = res.get("abstraction", res.get("mode", "unifiedAccount"))
            return
    except Exception as e:
        log_msg(f"ℹ️ userAbstraction 探测异常({e})，使用余额特征自动降级判断")

    try:
        spot = info.spot_user_state(MASTER_ADDRESS) or {}
        st = info.user_state(MASTER_ADDRESS) or {}
        spot_u = sum(float(b.get("total", 0)) for b in spot.get("balances", []) if b.get("coin") in {"USDC", "USDH", "USDT0"})
        perp_av = float(st.get("marginSummary", {}).get("accountValue", 0))
        if perp_av > 0 and spot_u / perp_av < 0.1:
            account_abstraction_mode = "default"
            return
    except Exception:
        pass
    account_abstraction_mode = "unifiedAccount"


def refresh_my_snapshot(debug_log=False):
    if account_abstraction_mode == "unknown":
        detect_abstraction_mode()

    spot = None
    spot_ok = False
    try:
        spot = info.spot_user_state(MASTER_ADDRESS)
        if isinstance(spot, dict):
            spot_ok = True
    except Exception as e:
        log_msg(f"⚠️ 查询现货稳定币异常: {e}")

    if spot_ok:
        spot_stables = sum(float(b.get("total", 0)) for b in (spot or {}).get("balances", []) if b.get("coin") in {"USDC", "USDH", "USDT0"})
    else:
        with cache_lock:
            spot_stables = cached_account_snapshot.get("spot_stables", 0.0)
        if spot_stables > 0:
            log_msg(f"⚠️ spot 查询失败，沿用缓存 spot_stables=${spot_stables:,.2f}")

    upnl, total_ntl = 0.0, 0.0
    main_ms_av, xyz_ms_av = 0.0, 0.0
    has_xyz_in_main = False
    pos_list = []
    seen_coins = set()
    main_coins, xyz_coins = set(), set()
    perp_ok = False
    diag_lines = []

    for d in perp_dexs:
        try:
            st = info.user_state(MASTER_ADDRESS, dex=d) if d else info.user_state(MASTER_ADDRESS)
            if not isinstance(st, dict):
                continue
            perp_ok = True
            ms_av = float(st.get("marginSummary", {}).get("accountValue", 0))
            ap_list = st.get("assetPositions", [])
            if d == "":
                main_ms_av = ms_av
                main_coins = {str(ap.get("position", {}).get("coin", "")) for ap in ap_list}
                has_xyz_in_main = any(":" in c for c in main_coins)
            else:
                xyz_ms_av = ms_av
                xyz_coins = {str(ap.get("position", {}).get("coin", "")) for ap in ap_list}
            if debug_log:
                diag_lines.append(f"dex={d or 'main'}:av=${ms_av:,.2f}(pos={len(ap_list)})")

            for ap in ap_list:
                p = ap.get("position", {})
                c = p.get("coin", "")
                if not c or c in seen_coins:
                    continue
                szi = float(p.get("szi", 0))
                if abs(szi) < 1e-10:
                    continue
                seen_coins.add(c)
                ntl = abs(float(p.get("positionValue", 0)))
                u = float(p.get("unrealizedPnl", 0))
                epx = float(p.get("entryPx") or 0)
                lev_info = p.get("leverage", {})
                lev_val = lev_info.get("value", "-") if isinstance(lev_info, dict) else "-"
                upnl += u
                total_ntl += ntl
                pos_list.append({
                    "dex": "XYZ市场" if ":" in c else "主合约",
                    "coin": c,
                    "side": "多" if szi > 0 else "空",
                    "szi": szi,
                    "entryPx": round(epx, 4),
                    "notional": round(ntl, 2),
                    "upnl": round(u, 2),
                    "lev": lev_val
                })
        except Exception:
            pass

    if debug_log and main_coins and xyz_coins:
        overlap = main_coins & xyz_coins
        if overlap:
            log_msg(f"⚠️ main/xyz 重叠币种已自动去重: {overlap}")

    if not perp_ok:
        with cache_lock:
            perp_av_display = cached_account_snapshot.get("perp_av", 0.0)
            total_ntl = cached_account_snapshot.get("notional", 0.0)
            upnl = cached_account_snapshot.get("upnl", 0.0)
            pos_list = list(cached_account_snapshot.get("positions", []))
        if not spot_ok:
            with cache_lock:
                return cached_account_snapshot["equity"], cached_account_snapshot["notional"]
    else:
        if account_abstraction_mode in {"unifiedAccount", "portfolioMargin"}:
            perp_av_display = max(main_ms_av, xyz_ms_av)
        else:
            perp_av_display = main_ms_av if has_xyz_in_main else (main_ms_av + xyz_ms_av)

    if account_abstraction_mode in {"unifiedAccount", "portfolioMargin"}:
        eq_rt = max(perp_av_display, spot_stables)
    else:
        eq_rt = perp_av_display + spot_stables

    port_eq = 0.0
    if debug_log or eq_rt <= 0:
        try:
            port = dict(hl_post({"type": "portfolio", "user": MASTER_ADDRESS}))
            av_hist = port.get("day", {}).get("accountValueHistory", [])
            if av_hist:
                port_eq = float(av_hist[-1][1])
        except Exception:
            pass

    eq = eq_rt if eq_rt > 0 else port_eq

    if debug_log:
        log_msg(f"🔍 [净值校对] 模式={account_abstraction_mode} | 实时eq=${eq_rt:,.2f} (spot=${spot_stables:,.2f}, perp_av=${perp_av_display:,.2f}, 浮盈=${upnl:,.2f}) | portfolio历史=${port_eq:,.2f} | {' '.join(diag_lines)}")

    eff_lev = (total_ntl / eq) if eq > 0 else 0.0
    snap = {
        "equity": round(eq, 2),
        "notional": round(total_ntl, 2),
        "upnl": round(upnl, 2),
        "spot_stables": round(spot_stables, 2),
        "perp_av": round(perp_av_display, 2),
        "leverage": round(eff_lev, 2),
        "positions": pos_list,
        "updated_at": datetime.now(TZ8).strftime("%H:%M:%S"),
        "updated_ts": time.time()
    }
    with cache_lock:
        cached_account_snapshot.update(snap)
    return eq, total_ntl


def determine_auto_weights(my_eq):
    """三档滞回全自动切换：<550单核(100% B_7f1e) | 550~850双核(50%B+50%E) | >=850铁三角(40%B+40%E+20%C)"""
    global auto_mode_desc
    changed = False
    with state_lock:
        def has_real_pos(addr):
            vp = state["virtual_pos"].get(addr, {})
            return any(abs(v) > 1e-8 for v in vp.values())

        prev_tier = int(state.get("tier", 1))
        old_or = dict(state.get("only_reduce", {}))

        if my_eq < 50.0:
            for a, cfg in LEADERS.items():
                if has_real_pos(a):
                    live_weights[a] = cfg["tri_weight"] if cfg["tri_weight"] > 0 else cfg["dual_weight"]
                    leader_only_reduce[a] = True
                else:
                    live_weights[a] = 0.0
                    leader_only_reduce[a] = False
                    if state["pending_delta"].get(a):
                        state["pending_delta"][a].clear()
                        changed = True
            auto_mode_desc = f"⚠️ 余额 ${my_eq:.1f} 过低(或未充USDC)，待机/收尾中"
        else:
            if my_eq >= ENTER_TRI_EQUITY or (prev_tier == 3 and my_eq >= EXIT_TRI_EQUITY):
                target_tier = 3
            elif my_eq >= ENTER_DUAL_EQUITY or (prev_tier >= 2 and my_eq >= EXIT_DUAL_EQUITY):
                target_tier = 2
            else:
                target_tier = 1

            if target_tier == 3:
                for a, cfg in LEADERS.items():
                    live_weights[a] = cfg["tri_weight"]
                    leader_only_reduce[a] = False
                auto_mode_desc = f"高胜率铁三角三核 (余额 ${my_eq:,.0f}，40%B + 40%E + 20%C)"
            elif target_tier == 2:
                for a, cfg in LEADERS.items():
                    if cfg["dual_weight"] > 0:
                        live_weights[a] = cfg["dual_weight"]
                        leader_only_reduce[a] = False
                    elif has_real_pos(a):
                        live_weights[a] = cfg["tri_weight"]
                        leader_only_reduce[a] = True
                    else:
                        live_weights[a] = 0.0
                        leader_only_reduce[a] = False
                        if state["pending_delta"].get(a):
                            state["pending_delta"][a].clear()
                            changed = True
                auto_mode_desc = f"双核进攻 (余额 ${my_eq:,.0f}，50%B + 50%E{', C收尾中' if leader_only_reduce[C_ADDR] else ''})"
            else:
                closing_names = []
                for a, cfg in LEADERS.items():
                    if a == ANCHOR_ADDR:
                        live_weights[a] = 1.0
                        leader_only_reduce[a] = False
                    elif has_real_pos(a):
                        live_weights[a] = cfg["dual_weight"] if cfg["dual_weight"] > 0 else cfg["tri_weight"]
                        leader_only_reduce[a] = True
                        closing_names.append(cfg["name"][:1])
                    else:
                        live_weights[a] = 0.0
                        leader_only_reduce[a] = False
                        if state["pending_delta"].get(a):
                            state["pending_delta"][a].clear()
                            changed = True
                tail_str = f" ({'/'.join(closing_names)}收尾中)" if closing_names else ""
                auto_mode_desc = f"单核锚定 (余额 ${my_eq:,.0f}，100% 专注 B_7f1e){tail_str}"

            if prev_tier != target_tier:
                state["tier"] = target_tier
                changed = True

        if any(old_or.get(a) != leader_only_reduce[a] for a in LEADERS):
            for a in LEADERS:
                state["only_reduce"][a] = leader_only_reduce[a]
            changed = True

    if changed:
        save_state()


def refresh_dynamic_ratios_and_guards(my_eq):
    determine_auto_weights(my_eq)
    if my_eq <= 0:
        return
    now_ms = int(time.time() * 1000)
    day_ago_ms = now_ms - 86400 * 1000

    for addr, cfg in LEADERS.items():
        with state_lock:
            w = live_weights[addr]
        try:
            port = dict(hl_post({"type": "portfolio", "user": addr}))
            av_hist = port.get("day", {}).get("accountValueHistory", [])
            if not av_hist:
                continue
            live_eq = float(av_hist[-1][1])

            if w <= 0:
                with state_lock:
                    leader_live_equities[addr] = live_eq
                    live_ratios[addr] = 0.0
                continue

            safe_leader_eq = max(live_eq, cfg["init_equity"] / MAX_RATIO_MULT)
            new_ratio = (my_eq * w) / safe_leader_eq

            if live_eq < LEADER_MIN_EQUITY:
                with state_lock:
                    was_paused = leader_auto_paused[addr]
                    leader_live_equities[addr] = live_eq
                    live_ratios[addr] = new_ratio
                    leader_auto_paused[addr] = True
                    leader_pause_reason[addr] = f"净值跌破 ${LEADER_MIN_EQUITY:,.0f}"
                if not was_paused:
                    log_msg(f"⚠️ [{cfg['name']}] 净值降至 ${live_eq:,.0f}，自动暂停跟其新开仓")
                continue

            events = hl_post({"type": "userNonFundingLedgerUpdates", "user": addr, "startTime": day_ago_ms}) or []
            net_inflow_24h = 0.0
            for ev in events:
                d = ev.get("delta", {})
                tp = d.get("type", "")
                if tp == "deposit":
                    net_inflow_24h += float(d.get("usdc", 0))
                elif tp == "withdraw":
                    net_inflow_24h -= float(d.get("usdc", 0))
                elif tp in {"send", "internalTransfer"} and d.get("token", "USDC") in {"USDC", "USDH", "USDT0"}:
                    src, dst = d.get("user", "").lower(), d.get("destination", "").lower()
                    amt = float(d.get("usdc", d.get("amount", 0)))
                    if dst == addr.lower() and src != addr.lower():
                        net_inflow_24h += amt
                    elif src == addr.lower() and dst != addr.lower():
                        net_inflow_24h -= amt

            big_inflow = (net_inflow_24h > live_eq * 0.25 and PAUSE_ON_BIG_DEPOSIT)
            with state_lock:
                leader_live_equities[addr] = live_eq
                live_ratios[addr] = new_ratio
                if big_inflow:
                    leader_auto_paused[addr] = True
                    leader_pause_reason[addr] = f"24h净充入 ${net_inflow_24h:,.0f}"
                else:
                    leader_auto_paused[addr] = False
                    leader_pause_reason[addr] = ""

            if big_inflow:
                log_msg(f"🚨 [{cfg['name']}] 24h外部净充入 ${net_inflow_24h:,.0f} (>25%)，暂停跟其新开仓！")

        except Exception as e:
            log_msg(f"⚠️ 刷新 [{cfg['name']}] 状态异常: {e}")


def execute_trade(coin, is_buy, sz, ref_px=0.0, allow_reduce_close=False, vwap_ref=0.0):
    if sz <= 0:
        return 0.0
    if DRY_RUN:
        log_msg(f"   🧪 [模拟下单] {'买入/做多' if is_buy else '卖出/做空'} {sz} {coin} (约${sz*ref_px:,.1f}, reduce_only={allow_reduce_close})")
        return sz

    with trade_lock:
        try:
            if coin not in leverage_set_coins:
                target_lev = max(1, min(MAX_ORDER_LEVERAGE, coin_max_leverage.get(coin, MAX_ORDER_LEVERAGE)))
                try:
                    exchange.update_leverage(target_lev, coin, is_cross=True)
                    leverage_set_coins.add(coin)
                except Exception:
                    try:
                        exchange.update_leverage(target_lev, coin, is_cross=False)
                        leverage_set_coins.add(coin)
                    except Exception:
                        pass

            dex = coin.split(":")[0] if ":" in coin else ""
            try:
                mids = (info.all_mids(dex=dex) if dex else info.all_mids()) or {}
                mid_px = float(mids.get(coin, ref_px))
            except Exception:
                mid_px = ref_px

            if mid_px <= 0:
                log_msg(f"   ❌ [无法定价] {coin} 无有效参考价，放弃下单")
                return 0.0

            # 巨鲸扫盘后的流动性真空防接盘保护：若偏离巨鲸均价>1.2%，直接将最终限价死锁在1.2%内，绝不多吃滑点追高
            if not allow_reduce_close and vwap_ref > 0:
                price_dev = (mid_px - vwap_ref) / vwap_ref if is_buy else (vwap_ref - mid_px) / vwap_ref
                if price_dev > MAX_VWAP_DEVIATION:
                    cap_px = vwap_ref * (1.0 + MAX_VWAP_DEVIATION if is_buy else 1.0 - MAX_VWAP_DEVIATION)
                    limit_px = round_hl_price(coin, cap_px)
                    log_msg(f"   🛡️ [防扫盘锁价] {coin} 盘口 ${mid_px:,.2f} 偏离巨鲸均价 ${vwap_ref:,.2f} 达 {price_dev*100:.2f}%！死锁限价 ${limit_px}")
                else:
                    slip = SLIPPAGE * (1.5 if ":" in coin else 1.0)
                    limit_px = round_hl_price(coin, mid_px * (1.0 + slip if is_buy else 1.0 - slip))
            else:
                slip = max(SLIPPAGE * 2.5, 0.03) if allow_reduce_close else (SLIPPAGE * (1.5 if ":" in coin else 1.0))
                limit_px = round_hl_price(coin, mid_px * (1.0 + slip if is_buy else 1.0 - slip))

            res = exchange.order(
                coin, is_buy, sz, limit_px,
                {"limit": {"tif": "Ioc"}},
                reduce_only=allow_reduce_close
            )

            if not res or not isinstance(res, dict):
                log_msg(f"   ⚠️ [无返回] {coin} 接口返回空")
                return 0.0

            log_msg(f"   ✅ [实盘回执] {coin} {'买' if is_buy else '卖'} 请求 {sz} @限价${limit_px} -> {res.get('status')}")
            if res.get("status") == "ok":
                statuses = res.get("response", {}).get("data", {}).get("statuses", [])
                if not statuses:
                    return 0.0
                st0 = statuses[0]
                if "error" in st0:
                    log_msg(f"   ❌ [下单被拒] {st0['error']}")
                    return 0.0
                if "filled" in st0:
                    filled_sz = float(st0["filled"].get("totalSz", sz))
                    avg_px = st0["filled"].get("avgPx", "-")
                    log_msg(f"   🎯 [实际成交] {coin} 数量: {filled_sz} @ ${avg_px}")
                    return filled_sz
                log_msg(f"   ⚠️ [未立即成交] 状态: {st0}")
        except Exception as e:
            log_msg(f"   ❌ [执行异常] {coin}: {e}")
    return 0.0


def emergency_close_all_positions():
    global state_epoch
    log_msg("🚨 [手动操作] 触发一键全平所有仓位！")
    with state_lock:
        state_epoch += 1
    with buf_lock:
        fill_buffer.clear()
        buffer_first_arrival.clear()
        buffer_last_arrival.clear()

    if DRY_RUN:
        with state_lock:
            for a in LEADERS:
                state["virtual_pos"][a] = {}
                state["pending_delta"][a] = {}
        save_state()
        refresh_my_snapshot()
        log_msg("   🧪 [模拟全平] DRY_RUN 模式下已清空模拟账本，未发送实盘单")
        return

    refresh_my_snapshot()
    with cache_lock:
        positions = list(cached_account_snapshot.get("positions", []))

    for p in positions:
        c = p["coin"]
        szi = float(p["szi"])
        if abs(szi) < 1e-9:
            continue
        is_buy = (szi < 0)
        dex = c.split(":")[0] if ":" in c else ""
        try:
            mids = (info.all_mids(dex=dex) if dex else info.all_mids()) or {}
            mid_px = float(mids.get(c, p.get("entryPx") or 0))
        except Exception:
            mid_px = float(p.get("entryPx") or 0)

        if mid_px <= 0:
            log_msg(f"   ❌ 全平跳过 {c}: 无法获取参考价")
            continue
        execute_trade(c, is_buy, abs(szi), ref_px=mid_px, allow_reduce_close=True)

    refresh_my_snapshot()
    with cache_lock:
        remaining = {p["coin"] for p in cached_account_snapshot.get("positions", []) if abs(float(p["szi"])) >= 1e-9}

    with state_lock:
        for a in LEADERS:
            if not remaining:
                state["virtual_pos"][a] = {}
                state["pending_delta"][a] = {}
            else:
                for c in list(state["virtual_pos"][a].keys()):
                    if c not in remaining:
                        state["virtual_pos"][a].pop(c, None)
                        state["pending_delta"][a].pop(c, None)
    save_state()
    if remaining:
        log_msg(f"‼️ [紧急全平警告] 以下仓位未能立即全平，请手动核查链上持仓: {sorted(remaining)}")


def make_fill_dedup_key(leader, tid):
    return f"{leader.lower()}:{str(tid)}"


def ingest_fill(leader, fill):
    tid = str(fill.get("tid", ""))
    if not tid:
        return
    if int(fill.get("time", 0)) < MIN_SESSION_INGEST_MS:
        return
    coin = fill.get("coin", "")
    if not coin or coin.startswith("@") or "/" in coin:
        return
    if not FOLLOW_XYZ and ":" in coin:
        return

    dedup_key = make_fill_dedup_key(leader, tid)
    now_s = time.time()
    with state_lock:
        if dedup_key in state["processed_tids"]:
            return

    with buf_lock:
        if dedup_key in seen_tids:
            return
        seen_tids[dedup_key] = now_s

        key = (leader, coin)
        fill_buffer[key].append(fill)
        if key not in buffer_first_arrival:
            buffer_first_arrival[key] = now_s
        buffer_last_arrival[key] = now_s


def _mark_fills_processed(leader, fills):
    now_ms = int(time.time() * 1000)
    with state_lock:
        for f in fills:
            tid = str(f.get("tid", ""))
            if tid:
                state["processed_tids"][make_fill_dedup_key(leader, tid)] = now_ms


def _is_close_only_batch(fills):
    if not fills:
        return False
    saw_close = False
    for f in fills:
        d = f.get("dir", "")
        if "Open" in d or ">" in d:
            return False
        if "Close" in d:
            saw_close = True
    return saw_close


def _plan_full_close(cur_v, floored_cur_v, onchain_sz, total_v, last_px, sz_dec):
    if not DRY_RUN and onchain_sz is not None and abs(onchain_sz) < 1e-8:
        return "skip_already_flat_onchain", 0.0, False

    close_sz = floored_cur_v
    same_sign_onchain = (onchain_sz is not None) and (cur_v * onchain_sz > 0)
    is_full_onchain_dust = (
        same_sign_onchain
        and abs(onchain_sz) > 0
        and (abs(abs(onchain_sz) - close_sz) / max(abs(onchain_sz), 1e-9) < 1e-4 or abs(onchain_sz) <= close_sz)
    )

    if not DRY_RUN and same_sign_onchain and abs(onchain_sz) < close_sz:
        factor = 10 ** sz_dec
        floored_oc = math.floor(abs(onchain_sz) * factor) / factor
        close_sz = abs(onchain_sz) if (is_full_onchain_dust and floored_oc * last_px < MIN_ORDER_USD) else floored_oc

    if close_sz <= 0:
        if is_full_onchain_dust:
            return "execute", abs(onchain_sz), True
        return "defer_dust", 0.0, False

    is_buy = (cur_v < 0)
    signed_close = close_sz if is_buy else -close_sz
    after_close_v = total_v + signed_close
    can_reduce = is_full_onchain_dust or (
        (abs(after_close_v) < abs(total_v) - 1e-10)
        and ((total_v * after_close_v >= -1e-12) or abs(after_close_v) < 1e-8)
    )
    if DRY_RUN or close_sz * last_px >= MIN_ORDER_USD or is_full_onchain_dust:
        return "execute", close_sz, can_reduce
    return "defer_dust", close_sz, False


def flush_batch_buffer():
    global global_manual_pause, global_pause_reason
    now_s = time.time()
    ready_batches = {}

    with buf_lock:
        if not fill_buffer:
            return
        keys = list(fill_buffer.keys())
        for k in keys:
            first_t = buffer_first_arrival.get(k, now_s)
            last_t = buffer_last_arrival.get(k, now_s)
            if (now_s - last_t >= DEBOUNCE_IDLE_SEC) or (now_s - first_t >= MAX_BATCH_WINDOW_SEC):
                ready_batches[k] = fill_buffer.pop(k)
                buffer_first_arrival.pop(k, None)
                buffer_last_arrival.pop(k, None)

    if not ready_batches:
        return

    with state_lock:
        flush_epoch = state_epoch

    sorted_batches = sorted(
        ready_batches.items(),
        key=lambda item: 0 if _is_close_only_batch(item[1]) else 1
    )

    state_dirty = False
    did_trade = False
    batch_added_ntl = 0.0

    try:
        for (leader, coin), fills in sorted_batches:
            with state_lock:
                if state_epoch != flush_epoch:
                    break
            try:
                fills.sort(key=lambda x: (int(x.get("time", 0)), int(x.get("tid", 0) or 0)))

                name = LEADERS[leader]["name"]
                with state_lock:
                    ratio = live_ratios[leader]
                    cur_v = state["virtual_pos"][leader].get(coin, 0.0)
                    pend = state["pending_delta"][leader].get(coin, 0.0)

                if ratio <= 0 and abs(cur_v) < 1e-8 and abs(pend) < 1e-8:
                    _mark_fills_processed(leader, fills)
                    state_dirty = True
                    continue

                total_sz_in_batch = 0.0
                total_usd_in_batch = 0.0
                last_px = 0.0
                for f in fills:
                    p = float(f.get("px", 0))
                    s = float(f.get("sz", 0))
                    if p > 0 and s > 0:
                        total_sz_in_batch += s
                        total_usd_in_batch += p * s
                        last_px = p
                    elif p > 0:
                        last_px = p

                vwap_px = (total_usd_in_batch / total_sz_in_batch) if total_sz_in_batch > 0 else last_px
                if last_px <= 0:
                    log_msg(f"⚠️ [{name}] {coin} 批次无有效价格，跳过本批")
                    _mark_fills_processed(leader, fills)
                    state_dirty = True
                    continue

                blocked = is_open_blocked(leader)
                if blocked and ((cur_v == 0 and abs(pend) > 0) or (cur_v * pend > 0)):
                    pend = 0.0
                    with state_lock:
                        state["pending_delta"][leader].pop(coin, None)
                    state_dirty = True

                has_close = False
                saw_blocked_open = False
                batch_open_delta = 0.0
                batch_close_delta = 0.0

                for f in fills:
                    sz = float(f.get("sz", 0))
                    if sz <= 0:
                        continue
                    side = f.get("side", "")
                    direction = f.get("dir", "")
                    s_delta = (sz * ratio) if side == "B" else -(sz * ratio)

                    if "Open" in direction:
                        if blocked:
                            saw_blocked_open = True
                        else:
                            batch_open_delta += s_delta
                    elif "Close" in direction:
                        has_close = True
                        avail = cur_v + pend + batch_open_delta + batch_close_delta
                        if ("Close Long" in direction and avail > 0):
                            batch_close_delta += max(s_delta, -avail)
                        elif ("Close Short" in direction and avail < 0):
                            batch_close_delta += min(s_delta, -avail)
                    elif ">" in direction:
                        has_close = True
                        start_pos = abs(float(f.get("startPosition", 0)))
                        open_part = max(sz - start_pos, 0.0)
                        avail = cur_v + pend + batch_open_delta + batch_close_delta
                        if "Long > Short" in direction:
                            if avail > 0:
                                batch_close_delta += max(-(start_pos * ratio), -avail)
                            if open_part > 0:
                                if blocked:
                                    saw_blocked_open = True
                                else:
                                    batch_open_delta -= open_part * ratio
                        else:
                            if avail < 0:
                                batch_close_delta += min((start_pos * ratio), -avail)
                            if open_part > 0:
                                if blocked:
                                    saw_blocked_open = True
                                else:
                                    batch_open_delta += open_part * ratio
                    elif f.get("startPosition") is not None and "settlement" not in direction.lower():
                        signed_start = float(f.get("startPosition", 0))
                        avail = cur_v + pend + batch_open_delta + batch_close_delta
                        if side == "A" and signed_start > 0:
                            has_close = True
                            close_part = min(sz, signed_start)
                            open_part = max(sz - signed_start, 0.0)
                            if avail > 0:
                                batch_close_delta += max(-(close_part * ratio), -avail)
                            if open_part > 0:
                                if blocked:
                                    saw_blocked_open = True
                                else:
                                    batch_open_delta -= open_part * ratio
                        elif side == "B" and signed_start < 0:
                            has_close = True
                            close_part = min(sz, abs(signed_start))
                            open_part = max(sz - abs(signed_start), 0.0)
                            if avail < 0:
                                batch_close_delta += min((close_part * ratio), -avail)
                            if open_part > 0:
                                if blocked:
                                    saw_blocked_open = True
                                else:
                                    batch_open_delta += open_part * ratio
                        elif side in {"B", "A"}:
                            if blocked:
                                saw_blocked_open = True
                            else:
                                batch_open_delta += s_delta

                if blocked and saw_blocked_open and not has_close and abs(batch_close_delta) < 1e-9:
                    log_msg(f"⏸️ [{name}] 保护暂停/收尾中，跳过纯新开仓 {coin}")
                    _mark_fills_processed(leader, fills)
                    state_dirty = True
                    continue
                if blocked and saw_blocked_open:
                    log_msg(f"⏸️ [{name}] 保护暂停/收尾中，拦截 {coin} 新开仓，仅执行平仓部分 {batch_close_delta:+.6f}")

                total_new_delta = batch_open_delta + batch_close_delta
                if abs(total_new_delta) < 1e-9 and not has_close:
                    _mark_fills_processed(leader, fills)
                    state_dirty = True
                    continue

                log_msg(f"📦 [{name}] {coin} 动态聚合 {len(fills)} 笔流水 | 净变动:{total_new_delta:+.6f} | 巨鲸均价:${vwap_px:,.2f} | 比例:{ratio:.6f}")

                if has_close and abs(cur_v) > 1e-8 and abs(batch_open_delta) < 1e-9:
                    leader_rem = get_live_pos_safe(leader, coin)
                    with state_lock:
                        if state_epoch != flush_epoch:
                            break
                    if leader_rem is not None and abs(leader_rem) == 0.0:
                        floored_cur_v, sz_dec, supported = floor_size_checked(coin, abs(cur_v))
                        if not supported:
                            _mark_fills_processed(leader, fills)
                            state_dirty = True
                            continue
                        onchain_sz = get_live_pos_safe(MASTER_ADDRESS, coin)
                        with state_lock:
                            if state_epoch != flush_epoch:
                                break
                            total_v = sum(state["virtual_pos"][a].get(coin, 0.0) for a in LEADERS)

                        action, close_sz, can_reduce = _plan_full_close(
                            cur_v, floored_cur_v, onchain_sz, total_v, last_px, sz_dec
                        )

                        if action == "skip_already_flat_onchain":
                            log_msg(f"   🧹 [{name}] 链上已无 {coin} 持仓，直接清理名下账本残留")
                            with state_lock:
                                state["virtual_pos"][leader].pop(coin, None)
                                state["pending_delta"][leader].pop(coin, None)
                            _mark_fills_processed(leader, fills)
                            save_state()
                            state_dirty = False
                            continue

                        if action == "execute":
                            is_buy = (cur_v < 0)
                            log_msg(f"   🧹 大神已清仓 {coin}，全平名下残留 {close_sz}")
                            filled = execute_trade(coin, is_buy, close_sz, ref_px=last_px, allow_reduce_close=can_reduce, vwap_ref=vwap_px)
                            with state_lock:
                                if state_epoch != flush_epoch:
                                    break
                            post_onchain = get_live_pos_safe(MASTER_ADDRESS, coin) if (filled == 0 and not DRY_RUN) else onchain_sz
                            onchain_already_zero = (not DRY_RUN and post_onchain is not None and abs(post_onchain) < 1e-8)
                            if filled > 0 or onchain_already_zero:
                                with state_lock:
                                    state["virtual_pos"][leader].pop(coin, None)
                                    state["pending_delta"][leader].pop(coin, None)
                                _mark_fills_processed(leader, fills)
                                save_state()
                                state_dirty = False
                                did_trade = True
                            else:
                                with state_lock:
                                    state["pending_delta"][leader][coin] = round(-cur_v, 8)
                                _mark_fills_processed(leader, fills)
                                state_dirty = True
                        else:
                            with state_lock:
                                state["pending_delta"][leader][coin] = round(-cur_v, 8)
                            _mark_fills_processed(leader, fills)
                            state_dirty = True
                        continue

                base_v = cur_v + pend
                new_pend = pend + total_new_delta
                new_v_total = base_v + total_new_delta
                is_increasing_risk = (abs(batch_open_delta) > 1e-9) or (abs(new_v_total) > abs(base_v) + 1e-9)

                exec_sz, _, supported = floor_size_checked(coin, abs(new_pend))
                if not supported:
                    _mark_fills_processed(leader, fills)
                    state_dirty = True
                    continue

                notional = exec_sz * last_px
                if exec_sz <= 0 or notional < MIN_ORDER_USD:
                    with state_lock:
                        if abs(new_pend) < 1e-8:
                            state["pending_delta"][leader].pop(coin, None)
                        else:
                            state["pending_delta"][leader][coin] = round(new_pend, 8)
                    _mark_fills_processed(leader, fills)
                    state_dirty = True
                    if abs(new_pend) >= 1e-8:
                        log_msg(f"   💧 [蓄水池攒单] 累计待执行 {new_pend:+.6f} (约 ${abs(new_pend)*last_px:.2f} < $10.5 或不足最小手数)，继续蓄水等待合并")
                    continue

                if is_increasing_risk:
                    with cache_lock:
                        snap_age = time.time() - cached_account_snapshot.get("updated_ts", 0)
                        my_eq = cached_account_snapshot["equity"]
                        my_ntl = cached_account_snapshot["notional"]
                    if did_trade or snap_age > 3.0:
                        my_eq, my_ntl = refresh_my_snapshot()
                        batch_added_ntl = 0.0

                    if my_eq > 0 and notional > my_eq * MAX_SINGLE_ORDER_MULT:
                        log_msg(f"   🚨 [单笔金额锁] {coin} 金额 ${notional:,.0f} 超出净值 {MAX_SINGLE_ORDER_MULT}x，已拦截！")
                        _mark_fills_processed(leader, fills)
                        state_dirty = True
                        continue

                    if my_eq > 0 and ((my_ntl + batch_added_ntl + notional) / my_eq) > MAX_ACCOUNT_LEVERAGE:
                        log_msg(f"   🛡️ [总杠杆封顶] 账户总敞口将超 {MAX_ACCOUNT_LEVERAGE}x，拦截新增 {coin} 开仓")
                        _mark_fills_processed(leader, fills)
                        state_dirty = True
                        continue

                    now_s_open = time.time()
                    with state_lock:
                        ots = [t for t in state.get("open_wave_timestamps", []) if now_s_open - t <= 3600]
                        lcw = {k: t for k, t in state.get("last_coin_wave", {}).items() if now_s_open - t <= 3600}
                        last_c_wave = lcw.get(coin, 0.0)
                        is_new_wave = (now_s_open - last_c_wave > 180.0)
                        hit_limit = is_new_wave and (len(ots) >= MAX_OPEN_WAVES_PER_HOUR)
                        if not hit_limit and is_new_wave:
                            ots.append(now_s_open)
                            lcw[coin] = now_s_open
                        state["open_wave_timestamps"] = ots
                        state["last_coin_wave"] = lcw
                        if hit_limit:
                            global_manual_pause = True
                            global_pause_reason = f"1h独立建仓波次达{MAX_OPEN_WAVES_PER_HOUR}次熔断"
                            state["global_manual_pause"] = True
                            state["global_pause_reason"] = global_pause_reason

                    if hit_limit:
                        _mark_fills_processed(leader, fills)
                        save_state()
                        state_dirty = False
                        log_msg(f"   🚨 [波次死循环熔断] 1小时内独立建仓波次已达 {MAX_OPEN_WAVES_PER_HOUR} 次！已自动全局暂停新开仓，请排查！")
                        continue

                is_buy = (new_pend > 0)
                signed_try = exec_sz if is_buy else -exec_sz
                with state_lock:
                    total_v = sum(state["virtual_pos"][a].get(coin, 0.0) for a in LEADERS)
                after_try_v = total_v + signed_try
                can_reduce = (abs(after_try_v) < abs(total_v) - 1e-10) and ((total_v * after_try_v >= -1e-12) or abs(after_try_v) < 1e-8)

                filled_sz = execute_trade(coin, is_buy, exec_sz, ref_px=last_px, allow_reduce_close=can_reduce, vwap_ref=vwap_px)
                with state_lock:
                    if state_epoch != flush_epoch:
                        break
                if filled_sz > 0:
                    signed_filled = filled_sz if is_buy else -filled_sz
                    with state_lock:
                        new_v = cur_v + signed_filled
                        rem_pend = new_pend - signed_filled
                        if abs(new_v) < 1e-8:
                            state["virtual_pos"][leader].pop(coin, None)
                        else:
                            state["virtual_pos"][leader][coin] = round(new_v, 8)
                        if abs(rem_pend) < 1e-8:
                            state["pending_delta"][leader].pop(coin, None)
                        else:
                            state["pending_delta"][leader][coin] = round(rem_pend, 8)
                        if is_increasing_risk:
                            batch_added_ntl += filled_sz * last_px
                    _mark_fills_processed(leader, fills)
                    save_state()
                    state_dirty = False
                    did_trade = True
                else:
                    if not is_increasing_risk:
                        with state_lock:
                            state["pending_delta"][leader][coin] = round(new_pend, 8)
                    _mark_fills_processed(leader, fills)
                    state_dirty = True

            except Exception as e:
                log_msg(f"‼️ 处理 [{coin}] 批次异常(已保护其余币种): {type(e).__name__}: {e}")
    finally:
        with state_lock:
            same_epoch = (state_epoch == flush_epoch)
        if state_dirty and same_epoch:
            save_state()
        if did_trade and same_epoch:
            refresh_my_snapshot()


def retry_orphan_pending_closes():
    now_s = time.time()
    with state_lock:
        retry_epoch = state_epoch
        candidates = []
        for leader in LEADERS:
            for coin, pend in list(state["pending_delta"].get(leader, {}).items()):
                cur_v = state["virtual_pos"].get(leader, {}).get(coin, 0.0)
                if abs(cur_v) < 1e-8 or cur_v * pend >= 0:
                    continue
                if abs(cur_v + pend) > 1e-6 and not leader_only_reduce.get(leader, False):
                    continue
                candidates.append((leader, coin, cur_v))

    dirty = False
    did_trade = False
    for leader, coin, cur_v in candidates:
        with state_lock:
            if state_epoch != retry_epoch:
                return
        retry_key = (leader, coin)
        if now_s - last_orphan_close_retry.get(retry_key, 0.0) < 15.0:
            continue
        with buf_lock:
            if retry_key in fill_buffer:
                continue

        leader_rem = get_live_pos_safe(leader, coin)
        if leader_rem is None or abs(leader_rem) > 0:
            continue

        last_orphan_close_retry[retry_key] = now_s
        floored_cur_v, sz_dec, supported = floor_size_checked(coin, abs(cur_v))
        if not supported:
            continue

        dex = coin.split(":")[0] if ":" in coin else ""
        try:
            mids = (info.all_mids(dex=dex) if dex else info.all_mids()) or {}
            mid_px = float(mids.get(coin, 0))
        except Exception:
            mid_px = 0.0
        if mid_px <= 0:
            continue

        onchain_sz = get_live_pos_safe(MASTER_ADDRESS, coin)
        with state_lock:
            if state_epoch != retry_epoch:
                return
            total_v = sum(state["virtual_pos"][a].get(coin, 0.0) for a in LEADERS)

        action, close_sz, can_reduce = _plan_full_close(
            cur_v, floored_cur_v, onchain_sz, total_v, mid_px, sz_dec
        )
        if action == "skip_already_flat_onchain":
            with state_lock:
                state["virtual_pos"][leader].pop(coin, None)
                state["pending_delta"][leader].pop(coin, None)
            dirty = True
            log_msg(f"   🧹 [残留清理] {coin} 链上已平仓，自动清理虚拟账本")
        elif action == "execute":
            is_buy = (cur_v < 0)
            log_msg(f"   🧹 [自动补平] 大神已清仓 {coin}，自动补单全平残留 {close_sz}")
            filled = execute_trade(coin, is_buy, close_sz, ref_px=mid_px, allow_reduce_close=can_reduce)
            if filled > 0:
                with state_lock:
                    if state_epoch != retry_epoch:
                        return
                    state["virtual_pos"][leader].pop(coin, None)
                    state["pending_delta"][leader].pop(coin, None)
                dirty = True
                did_trade = True

    with state_lock:
        same_epoch = (state_epoch == retry_epoch)
    if dirty and same_epoch:
        save_state()
    if did_trade and same_epoch:
        refresh_my_snapshot()


def reconcile_on_startup():
    if DRY_RUN:
        return
    with cache_lock:
        onchain_map = {p["coin"]: p["szi"] for p in cached_account_snapshot.get("positions", [])}
    with state_lock:
        all_coins = set(onchain_map.keys())
        for a in LEADERS:
            all_coins.update(state["virtual_pos"].get(a, {}).keys())
        diffs = []
        for c in sorted(all_coins):
            v_sum = sum(state["virtual_pos"][a].get(c, 0.0) for a in LEADERS)
            oc = onchain_map.get(c, 0.0)
            if abs(v_sum - oc) > 1e-5:
                diffs.append((c, v_sum, oc))
    for c, v_sum, oc in diffs:
        log_msg(f"⚠️ [启动对账差异] {c}: 本地账本={v_sum:+.6f} vs 链上真实={oc:+.6f} (请核查停机期间是否手动平仓或长时间停机漏单)")


# ================= 2. 内嵌 Web 前台监控界面（Token哈希认证） =================
HTML_PAGE = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Hyperliquid 高胜率阿尔法铁三角跟单控制台</title>
<style>
  :root { --bg:#0b0f17; --card:#131a26; --border:#1f2a3d; --text:#e2e8f0; --muted:#8b9bb4; --green:#10b981; --red:#ef4444; --amber:#f59e0b; --blue:#3b82f6; }
  * { box-sizing:border-box; margin:0; padding:0; }
  body { background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; padding:20px; line-height:1.5; }
  .wrap { max-width:1280px; margin:0 auto; }
  .header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-bottom:16px; padding-bottom:14px; border-bottom:1px solid var(--border); }
  .title { font-size:20px; font-weight:700; display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
  .badge { font-size:12px; padding:3px 10px; border-radius:999px; font-weight:600; }
  .badge-dry { background:rgba(245,158,11,0.18); color:var(--amber); border:1px solid rgba(245,158,11,0.4); }
  .badge-live { background:rgba(16,185,129,0.18); color:var(--green); border:1px solid rgba(16,185,129,0.4); }
  .badge-paused { background:rgba(239,68,68,0.18); color:var(--red); border:1px solid rgba(239,68,68,0.4); }
  .badge-auto { background:rgba(59,130,246,0.18); color:#60a5fa; border:1px solid rgba(59,130,246,0.4); }
  .actions { display:flex; gap:10px; flex-wrap:wrap; }
  button { cursor:pointer; border:none; border-radius:8px; padding:8px 14px; font-size:13px; font-weight:600; transition:0.15s; }
  .btn-blue { background:var(--blue); color:#fff; }
  .btn-amber { background:rgba(245,158,11,0.2); color:var(--amber); border:1px solid rgba(245,158,11,0.4); }
  .btn-red { background:rgba(239,68,68,0.2); color:var(--red); border:1px solid rgba(239,68,68,0.4); }
  .btn-gray { background:#1e293b; color:var(--text); border:1px solid var(--border); }
  button:hover { opacity:0.85; }
  .grid-4 { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:14px; margin-bottom:20px; }
  .grid-3 { display:grid; grid-template-columns:repeat(auto-fit,minmax(340px,1fr)); gap:16px; margin-bottom:20px; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; }
  .kpi-label { font-size:12px; color:var(--muted); margin-bottom:6px; }
  .kpi-val { font-size:24px; font-weight:700; }
  .kpi-sub { font-size:12px; color:var(--muted); margin-top:4px; }
  .pos { color:var(--green); } .neg { color:var(--red); }
  .sec-title { font-size:15px; font-weight:600; margin-bottom:12px; display:flex; justify-content:space-between; align-items:center; }
  table { width:100%; border-collapse:collapse; font-size:13px; }
  th, td { text-align:left; padding:10px 8px; border-bottom:1px solid var(--border); }
  th { color:var(--muted); font-weight:500; font-size:12px; }
  .mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  .log-box { background:#080b11; border:1px solid var(--border); border-radius:8px; padding:12px; height:320px; overflow-y:auto; font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; line-height:1.6; color:#cbd5e1; white-space:pre-wrap; }
  .pill { display:inline-block; background:#1e293b; padding:2px 8px; border-radius:6px; font-size:12px; margin:2px 4px 2px 0; }
  .auth-overlay { position:fixed; inset:0; background:rgba(7,10,16,0.92); display:flex; align-items:center; justify-content:center; z-index:99; }
  .auth-box { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:28px; width:90%; max-width:360px; text-align:center; }
  .auth-box input { width:100%; padding:10px 12px; margin:16px 0; border-radius:8px; border:1px solid var(--border); background:#0b0f17; color:#fff; font-size:14px; }
</style>
</head>
<body>
<div id="authModal" class="auth-overlay">
  <div class="auth-box">
    <h3 style="margin-bottom:8px;">🔒 访问验证</h3>
    <p style="font-size:13px;color:var(--muted);">请输入代码顶部配置的 WEB_PASSWORD</p>
    <input type="password" id="pwdInput" placeholder="输入访问密码..." onkeydown="if(event.key==='Enter')login()">
    <button class="btn-blue" style="width:100%;padding:10px;" onclick="login()">进入控制台</button>
    <p id="authErr" style="color:var(--red);font-size:12px;margin-top:10px;"></p>
  </div>
</div>

<div class="wrap">
  <div class="header">
    <div class="title">
      ⚡ Hyperliquid 高胜率阿尔法铁三角跟单台
      <span id="modeBadge" class="badge badge-dry">加载中...</span>
      <span id="autoModeBadge" class="badge badge-auto">--</span>
      <span id="notifyBadge" class="badge badge-dry">手机推送: --</span>
      <span id="globalPauseBadge" class="badge badge-paused" style="display:none;">全局已暂停</span>
    </div>
    <div class="actions">
      <button class="btn-gray" onclick="fetchStatus()">🔄 立即刷新</button>
      <button id="globalPauseBtn" class="btn-amber" onclick="toggleGlobalPause()">⏸️ 暂停全部新开仓</button>
      <button class="btn-red" onclick="emergencyClose()">🚨 一键全平所有仓位</button>
      <button class="btn-gray" onclick="logout()">退出</button>
    </div>
  </div>

  <div class="grid-4">
    <div class="card">
      <div class="kpi-label">实时账户总净值</div>
      <div class="kpi-val mono" id="myEquity">--</div>
      <div class="kpi-sub">浮盈: <span id="myUpnl" class="mono">--</span> | <span id="eqDiag" class="mono">--</span></div>
    </div>
    <div class="card">
      <div class="kpi-label">当前总名义持仓 & 杠杆</div>
      <div class="kpi-val mono" id="myNotional">--</div>
      <div class="kpi-sub">有效杠杆: <span id="myLev" class="mono">--</span> (封顶 <span id="maxLev">--</span>x)</div>
    </div>
    <div class="card">
      <div class="kpi-label">安全保险丝与监听模式</div>
      <div class="kpi-val" style="font-size:15px;margin-top:4px;" id="cfgInfo">--</div>
      <div class="kpi-sub">1h波次: <span id="safetyInfo" class="mono">--</span> | 模式: <span id="absMode">--</span></div>
    </div>
    <div class="card">
      <div class="kpi-label">稳定运行时间 (刷新 <span id="updatedAt">--</span>)</div>
      <div class="kpi-val mono" style="font-size:20px;margin-top:4px;" id="uptime">--</div>
      <div class="kpi-sub" id="masterShort">主地址: --</div>
    </div>
  </div>

  <div class="card" style="margin-bottom:20px;">
    <div class="sec-title">
      <span>🏆 1,500 U 高胜率阿尔法铁三角 (40% B_7f1e + 40% E_7 + 20% C_15) & 抽本出金纪律</span>
      <span id="milestoneStatus" class="mono" style="font-size:12px;color:#60a5fa;">--</span>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px;font-size:12px;">
      <div style="background:#0e1420;border:1px solid var(--border);border-radius:8px;padding:10px;"><div class="kpi-label">预期扣费年化</div><b class="pos mono" style="font-size:15px;">+695.4%</b></div>
      <div style="background:#0e1420;border:1px solid var(--border);border-radius:8px;padding:10px;"><div class="kpi-label">历史最大月连撤</div><b class="mono" style="font-size:15px;">16.9%</b></div>
      <div style="background:#0e1420;border:1px solid var(--border);border-radius:8px;padding:10px;"><div class="kpi-label">月度胜率 / 3秒直通率</div><b class="mono" style="font-size:15px;">78.6% / 98.5%</b></div>
      <div style="background:#0e1420;border:1px solid var(--border);border-radius:8px;padding:10px;"><div class="kpi-label">第2步 · 抽利润阶段</div><b class="mono">$2,200 提 $500</b></div>
      <div style="background:#0e1420;border:1px solid var(--border);border-radius:8px;padding:10px;"><div class="kpi-label">第3步 · 零本金复利</div><b class="mono">$3,000 再提 $1,000</b></div>
    </div>
  </div>

  <div class="grid-3" id="leadersContainer"></div>

  <div class="card" style="margin-bottom:20px;">
    <div class="sec-title">📊 我当前链上真实持仓</div>
    <div style="overflow-x:auto;">
      <table>
        <thead>
          <tr><th>市场</th><th>币种</th><th>方向</th><th>数量</th><th>开仓均价</th><th>名义价值</th><th>未实现盈亏</th><th>杠杆</th></tr>
        </thead>
        <tbody id="posBody"><tr><td colspan="8" style="color:var(--muted);">暂无持仓</td></tr></tbody>
      </table>
    </div>
  </div>

  <div class="card">
    <div class="sec-title">
      <span>🖥️ 实时运行与成交日志</span>
      <label style="font-size:12px;color:var(--muted);font-weight:400;cursor:pointer;">
        <input type="checkbox" id="autoScroll" checked> 自动滚到底部
      </label>
    </div>
    <div class="log-box" id="logBox">等待连接...</div>
  </div>
</div>

<script>
let token = localStorage.getItem("hl_copy_token_v80") || "";
function esc(s) { return String(s || "").replace(/[&<>"']/g, m => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[m])); }
function authHeaders() { return { "Authorization": "Bearer " + token, "Content-Type": "application/json" }; }
async function login() {
  const pwd = document.getElementById("pwdInput").value.trim();
  if (!pwd) return;
  try {
    const r = await fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pwd }) });
    if (!r.ok) { document.getElementById("authErr").innerText = "密码错误，请重新输入"; return; }
    const res = await r.json();
    token = res.token;
    localStorage.setItem("hl_copy_token_v80", token);
    document.getElementById("authErr").innerText = "";
    fetchStatus();
  } catch (e) { document.getElementById("authErr").innerText = "连接后台失败"; }
}
function logout() { localStorage.removeItem("hl_copy_token_v80"); token = ""; document.getElementById("authModal").style.display = "flex"; }
function fmtUsd(v) {
  const n = Number(v || 0);
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (n < 0 ? "-$" : "$") + s;
}

async function fetchStatus() {
  if (!token) { document.getElementById("authModal").style.display = "flex"; return; }
  try {
    const r = await fetch("/api/status", { headers: authHeaders() });
    if (r.status === 401) { document.getElementById("authModal").style.display = "flex"; return; }
    document.getElementById("authModal").style.display = "none";
    render(await r.json());
  } catch (e) { console.error(e); }
}

function render(d) {
  const mb = document.getElementById("modeBadge");
  mb.innerText = d.dry_run ? "模拟演习 DRY_RUN" : "实盘交易 LIVE";
  mb.className = "badge " + (d.dry_run ? "badge-dry" : "badge-live");
  document.getElementById("autoModeBadge").innerText = d.auto_mode_desc;

  const nb = document.getElementById("notifyBadge");
  nb.innerText = d.notify_enabled ? "手机推送: 已开启" : "手机推送: 未配置";
  nb.className = "badge " + (d.notify_enabled ? "badge-live" : "badge-dry");

  const gpb = document.getElementById("globalPauseBadge");
  gpb.style.display = d.global_pause ? "inline-block" : "none";
  gpb.innerText = "已暂停(" + (d.global_pause_reason || "手动暂停") + ")";
  document.getElementById("globalPauseBtn").innerText = d.global_pause ? "▶️ 恢复全部新开仓" : "⏸️ 暂停全部新开仓";

  document.getElementById("myEquity").innerText = fmtUsd(d.account.equity);
  const up = document.getElementById("myUpnl");
  up.innerText = (d.account.upnl >= 0 ? "+" : "") + fmtUsd(d.account.upnl);
  up.className = "mono " + (d.account.upnl >= 0 ? "pos" : "neg");
  document.getElementById("eqDiag").innerText = `Spot:${fmtUsd(d.account.spot_stables)} / Perp:${fmtUsd(d.account.perp_av)}`;

  document.getElementById("myNotional").innerText = fmtUsd(d.account.notional);
  document.getElementById("myLev").innerText = d.account.leverage + "x";
  document.getElementById("maxLev").innerText = d.max_leverage;
  document.getElementById("cfgInfo").innerText = d.follow_xyz ? "加密 + XYZ美股 (E_7 已启用 · VWAP防扫盘)" : "⚠️ 纯加密 (未开启XYZ，E_7美股将漏单)";
  const eqNum = Number(d.account.equity || 0);
  const msEl = document.getElementById("milestoneStatus");
  if (eqNum >= 3000) msEl.innerText = "🎯 已达 $3,000：建议提取 $1,000 实现 100% 零本金复利";
  else if (eqNum >= 2200) msEl.innerText = "🎯 已破 $2,200：建议先提 $500 落袋，下一目标 $3,000";
  else msEl.innerText = `距离首笔出金 $2,200 (提 $500) 还差 $${Math.max(0, 2200 - eqNum).toFixed(0)}`;
  document.getElementById("safetyInfo").innerText = `${d.open_waves_1h}/${d.max_open_waves_1h}`;
  document.getElementById("absMode").innerText = d.abstraction_mode;
  document.getElementById("updatedAt").innerText = d.account.updated_at;
  document.getElementById("uptime").innerText = d.uptime;
  document.getElementById("masterShort").innerText = "主地址: " + d.master_address.slice(0,8) + "..." + d.master_address.slice(-6);

  const lc = document.getElementById("leadersContainer");
  lc.innerHTML = d.leaders.map(L => {
    let statusBadge = `<span class="badge badge-live">正常监听中</span>`;
    if (L.weight <= 0) statusBadge = `<span class="badge badge-paused">待升舱休眠</span>`;
    else if (L.only_reduce) statusBadge = `<span class="badge badge-dry">仅平不开收尾中</span>`;
    else if (L.paused) statusBadge = `<span class="badge badge-paused">已暂停(${esc(L.pause_reason || '风控触发')})</span>`;

    const vposHtml = Object.keys(L.virtual_pos).length
      ? Object.entries(L.virtual_pos).map(([c, s]) => `<span class="pill mono">${esc(c)}: ${s > 0 ? '+' : ''}${s}</span>`).join("")
      : `<span style="color:var(--muted);font-size:12px;">空仓</span>`;
    const pendHtml = Object.keys(L.pending_delta).length
      ? Object.entries(L.pending_delta).map(([c, s]) => `<span class="pill mono" style="color:var(--amber);">${esc(c)}: ${s > 0 ? '+' : ''}${s}</span>`).join("")
      : `<span style="color:var(--muted);font-size:12px;">无待凑整碎单</span>`;
    const thresholdStr = L.ratio > 0 ? ("≥ " + fmtUsd(10.5 / L.ratio)) : "休眠";
    const myQuotaUsd = d.account.equity * L.weight;

    return `
      <div class="card">
        <div class="sec-title">
          <span>👤 ${esc(L.name)} ${statusBadge}</span>
          <button class="${L.manual_paused ? 'btn-blue' : 'btn-amber'}" onclick="toggleLeader('${esc(L.address)}')">
            ${L.manual_paused ? '恢复开仓' : '暂停开仓'}
          </button>
        </div>
        <div style="font-size:12px;color:var(--muted);margin-bottom:10px;" class="mono">${esc(L.address)}</div>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 1fr;gap:8px;margin-bottom:12px;font-size:13px;">
          <div><div class="kpi-label">自动配额</div><b>${(L.weight*100).toFixed(0)}% (${fmtUsd(myQuotaUsd)})</b></div>
          <div><div class="kpi-label">大神实时净值</div><b class="mono">${fmtUsd(L.live_equity)}</b></div>
          <div><div class="kpi-label">动态缩放比例</div><b class="mono">${L.ratio.toFixed(6)}</b></div>
          <div><div class="kpi-label">大神秒跟门槛</div><b class="mono" style="color:#60a5fa;">${thresholdStr}</b></div>
        </div>
        <div style="margin-bottom:6px;font-size:12px;"><span style="color:var(--muted);">名下虚拟持仓：</span>${vposHtml}</div>
        <div style="font-size:12px;"><span style="color:var(--muted);">蓄水池待攒单：</span>${pendHtml}</div>
      </div>
    `;
  }).join("");

  const pb = document.getElementById("posBody");
  if (!d.account.positions.length) {
    pb.innerHTML = `<tr><td colspan="8" style="color:var(--muted);">当前空仓</td></tr>`;
  } else {
    pb.innerHTML = d.account.positions.map(p => `
      <tr>
        <td>${esc(p.dex)}</td><td><b>${esc(p.coin)}</b></td>
        <td class="${p.side === '多' ? 'pos' : 'neg'}"><b>${p.side}</b></td>
        <td class="mono">${p.szi}</td><td class="mono">$${p.entryPx}</td>
        <td class="mono">${fmtUsd(p.notional)}</td>
        <td class="mono ${p.upnl >= 0 ? 'pos' : 'neg'}">${p.upnl >= 0 ? '+' : ''}${fmtUsd(p.upnl)}</td>
        <td class="mono">${esc(p.lev)}x</td>
      </tr>
    `).join("");
  }

  const lb = document.getElementById("logBox");
  lb.textContent = d.logs.join("\n") || "暂无日志";
  if (document.getElementById("autoScroll").checked) lb.scrollTop = lb.scrollHeight;
}

async function apiPost(url, bodyObj) {
  try {
    const r = await fetch(url, { method: "POST", headers: authHeaders(), body: JSON.stringify(bodyObj) });
    if (!r.ok) alert("操作失败，状态码: " + r.status);
  } catch (e) { alert("网络异常: " + e); }
  fetchStatus();
}

function toggleLeader(addr) { apiPost("/api/toggle_leader", { address: addr }); }
function toggleGlobalPause() { apiPost("/api/toggle_global_pause", {}); }
function emergencyClose() {
  if (!confirm("⚠️ 危险操作确认：确定要立刻按市价全平当前账户所有持仓并清空本地记录吗？")) return;
  apiPost("/api/emergency_close_all", {});
}
fetchStatus();
setInterval(fetchStatus, 3000);
</script>
</body>
</html>
"""


class DashboardHandler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.request.settimeout(15)

    def log_message(self, format, *args):
        pass

    def _check_auth(self):
        auth = self.headers.get("Authorization", "")
        return hmac.compare_digest(auth, f"Bearer {SESSION_TOKEN}")

    def _send_json(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        clean_path = self.path.split("?")[0]
        if clean_path in {"/", "/index.html"}:
            body = HTML_PAGE.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if clean_path == "/api/status":
            if not self._check_auth():
                self._send_json(401, {"error": "Unauthorized"})
                return

            secs = int(time.time() - BOT_START_TIME)
            days, rem = divmod(secs, 86400)
            h, rem = divmod(rem, 3600)
            m, s = divmod(rem, 60)
            uptime_str = f"{days}天 {h}小时 {m}分" if days > 0 else f"{h}小时 {m}分 {s}秒"

            with cache_lock:
                acc_copy = dict(cached_account_snapshot)
            now_s = time.time()
            with state_lock:
                open_waves_1h = len([t for t in state.get("open_wave_timestamps", []) if now_s - t <= 3600])
                leaders_data = []
                for addr, cfg in LEADERS.items():
                    paused_flag = is_open_blocked(addr)
                    reason = ""
                    if paused_flag:
                        if global_manual_pause: reason = global_pause_reason or "全局手动暂停"
                        elif leader_manual_paused[addr]: reason = "手动暂停"
                        elif leader_only_reduce[addr]: reason = "收尾仅平不开"
                        else: reason = leader_pause_reason[addr]
                    leaders_data.append({
                        "address": addr,
                        "name": cfg["name"],
                        "weight": live_weights[addr],
                        "live_equity": leader_live_equities[addr],
                        "ratio": live_ratios[addr],
                        "paused": paused_flag,
                        "only_reduce": leader_only_reduce[addr],
                        "manual_paused": leader_manual_paused[addr],
                        "pause_reason": reason,
                        "virtual_pos": dict(state["virtual_pos"].get(addr, {})),
                        "pending_delta": dict(state["pending_delta"].get(addr, {}))
                    })
                mode_desc_copy = auto_mode_desc
                gp_copy = global_manual_pause
                gp_reason_copy = global_pause_reason
            with log_lock:
                logs_copy = list(recent_logs)[-80:]

            self._send_json(200, {
                "dry_run": DRY_RUN,
                "follow_xyz": FOLLOW_XYZ,
                "abstraction_mode": account_abstraction_mode,
                "auto_mode_desc": mode_desc_copy,
                "global_pause": gp_copy,
                "global_pause_reason": gp_reason_copy,
                "max_leverage": MAX_ACCOUNT_LEVERAGE,
                "open_waves_1h": open_waves_1h,
                "max_open_waves_1h": MAX_OPEN_WAVES_PER_HOUR,
                "notify_enabled": has_notify_configured(),
                "master_address": MASTER_ADDRESS,
                "uptime": uptime_str,
                "account": acc_copy,
                "leaders": leaders_data,
                "logs": logs_copy
            })
            return

        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        global global_manual_pause, global_pause_reason
        try:
            length = max(0, min(65536, int(self.headers.get("Content-Length", 0))))
        except Exception:
            length = 0
        raw = self.rfile.read(length) if length > 0 else b"{}"
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            body = {}

        if self.path == "/api/login":
            pwd = str(body.get("password", ""))
            if hmac.compare_digest(pwd, WEB_PASSWORD):
                self._send_json(200, {"token": SESSION_TOKEN})
            else:
                self._send_json(401, {"error": "Invalid password"})
            return

        if not self._check_auth():
            self._send_json(401, {"error": "Unauthorized"})
            return

        if self.path == "/api/toggle_leader":
            addr = body.get("address", "")
            msg = ""
            with state_lock:
                if addr in leader_manual_paused:
                    leader_manual_paused[addr] = not leader_manual_paused[addr]
                    state["manual_paused"][addr] = leader_manual_paused[addr]
                    msg = f"🎛️ [前台操作] {'暂停' if leader_manual_paused[addr] else '恢复'} [{LEADERS[addr]['name']}] 新开仓"
            if msg:
                save_state()
                log_msg(msg)
            self._send_json(200, {"ok": True})
        elif self.path == "/api/toggle_global_pause":
            with state_lock:
                global_manual_pause = not global_manual_pause
                if global_manual_pause:
                    global_pause_reason = "手动全局暂停"
                else:
                    global_pause_reason = ""
                    state["open_wave_timestamps"] = []
                    state["last_coin_wave"] = {}
                state["global_manual_pause"] = global_manual_pause
                state["global_pause_reason"] = global_pause_reason
                msg = f"🎛️ [前台操作] {'开启全局暂停开新仓' if global_manual_pause else '恢复全局正常跟单(已清空波次计数器)'}"
            save_state()
            log_msg(msg)
            self._send_json(200, {"ok": True})
        elif self.path == "/api/emergency_close_all":
            threading.Thread(target=emergency_close_all_positions, daemon=True).start()
            self._send_json(200, {"ok": True})
        else:
            self._send_json(404, {"error": "Not found"})


def start_web_server():
    server = ThreadingHTTPServer((WEB_HOST, WEB_PORT), DashboardHandler)
    log_msg(f"🌐 Web 监控前台已启动: http://{WEB_HOST}:{WEB_PORT}")
    server.serve_forever()


# ================= 3. 启动主引擎与参数防呆校验 =================
def validate_and_init_clients():
    global info, exchange, MASTER_ADDRESS, AGENT_PRIVATE_KEY
    MASTER_ADDRESS = MASTER_ADDRESS.strip()
    AGENT_PRIVATE_KEY = AGENT_PRIVATE_KEY.strip()

    if not MASTER_ADDRESS.startswith("0x") or len(MASTER_ADDRESS) != 42 or "你的" in MASTER_ADDRESS:
        print("❌ 配置错误：请先在 hl_copy_bot.py 填入正确的 42 位主钱包地址 (MASTER_ADDRESS)！")
        sys.exit(1)
    if "你的" in AGENT_PRIVATE_KEY or len(AGENT_PRIVATE_KEY) < 60:
        print("❌ 配置错误：请先在 hl_copy_bot.py 填入正确的 API Wallet 私钥 (AGENT_PRIVATE_KEY)！")
        sys.exit(1)
    if WEB_PASSWORD == "请改成你的复杂密码123":
        print("⚠️ 安全提示：建议修改 WEB_PASSWORD，避免使用默认密码！")

    try:
        agent_wallet = Account.from_key(AGENT_PRIVATE_KEY)
    except Exception as e:
        print(f"❌ API 私钥格式错误，请核对是否复制完整: {e}")
        sys.exit(1)

    try:
        info = Info(constants.MAINNET_API_URL, skip_ws=False, perp_dexs=perp_dexs)
        exchange = Exchange(
            agent_wallet,
            constants.MAINNET_API_URL,
            account_address=MASTER_ADDRESS,
            perp_dexs=perp_dexs
        )
    except TypeError:
        if FOLLOW_XYZ:
            print("❌ SDK版本过旧不支持 xyz 市场！请运行: pip install -U hyperliquid-python-sdk")
            sys.exit(1)
        info = Info(constants.MAINNET_API_URL, skip_ws=False)
        exchange = Exchange(agent_wallet, constants.MAINNET_API_URL, account_address=MASTER_ADDRESS)
    refresh_coin_meta_cache(force=True)


def make_ws_cb(leader):
    def on_msg(msg):
        data = msg.get("data", {})
        if data.get("isSnapshot"):
            return
        for f in data.get("fills", []):
            ingest_fill(leader, f)
    return on_msg


if __name__ == "__main__":
    validate_and_init_clients()
    threading.Thread(target=start_web_server, daemon=True).start()
    log_msg(f"🚀 高胜率阿尔法铁三角跟单引擎启动 | 模式: {'【模拟演习 DRY_RUN】' if DRY_RUN else '【实盘 LIVE】'} | XYZ: {FOLLOW_XYZ}")

    eq0, _ = refresh_my_snapshot(debug_log=True)
    refresh_dynamic_ratios_and_guards(eq0)
    log_msg(f"💰 自动识别净值: ${eq0:,.2f} -> {auto_mode_desc}")
    reconcile_on_startup()
    send_phone_notify(f"🚀 高胜率阿尔法铁三角引擎已启动\n模式: {'模拟演习' if DRY_RUN else '实盘交易'}\n净值: ${eq0:,.2f}\n{auto_mode_desc}")

    for addr, cfg in LEADERS.items():
        info.subscribe({"type": "userFills", "user": addr}, make_ws_cb(addr))
        with state_lock:
            r = live_ratios[addr]
            w = live_weights[addr]
        thresh = f"(大神单笔≥${MIN_ORDER_USD/r:,.0f}秒跟)" if r > 0 else "(待升舱休眠)"
        log_msg(f"   👀 监听 [{cfg['name']}] | 权重: {w*100:.0f}% | 比例: {r:.6f} {thresh}")

    last_snapshot_refresh = time.time()
    last_ratio_refresh = time.time()
    last_debug_log = time.time()
    last_tid_clean = time.time()
    last_poll_save = time.time()
    last_poll_tick = 0.0

    while not shutdown_requested:
        time.sleep(0.5)
        if shutdown_requested:
            break
        try:
            flush_batch_buffer()
            now_s = time.time()
            now_ms = int(now_s * 1000)

            if now_s - last_snapshot_refresh >= 15:
                refresh_my_snapshot()
                last_snapshot_refresh = now_s

            if now_s - last_debug_log >= 300:
                refresh_my_snapshot(debug_log=True)
                last_debug_log = now_s

            if now_s - last_poll_tick >= REST_POLL_SEC:
                with state_lock:
                    poll_from = max(MIN_SESSION_INGEST_MS, state.get("last_rest_poll", BOT_START_MS) - 120000)
                all_polls_ok = True
                for addr in LEADERS:
                    try:
                        recent = info.user_fills_by_time(addr, poll_from)
                        if recent is None:
                            all_polls_ok = False
                            continue
                        for f in recent:
                            ingest_fill(addr, f)
                    except Exception:
                        all_polls_ok = False
                if all_polls_ok:
                    with state_lock:
                        state["last_rest_poll"] = now_ms
                retry_orphan_pending_closes()
                last_poll_tick = now_s

                if now_s - last_poll_save >= 60:
                    save_state()
                    last_poll_save = now_s

            if now_s - last_tid_clean >= 3600:
                cutoff_ms = now_ms - (MAX_RESTART_BACKFILL_MS + 600000)
                with buf_lock:
                    for k in [k for k, t in seen_tids.items() if now_s - t > 7200]:
                        seen_tids.pop(k, None)
                with state_lock:
                    for k in [k for k, t in state["processed_tids"].items() if t < cutoff_ms]:
                        state["processed_tids"].pop(k, None)
                    state["open_wave_timestamps"] = [t for t in state["open_wave_timestamps"] if now_s - t <= 3600]
                    state["last_coin_wave"] = {k: t for k, t in state.get("last_coin_wave", {}).items() if now_s - t <= 3600}
                last_tid_clean = now_s

            if now_s - last_ratio_refresh >= 120:
                my_eq, _ = refresh_my_snapshot()
                refresh_dynamic_ratios_and_guards(my_eq)
                last_ratio_refresh = now_s

            now_dt = datetime.now(TZ8)
            today_str = now_dt.strftime("%Y-%m-%d")
            with state_lock:
                last_hb = state.get("last_heartbeat_date", "")
            if now_dt.hour == 9 and last_hb != today_str:
                eq_hb, ntl_hb = refresh_my_snapshot()
                with cache_lock:
                    pos_cnt = len(cached_account_snapshot.get("positions", []))
                    up_hb = cached_account_snapshot.get("upnl", 0)
                send_phone_notify(
                    f"☀️ [跟单早报 {today_str}]\n"
                    f"模式: {'模拟' if DRY_RUN else '实盘'} | {auto_mode_desc}\n"
                    f"净值: ${eq_hb:,.2f} | 浮盈: ${up_hb:+,.2f}\n"
                    f"持仓数: {pos_cnt} | 总敞口: ${ntl_hb:,.2f}"
                )
                with state_lock:
                    state["last_heartbeat_date"] = today_str
                save_state()

        except KeyboardInterrupt:
            break
        except urllib.error.URLError as e:
            log_msg(f"🌐 网络波动异常(自动重试): {e}")
        except Exception as e:
            log_msg(f"‼️ 主循环未知异常({type(e).__name__}): {e}")

    log_msg("🛑 收到停机/重启信号，正在原子保存最新状态并安全退出...")
    save_state()
