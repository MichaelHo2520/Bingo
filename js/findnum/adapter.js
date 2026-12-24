"use strict";

/* ============================================================================
   搶數字 — 連線 adapter:搶(同一盤搶同一個號碼)+ 競速(同一張題目各點各的)。

   ── 資料放哪裡 ────────────────────────────────────────────────────────────
     • game:order · seed · cells(格數)· gmode · t0(伺服器時間)。盤面由各台用種子自己算。
       搶另外有 claims(**字串**,第 k 個字元 = 號碼 k 被第幾個座位拿走)與 last(最後一格的遊戲時間)
       → 下一個目標永遠是 claims.length + 1,不另存,也就不會不一致。
     • 競速的進度放房內獨立節點 progress/{pid},各寫各的:{ g:種子, n:找到幾個, at:完成時間或 0 }

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **倒數 / 提示一律用伺服器時間**(t0 + fnmNow()),號碼在倒數完之前一定要蓋住。
     ② **搶的交易一定要 { local:false }**(與數獨填格刻意相反):全場搶同一格,樂觀套用會讓輸的人
        先看到自己的顏色再被改掉。代價是要等一趟往返 → 點下去當場先描邊(pend),確認後才染色。
     ③ **判定用 eff() = claims + 還在路上的那幾格**:等確認的那一瞬間接著點下一號是對的,
        拿 claims.length + 1 去比會把手快的人判成點錯停手。
     ④ 還在路上的格子要會過期(PEND_MS):斷線時交易寫不出去,不過期就永遠卡在下一號。
     ⑤ 最後一格與 winner **寫在同一筆交易裡** —— 拆成兩步就會有「格子滿了、沒人結算」的空窗。
     ⑥ 競速的 progress 第一次收到之前不寫自己那支(回座會用 0 蓋掉);新的一局由房主清掉。
     ⑦ 點錯只停自己這一台、不寫進 game:寫了會讓正在搶的交易多重試一次。
   ========================================================================== */

let fnmOffset = 0;
function fnmNow(){ return Date.now() + fnmOffset; }

