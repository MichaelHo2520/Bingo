"use strict";

/* ============================================================================
   2048 — 單機(Solo):練習(無盡、衝最高分)與對電腦(同種子競速、時間到比分)。
   完全不碰 Firebase。盤面畫面歸 SHTB,規則歸 SHT,電腦的判斷歸 SHTAI。

   ── 會直接做錯的事 ────────────────────────────────────────────────────────
     ① **對電腦的時鐘是「遊戲時間」,暫停不算**:電腦下一發排在遊戲時間上,
        用 Date.now() 排的話暫停回來電腦會一口氣補射一大串。
     ② **你出局之後不讓人乾等**:剩下的時間電腦照原本的節奏「快轉」射完(同一套排程,
        只是一次算完),再直接結算 —— 結果跟真的等完一模一樣。
     ③ 電腦都出局、而你已經領先 → 提早結束(再打下去也不會輸)。
     ④ **第一次玩先跑三步引導**(2026-11-05,使用者回報「一開始根本不知道怎麼玩」):
        固定盤面 + 固定三顆(SHT.scripted),依序教「一樣的會合」「三顆一起翻兩次」「連鎖 ×2」。
        練習和對電腦第一次按「開始」都會先跑,跑完才進真的那一局(連線不跑:競速不能等人看教學)。
        引導中沒有時鐘、不能暫停;畫完一步的動畫才跳下一句(SHTB.busy())。
   ========================================================================== */

