"use strict";

/* ============================================================================
   2048 — 盤面(SHTB):繪圖、點欄發射、合併動畫、對手小盤。
   ★ 只吃 SHT 的狀態與 shoot() 的回傳值;**不碰 Firebase / MP**(同步歸 adapter,單機歸 solo)。

   ── 這一支負責什麼 ────────────────────────────────────────────────────────
     • 方塊是絕對定位的 DOM(數字要清楚、40 格以內,不必上 canvas),位移靠 CSS transition
     • 動畫佇列:射出 → 每一步合併(被合掉的滑向目標、目標換數字跳一下)→ 往上補
       狀態在呼叫端**當下就已經更新**;畫面落後一兩拍沒關係,佇列太長就直接跳到最後盤面
     • fit():依舞台大小算一格多大(寫進 --sht-c / --sht-g)

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **舞台(.sht-stage)只能被量、不能被撐**:fit() 量它,盤面的大小又寫回它裡面;
        舞台一旦長出捲軸就會縮一階 → 捲軸消失 → 放大 → 又長出捲軸,自己震盪下去。
        CSS 那邊 overflow:hidden,這裡算尺寸時一律從舞台的 client 大小往下扣。
     ② **動畫結束一定要對一次帳**:播完把畫面上的方塊和最終盤面逐格比,對不上就整盤重畫。
        佇列被打斷(連點、離開、暫停回來)時畫面最容易跟狀態脫節,這是唯一的兜底。
     ③ 方塊的顏色寫在這裡、**不隨主題變**(辨識度靠顏色,同泡泡 / 方塊對戰)。
   ========================================================================== */

