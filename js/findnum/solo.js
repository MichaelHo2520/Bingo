"use strict";

/* ============================================================================
   搶數字 — 單機(Solo):練習(計時、破自己的紀錄)與對電腦(同一盤搶)。
   完全不碰 Firebase。盤面畫面歸 FNMB,盤面產生歸 FNM,電腦找多久歸 FNMAI。

   ── 會直接做錯的事 ────────────────────────────────────────────────────────
     ① **一律用「遊戲時間」clock,不用 Date.now()**:暫停不算時間;電腦的下一次出手、
        停手到期、提示都排在 clock 上。開局倒數就是 clock < 0 的那一段。
     ② **每次點擊先 advance()**:計時器 60ms 才跑一次,不先補到「現在」的話,
        電腦其實已經先找到了、畫面卻還沒算,會算成你搶到;練習的成績也會少算一小段。
     ③ 點到**已經被找走**的格子不罰(對電腦時常常就差一點點),只飄「晚一步」。
     ④ 暫停要把號碼蓋住,切到背景自動暫停。
   ========================================================================== */

const Solo = (function(){
  const KEY = "findnum.solo.v1";
  const COUNT = 700;                    // 開局 3-2-1,一拍多久
  const HUES = 300;                     // 練習的格子依號碼換色(粉 → 黃 → 綠 → 藍)
  let cfg = { mode: "practice", n: 36, foes: 1, lv: 2 };
  let best = {};                        // best[格數] = 毫秒

  let b = null, k = 1, seats = [], claims = [], running = false, paused = false, over = false;
  let clock = 0, lastAt = 0, timer = null;
  let frozenTill = 0, foundAt = 0, hintAt = 0, hints = 0, misses = 0, counted = 0;
  let slow = null;                      // 練習:找最久的那個號碼

  const vs = () => cfg.mode === "vs";
  const seatColor = s => "var(--sp" + s + ")";
  const numColor = (i, n) => "hsl(" + Math.round((330 + (i - 1) / n * HUES) % 360) + " 85% 66%)";   // 連線競速也用
  function fmt(ms){
    const t = Math.max(0, Math.floor(ms / 100)), m = Math.floor(t / 600), s = Math.floor(t / 10) % 60;
    return m + ":" + (s < 10 ? "0" : "") + s + "." + (t % 10);
  }

  /* ---------- 偏好與紀錄(獨立 key)---------- */
  function loadOwn(){
    try{
      const o = JSON.parse(localStorage.getItem(KEY)) || {};
      if(o.mode === "practice" || o.mode === "vs") cfg.mode = o.mode;
      if(FNM.SIZES.indexOf(o.n) >= 0) cfg.n = o.n;
      if([1, 2, 3].indexOf(o.foes) >= 0) cfg.foes = o.foes;
      if(FNMAI.LV[o.lv]) cfg.lv = o.lv;
      FNM.SIZES.forEach(n => { if(o.best && +o.best[n] > 0) best[n] = +o.best[n]; });
    }catch(e){}
  }
  function saveOwn(){
    try{ localStorage.setItem(KEY, JSON.stringify({ mode: cfg.mode, n: cfg.n, foes: cfg.foes, lv: cfg.lv, best })); }catch(e){}
  }

  /* ---------- HUD ---------- */
  function paintHud(){
    if(!b) return;
    const frozen = clock < frozenTill;
    $("fnmNext").textContent = clock < 0 ? "1" : k <= b.n ? k : "✓";
    $("fnmNextLbl").textContent = frozen ? "點錯了,停手" : "下一個";
    $("fnmNextBox").classList.toggle("fnm-next-off", frozen);
    $("fnmTime").textContent = fmt(clock);
    $("fnmLeft").textContent = b.n - claims.length;
    FNMB.freeze(frozen);
  }
  function paintSeats(hot){
    const box = $("fnmSeats");
    box.classList.toggle("hidden", !vs());
    if(!vs()) return;
    if(box.children.length !== seats.length || hot === undefined)
      box.innerHTML = seats.map((s, i) => '<div class="fnm-seat" style="--fnm-c:' + seatColor(i) + '"><i></i><span>' + esc(s.name) + "</span><b>0</b></div>").join("");
    seats.forEach((s, i) => { box.children[i].lastChild.textContent = s.got; });
    if(hot >= 0){
      const c = box.children[hot];
      c.classList.remove("fnm-seat-hot"); void c.offsetWidth; c.classList.add("fnm-seat-hot");
    }
  }

  /* ---------- 時間 ---------- */
  function planBots(){
    seats.forEach(s => { if(s.bot) s.next = Math.max(0, clock) + FNMAI.findMs(cfg.lv, b.n - claims.length, Math.random); });
  }
  function advance(){
    if(!running || paused || over) return;
    const now = performance.now();
    clock += Math.min(1000, now - lastAt);
    lastAt = now;
    if(clock < 0){
      const c = Math.ceil(-clock / COUNT);
      if(c !== counted){ counted = c; FNMB.count(c); try{ Sound.tone(520, { type: "triangle", dur: 0.08, vol: 0.14 }); }catch(e){} }
      return;
    }
    if(counted){
      counted = 0;
      FNMB.count(""); FNMB.cover(false);
      try{ Sound.start(); }catch(e){}
    }
    /* 一拍裡可能不只一個電腦到時間(例如分頁剛醒來)→ 照時間先後一個一個算 */
    while(vs() && !over){
      let who = -1;
      seats.forEach((s, i) => { if(s.bot && s.next <= clock && (who < 0 || s.next < seats[who].next)) who = i; });
      if(who < 0) break;
      claim(who, seats[who].next);
    }
    if(!over && clock >= hintAt){
      hints++;
      hintAt = clock + FNM.HINT_AGAIN;
      FNMB.hint(FNM.hintGroup(b, k));
    }
  }
  function tick(){ advance(); if(running) paintHud(); }

  /* ---------- 找到一個 ---------- */
  function claim(seat, at){
    const i = b.at[k], took = at - foundAt;
    claims.push(seat);
    seats[seat].got++;
    if(!vs() && (!slow || took > slow.ms)) slow = { k, ms: took };
    FNMB.clearHint();
    FNMB.paint(i, vs() ? seatColor(seat) : numColor(k, b.n), true);
    /* ⚠ 不要在格子上飄「+1」或搶到的人名:會蓋住旁邊的號碼,而大家正在找下一個。
       誰搶到的看格子顏色 + 上面名單那顆跳一下 */
    try{
      if(seats[seat].bot) Sound.unmark();
      else Sound.tone(440 + 440 * (k / b.n), { type: "triangle", dur: 0.10, vol: 0.18, slideTo: 660 + 660 * (k / b.n) });
    }catch(e){}
    seats[seat].last = at;
    k++;
    foundAt = at; hintAt = at + FNM.HINT_MS;
    FNMB.setTarget(k);
    paintSeats(seat);
    if(claims.length >= b.n){ over = true; paintHud(); setTimeout(finish, 650); return; }
    if(vs()) planBots();
  }
  function pick(i){
    if(!running || paused || over) return;
    advance();                          // 紀律 ②
    if(over || clock < 0) return;
    const num = b.num[i];
    if(clock < frozenTill){ try{ Sound.tone(160, { type: "square", dur: 0.05, vol: 0.05 }); }catch(e){} return; }
    if(num === k){ claim(0, clock); paintHud(); return; }
    if(num < k){                        // 紀律 ③
      if(vs() && num === k - 1 && seats[claims[num - 1]].bot && clock - foundAt < 1200) FNMB.pop(i, "晚一步");
      return;
    }
    misses++;
    frozenTill = clock + FNM.FREEZE_MS;
    FNMB.wrong(i);
    if(vibrateOn && navigator.vibrate){ try{ navigator.vibrate(60); }catch(e){} }
    try{ Sound.tone(200, { type: "sawtooth", dur: 0.18, vol: 0.10, slideTo: 110 }); }catch(e){}
    paintHud();
  }

  /* ---------- 開始 / 結束 ---------- */
  function start(){
    b = FNM.build(FNM.pickSeed((Math.random() * 4294967296) >>> 0, cfg.n), cfg.n);
    k = 1; claims = []; slow = null;
    seats = [{ name: "你", got: 0, last: 0 }];
    if(vs()) for(let i = 1; i <= cfg.foes; i++) seats.push({ name: cfg.foes > 1 ? "電腦" + i : "電腦", bot: true, got: 0, last: 0, next: Infinity });
    running = true; paused = false; over = false;
    clock = -3 * COUNT; lastAt = performance.now(); counted = 0;
    frozenTill = -Infinity;             // ⚠ 不可以是 0:倒數那段 clock 是負的,會被當成「點錯停手中」
    foundAt = 0; hintAt = FNM.HINT_MS; hints = 0; misses = 0;
    closeWin();
    $("fnmSoloMode").textContent = vs() ? "對電腦" : "練習";
    $("fnmSoloRec").textContent = vs() ? cfg.foes + " 台 · " + FNMAI.LV[cfg.lv].name : cfg.n + " 格" + (best[cfg.n] ? " · 最佳 " + fmt(best[cfg.n]) : "");
    $("fnmPaused").classList.add("hidden");
    $("fnmPauseBtn").textContent = "⏸";
    showScreen("solo");
    FNMB.reset();
    FNMB.cover(true);                   // 先蓋住再畫,號碼一格都不會先露出來
    FNMB.render(b);
    FNMB.setTarget(1);
    paintSeats();
    planBots();
    paintHud();
    clearInterval(timer);
    timer = setInterval(tick, 60);
    tick();
    saveOwn();
  }
  function row(l, v){ return '<div class="fnm-rank"><span class="fnm-rank-name">' + l + "</span><b>" + v + "</b></div>"; }
  function finish(){
    if(!running) return;
    running = false;
    clearInterval(timer); timer = null;
    const res = $("fnmResult"), t = foundAt;
    res.classList.remove("hidden");
    if(!vs()){
      const old = best[b.n], isBest = !old || t < old;
      if(isBest){ best[b.n] = t; saveOwn(); }
      $("winWord").textContent = isBest ? (old ? "新紀錄!" : "完成!") : "完成!";
      $("winMsg").textContent = b.n + " 個數字全部找到了。";
      res.innerHTML = row("時間", fmt(t)) + row("平均一個", (t / b.n / 1000).toFixed(1) + " 秒") +
        row("找最久的", slow.k + " 號(" + (slow.ms / 1000).toFixed(1) + " 秒)") +
        row("點錯", misses + " 次") + (hints ? row("看了提示", hints + " 次") : "") +
        row(b.n + " 格最佳", fmt(best[b.n]));
      try{ Sound.win(); }catch(e){}
      if(isBest) burst();
    }else{
      const rows = seats.map((s, i) => ({ s, i })).sort((x, y) => y.s.got - x.s.got);
      const top = rows[0].s.got, winners = rows.filter(r => r.s.got === top), iWon = seats[0].got === top;
      $("winWord").textContent = iWon ? (winners.length > 1 ? "平手!" : "你贏了!") : "本局結束";
      $("winMsg").textContent = b.n + " 個數字,用了 " + fmt(t) + (misses ? ",你點錯 " + misses + " 次。" : ",你一次都沒點錯。");
      res.innerHTML = rows.map((r, n) =>
        '<div class="fnm-rank' + (r.i === 0 ? " me" : "") + '" style="--fnm-c:' + seatColor(r.i) + '"><span class="fnm-rank-n">' +
        (r.s.got === top ? "🏆" : (n + 1) + ".") + '</span><i></i><span class="fnm-rank-name">' + esc(r.s.name) + "</span><b>" + r.s.got + " 格</b></div>").join("");
      try{ if(iWon){ Sound.win(); burst(); } else Sound.lose(); }catch(e){}
    }
    showResult();
  }
  function togglePause(){
    if(!running || over) return;
    advance();
    if(over) return;
    paused = !paused;
    lastAt = performance.now();
    FNMB.cover(paused || clock < 0);    // 紀律 ④
    FNMB.clearHint();
    $("fnmPaused").classList.toggle("hidden", !paused);
    $("fnmPauseBtn").textContent = paused ? "▶" : "⏸";
    paintHud();
  }
  function quit(){
    running = false; over = true; paused = false;
    clearInterval(timer); timer = null;
    $("fnmPaused").classList.add("hidden");
    $("fnmPauseBtn").textContent = "⏸";
    FNMB.reset();
    closeWin();
    showScreen("home");
    showHomeLayer("solo");
  }
  document.addEventListener("visibilitychange", () => { if(document.hidden && running && !paused && !over) togglePause(); });

  return {
    start, pick, quit, togglePause, loadOwn, saveOwn, fmt, numColor,
    running: () => running,
    cfg: () => cfg,
    best: () => best,
    setCfg(key, v){ cfg[key] = v; saveOwn(); },
    /* 測試 / 診斷用(唯讀) */
    peek: () => ({ b, k, clock, claims, seats, misses, hints, paused, over, frozenTill })
  };
})();
