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

# ================= 1. 核心配置区（通过环境变量或 .env 注入，勿硬编码私钥） =================
MASTER_ADDRESS = os.getenv("MASTER_ADDRESS", "")
AGENT_PRIVATE_KEY = os.getenv("AGENT_PRIVATE_KEY", "")

DRY_RUN = os.getenv("DRY_RUN", "true").lower() != "false"
FOLLOW_XYZ = os.getenv("FOLLOW_XYZ", "true").lower() != "false"

WEB_HOST = os.getenv("WEB_HOST", "127.0.0.1")
WEB_PORT = int(os.getenv("WEB_PORT", "8080"))
WEB_PASSWORD = os.getenv("WEB_PASSWORD", "")

L15_ADDR = "0xd46979f07f5d1e86ae2dcc5e6e0f3af5fe270471"
L7_ADDR = "0xf04ac903c91a028c9a6de6dcb86875920f02206c"

LEADERS = {
    L15_ADDR: {
        "name": "15_加密全Taker常青树",
        "dual_weight": 0.70,
        "init_equity": 121502.0
    },
    L7_ADDR: {
        "name": "7_美股7连胜蜕变猎手",
        "dual_weight": 0.30,
        "init_equity": 72895.0
    }
}

ENTER_DUAL_EQUITY = 600.0
EXIT_DUAL_EQUITY = 500.0

MAX_ORDER_LEVERAGE = 10
MAX_ACCOUNT_LEVERAGE = 11.0
LEADER_MIN_EQUITY = 30000.0
MAX_RATIO_MULT = 1.5
PAUSE_ON_BIG_DEPOSIT = True

MAX_OPENS_PER_HOUR = 20
MAX_SINGLE_ORDER_MULT = 4.0

BATCH_WINDOW_SEC = 2.0
REST_POLL_SEC = 12.0
MAX_RESTART_BACKFILL_MS = 900000
MIN_ORDER_USD = 10.5
SLIPPAGE = 0.010

TG_BOT_TOKEN = os.getenv("TG_BOT_TOKEN", "")
TG_CHAT_ID = os.getenv("TG_CHAT_ID", "")
NOTIFY_WEBHOOK_URL = os.getenv("NOTIFY_WEBHOOK_URL", "")
NOTIFY_IN_DRY_RUN = os.getenv("NOTIFY_IN_DRY_RUN", "false").lower() == "true"

STATE_FILE = "copy_state_dry.json" if DRY_RUN else "copy_state_live.json"
# =================================================================

TZ8 = timezone(timedelta(hours=8))
BOT_START_TIME = time.time()
BOT_START_MS = int(BOT_START_TIME * 1000)
SESSION_TOKEN = hashlib.sha256((WEB_PASSWORD + "_hl_copy_salt_v63").encode("utf-8")).hexdigest()

buf_lock = threading.Lock()
state_lock = threading.RLock()
trade_lock = threading.Lock()
log_lock = threading.Lock()
cache_lock = threading.Lock()
notify_lock = threading.Lock()

seen_tids = {}
fill_buffer = defaultdict(list)
recent_logs = deque(maxlen=150)
leverage_set_coins = set()
notify_cooldown = {}
shutdown_requested = False

perp_dexs = ["", "xyz"] if FOLLOW_XYZ else [""]
info = None
exchange = None

live_weights = {L15_ADDR: 0.70, L7_ADDR: 0.30}
live_ratios = {L15_ADDR: 0.0, L7_ADDR: 0.0}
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

    if "[实际成交]" in msg or "[启动对账" in msg:
        send_phone_notify(line)
    elif "[模拟下单]" in msg and NOTIFY_IN_DRY_RUN:
        send_phone_notify(line)
    elif "[下单被拒]" in msg:
        send_phone_notify(line, cooldown_key="err_reject", cooldown_sec=60)
    elif "[总杠杆封顶]" in msg:
        send_phone_notify(line, cooldown_key="lev_block", cooldown_sec=60)


