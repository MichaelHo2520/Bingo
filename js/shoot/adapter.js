"use strict";

/* ============================================================================
   2048 — 連線 adapter(同種子競速)。骨架照 js/sudoku/adapter.js 的 race。

   ── 這一支負責什麼 ────────────────────────────────────────────────────────
     • game 節點只放開局就定死的東西:order · seed · secs · t0(伺服器時間)
     • 每人的進度放房內獨立節點 progress/{pid},各人只寫自己那一支(沒有競態):
         { s:分數, k:發數, t:最大指數, b:40 字元盤面快照, d:出局, f:時間到交卷 }
       ★ 快照就是完整狀態(盤面 + 發數 + 分數),重整 / 斷線回座直接從這裡接回去
     • 結算:全員交卷或出局 → 誰先看到誰寫;時間過了寬限還有人沒回報 → 照手上的進度寫
       最終分數一起寫進 winner.scores,每一台的結果卡才會一模一樣

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **倒數一律用伺服器時間**(t0 由開局那台寫入 Date.now()+offset,各台再用自己的 offset 讀)。
        用各自的 Date.now() 的話,時鐘差幾秒的兩台會一台還在打、一台已經結算。
     ② **寫 winner 的交易一定要 { local:false }**(.claude/rules/shared-layer.md 第 4 條)。
     ③ **progress 一定在 game 外面**(同數獨):放進 game 的話每射一發就把整包 game 推播給全房。
     ④ 新的一局開始時清掉 progress —— 不清的話上一局的「出局 / 交卷」會讓這一局一開就結算。
   ========================================================================== */

let shtOffset = 0;
function shtNow(){ return Date.now() + shtOffset; }