const Solo = (function(){
  const KEY = "shoot.solo.v1";
  /* 電腦每一發的平均間隔(毫秒,實際 ±20%)。強度 = AI 等級 + 出手速度 */
  const LV = { 1: { name: "輕鬆", ms: 1500 }, 2: { name: "普通", ms: 1050 }, 3: { name: "硬仗", ms: 800 } };
  let cfg = { mode: "endless", foes: 1, lv: 2, secs: 180 };
  let rec = { best: 0, top: 0, tut: 0 };

  let st = null, bots = [], running = false, paused = false, over = false;
  let clock = 0, lastAt = 0, timer = null, foeKey = "";
  let tut = null;                     // 引導中:{ i:第幾步, waiting:這一步射完了、等按鈕, thenPlay:跑完直接開局 }

  /* 引導(紀律 ④)。盤面與三顆方塊的結果由 tools/test-shoot-rules.js L 節鎖住 */
  const TUT_COLS = [[4], [3, 1], [2], [3, 1], [4]];
  const TUT_SCRIPT = [1, 2, 3, 1];
  const TUT = [
    { col: 1, say: "點<b>亮起來的那一欄</b>,把底下的 <b>2</b> 射上去。<br>一樣的數字碰在一起,就會<b>合起來</b>。" +
                   "<br><small>手機按住不放可以先看結果,放開才射。</small>",
      done: "2 + 2 = <b>4</b>!就是這樣。" },
    { col: 2, say: "這次射 <b>4</b>。它會同時碰到<b>上面</b>和<b>左邊</b>兩顆 4……",
      done: "<b>三顆一起</b>碰到 → 一口氣翻兩次,直接變 <b>16</b>!" },
    { col: 1, say: "最後射 <b>8</b>。合出來的 16 剛好夾在<b>兩顆 16 中間</b>,猜猜會怎樣?",
      done: "<b>連鎖!</b>合出來的又碰到一樣的,會繼續合,<b>第 2 段分數 ×2</b>、第 3 段 ×3。<br>" +
            "五欄都射不進去就結束。<b>大的頂在上面、小的留在下面接</b>比較好合。" }
  ];

  function lcg(s){ let r = s >>> 0; return () => { r = (r * 1664525 + 1013904223) >>> 0; return r / 4294967296; }; }
  const vs = () => cfg.mode === "vs" && !tut;
  const limit = () => cfg.secs * 1000;
  function fmt(ms){
    const s = Math.max(0, Math.ceil(ms / 1000)), m = Math.floor(s / 60);
    return m + ":" + ((s % 60) < 10 ? "0" : "") + (s % 60);
  }

  /* ---------- 偏好與紀錄(獨立 key)---------- */
  function loadOwn(){
    try{
      const o = JSON.parse(localStorage.getItem(KEY)) || {};
      if(o.mode === "endless" || o.mode === "vs") cfg.mode = o.mode;
      if([1, 2, 3].indexOf(o.foes) >= 0) cfg.foes = o.foes;
      if(LV[o.lv]) cfg.lv = o.lv;
      if(o.secs === 180 || o.secs === 300) cfg.secs = o.secs;
      rec.best = +o.best || 0; rec.top = +o.top || 0; rec.tut = o.tut ? 1 : 0;
    }catch(e){}
  }
  function saveOwn(){
    try{ localStorage.setItem(KEY, JSON.stringify({ mode: cfg.mode, foes: cfg.foes, lv: cfg.lv, secs: cfg.secs, best: rec.best, top: rec.top, tut: rec.tut })); }catch(e){}
  }

  /* ---------- HUD ---------- */
  function paintHud(){
    if(!st) return;
    $("shtStatScore").textContent = st.score;
    $("shtStatTop").textContent = st.top ? SHTB.label(st.top) : "–";
    if(vs()){
      $("shtStatClockLbl").textContent = "剩下";
      $("shtStatClock").textContent = fmt(limit() - clock);
    }else{
      $("shtStatClockLbl").textContent = "發數";
      $("shtStatClock").textContent = st.k;
    }
  }
  function paintFoes(force){
    if(!vs()) return;
    const key = bots.map(b => b.st.k + (b.st.dead ? "x" : "")).join(",");
    if(!force && key === foeKey) return;
    foeKey = key;
    SHTB.setFoes(bots.map(b => ({ id: b.id, name: b.name, score: b.st.score, b: SHT.encode(b.st), dead: b.st.dead })));
  }

  /* ---------- 電腦(紀律 ①)---------- */
  function stepBots(until){
    bots.forEach(b => {
      while(!b.st.dead && b.next <= until){
        const x = SHTAI.pick(b.st, b.lv, b.rnd);
        if(x < 0 || !SHT.shoot(b.st, x)){ b.st.dead = true; break; }
        b.next += LV[b.lv].ms * (0.8 + 0.4 * b.rnd());
      }
    });
  }
  function tick(){
    if(!running || paused || over) return;
    const now = performance.now();
    clock += Math.min(1000, now - lastAt);
    lastAt = now;
    if(vs()){
      stepBots(Math.min(clock, limit()));
      paintFoes();
      const alive = bots.filter(b => !b.st.dead);
      const best = Math.max(0, ...bots.map(b => b.st.score));
      if(clock >= limit()) finish("time");
      else if(!alive.length && (st.dead || st.score > best)) finish("allout");    // 紀律 ③
    }
    paintHud();
  }

  /* ---------- 第一次玩的引導(紀律 ④)---------- */
  function startTutorial(thenPlay){
    clearInterval(timer); timer = null;
    st = SHT.scripted(TUT_COLS, TUT_SCRIPT);
    bots = [];
    tut = { i: 0, waiting: false, thenPlay: !!thenPlay };
    running = true; paused = false; over = false;
    closeWin();
    $("shtSoloMode").textContent = "教學";
    $("shtSoloRec").textContent = "";
    $("shtPaused").classList.add("hidden");
    $("shtPauseBtn").textContent = "⏸";
    showScreen("solo");
    SHTB.setFoes([]);
    SHTB.setLocked(false);
    SHTB.render(st);
    paintHud();
    tutStep();
    try{ Sound.start(); }catch(e){}
  }
  function tutStep(){
    const t = TUT[tut.i], g = $("shtGuide");
    const last = tut.i === TUT.length - 1;
    g.innerHTML = '<div class="sht-guide-step"><span>第一次玩 · ' + (tut.i + 1) + " / " + TUT.length + "</span>" +
      (tut.waiting && last ? "" : '<button class="sht-guide-skip" type="button" data-act="skip">略過教學</button>') + "</div>" +
      (tut.waiting ? t.done : t.say) +
      (tut.waiting ? '<button class="sht-guide-go" type="button" data-act="next">' +
        (last ? (tut.thenPlay ? "懂了,開始玩 →" : "懂了,回選單") : "下一步 →") + "</button>" : "");
    g.classList.remove("hidden");
    SHTB.guide(tut.waiting ? -1 : t.col);
    SHTB.setLocked(tut.waiting);
    SHTB.fit();
  }
  function tutShoot(x){
    if(tut.waiting || x !== TUT[tut.i].col) return;
    const r = SHT.shoot(st, x);
    if(!r) return;
    SHTB.shot(r, st);
    paintHud();
    tut.waiting = true;
    SHTB.setLocked(true);
    /* 動畫播完才換下一句(不然字先跑出來、方塊還在半路) */
    const my = tut;
    const wait = () => { if(tut !== my) return; if(SHTB.busy()) setTimeout(wait, 60); else setTimeout(() => { if(tut === my) tutStep(); }, 250); };
    setTimeout(wait, 60);
  }
  function tutAct(act){
    if(!tut) return;
    if(act === "next" && tut.i < TUT.length - 1){ tut.i++; tut.waiting = false; tutStep(); return; }
    if(act !== "next" && act !== "skip") return;
    const thenPlay = tut.thenPlay;
    endTutorial();
    rec.tut = 1; saveOwn();
    if(thenPlay) start();
    else quit();
  }
  function endTutorial(){
    tut = null;
    const g = $("shtGuide");
    g.classList.add("hidden"); g.innerHTML = "";
    SHTB.guide(-1);
  }

  /* ---------- 開始 / 結束 ---------- */
  function start(){
    if(!rec.tut){ startTutorial(true); return; }
    if(tut) endTutorial();
    const seed = (Math.random() * 4294967296) >>> 0;
    st = SHT.newGame(seed);
    bots = [];
    if(vs()){
      for(let n = 0; n < cfg.foes; n++){
        const rnd = lcg(seed ^ (n + 1) * 0x9E3779B9);
        bots.push({ id: "bot" + (n + 1), name: "電腦 " + (n + 1), lv: cfg.lv, st: SHT.newGame(seed), rnd, next: LV[cfg.lv].ms * (0.8 + 0.4 * rnd()) });
      }
    }
    running = true; paused = false; over = false;
    clock = 0; lastAt = performance.now(); foeKey = "";
    closeWin();
    $("shtSoloMode").textContent = vs() ? "對電腦" : "練習";
    $("shtSoloRec").textContent = vs() ? cfg.foes + " 台 · " + LV[cfg.lv].name : (rec.best ? "最佳 " + rec.best : "");
    $("shtPaused").classList.add("hidden");
    $("shtPauseBtn").textContent = "⏸";
    showScreen("solo");
    SHTB.setFoes([]);
    SHTB.setLocked(false);
    paintFoes(true);
    SHTB.render(st);
    SHTB.fit();
    paintHud();
    clearInterval(timer);
    timer = setInterval(tick, 100);
    try{ Sound.start(); }catch(e){}
    saveOwn();
  }
  function shoot(x){
    if(!running || paused || over || !st) return;
    if(tut){ tutShoot(x); return; }
    const r = SHT.shoot(st, x);
    if(!r){ try{ Sound.tone(180, { type: "square", dur: 0.06, vol: 0.06 }); }catch(e){} return; }
    SHTB.shot(r, st);
    paintHud();
    if(r.dead){
      over = true;
      SHTB.setLocked(true);
      if(vs()){
        stepBots(limit());           // 紀律 ②:你出局了,電腦把剩下的時間快轉射完
        paintFoes(true);
      }
      setTimeout(() => finish("dead"), 900);
    }
  }
  function finish(why){
    if(!running) return;
    running = false; over = true;
    clearInterval(timer); timer = null;
    SHTB.setLocked(true);
    paintHud();
    const res = $("shtResult");
    res.classList.remove("hidden");
    if(!vs()){
      const newBest = st.score > rec.best;
      if(newBest) rec.best = st.score;
      if(st.top > rec.top) rec.top = st.top;
      saveOwn();
      $("winWord").textContent = newBest && st.score > 0 ? "新紀錄!" : "本局結束";
      $("winMsg").textContent = "五欄都射不進去了。";
      res.innerHTML = row("分數", st.score) + row("最大方塊", st.top ? SHTB.label(st.top) : "–") +
        row("射了", st.k + " 發") + row("最佳紀錄", rec.best + "(最大 " + (rec.top ? SHTB.label(rec.top) : "–") + ")");
      if(newBest && st.score > 0){ try{ Sound.win(); }catch(e){} burst(); }
    }else{
      const rows = [{ id: "you", name: "你", st }].concat(bots).map(b => ({ id: b.id, name: b.name, score: b.st.score, top: b.st.top, dead: b.st.dead }))
        .sort((a, b) => b.score - a.score);
      const best = rows[0].score;
      const winners = rows.filter(r => r.score === best);
      const iWon = winners.some(r => r.id === "you");
      $("winWord").textContent = iWon ? (winners.length > 1 ? "平手!" : "你贏了!") : "本局結束";
      $("winMsg").textContent = why === "time" ? "時間到,比分數。" : why === "allout" ? "電腦都出局了,你領先。" : "你出局了,電腦把剩下的時間打完。";
      res.innerHTML = rows.map((r, i) =>
        '<div class="sht-rank' + (r.id === "you" ? " me" : "") + '"><span class="sht-rank-n">' + (r.score === best ? "🏆" : (i + 1) + ".") +
        '</span><span class="sht-rank-name">' + esc(r.name) + (r.dead ? ' <small>出局</small>' : "") +
        '</span><span class="sht-rank-top">' + (r.top ? SHTB.label(r.top) : "–") + '</span><b>' + r.score + '</b></div>').join("");
      try{ if(iWon){ Sound.win(); burst(); } else Sound.lose(); }catch(e){}
    }
    showResult();
  }
  function row(k, v){ return '<div class="sht-rank"><span class="sht-rank-name">' + k + '</span><b>' + v + '</b></div>'; }
  function togglePause(){
    if(!running || over || tut) return;
    paused = !paused;
    if(!paused) lastAt = performance.now();
    SHTB.setLocked(paused);
    $("shtPaused").classList.toggle("hidden", !paused);
    $("shtPauseBtn").textContent = paused ? "▶" : "⏸";
  }
  function quit(){
    if(tut) endTutorial();
    running = false; over = true; paused = false;
    clearInterval(timer); timer = null;
    $("shtPaused").classList.add("hidden");
    $("shtPauseBtn").textContent = "⏸";
    SHTB.reset();
    closeWin();
    showScreen("home");
    showHomeLayer("solo");
  }

  return {
    start, shoot, quit, togglePause, loadOwn, saveOwn,
    tutorial: () => startTutorial(false), tutAct,
    inTutorial: () => !!tut,
    running: () => running && !over,
    cfg: () => cfg,
    state: () => st,                  // 測試 / 診斷用(唯讀)
    bots: () => bots,
    setCfg(k, v){ cfg[k] = v; saveOwn(); },
    LV
  };
})();