def hl_post(payload):
    req = urllib.request.Request(
        "https://api.hyperliquid.xyz/info",
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "User-Agent": "HL-AutoCopy/6.3"}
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
            print(f"读取状态文件失败，将使用空状态: {e}")
    return {
        "virtual_pos": {a: {} for a in LEADERS},
        "pending_delta": {a: {} for a in LEADERS},
        "last_rest_poll": 0,
        "processed_tids": {},
        "only_reduce": {a: False for a in LEADERS},
        "manual_paused": {a: False for a in LEADERS},
        "global_manual_pause": False,
        "global_pause_reason": "",
        "open_timestamps": [],
        "last_heartbeat_date": "",
        "was_dual": False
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
state.setdefault("open_timestamps", [])
state.setdefault("last_heartbeat_date", "")
state.setdefault("was_dual", False)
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


def floor_size_checked(coin, raw_sz):
    try:
        asset = info.name_to_asset(coin)
        sz_dec = info.asset_to_sz_decimals[asset]
        factor = 10 ** sz_dec
        return math.floor(abs(raw_sz) * factor) / factor, True
    except Exception as e:
        log_msg(f"无法获取 {coin} 精度: {e}")
        return 0.0, False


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
    except Exception:
        pass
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
        log_msg(f"查询现货稳定币异常: {e}")

    if spot_ok:
        spot_stables = sum(float(b.get("total", 0)) for b in spot.get("balances", []) if b.get("coin") in {"USDC", "USDH", "USDT0"})
    else:
        with cache_lock:
            spot_stables = cached_account_snapshot.get("spot_stables", 0.0)

    upnl, total_ntl = 0.0, 0.0
    main_ms_av, xyz_ms_av = 0.0, 0.0
    has_xyz_in_main = False
    pos_list = []
    seen_coins = set()
    perp_ok = False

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
                has_xyz_in_main = any(":" in str(ap.get("position", {}).get("coin", "")) for ap in ap_list)
            else:
                xyz_ms_av = ms_av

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

    eq_rt = max(perp_av_display, spot_stables) if account_abstraction_mode in {"unifiedAccount", "portfolioMargin"} else (perp_av_display + spot_stables)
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
    global auto_mode_desc
    changed = False
    with state_lock:
        l7_vp = state["virtual_pos"].get(L7_ADDR, {})
        l7_pd = state["pending_delta"].get(L7_ADDR, {})
        l7_has_pos = any(abs(v) > 1e-8 for v in l7_vp.values()) or any(abs(v) > 1e-8 for v in l7_pd.values())
        was_dual = bool(state.get("was_dual", False))
        old_only_reduce = leader_only_reduce[L7_ADDR]

        if my_eq < 50.0:
            live_weights[L15_ADDR] = 0.0
            live_weights[L7_ADDR] = 0.0
            leader_only_reduce[L15_ADDR] = False
            leader_only_reduce[L7_ADDR] = False
            auto_mode_desc = f"余额 ${my_eq:.1f} 过低(或未充USDC)，待机中"
            return

        want_dual = (my_eq >= ENTER_DUAL_EQUITY) or (was_dual and my_eq >= EXIT_DUAL_EQUITY)
        if not want_dual:
            live_weights[L15_ADDR] = 1.0
            leader_only_reduce[L15_ADDR] = False
            state["was_dual"] = False
            if l7_has_pos:
                live_weights[L7_ADDR] = LEADERS[L7_ADDR]["dual_weight"]
                leader_only_reduce[L7_ADDR] = True
                auto_mode_desc = "双核收尾中 (#7仅平不开，平完后自动切100%单核)"
            else:
                live_weights[L7_ADDR] = 0.0
                leader_only_reduce[L7_ADDR] = False
                auto_mode_desc = f"自动单核 (余额 ${my_eq:,.0f}，100% 专注 #15)"
        else:
            live_weights[L15_ADDR] = LEADERS[L15_ADDR]["dual_weight"]
            live_weights[L7_ADDR] = LEADERS[L7_ADDR]["dual_weight"]
            leader_only_reduce[L15_ADDR] = False
            leader_only_reduce[L7_ADDR] = False
            state["was_dual"] = True
            auto_mode_desc = f"自动双核 (余额 ${my_eq:,.0f}，70% #15 + 30% #7)"

        if old_only_reduce != leader_only_reduce[L7_ADDR] or was_dual != state["was_dual"]:
            state["only_reduce"][L7_ADDR] = leader_only_reduce[L7_ADDR]
            state["only_reduce"][L15_ADDR] = leader_only_reduce[L15_ADDR]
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
            if live_eq < LEADER_MIN_EQUITY:
                with state_lock:
                    leader_live_equities[addr] = live_eq
                    leader_auto_paused[addr] = True
                    leader_pause_reason[addr] = f"净值跌破 ${LEADER_MIN_EQUITY:,.0f}"
                continue

            safe_leader_eq = max(live_eq, cfg["init_equity"] / MAX_RATIO_MULT)
            new_ratio = (my_eq * w) / safe_leader_eq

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
                leader_auto_paused[addr] = big_inflow
                leader_pause_reason[addr] = f"24h净充入 ${net_inflow_24h:,.0f}" if big_inflow else ""
        except Exception as e:
            log_msg(f"刷新 [{cfg['name']}] 状态异常: {e}")


def execute_trade(coin, is_buy, sz, ref_px=0.0, allow_reduce_close=False):
    if sz <= 0:
        return 0.0
    if DRY_RUN:
        log_msg(f"[模拟下单] {'买入/做多' if is_buy else '卖出/做空'} {sz} {coin} (约${sz*ref_px:,.1f}, reduce_only={allow_reduce_close})")
        return sz

    with trade_lock:
        try:
            if coin not in leverage_set_coins:
                try:
                    exchange.update_leverage(MAX_ORDER_LEVERAGE, coin, is_cross=True)
                    leverage_set_coins.add(coin)
                except Exception:
                    try:
                        exchange.update_leverage(MAX_ORDER_LEVERAGE, coin, is_cross=False)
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
                return 0.0

            slip = max(SLIPPAGE * 2.5, 0.03) if allow_reduce_close else (SLIPPAGE * (1.5 if ":" in coin else 1.0))
            limit_px = round_hl_price(coin, mid_px * (1.0 + slip if is_buy else 1.0 - slip))
            res = exchange.order(coin, is_buy, sz, limit_px, {"limit": {"tif": "Ioc"}}, reduce_only=allow_reduce_close)
            if res and res.get("status") == "ok":
                statuses = res.get("response", {}).get("data", {}).get("statuses", [])
                if statuses and "filled" in statuses[0]:
                    filled_sz = float(statuses[0]["filled"].get("totalSz", sz))
                    avg_px = statuses[0]["filled"].get("avgPx", "-")
                    log_msg(f"[实际成交] {coin} 数量: {filled_sz} @ ${avg_px}")
                    return filled_sz
                elif statuses and "error" in statuses[0]:
                    log_msg(f"[下单被拒] {statuses[0]['error']}")
        except Exception as e:
            log_msg(f"[执行异常] {coin}: {e}")
    return 0.0


def ingest_fill(leader, fill):
    tid = str(fill.get("tid", ""))
    if not tid or int(fill.get("time", 0)) < MIN_SESSION_INGEST_MS:
        return
    with state_lock:
        if tid in state["processed_tids"]:
            return
    with buf_lock:
        if tid in seen_tids:
            return
        seen_tids[tid] = time.time()
        coin = fill.get("coin", "")
        if coin.startswith("@") or "/" in coin:
            return
        if not FOLLOW_XYZ and ":" in coin:
            return
        fill_buffer[(leader, coin)].append(fill)


def _mark_fills_processed(fills):
    now_ms = int(time.time() * 1000)
    with state_lock:
        for f in fills:
            tid = str(f.get("tid", ""))
            if tid:
                state["processed_tids"][tid] = now_ms


def flush_batch_buffer():
    global global_manual_pause, global_pause_reason
    with buf_lock:
        if not fill_buffer:
            return
        batches = dict(fill_buffer)
        fill_buffer.clear()

    state_dirty = False
    did_trade = False
    batch_added_ntl = 0.0

    try:
        for (leader, coin), fills in batches.items():
            fills.sort(key=lambda x: (int(x.get("time", 0)), int(x.get("tid", 0) or 0)))
            name = LEADERS[leader]["name"]
            with state_lock:
                ratio = live_ratios[leader]
                cur_v = state["virtual_pos"][leader].get(coin, 0.0)
                pend = state["pending_delta"][leader].get(coin, 0.0)
            if ratio <= 0 and abs(cur_v) < 1e-8 and abs(pend) < 1e-8:
                _mark_fills_processed(fills)
                state_dirty = True
                continue

            last_px = 0.0
            for f in reversed(fills):
                p = float(f.get("px", 0))
                if p > 0:
                    last_px = p
                    break
            if last_px <= 0:
                _mark_fills_processed(fills)
                state_dirty = True
                continue

            blocked = is_open_blocked(leader)
            if blocked and ((cur_v == 0 and abs(pend) > 0) or (cur_v * pend > 0)):
                pend = 0.0
                with state_lock:
                    state["pending_delta"][leader].pop(coin, None)
                state_dirty = True

            has_close = False
            batch_open_delta = 0.0
            batch_close_delta = 0.0
            for f in fills:
                sz = float(f.get("sz", 0))
                side = f.get("side", "")
                direction = f.get("dir", "")
                s_delta = (sz * ratio) if side == "B" else -(sz * ratio)
                if "Open" in direction:
                    batch_open_delta += s_delta
                elif "Close" in direction:
                    has_close = True
                    avail = cur_v + pend + batch_open_delta + batch_close_delta
                    if "Close Long" in direction and avail > 0:
                        batch_close_delta += max(s_delta, -avail)
                    elif "Close Short" in direction and avail < 0:
                        batch_close_delta += min(s_delta, -avail)
                elif ">" in direction:
                    has_close = True
                    start_pos = abs(float(f.get("startPosition", 0)))
                    open_part = max(sz - start_pos, 0.0)
                    avail = cur_v + pend + batch_open_delta + batch_close_delta
                    if "Long > Short" in direction:
                        if avail > 0:
                            batch_close_delta += max(-(start_pos * ratio), -avail)
                        batch_open_delta -= open_part * ratio
                    else:
                        if avail < 0:
                            batch_close_delta += min((start_pos * ratio), -avail)
                        batch_open_delta += open_part * ratio

            if blocked and abs(batch_open_delta) > 1e-9:
                if abs(batch_close_delta) < 1e-9:
                    _mark_fills_processed(fills)
                    state_dirty = True
                    continue
                batch_open_delta = 0.0

            total_new_delta = batch_open_delta + batch_close_delta
            if abs(total_new_delta) < 1e-9 and not has_close:
                _mark_fills_processed(fills)
                state_dirty = True
                continue

            base_v = cur_v + pend
            new_pend = pend + total_new_delta
            new_v_total = base_v + total_new_delta
            is_increasing_risk = (abs(batch_open_delta) > 1e-9) or (abs(new_v_total) > abs(base_v) + 1e-9)
            exec_sz, supported = floor_size_checked(coin, abs(new_pend))
            if not supported:
                _mark_fills_processed(fills)
                state_dirty = True
                continue

            notional = exec_sz * last_px
            if exec_sz <= 0 or notional < MIN_ORDER_USD:
                with state_lock:
                    if abs(new_pend) < 1e-8:
                        state["pending_delta"][leader].pop(coin, None)
                    else:
                        state["pending_delta"][leader][coin] = round(new_pend, 8)
                _mark_fills_processed(fills)
                state_dirty = True
                continue

            if is_increasing_risk:
                with cache_lock:
                    my_eq = cached_account_snapshot["equity"]
                    my_ntl = cached_account_snapshot["notional"]
                if my_eq > 0 and notional > my_eq * MAX_SINGLE_ORDER_MULT:
                    _mark_fills_processed(fills)
                    state_dirty = True
                    continue
                if my_eq > 0 and ((my_ntl + batch_added_ntl + notional) / my_eq) > MAX_ACCOUNT_LEVERAGE:
                    _mark_fills_processed(fills)
                    state_dirty = True
                    continue

            is_buy = (new_pend > 0)
            signed_try = exec_sz if is_buy else -exec_sz
            with state_lock:
                total_v = sum(state["virtual_pos"][a].get(coin, 0.0) for a in LEADERS)
            after_try_v = total_v + signed_try
            can_reduce = (abs(after_try_v) < abs(total_v) - 1e-10) and ((total_v * after_try_v >= -1e-12) or abs(after_try_v) < 1e-8)

            filled_sz = execute_trade(coin, is_buy, exec_sz, ref_px=last_px, allow_reduce_close=can_reduce)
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
                        state["open_timestamps"].append(time.time())
                        batch_added_ntl += filled_sz * last_px
                _mark_fills_processed(fills)
                save_state()
                state_dirty = False
                did_trade = True
    finally:
        if state_dirty:
            save_state()
        if did_trade:
            refresh_my_snapshot()


def validate_and_init_clients():
    global info, exchange, MASTER_ADDRESS, AGENT_PRIVATE_KEY
    if not DRY_RUN:
        print(
            "安全保护：Python 独立版尚未实现与 Node 引擎同等级的持久订单意图、"
            "未知回执恢复、完整紧急平仓和链上账本对账；为避免实盘资金风险，"
            "当前版本拒绝 DRY_RUN=false。请使用经过独立验证的主引擎版本。"
        )
        sys.exit(2)

    MASTER_ADDRESS = MASTER_ADDRESS.strip()
    AGENT_PRIVATE_KEY = AGENT_PRIVATE_KEY.strip()
    if not MASTER_ADDRESS.startswith("0x") or len(MASTER_ADDRESS) != 42:
        print("配置错误：请先设置 MASTER_ADDRESS 环境变量")
        sys.exit(1)
    if len(AGENT_PRIVATE_KEY) < 60:
        print("配置错误：请先设置 AGENT_PRIVATE_KEY 环境变量")
        sys.exit(1)
    agent_wallet = Account.from_key(AGENT_PRIVATE_KEY)
    info = Info(constants.MAINNET_API_URL, skip_ws=False, perp_dexs=perp_dexs)
    exchange = Exchange(agent_wallet, constants.MAINNET_API_URL, account_address=MASTER_ADDRESS, perp_dexs=perp_dexs)


def make_ws_cb(leader):
    def on_msg(msg):
        data = msg.get("data", {})
        if not data.get("isSnapshot"):
            for f in data.get("fills", []):
                ingest_fill(leader, f)
    return on_msg


if __name__ == "__main__":
    validate_and_init_clients()
    log_msg(f"Python v6.3 引擎启动 | 模式: {'模拟演习' if DRY_RUN else '实盘交易'}")
    eq0, _ = refresh_my_snapshot(debug_log=True)
    refresh_dynamic_ratios_and_guards(eq0)
    for addr in LEADERS:
        info.subscribe({"type": "userFills", "user": addr}, make_ws_cb(addr))

    last_poll_tick = 0.0
    last_ratio_refresh = time.time()
    while not shutdown_requested:
        time.sleep(BATCH_WINDOW_SEC)
        if shutdown_requested:
            break
        try:
            flush_batch_buffer()
            now_s = time.time()
            now_ms = int(now_s * 1000)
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
                last_poll_tick = now_s
            if now_s - last_ratio_refresh >= 120:
                my_eq, _ = refresh_my_snapshot()
                refresh_dynamic_ratios_and_guards(my_eq)
                last_ratio_refresh = now_s
        except KeyboardInterrupt:
            break
        except Exception as e:
            log_msg(f"主循环异常: {e}")
    save_state()