const MP = MPCore.create((function(){
  const SECS = [180, 300];
  const LEAD = 3000;                  // 開局倒數 3、2、1
  const GRACE = 6000;                 // 時間到之後等大家交卷的寬限
  let ctx = null, secs = 180;
  let g = null, st = null, seedKey = null, prog = {};
  let loop = null, sent = "", settling = false, countShown = -1;
  let progLoaded = false;             // ⚠ 進度快照第一次到之前不寫自己那一支(回座時會用空盤面蓋掉進度)

  const validSecs = v => SECS.indexOf(v) >= 0;
  const endAt = () => g ? g.t0 + LEAD + g.secs * 1000 : 0;
  const started = () => g && shtNow() >= g.t0 + LEAD;
  const timeUp = () => g && shtNow() >= endAt();
  const ids = () => (g && Array.isArray(g.order)) ? g.order : [];
  function fmt(ms){
    const s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60);
    return m + ":" + ((s % 60) < 10 ? "0" : "") + (s % 60);
  }

  /* ---------- 自己的進度 ---------- */
  function push(final){
    if(!st || ctx.spectating() || !progLoaded) return;
    const r = ctx.ref("progress/" + ctx.me()); if(!r) return;
    const p = { g: g.seed, s: st.score, k: st.k, t: st.top, b: SHT.encode(st), d: !!st.dead, f: !!final };
    const key = JSON.stringify(p);
    if(key === sent) return;
    sent = key;
    r.set(p);
  }
  function shoot(x){
    if(!g || !st || ctx.phase() !== "playing" || ctx.winner() || ctx.spectating()) return;
    if(!started() || timeUp() || st.dead) return;
    const r = SHT.shoot(st, x);
    if(!r){ try{ Sound.tone(180, { type: "square", dur: 0.06, vol: 0.06 }); }catch(e){} return; }
    SHTB.shot(r, st);
    paintHud();
    push(false);
    if(r.dead){ SHTB.setLocked(true); cover("你出局了 · 等其他人打完"); }
  }

  /* ---------- 畫面 ---------- */
  function cover(text){
    const el = $("shtPaused");
    el.textContent = text || "";
    el.classList.toggle("hidden", !text);
  }
  function paintHud(){
    if(!st) return;
    $("shtStatScore").textContent = st.score;
    $("shtStatTop").textContent = st.top ? SHTB.label(st.top) : "–";
    $("shtStatClockLbl").textContent = "剩下";
    $("shtStatClock").textContent = g ? fmt(Math.min(endAt() - shtNow(), g.secs * 1000)) : "–";
  }
  function paintFoes(){
    if(!g) return;
    const me = ctx.me();
    SHTB.setFoes(ids().filter(id => id !== me).map(id => {
      const p = prog[id] || {};
      return { id, name: ctx.dispName(id), score: p.s || 0, b: p.b || "", dead: !!p.d };
    }));
  }

  /* ---------- 結算(紅線 ②)---------- */
  function finalScores(){
    const out = {};
    ids().forEach(id => {
      if(id === ctx.me() && st) out[id] = st.score;
      else out[id] = (prog[id] && prog[id].s) || 0;
    });
    return out;
  }
  function trySettle(){
    if(!g || ctx.winner() || settling || ctx.spectating()) return;
    const all = ids();
    const over = id => { const p = prog[id]; return !!(p && (p.d || p.f)); };
    const allIn = all.length && all.every(over);
    const late = shtNow() >= endAt() + GRACE;
    if(!allIn && !late) return;
    settling = true;
    const scores = finalScores(), round = g.seed;
    ctx.txGame(next => {
      if(next.winner || next.seed !== round) return false;
      const best = Math.max(...Object.keys(scores).map(id => scores[id]));
      const top = Object.keys(scores).filter(id => scores[id] === best);
      next.winner = top.length === 1
        ? { id: top[0], name: ctx.dispName(top[0]), by: "score", pts: best, scores }
        : { ids: top, by: "draw", pts: best, scores };
    }, { local: false });
    setTimeout(() => { settling = false; }, 2500);
  }

  /* ---------- 每 200ms:倒數、交卷、結算 ---------- */
  function tick(){
    if(!g || ctx.phase() !== "playing") return;
    paintHud();
    if(ctx.winner()) return;
    const now = shtNow();
    if(now < g.t0 + LEAD){
      const n = Math.ceil((g.t0 + LEAD - now) / 1000);
      if(n !== countShown){ countShown = n; cover(String(n)); try{ Sound.tone(520, { type: "triangle", dur: 0.08, vol: 0.12 }); }catch(e){} }
      SHTB.setLocked(true);
      return;
    }
    /* ⚠ 不可以只在「剛倒數完」那一拍解鎖:回座 / 重整時倒數早就過了,countShown 從來沒變成正數 */
    if(countShown !== 0){
      const counted = countShown > 0;
      countShown = 0;
      if(!ctx.spectating() && st && !st.dead && !timeUp()){ cover(""); SHTB.setLocked(false); if(counted) try{ Sound.start(); }catch(e){} }
      else if(ctx.spectating()) cover("");
    }
    if(timeUp() && st && !ctx.spectating()){
      SHTB.setLocked(true);
      if(!st.dead) cover("時間到 · 結算中");
      push(true);
    }
    trySettle();
  }

  /* ---------- 大廳 ---------- */
  function ruleHint(){
    const el = $("shtRuleHint"); if(!el) return;
    el.innerHTML = "大家拿到<b>一模一樣的方塊順序</b>,各打各的盤面,<b>" + (secs / 60) + " 分鐘後比分數</b>。" +
      "<br>出局的人停在當下的分數;中途只看得到對手的小盤和分數。";
  }
  function setSecs(v){
    if(!validSecs(v)) return;
    if(!ctx.setRoomField("secs", v, { lobbyOnly: true, denyMsg: "只有房主能改時間", busyMsg: "對戰中不能改時間" })) return;
    secs = v; ctx.syncSetup(); ctx.updateGoal(); savePrefs();
  }
  /* 回座:自己那一支進度還在、而且是這一局的 → 從快照接回去 */
  function restore(){
    const mine = prog[ctx.me()];
    if(!g || !st || ctx.spectating() || st.k > 0 || !mine || mine.g !== g.seed || !(mine.k > 0)) return;
    st.cols = SHT.decode(mine.b); st.k = mine.k; st.score = mine.s || 0; st.top = mine.t || 0; st.dead = !!mine.d;
    SHTB.render(st);
    paintHud();
    if(st.dead) cover("你出局了 · 等其他人打完");
  }
  function reset(){
    g = null; st = null; seedKey = null; prog = {}; sent = ""; settling = false; countShown = -1;
    clearInterval(loop); loop = null;
    cover("");
    SHTB.reset();
  }

  return {
    ns: { rooms: "sht_rooms", index: "sht_index" }, prefsKey: "bingo.shoot.v1", emoteAnchor: "shtStage",
    minPlayers: 2, maxPlayers: 6, winCardId: "shtWinCard",
    /* 原班人馬可以回座:progress 的快照就是完整狀態(見檔頭) */
    rejoinMidGame: true,
    hasResign: false,
    extraNodes: ["progress"],

    init(c){ ctx = c; },
    roomFields(){ return { secs }; },
    onRoomField(k, v){
      if(k !== "secs" || !validSecs(v) || v === secs) return;
      secs = v; ctx.unreadyOnFieldChange(); ctx.syncSetup(); ctx.updateGoal();
    },
    readRoom(r){ if(validSecs(r.secs)) secs = r.secs; },
    listen(){
      const r = ctx.ref("progress"); if(!r) return;
      r.on("value", s => {
        prog = s.val() || {};
        const first = !progLoaded;
        progLoaded = true;
        if(first && st) restore();
        paintFoes(); ctx.renderPlayers && ctx.renderPlayers();
        if(ctx.phase() === "playing") trySettle();
      });
    },

    lobbyGame(){ return {}; },
    resetRound(){ reset(); },
    newGame(list){
      const pr = ctx.ref("progress"); if(pr) pr.remove();          // 紅線 ④
      return { order: list.slice(), seed: ((Math.random() * 4294967296) >>> 0) || 1, secs, t0: shtNow() };
    },
    applyGame(next, playing){
      if(!playing || !next || !next.seed) return;
      g = next;
      if(seedKey !== g.seed){
        seedKey = g.seed;
        st = SHT.newGame(g.seed);
        sent = ""; settling = false; countShown = -1;
        if(progLoaded) restore();
        SHTB.render(ctx.spectating() ? null : st);
        SHTB.setLocked(true);
        paintFoes();
        paintHud();
        if(!ctx.spectating()) push(false);
        clearInterval(loop);
        loop = setInterval(tick, 200);
        tick();
      }
      if(ctx.winner()){ SHTB.setLocked(true); cover(""); }
    },

    openConnect(){ showScreen("connect"); },
    enterLobby(){ showScreen("lobby"); ruleHint(); },
    backToLobby(){ reset(); showScreen("lobby"); ruleHint(); },
    enterPlaying(){ showScreen("play"); },
    onLeave(){ reset(); progLoaded = false; showScreen("home"); },

    syncSetup(){
      const seg = $("shtSecsSegMp"), host = ctx.isHost();
      if(seg){
        seg.classList.toggle("readonly", !host);
        [...seg.children].forEach(b => b.classList.toggle("on", +b.dataset.secs === secs));
      }
      const lb = $("shtSecsLabel"); if(lb) lb.textContent = host ? "一局多久" : "一局多久(房主決定)";
      ruleHint();
    },
    updateGoal(){
      const e = $("mpBarGoal"); if(!e) return;
      const v = (ctx.phase() === "playing" && g) ? g.secs : secs;
      e.textContent = "⏱ " + (v / 60) + " 分";
      e.classList.remove("hidden");
    },
    chipTail(id){
      if(ctx.phase() !== "playing") return "";
      const p = prog[id];
      return p ? '<span class="sht-chip-pts">' + (p.s || 0) + (p.d ? " ☠" : "") + '</span>' : "";
    },
    lobbyStatusText(list){
      return list.length < ctx.minPlayers ? "等待其他人加入…(最多 " + ctx.maxPlayers + " 人)" : "等待大家準備…(" + list.length + " 人)";
    },
    readyHint(list, ready){
      if(list.length < ctx.minPlayers) return "至少要 " + ctx.minPlayers + " 個人才能開始(最多 " + ctx.maxPlayers + " 人)";
      return ready ? "等其他人按準備…" : "按「準備好了」就開始";
    },
    refresh(){ paintFoes(); paintHud(); },

    outcome(w, { iWon, isDraw, mine }){
      clearInterval(loop); loop = null;
      SHTB.setLocked(true);
      cover("");
      const scores = (w && w.scores) || finalScores();
      const me = ctx.me();
      const rows = ids().map(id => ({ id, name: ctx.dispName(id), score: scores[id] || 0,
        top: id === me && st ? st.top : ((prog[id] && prog[id].t) || 0), dead: !!(prog[id] && prog[id].d) }))
        .sort((a, b) => b.score - a.score);
      const best = rows.length ? rows[0].score : 0;
      const res = $("shtResult");
      res.classList.remove("hidden");
      res.innerHTML = rows.map((r, i) =>
        '<div class="sht-rank' + (r.id === me ? " me" : "") + '"><span class="sht-rank-n">' + (r.score === best ? "🏆" : (i + 1) + ".") +
        '</span><span class="sht-rank-name">' + esc(r.name) + (r.dead ? " <small>出局</small>" : "") +
        '</span><span class="sht-rank-top">' + (r.top ? SHTB.label(r.top) : "–") + '</span><b>' + r.score + '</b></div>').join("");
      return { word: isDraw ? (mine ? "平手!" : "本局結束") : iWon ? "你贏了!" : "本局結束",
               msg: isDraw ? "同分並列。" : "時間到,比分數。" };
    },
    ownPrefs(){ return { big: BigMode.get(), secs }; },
    usePrefs(o){ BigMode.set(!!o.big); if(validSecs(o.secs)) secs = o.secs; },
    api: { shoot, setSecs, secs: () => secs }
  };
})());

/* 伺服器時差(紅線 ①)。Firebase SDK 由共用核心按需載入,載好之前每秒看一次(同電梯來了) */
let shtTimeRef = null;
setInterval(() => {
  if(shtTimeRef || !window.firebase || !firebase.apps || !firebase.apps.length) return;
  shtTimeRef = firebase.database().ref(".info/serverTimeOffset");
  shtTimeRef.on("value", s => { shtOffset = Number(s.val()) || 0; });
}, 1000);
