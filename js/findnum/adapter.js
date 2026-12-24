"use strict";

/* ============================================================================
   搶數字 — 連線 adapter:搶(同一盤搶同一個號碼)+ 競速(同一張題目各點各的)。

   ── 資料放哪裡 ────────────────────────────────────────────────────────────
     • game:order · seed · cells(格數)· gmode · t0(伺服器時間)。盤面由各台用種子自己算。
       claims 只在搶的模式**結算時**才寫(字串,第 k 個字元 = 號碼 k 是第幾個座位的)。
     • 搶:每個人把自己的點擊寫到 taps/{種子}/{號碼}/{座位} = { at:按下的遊戲時間, sv:伺服器收到的時間 }。
       **誰先按就是誰的,不是誰的資料先到** —— 各台用 FNM.judge() 自己判,答案一定一樣。
     • 競速的進度放房內獨立節點 progress/{pid},各寫各的:{ g:種子, n:找到幾個, at:完成時間或 0 }
     • ping/{pid}:對時用,寫了馬上讀回來,沒有別人在看。

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **倒數 / 提示一律用伺服器時間**(t0 + fnmNow()),號碼在倒數完之前一定要蓋住。
     ② **搶不可以改回交易**:交易比的是誰先送到,網路慢的人明明先按也會輸(2026-12-24 現場回報)。
        winner 才用交易,而且一定要 { local:false }。
     ③ **判定用 eff() = 已經有人點的 + 我自己還在路上的**:等確認的那一瞬間接著點下一號是對的。
        自己還在路上的那格只描邊,送達才染色 —— 這時候比我早送到的都已經收到了,很少需要改判。
     ④ 還在路上的格子要會過期(PEND_MS,與 FNM.VOID_MS 同一個數字):斷線時寫不出去,
        不過期就永遠卡在下一號;而補送到的時候伺服器時間已經太晚,每一台都會判它不算。
     ⑤ 最後一格有人點之後要**等 SETTLE_MS 再結算**(網路慢的人可能更早按);claims 與 winner 同一筆寫。
     ⑥ 競速的 progress、搶的 taps **第一次收到之前不寫自己那支**(回座會蓋掉自己先前的);新的一局由房主清掉。
     ⑦ 點錯只停自己這一台、不寫進資料庫。
     ⑧ **早點到「再下一號」先扣住 HOLD_MS**:別人剛拿走這一號、消息還沒傳到的時候,這樣點是對的。
     ⑨ **對時不可以只用 .info/serverTimeOffset**:它含單程延遲,網路慢的裝置時鐘會偏慢。
   ========================================================================== */

const FNM_SYNC_N = 5;
let fnmOffset = 0, fnmSamples = [], fnmSyncing = false;
function fnmNow(){ return Date.now() + fnmOffset; }
/* 對時(紀律 ⑨):寫一筆伺服器時間、量來回多久、讀回來。伺服器時間當作在來回的正中間 */
function fnmSync(getRef){
  if(fnmSyncing) return;
  fnmSyncing = true;
  let left = FNM_SYNC_N;
  const stop = () => { fnmSyncing = false; };
  (function one(){
    const r = getRef();
    if(!r || left-- <= 0) return stop();
    const a = Date.now(); let z = 0;
    r.set(firebase.database.ServerValue.TIMESTAMP)
      .then(() => { z = Date.now(); return r.once("value"); })
      .then(s => {
        const v = s.val();
        if(typeof v === "number"){
          fnmSamples = fnmSamples.concat({ off: v - (a + z) / 2, rtt: z - a, at: z }).slice(-40);
          fnmOffset = FNM.pickOffset(fnmSamples, z);
        }
        one();
      }).catch(stop);
  })();
}