const MP = MPCore.create((function(){
  const LEAD = 3000;                    // 開局倒數 3、2、1
  const PEND_MS = 5000;
  const RETRY = 2500;                   // 競速的結算沒寫成功,隔多久再試
  const MODES = { grab: "搶", race: "競速" };
  let ctx = null, gmode = "grab", cells = 36;
  let g = null, b = null, claims = "", mine = 0;      // mine = 競速:我找到幾個
  let pend = {};                        // 搶:號碼 → 送出的時間(performance.now)
  let prog = {}, progLoaded = false, sent = "";
  let frozenTill = 0, misses = 0, foundAt = 0, hintN = 0, claimSeen = 0;
  let loop = null, countShown = -1, settleAt = 0;

  const isRace = () => !!g && g.gmode === "race";
  const ids = () => (g && Array.isArray(g.order)) ? g.order : [];
  const seatOf = id => ids().indexOf(id);
  const color = s => "var(--sp" + Math.max(0, s) + ")";
  const clock = () => g ? fnmNow() - g.t0 - LEAD : 0;
  const eff = () => isRace() ? mine + 1 : claims.length + Object.keys(pend).length + 1;    // 紀律 ③
  const got = id => {
    if(isRace()){
      if(id === ctx.me() && !ctx.spectating()) return mine;
      const p = prog[id]; return p && p.g === g.seed ? p.n || 0 : 0;
    }
    const s = seatOf(id); let c = 0;
    for(let i = 0; i < claims.length; i++) if(+claims[i] === s) c++;
    return c;
  };
  const frozen = () => performance.now() < frozenTill;
  const live = () => !!g && !!b && ctx.phase() === "playing" && !ctx.winner();

  /* ---------- 畫面 ---------- */
  function paintHud(){
    if(!b) return;
    const k = eff(), f = frozen() && !ctx.winner();
    $("fnmNext").textContent = k <= b.n ? k : "✓";
    $("fnmNextLbl").textContent = f ? "點錯了,停手" : "下一個";
    $("fnmNextBox").classList.toggle("fnm-next-off", f);
    const w = ctx.winner();
    $("fnmTime").textContent = Solo.fmt(w && w.ms ? w.ms : clock());
    $("fnmLeft").textContent = b.n - (isRace() ? mine : claims.length);
    FNMB.freeze(f);
    FNMB.setTarget(k);
  }
  function redraw(){
    FNMB.render(b);
    if(isRace()) for(let k = 1; k <= mine; k++) FNMB.paint(b.at[k], Solo.numColor(k, b.n), false);
    else for(let k = 1; k <= claims.length; k++) FNMB.paint(b.at[k], color(+claims[k - 1]), false);
    paintHud();
  }
  function hitSound(k){
    try{ Sound.tone(440 + 440 * (k / b.n), { type: "triangle", dur: 0.10, vol: 0.18, slideTo: 660 + 660 * (k / b.n) }); }catch(e){}
  }

  /* ---------- 搶:收到新的 claims ---------- */
  function takeClaims(next){
    if(next === claims) return;
    if(next.length < claims.length || next.slice(0, claims.length) !== claims){      // 與伺服器重新對過
      claims = next; pend = {};
      redraw(); ctx.renderPlayers();
      return;
    }
    const me = seatOf(ctx.me());
    for(let k = claims.length + 1; k <= next.length; k++){
      const s = +next[k - 1], i = b.at[k], was = pend[k];
      delete pend[k];
      FNMB.pend(i, false);
      FNMB.paint(i, color(s), true);
      if(s !== me){
        if(was) FNMB.pop(i, "晚一步");
        try{ Sound.unmark(); }catch(e){}
      }
    }
    claims = next;
    claimSeen = performance.now();
    hintN = 0;
    FNMB.clearHint();
    paintHud();
    ctx.renderPlayers();
  }
  function dropPend(){
    Object.keys(pend).forEach(k => FNMB.pend(b.at[k], false));
    pend = {};
  }
  function grab(k){
    const seat = seatOf(ctx.me()), round = g.seed, n = b.n, ms = Math.max(0, Math.round(clock()));
    pend[k] = performance.now();
    FNMB.pend(b.at[k], true);
    FNMB.clearHint();
    hitSound(k);
    paintHud();
    ctx.txGame(next => {                                             // 紀律 ② ⑤
      const c = next.claims || "";
      if(next.winner || next.seed !== round || c.length !== k - 1) return false;
      next.claims = c + seat;
      next.last = ms;
      if(next.claims.length < n) return;
      const scores = {};
      next.order.forEach((id, s) => { scores[id] = next.claims.split(String(s)).length - 1; });
      const best = Math.max(...next.order.map(id => scores[id])), top = next.order.filter(id => scores[id] === best);
      next.winner = top.length === 1
        ? { id: top[0], name: ctx.dispName(top[0]), by: "most", ms, scores }
        : { ids: top, by: "draw", ms, scores };
    }, { local: false });
  }

  /* ---------- 競速 ---------- */
  function push(at){
    if(!isRace() || ctx.spectating() || !progLoaded) return;         // 紀律 ⑥
    const r = ctx.ref("progress/" + ctx.me()); if(!r) return;
    const p = { g: g.seed, n: mine, at: at || 0 }, key = JSON.stringify(p);
    if(key === sent) return;
    sent = key;
    r.set(p);
  }
  /* 有人找完了 → 誰先看到誰寫(找完的那台自己斷線也不會卡住)。同時找完的比完成時間 */
  function trySettle(){
    if(!isRace() || !live() || ctx.spectating() || performance.now() < settleAt) return;
    const done = ids().filter(id => prog[id] && prog[id].g === g.seed && prog[id].n >= b.n);
    if(!done.length) return;
    settleAt = performance.now() + RETRY;
    done.sort((x, y) => prog[x].at - prog[y].at);
    const id = done[0], round = g.seed, scores = {};
    ids().forEach(p => { scores[p] = got(p); });
    ctx.txGame(next => {
      if(next.winner || next.seed !== round) return false;
      next.winner = { id, name: ctx.dispName(id), by: "race", ms: prog[id].at, scores };
    }, { local: false });
  }
  function raceHit(k){
    mine = k;
    FNMB.clearHint();
    FNMB.paint(b.at[k], Solo.numColor(k, b.n), true);
    hitSound(k);
    foundAt = clock(); hintN = 0;
    push(k >= b.n ? Math.max(1, Math.round(clock())) : 0);
    paintHud();
    ctx.renderPlayers();
  }

  /* ---------- 點一格 ---------- */
  function pick(i){
    if(!live() || ctx.spectating() || clock() < 0) return;
    const num = b.num[i], k = eff();
    if(frozen()){ try{ Sound.tone(160, { type: "square", dur: 0.05, vol: 0.05 }); }catch(e){} return; }
    if(num === k){ if(isRace()) raceHit(k); else grab(k); return; }
    if(num < k){                                                     // 已經被找走的不罰
      if(!isRace() && num === claims.length && +claims[num - 1] !== seatOf(ctx.me()) && performance.now() - claimSeen < 1200) FNMB.pop(i, "晚一步");
      return;
    }
    misses++;                                                        // 紀律 ⑦
    frozenTill = performance.now() + FNM.FREEZE_MS;
    FNMB.wrong(i);
    if(vibrateOn && navigator.vibrate){ try{ navigator.vibrate(60); }catch(e){} }
    try{ Sound.tone(200, { type: "sawtooth", dur: 0.18, vol: 0.10, slideTo: 110 }); }catch(e){}
    paintHud();
  }

  /* ---------- 每 100ms:倒數、提示、過期 ---------- */
  function tick(){
    if(!live()) return;
    const t = clock();
    if(t < 0){
      const n = Math.min(3, Math.ceil(-t / 1000));
      if(n !== countShown){ countShown = n; FNMB.count(n); try{ Sound.tone(520, { type: "triangle", dur: 0.08, vol: 0.14 }); }catch(e){} }
      paintHud();
      return;
    }
    if(countShown !== 0){                                            // 回座時倒數早就過了,也要走這裡掀開
      if(countShown > 0) try{ Sound.start(); }catch(e){}
      countShown = 0;
      FNMB.count(""); FNMB.cover(false);
    }
    const now = performance.now();
    if(Object.keys(pend).some(k => now - pend[k] > PEND_MS)) dropPend();                     // 紀律 ④
    /* 搶的提示排在「最後一格的遊戲時間」上 → 全場同時閃同一區 */
    const from = isRace() ? foundAt : (g.last || 0), k = eff();
    const want = t - from < FNM.HINT_MS ? 0 : 1 + Math.floor((t - from - FNM.HINT_MS) / FNM.HINT_AGAIN);
    if(want > hintN && k <= b.n){ hintN = want; FNMB.hint(FNM.hintGroup(b, k)); }
    paintHud();
    trySettle();
  }

  /* 競速回座:自己那支進度還在、而且是這一局的 → 接回去 */
  function restore(){
    const p = prog[ctx.me()];
    if(!isRace() || !b || ctx.spectating() || mine > 0 || !p || p.g !== g.seed || !(p.n > 0)) return;
    mine = Math.min(b.n, p.n);
    foundAt = clock();
    redraw();
  }

  /* ---------- 大廳 ---------- */
  function ruleHint(){
    const el = $("fnmRuleHint"); if(!el) return;
    el.innerHTML = gmode === "race"
      ? "每個人拿到<b>同一張題目</b>,<b>各點各的</b>,<b>先從 1 找到 " + cells + " 的人贏</b>。"
      : "全場看<b>同一盤</b>、找<b>同一個號碼</b>,先點到的人把那格染成自己的顏色,<b>格子最多的人贏</b>。";
    el.innerHTML += "<br>點錯停手 2 秒,不扣分。";
  }
  function setField(key, v, ok, apply){
    if(!ok) return;
    if(!ctx.setRoomField(key, v, { lobbyOnly: true, denyMsg: "只有房主能改規則", busyMsg: "對戰中不能改規則" })) return;
    apply(); ctx.syncSetup(); ctx.updateGoal(); savePrefs();
  }
  const okCells = v => FNM.SIZES.indexOf(v) >= 0;
  /* 對局中的玩家列就是比分:改成等寬格子,六個人也看得到每個人拿幾格 */
  const liveBar = on => $("mpBar").classList.toggle("fnm-live", on);
  function reset(){
    clearInterval(loop); loop = null;
    g = null; b = null; claims = ""; mine = 0; pend = {}; sent = "";
    frozenTill = 0; misses = 0; foundAt = 0; hintN = 0; claimSeen = 0; countShown = -1; settleAt = 0;
    FNMB.reset();
  }

  return {
    ns: { rooms: "fnm_rooms", index: "fnm_index" }, prefsKey: "bingo.findnum.v1", emoteAnchor: "fnmStage",
    minPlayers: 2, maxPlayers: 6, winCardId: "fnmWinCard",      // 座位色剛好六個(--sp0 ~ --sp5)
    rejoinMidGame: true,
    hasResign: false,
    extraNodes: ["progress"],

    init(c){ ctx = c; },
    roomFields(){ return { gmode, cells }; },
    readRoom(r){ if(MODES[r.gmode]) gmode = r.gmode; if(okCells(r.cells)) cells = r.cells; },
    onRoomField(k, v){
      if(k === "gmode"){ if(!MODES[v] || v === gmode) return; gmode = v; }
      else if(k === "cells"){ if(!okCells(v) || v === cells) return; cells = v; }
      else return;
      ctx.unreadyOnFieldChange(); ctx.syncSetup(); ctx.updateGoal();
    },
    listen(){
      const r = ctx.ref("progress"); if(!r) return;
      r.on("value", s => {
        prog = s.val() || {};
        const first = !progLoaded;
        progLoaded = true;
        if(!isRace()) return;
        if(first) restore();
        ctx.renderPlayers();
        trySettle();
      });
    },

    lobbyGame(){ return {}; },
    resetRound(){ reset(); },
    newGame(list){
      const pr = ctx.ref("progress"); if(pr) pr.remove();             // 紀律 ⑥
      return { order: list.slice(), gmode, cells, claims: "", last: 0,
               seed: FNM.pickSeed((Math.random() * 4294967296) >>> 0, cells) || 1, t0: fnmNow() };
    },
    applyGame(next, playing){
      if(!playing || !next || !next.seed || !okCells(next.cells)) return;
      const fresh = !g || g.seed !== next.seed;
      if(fresh) reset();
      g = next;
      if(fresh){
        b = FNM.build(g.seed, g.cells);
        claims = isRace() ? "" : (g.claims || "");
        FNMB.cover(clock() < 0);                                     // 紀律 ①:先蓋住再畫
        redraw();
        if(progLoaded) restore();
        loop = setInterval(tick, 100);
        tick();
        ctx.renderPlayers();
      }else if(!isRace()) takeClaims(g.claims || "");
      if(ctx.winner()){ FNMB.count(""); FNMB.cover(false); FNMB.clearHint(); paintHud(); }
    },

    openConnect(){ showScreen("connect"); },
    enterLobby(){ liveBar(false); showScreen("lobby"); ruleHint(); },
    backToLobby(){ reset(); liveBar(false); showScreen("lobby"); ruleHint(); },
    enterPlaying(){ liveBar(true); $("fnmSeats").classList.add("hidden"); showScreen("play"); },
    onLeave(){ reset(); prog = {}; progLoaded = false; liveBar(false); showScreen("home"); },

    syncSetup(){
      const host = ctx.isHost();
      [["fnmModeSegMp", "gmode", gmode], ["fnmSizeSegMp", "cells", String(cells)]].forEach(([id, key, v]) => {
        const seg = $(id); if(!seg) return;
        seg.classList.toggle("readonly", !host);
        [...seg.children].forEach(x => x.classList.toggle("on", x.dataset[key] === v));
      });
      $("fnmModeLblMp").textContent = host ? "玩法" : "玩法(房主決定)";
      $("fnmSizeLblMp").textContent = host ? "幾格" : "幾格(房主決定)";
      ruleHint();
    },
    updateGoal(){
      const e = $("mpBarGoal"); if(!e) return;
      const on = ctx.phase() === "playing" && g;
      e.textContent = MODES[on ? g.gmode : gmode] + " · " + (on ? g.cells : cells) + " 格";
      e.classList.remove("hidden");
    },
    chipLead(id){
      const s = seatOf(id);
      return s < 0 ? null : '<i class="fnm-chip-dot" style="--fnm-c:' + color(s) + '"></i>';
    },
    chipTail(id){
      if(!g || seatOf(id) < 0) return "";
      return '<span class="fnm-chip-n">' + got(id) + "</span>";
    },
    lobbyStatusText(list){
      return list.length < ctx.minPlayers ? "等待其他人加入…(最多 " + ctx.maxPlayers + " 人)" : "等待大家準備…(" + list.length + " 人)";
    },
    readyHint(list, ready){
      if(list.length < ctx.minPlayers) return "至少要 " + ctx.minPlayers + " 個人才能開始(最多 " + ctx.maxPlayers + " 人)";
      return ready ? "等其他人按準備…" : "按「準備好了」就開始";
    },
    refresh(){ paintHud(); },

    outcome(w, { iWon, isDraw, mine: inIt }){
      clearInterval(loop); loop = null;
      const scores = (w && w.scores) || {}, me = ctx.me(), race = !!w && w.by === "race";
      const first = id => race ? id === w.id : (scores[id] || 0) === Math.max(...ids().map(x => scores[x] || 0));
      const rows = ids().map((id, s) => ({ id, s, n: scores[id] || 0 }))
        .sort((x, y) => (first(y.id) - first(x.id)) || y.n - x.n);
      const res = $("fnmResult");
      res.classList.remove("hidden");
      res.innerHTML = rows.map((r, i) =>
        '<div class="fnm-rank' + (r.id === me ? " me" : "") + '" style="--fnm-c:' + color(r.s) + '"><span class="fnm-rank-n">' +
        (first(r.id) ? "🏆" : (i + 1) + ".") + '</span><i></i><span class="fnm-rank-name">' + esc(ctx.dispName(r.id)) + "</span><b>" +
        (race ? "找到 " + r.n : r.n + " 格") + "</b></div>").join("");
      const t = w && w.ms ? Solo.fmt(w.ms) : "";
      return { word: isDraw ? (inIt ? "平手!" : "本局結束") : iWon ? "你贏了!" : "本局結束",
               msg: (race ? esc(ctx.dispName(w.id)) + " 最先找完,用了 " + t : (g ? g.cells : cells) + " 個數字,用了 " + t) +
                    (misses ? "。你點錯 " + misses + " 次。" : "。") };
    },
    ownPrefs(){ return { big: BigMode.get(), gmode, cells }; },
    usePrefs(o){ BigMode.set(!!o.big); if(MODES[o.gmode]) gmode = o.gmode; if(okCells(o.cells)) cells = o.cells; },
    api: {
      pick,
      setGmode: v => setField("gmode", v, !!MODES[v], () => { gmode = v; }),
      setCells: v => setField("cells", v, okCells(v), () => { cells = v; }),
      /* 測試 / 診斷用(唯讀) */
      peek: () => ({ g, b, k: b ? eff() : 0, claims, mine, pend: Object.keys(pend).length, misses, clock: clock(), hintN, frozen: frozen() })
    }
  };
})());

/* 伺服器時差(紀律 ①)。Firebase SDK 由共用核心按需載入,載好之前每秒看一次(同 2048) */
let fnmTimeRef = null;
setInterval(() => {
  if(fnmTimeRef || !window.firebase || !firebase.apps || !firebase.apps.length) return;
  fnmTimeRef = firebase.database().ref(".info/serverTimeOffset");
  fnmTimeRef.on("value", s => { fnmOffset = Number(s.val()) || 0; });
}, 1000);