const SHTB = (function(){
  const R = SHT;
  const COLS = R.COLS, ROWS = R.ROWS;
  const T = { fly: 110, merge: 120, slide: 100 };     // 毫秒;CSS 的 transition 讀 --sht-t
  const QMAX = 2;                                     // 佇列裡超過這麼多發就直接跳到最後盤面

  /* 指數 → [底色, 字色]。1 = 2 … 11 = 2048;12 以上一律深底金字 */
  const PAL = [null,
    ["#9fd8ff", "#1b1530"], ["#5ab8ff", "#1b1530"], ["#3ed6b5", "#1b1530"], ["#86dc5c", "#1b1530"],
    ["#ffd93d", "#1b1530"], ["#ffb238", "#1b1530"], ["#ff7a59", "#fff"],    ["#ff4f8b", "#fff"],
    ["#e34dd3", "#fff"],    ["#a35cff", "#fff"],    ["#ffd700", "#5a2a00"]];
  const pal = e => PAL[e] || ["#2b2d42", "#ffd93d"];
  function label(e){
    const v = R.value(e);
    return v >= 10000 ? Math.round(v / 1024) + "K" : String(v);
  }

  let board = null, gun = null, next = null, stage = null, wrap = null, foesEl = null;
  let onShoot = null, locked = false;
  let c = 56, g = 5;                   // 一格的邊長 / 間距(px)
  let els = [];                        // els[x][i] = 畫面上的方塊元素,跟 cols 同形
  let lanes = [];
  let st = null;                       // 最後一次 render / sync 的狀態(只讀)
  const q = [];
  let busy = false, token = 0;

  const px = x => g + x * (c + g);
  const py = i => g + i * (c + g);
  const wait = ms => new Promise(res => setTimeout(res, ms));

  function paintTile(el, e){
    const [bg, fg] = pal(e);
    const s = label(e);
    el.textContent = s;
    el.style.background = bg;
    el.style.color = fg;
    el.style.fontSize = Math.round(c * (s.length <= 2 ? 0.46 : s.length === 3 ? 0.38 : s.length === 4 ? 0.3 : 0.25)) + "px";
    el.dataset.e = e;
  }
  function mkTile(e){
    const el = document.createElement("div");
    el.className = "sht-tile";
    paintTile(el, e);
    return el;
  }
  function place(el, x, i){ el.style.transform = "translate(" + px(x) + "px," + py(i) + "px)"; }

  /* ---------- 整盤重畫(開局 / 縮放 / 對帳失敗)---------- */
  function render(s){
    st = s;
    token++; q.length = 0; busy = false;
    els.forEach(col => col.forEach(el => el.remove()));
    board.querySelectorAll(".sht-tile,.sht-pop").forEach(el => el.remove());
    els = [];
    for(let x = 0; x < COLS; x++){
      els.push([]);
      (s ? s.cols[x] : []).forEach((e, i) => {
        const el = mkTile(e);
        el.classList.add("sht-still");
        place(el, x, i);
        board.appendChild(el);
        els[x].push(el);
      });
    }
    void board.offsetWidth;
    board.querySelectorAll(".sht-still").forEach(el => el.classList.remove("sht-still"));
    paintSide(s);
  }
  /* 發射台、下一顆、不能射的欄 */
  function paintSide(s){
    gun.innerHTML = ""; next.innerHTML = "";
    if(s && !s.dead){
      const a = mkTile(R.current(s)); a.classList.add("sht-gun-tile"); gun.appendChild(a);
      const b = mkTile(R.upcoming(s)); b.classList.add("sht-next-tile"); next.appendChild(b);
      b.style.fontSize = Math.round(parseFloat(b.style.fontSize) * 0.55) + "px";
    }
    for(let x = 0; x < COLS; x++) lanes[x].classList.toggle("sht-lane-off", !s || !R.canShoot(s, x));
  }

  /* ---------- 動畫 ---------- */
  function shot(res, s){
    st = s;
    q.push({ res, cols: s.cols.map(col => col.slice()), s });
    if(q.length > QMAX){
      const last = q[q.length - 1];
      render(last.s);
      return;
    }
    if(!busy) pump();
  }
  async function pump(){
    busy = true;
    const my = token;
    while(q.length && my === token){
      const job = q[0];
      await play(job, my);
      if(my !== token) return;
      q.shift();
      audit(job.cols);
    }
    if(my === token){ busy = false; paintSide(st); }
  }
  async function play(job, my){
    const { res } = job;
    /* 1. 射出:從發射台飛到落點 */
    const gr = gun.getBoundingClientRect(), br = board.getBoundingClientRect();
    const el = mkTile(res.e);
    el.classList.add("sht-still");
    el.style.transform = "translate(" + (gr.left - br.left + (gr.width - c) / 2) + "px," + (gr.top - br.top + (gr.height - c) / 2) + "px)";
    board.appendChild(el);
    void el.offsetWidth;
    el.classList.remove("sht-still");
    el.classList.add("sht-fly");
    const [lx, li] = res.land;
    place(el, lx, li);
    els[lx][li] = el;
    paintSide(st);                     // 狀態早就前進了:發射台立刻換成下一顆
    await wait(T.fly);
    el.classList.remove("sht-fly");
    if(my !== token) return;
    if(!res.steps.length) tone(330, { type: "triangle", dur: 0.05, vol: 0.10 });

    /* 2. 每一步合併 */
    for(const sp of res.steps){
      const [tx, ti] = sp.to;
      const target = els[tx][ti];
      const others = sp.from.filter(([x, i]) => !(x === tx && i === ti));
      others.forEach(([x, i]) => { const o = els[x][i]; if(o){ o.classList.add("sht-melt"); place(o, tx, ti); } });
      await wait(T.merge);
      if(my !== token) return;
      others.slice().sort((a, b) => b[1] - a[1]).forEach(([x, i]) => {
        const o = els[x][i]; if(o) o.remove();
        els[x].splice(i, 1);
      });
      if(target){
        paintTile(target, sp.e);
        target.classList.remove("sht-bump"); void target.offsetWidth; target.classList.add("sht-bump");
      }
      floatGain(tx, ti, sp.gain);
      mergeSound(sp);
      const xs = others.map(p => p[0]).filter((x, n, a) => a.indexOf(x) === n);
      xs.forEach(x => els[x].forEach((o, i) => place(o, x, i)));
      if(sp.moves.length) await wait(T.slide);
      if(my !== token) return;
    }
  }
  function floatGain(x, i, gain){
    const f = document.createElement("div");
    f.className = "sht-pop";
    f.textContent = "+" + gain;
    f.style.left = (px(x) + c / 2) + "px";
    f.style.top = py(i) + "px";
    board.appendChild(f);
    setTimeout(() => f.remove(), 700);
  }
  /* 合得越大音越高;三顆以上一起合多一聲 */
  function tone(f, o){ if(typeof Sound !== "undefined" && Sound.tone) Sound.tone(f, o); }
  function mergeSound(sp){
    const base = 392 * Math.pow(2, Math.min(sp.e, 14) / 12);
    tone(base, { type: "triangle", dur: 0.09, vol: 0.16, slideTo: base * 1.25 });
    if(sp.from.length >= 3) tone(base * 1.5, { type: "sine", dur: 0.12, vol: 0.12, delay: 0.06 });
  }
  /* 紅線 ②:畫面上的方塊 vs 最終盤面 */
  function audit(cols){
    let ok = els.length === COLS;
    for(let x = 0; ok && x < COLS; x++){
      if(els[x].length !== cols[x].length){ ok = false; break; }
      for(let i = 0; i < cols[x].length; i++) if(+els[x][i].dataset.e !== cols[x][i]){ ok = false; break; }
    }
    if(!ok) render(st);                // 連後面還沒播的一起放棄,直接畫最新的盤面
  }

  /* ---------- 輸入 ---------- */
  function colAt(clientX){
    const r = board.getBoundingClientRect();
    const x = Math.floor((clientX - r.left - g / 2) / (c + g));
    return x >= 0 && x < COLS ? x : -1;
  }
  function onDown(e){
    if(locked || !onShoot) return;
    if(e.button !== undefined && e.button > 0) return;
    const x = colAt(e.clientX);
    if(x < 0) return;
    e.preventDefault();
    lanes[x].classList.remove("sht-lane-hit"); void lanes[x].offsetWidth; lanes[x].classList.add("sht-lane-hit");
    onShoot(x);
  }

  /* ---------- 尺寸(紅線 ①)---------- */
  function fit(){
    if(!stage || stage.offsetParent === null) return;
    const hasFoes = foesEl && !foesEl.classList.contains("hidden") && foesEl.children.length;
    const W = stage.clientWidth, H = stage.clientHeight;
    const stripH = hasFoes ? Math.min(118, Math.round(H * 0.22)) : 0;
    const avH = H - stripH - 8;
    /* 盤面 = 8 列 + 發射台 1.5 格;寬 = 5 格。間距 = 一格的 9% */
    const byW = (W - 8) / (COLS + (COLS + 1) * 0.09);
    const byH = avH / (ROWS + 1.5 + (ROWS + 1) * 0.09);
    const nc = Math.max(24, Math.min(78, Math.floor(Math.min(byW, byH))));
    const ng = Math.max(3, Math.round(nc * 0.09));
    if(foesEl) foesEl.style.height = stripH + "px";
    if(nc === c && ng === g && board.style.width) return;
    c = nc; g = ng;
    stage.style.setProperty("--sht-c", c + "px");
    stage.style.setProperty("--sht-g", g + "px");
    board.style.width = (COLS * c + (COLS + 1) * g) + "px";
    board.style.height = (ROWS * c + (ROWS + 1) * g) + "px";
    lanes.forEach((ln, x) => { ln.style.left = px(x) + "px"; ln.style.width = c + "px"; });
    render(st);
  }

  /* ---------- 對手小盤 ----------
     list = [{ id, name, score, b(快照字串), dead, top }];每次整份傳進來,以 id 對應既有的卡 */
  function setFoes(list){
    if(!foesEl) return;
    const had = foesEl.children.length;
    if(!list || !list.length){ foesEl.innerHTML = ""; foesEl.classList.add("hidden"); if(had) fit(); return; }
    foesEl.classList.remove("hidden");
    const seen = {};
    list.forEach(f => {
      seen[f.id] = 1;
      let card = foesEl.querySelector('[data-id="' + f.id + '"]');
      if(!card){
        card = document.createElement("div");
        card.className = "sht-foe";
        card.dataset.id = f.id;
        card.innerHTML = '<canvas class="sht-foe-cv"></canvas><div class="sht-foe-name"></div><div class="sht-foe-score"></div>';
        foesEl.appendChild(card);
      }
      card.classList.toggle("sht-foe-dead", !!f.dead);
      card.querySelector(".sht-foe-name").textContent = f.name;
      card.querySelector(".sht-foe-score").textContent = f.score + (f.dead ? " · 出局" : "");
      drawMini(card.querySelector(".sht-foe-cv"), f.b);
    });
    [...foesEl.children].forEach(el => { if(!seen[el.dataset.id]) el.remove(); });
    if(!had) fit();
  }
  function drawMini(cv, b){
    const h = Math.max(30, (foesEl.clientHeight || 100) - 34);
    const cell = Math.max(3, Math.floor(h / ROWS));
    const W = cell * COLS, H = cell * ROWS, dpr = window.devicePixelRatio || 1;
    if(cv.width !== W * dpr){ cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + "px"; cv.style.height = H + "px"; }
    const ctx = cv.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    R.decode(b || "").forEach((col, x) => col.forEach((e, i) => {
      ctx.fillStyle = pal(e)[0];
      ctx.fillRect(x * cell + 0.5, i * cell + 0.5, cell - 1, cell - 1);
    }));
  }

  function init(o){
    board = $("shtBoard"); gun = $("shtGun"); next = $("shtNext");
    stage = $("shtStage"); wrap = $("shtWrap"); foesEl = $("shtFoes");
    onShoot = o.onShoot;
    for(let x = 0; x < COLS; x++){
      const ln = document.createElement("div");
      ln.className = "sht-lane";
      board.appendChild(ln);
      lanes.push(ln);
    }
    board.addEventListener("pointerdown", onDown);
    $("shtDock").addEventListener("pointerdown", onDown);
    stage.style.setProperty("--sht-t", T.fly + "ms");
    if(window.ResizeObserver) new ResizeObserver(() => fit()).observe(stage);
    addEventListener("resize", fit);
  }

  return {
    init, fit, render, shot, setFoes,
    setLocked(b){ locked = !!b; board.classList.toggle("sht-locked", locked); },
    reset(){ token++; q.length = 0; busy = false; setFoes([]); render(null); },
    pal, label
  };
})();