const MP = MPCore.create((function(){
  const LEAD = 3000;                    // 開局倒數 3、2、1
  const PEND_MS = FNM.VOID_MS;          // 紀律 ④
  const HOLD_MS = 400;                  // 紀律 ⑧
  const SETTLE_MS = FNM.CAP_MS + 400;   // 紀律 ⑤:定案要 CAP_MS,多的留給送達快慢不一
  const RETRY = 2500;                   // 競速的結算沒寫成功,隔多久再試
  const MODES = { grab: "搶", race: "競速" };
  let ctx = null, gmode = "grab", cells = 36;
  let g = null, b = null, mine = 0;     // mine = 競速:我找到幾個
  let taps = {}, tapsLoaded = false;    // 搶:資料庫裡的點擊(所有種子)
  let own = [null];                     // 搶:號碼 → { s:座位(-1 = 我點的、還沒確認), t:算數的時間 }
  let pend = {};                        // 搶:號碼 → 我送出、還沒確認的那一筆 { at, t:performance.now, dead }
  let early = null, fullAt = 0;         // 扣住的那一下 { k, at, t };最後一格有人點的時刻
  let linked = true, linkRef = null, linkCb = null, linkToast = 0;
  let prog = {}, progLoaded = false, sent = "";
  let frozenTill = 0, misses = 0, foundAt = 0, hintN = 0, claimSeen = 0;
  let loop = null, countShown = -1, settleAt = 0;

  const isRace = () => !!g && g.gmode === "race";
  const ids = () => (g && Array.isArray(g.order)) ? g.order : [];
  const seatOf = id => ids().indexOf(id);
  const color = s => "var(--sp" + Math.max(0, s) + ")";
  const clock = () => g ? fnmNow() - g.t0 - LEAD : 0;
  const eff = () => isRace() ? mine + 1 : own.length;    // 紀律 ③
  const got = id => {
    if(isRace()){
      if(id === ctx.me() && !ctx.spectating()) return mine;
      const p = prog[id]; return p && p.g === g.seed ? p.n || 0 : 0;
    }
    const s = seatOf(id);
    return own.filter(o => o && o.s === s).length;
  };
  const frozen = () => performance.now() < frozenTill;
  const live = () => !!g && !!b && ctx.phase() === "playing" && !ctx.winner();

  /* ---------- 畫面 ---------- */
  function paintHud(){
    if(!b) return;
    const k = eff(), f = frozen() && !ctx.winner();
    $("fnmNext").textContent = k <= b.n ? k : "✓";
    $("fnmNextLbl").textContent = f ? "點錯了,停手" : k > b.n && !isRace() && !ctx.winner() ? "結算中" : "下一個";
    $("fnmNextBox").classList.toggle("fnm-next-off", f);
    const w = ctx.winner();
    $("fnmTime").textContent = Solo.fmt(w && w.ms ? w.ms : clock());
    $("fnmLeft").textContent = b.n - (k - 1);
    FNMB.freeze(f);
    FNMB.setTarget(k);
  }
  function redraw(){
    FNMB.render(b);
    if(isRace()) for(let k = 1; k <= mine; k++) FNMB.paint(b.at[k], Solo.numColor(k, b.n), false);
    else own.forEach((o, k) => { if(o){ if(o.s < 0) FNMB.pend(b.at[k], true); else FNMB.paint(b.at[k], color(o.s), false); } });
    paintHud();
  }
  function hitSound(k){
    try{ Sound.tone(440 + 440 * (k / b.n), { type: "triangle", dur: 0.10, vol: 0.18, slideTo: 660 + 660 * (k / b.n) }); }catch(e){}
  }

  /* ---------- 搶 ---------- */
  const base = () => g.t0 + LEAD;
  const row = k => (taps[g.seed] || {})[k];
  const secs = ms => (Math.max(10, Math.abs(ms)) / 1000).toFixed(2) + " 秒";
  /* 從 1 號起一格一格判,判到沒人點的那一號為止 */
  function judgeAll(){
    const out = [null];
    if(g.claims && g.claims.length === b.n){                         // 已經結算 → 以它為準
      for(let k = 1; k <= b.n; k++) out.push({ s: +g.claims[k - 1], t: own[k] ? own[k].t : 0 });
      return out;
    }
    const me = seatOf(ctx.me());
    for(let k = 1; k <= b.n; k++){
      const p = pend[k];
      /* 我那一筆還沒確認時,本機快取裡的伺服器時間是猜的,不可以拿來判;過期的當作沒點 */
      const o = p && !p.dead ? { s: -1, t: p.at } : FNM.judge(row(k), base(), p ? me : -1);
      if(!o) break;
      out.push(o);
    }
    return out;
  }
  /* 重判一次,有變的格子才重畫 */
  function sync(){
    if(!b || isRace()) return;
    const old = own, me = seatOf(ctx.me());
    own = judgeAll();
    let changed = false;
    for(let k = 1; k < Math.max(old.length, own.length); k++){
      const was = old[k] ? old[k].s : null, now = own[k] ? own[k].s : null, i = b.at[k];
      if(was === now) continue;
      changed = true;
      if(now === null){ FNMB.clear(i); continue; }
      FNMB.pend(i, now < 0);
      if(now < 0) continue;
      FNMB.paint(i, color(now), true);
      if(now === me){
        if(was !== null && was >= 0) FNMB.pop(i, "改判給你!早 " + secs(old[k].t - own[k].t));
      }else{
        const my = me < 0 ? null : FNM.tapTime((row(k) || {})[me], base());
        if(my !== null) FNMB.pop(i, "慢 " + secs(my - own[k].t));
        try{ Sound.unmark(); }catch(e){}
      }
    }
    if(own.length !== old.length){ claimSeen = performance.now(); hintN = 0; fullAt = 0; FNMB.clearHint(); }
    if(changed){ paintHud(); ctx.renderPlayers(); }
    checkEarly();
  }
  function send(k, at){
    const r = ctx.ref("taps/" + g.seed + "/" + k + "/" + seatOf(ctx.me())); if(!r) return;
    const p = pend[k] = { at, t: performance.now(), dead: false };
    const done = () => { if(pend[k] !== p) return; delete pend[k]; if(live()) sync(); };
    hitSound(k);
    r.set({ at, sv: firebase.database.ServerValue.TIMESTAMP }).then(done, done);
    sync();
  }
  /* 扣住的那一下:前一號有人拿走了、而且是在我按下之前 → 算數;否則就是點錯(紀律 ⑧) */
  function checkEarly(){
    const e = early; if(!e) return;
    const prev = own[e.k - 1];
    if(!prev && performance.now() - e.t < HOLD_MS) return;
    early = null;
    FNMB.pend(b.at[e.k], false);
    if(prev && prev.t < e.at) send(e.k, e.at); else miss(b.at[e.k], e.t);
  }
  function trySettleGrab(){
    if(own.length <= b.n || own.some(o => o && o.s < 0)){ fullAt = 0; return; }
    const now = performance.now();
    if(!fullAt) fullAt = now;
    if(now - fullAt < SETTLE_MS || now < settleAt) return;           // 紀律 ⑤
    settleAt = now + RETRY;
    const round = g.seed, claims = own.slice(1).map(o => o.s).join(""), ms = Math.max(0, Math.round(own[b.n].t));
    ctx.txGame(next => {
      if(next.winner || next.seed !== round) return false;
      const scores = {};
      next.order.forEach((id, s) => { scores[id] = claims.split(String(s)).length - 1; });
      const best = Math.max(...next.order.map(id => scores[id])), top = next.order.filter(id => scores[id] === best);
      next.claims = claims;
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
    if(!live() || ctx.spectating()) return;
    if(!isRace()) return trySettleGrab();
    if(performance.now() < settleAt) return;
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
  function miss(i, at){                                              // 紀律 ⑦
    misses++;
    frozenTill = at + FNM.FREEZE_MS;
    FNMB.wrong(i);
    if(vibrateOn && navigator.vibrate){ try{ navigator.vibrate(60); }catch(e){} }
    try{ Sound.tone(200, { type: "sawtooth", dur: 0.18, vol: 0.10, slideTo: 110 }); }catch(e){}
    paintHud();
  }
  function pick(i){
    if(!live() || ctx.spectating() || clock() < 0) return;
    const at = Math.round(clock()), num = b.num[i], k = eff();
    if(!isRace()){
      if(!tapsLoaded || k > b.n) return;                             // 紀律 ⑥
      if(!linked){
        if(performance.now() - linkToast > 3000){ linkToast = performance.now(); showToast("連線中斷,正在重新連線…", 2000); }
        return;
      }
      if(early){                                                     // 扣著的時候又點別的 → 前一下就是點錯
        if(num === early.k) return;
        if(num !== k){ const e = early; early = null; FNMB.pend(b.at[e.k], false); miss(b.at[e.k], e.t); return; }
      }
    }
    if(frozen()){ try{ Sound.tone(160, { type: "square", dur: 0.05, vol: 0.05 }); }catch(e){} return; }
    if(num === k){ if(isRace()) raceHit(k); else send(k, at); return; }
    if(num < k){                                                     // 已經被找走的不罰
      const o = own[num];
      if(!isRace() && num === k - 1 && o.s >= 0 && o.s !== seatOf(ctx.me()) && performance.now() - claimSeen < 1200) FNMB.pop(i, "慢 " + secs(at - o.t));
      return;
    }
    if(!isRace() && num === k + 1){                                  // 紀律 ⑧
      early = { k: num, at, t: performance.now() };
      FNMB.pend(i, true);
      return;
    }
    miss(i, performance.now());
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
    if(!isRace()){
      const now = performance.now();
      Object.keys(pend).forEach(k => { if(now - pend[k].t > PEND_MS) pend[k].dead = true; });  // 紀律 ④
      sync();
    }
    /* 搶的提示排在「最後一格的遊戲時間」上 → 全場同時閃同一區 */
    const k = eff(), from = isRace() ? foundAt : (own[k - 1] ? own[k - 1].t : 0);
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
      : "全場看<b>同一盤</b>、找<b>同一個號碼</b>,<b>先按下去的人</b>把那格染成自己的顏色,<b>格子最多的人贏</b>。<br>比的是按下的時間,跟誰的網路快沒有關係。";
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
    g = null; b = null; own = [null]; mine = 0; pend = {}; early = null; fullAt = 0; sent = "";
    frozenTill = 0; misses = 0; foundAt = 0; hintN = 0; claimSeen = 0; countShown = -1; settleAt = 0;
    FNMB.reset();
  }

  return {
    ns: { rooms: "fnm_rooms", index: "fnm_index" }, prefsKey: "bingo.findnum.v1", emoteAnchor: "fnmStage",
    minPlayers: 2, maxPlayers: 6, winCardId: "fnmWinCard",      // 座位色剛好六個(--sp0 ~ --sp5)
    rejoinMidGame: true,
    hasResign: false,
    extraNodes: ["progress", "taps", "ping"],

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
      const ping = () => ctx.ref("ping/" + ctx.me());
      fnmSync(ping);
      /* ⚠ 共用核心離房時會 off() 掉整條 .info/connected → 每次進房都要重掛 */
      linkRef = firebase.database().ref(".info/connected");
      linkCb = linkRef.on("value", s => { linked = s.val() !== false; });
      ctx.ref("taps").on("value", s => {
        taps = s.val() || {};
        const first = !tapsLoaded;
        tapsLoaded = true;
        if(!b || isRace()) return;
        if(first){ own = judgeAll(); redraw(); ctx.renderPlayers(); }   // 回座:不要一格一格跳動畫
        else sync();
      });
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
      ["progress", "taps"].forEach(k => { const r = ctx.ref(k); if(r) r.remove(); });          // 紀律 ⑥
      return { order: list.slice(), gmode, cells, claims: "",
               seed: FNM.pickSeed((Math.random() * 4294967296) >>> 0, cells) || 1, t0: fnmNow() };
    },
    applyGame(next, playing){
      if(!playing || !next || !next.seed || !okCells(next.cells)) return;
      const fresh = !g || g.seed !== next.seed;
      if(fresh) reset();
      g = next;
      if(fresh){
        b = FNM.build(g.seed, g.cells);
        fnmSync(() => ctx.ref("ping/" + ctx.me()));                  // 倒數三秒內再對一次
        if(!isRace()) own = judgeAll();
        FNMB.cover(clock() < 0);                                     // 紀律 ①:先蓋住再畫
        redraw();
        if(progLoaded) restore();
        loop = setInterval(tick, 100);
        tick();
        ctx.renderPlayers();
      }else sync();
      if(ctx.winner()){ FNMB.count(""); FNMB.cover(false); FNMB.clearHint(); paintHud(); }
    },

    openConnect(){ showScreen("connect"); },
    enterLobby(){ liveBar(false); showScreen("lobby"); ruleHint(); },
    backToLobby(){ reset(); liveBar(false); showScreen("lobby"); ruleHint(); },
    enterPlaying(){ liveBar(true); $("fnmSeats").classList.add("hidden"); showScreen("play"); },
    onLeave(){
      if(linkRef) linkRef.off("value", linkCb);
      linkRef = null; linked = true;
      reset(); prog = {}; progLoaded = false; taps = {}; tapsLoaded = false; liveBar(false); showScreen("home");
    },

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
      peek: () => ({ g, b, k: b ? eff() : 0, claims: own.slice(1).map(o => o.s < 0 ? "?" : o.s).join(""), mine,
                     pend: own.filter(o => o && o.s < 0).length, early: early ? early.k : 0, offset: fnmOffset, samples: fnmSamples, misses, clock: clock(), hintN, frozen: frozen() })
    }
  };
})());

/* 進房前先有個大概的時差可用;進房後由 fnmSync() 換成準的(紀律 ⑨)。SDK 由共用核心按需載入,每秒看一次 */
let fnmTimeRef = null;
setInterval(() => {
  if(fnmTimeRef || !window.firebase || !firebase.apps || !firebase.apps.length) return;
  fnmTimeRef = firebase.database().ref(".info/serverTimeOffset");
  fnmTimeRef.on("value", s => { if(!fnmSamples.length) fnmOffset = Number(s.val()) || 0; });
}, 1000);
