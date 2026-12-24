"use strict";

/* ============================================================================
   搶數字 — 盤面(FNMB):SVG 繪圖、點擊、染色 / 點錯 / 提示的動畫。
   ★ 只負責「畫」與「點到哪一格」;對不對、算誰的一律由呼叫端決定(單機 solo、連線 adapter)。
     **不碰 Firebase / MP**。

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **號碼在倒數與暫停時一定要蓋住(cover)** —— 不蓋就是先載入的人先找、暫停下來慢慢找。
     ② **按下就判定(pointerdown),不等放開**:這款比的就是快。
        ⚠ 盤面要 touch-action:none,不然連點會被瀏覽器拿去放大。
     ③ 命中判定走 FNM.tap()(離哪個中心點最近 + 寬容),**不可以改成看點到哪個 SVG 元素** ——
        那樣寬容命中會失效,而且格線的 stroke 會吃掉邊界上的點擊。
     ④ 舞台(.fnm-stage)只能被量、不能被撐:一律 overflow:hidden,盤面大小從它往下扣。
     ⑤ 號碼一律正放、不旋轉(6 / 9 才不會混淆)。
   ========================================================================== */

const FNMB = (function(){
  const NS = "http://www.w3.org/2000/svg";
  const U = 1000;                       // SVG 單位:圓盤半徑 = 1000
  const PAD = 24;                       // 外框留給描邊
  const TOL_PX = 7;                     // 寬容命中:點歪這麼多像素以內都算到

  let stage = null, disc = null, svg = null, pops = null, countEl = null;
  let onPick = null, b = null, want = -1, size = 0;
  let cells = [], hintTimer = 0;

  function el(name, attrs){
    const e = document.createElementNS(NS, name);
    for(const k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }

  /* ---------- 整盤重畫 ---------- */
  function render(board){
    b = board; cells = []; want = -1;
    clearTimeout(hintTimer);
    svg.innerHTML = ""; pops.innerHTML = "";
    if(!b) return;
    /* 全盤同一個字級(大小不一會變成「大字比較好找」):放得進中位的格子,也不超出最小的那格 */
    const sorted = b.dia.slice().sort((x, y) => x - y);
    const fs = Math.round(U * Math.min(1.08 * sorted[b.n >> 1], 1.5 * sorted[0]));
    svg.appendChild(el("circle", { class: "fnm-rim", cx: 0, cy: 0, r: U + 10 }));
    b.cells.forEach((P, i) => {
      const g = el("g", { class: "fnm-cell" });
      g.appendChild(el("polygon", { points: P.map(p => Math.round(p[0] * U) + "," + Math.round(p[1] * U)).join(" ") }));
      const t = el("text", { x: Math.round(b.mid[i][0] * U), y: Math.round(b.mid[i][1] * U), "font-size": fs, dy: "0.36em" });
      t.textContent = b.num[i];
      g.appendChild(t);
      svg.appendChild(g);
      cells.push(g);
    });
    fit();
  }

  /* 現在要找幾號(只用來做寬容命中;-1 = 不放寬) */
  function setTarget(k){ want = b && k >= 1 && k <= b.n ? b.at[k] : -1; }

  /* ---------- 狀態 ---------- */
  function paint(i, color, fx){
    const g = cells[i]; if(!g) return;
    g.classList.remove("fnm-hint", "fnm-wrong");
    g.classList.add("fnm-got");
    g.style.setProperty("--fnm-c", color);
    if(fx){
      svg.appendChild(g);               // 疊到最上層,跳起來時才不會被鄰格蓋住
      replay(g, "fnm-hit");
    }
  }
  /* 退回沒人拿的樣子(連線:送不出去的那一格) */
  function clear(i){ const g = cells[i]; if(g) g.classList.remove("fnm-got", "fnm-pend", "fnm-hit"); }
  /* 連線搶:已經點到、還在等伺服器確認(先描邊,確認後才染色) */
  function pend(i, on){ const g = cells[i]; if(g){ if(on) svg.appendChild(g); g.classList.toggle("fnm-pend", !!on); } }
  function wrong(i){ const g = cells[i]; if(g){ svg.appendChild(g); replay(g, "fnm-wrong"); } }
  function replay(g, cls){
    g.classList.remove(cls);
    void g.getBoundingClientRect();
    g.classList.add(cls);
  }
  function hint(list){
    clearHint();
    list.forEach(i => cells[i] && cells[i].classList.add("fnm-hint"));
    hintTimer = setTimeout(clearHint, 2600);
  }
  function clearHint(){ clearTimeout(hintTimer); cells.forEach(g => g.classList.remove("fnm-hint")); }
  function cover(on){ disc.classList.toggle("fnm-cover", !!on); }
  function freeze(on){ disc.classList.toggle("fnm-frozen", !!on); }
  function count(txt){
    countEl.classList.toggle("hidden", !txt);
    if(txt && countEl.textContent !== String(txt)){ countEl.textContent = txt; replay(countEl, "fnm-count-in"); }
    if(!txt) countEl.textContent = "";
  }
  /* 格子上方飄一小句(只給「晚一步 / 慢 0.06 秒 / 改判」用:會蓋住旁邊的號碼,別每次搶到都飄) */
  function pop(i, txt){
    if(!b || !b.mid[i]) return;
    const s = document.createElement("span"), k = size / (2 * (U + PAD)) * U;
    s.className = "fnm-pop";
    s.textContent = txt;
    pops.appendChild(s);
    const half = s.offsetWidth / 2 + 2;                              // 字數不一,靠邊的格子才不會被切掉
    s.style.left = Math.max(half, Math.min(size - half, size / 2 + b.mid[i][0] * k)) + "px";
    s.style.top = (size / 2 + b.mid[i][1] * k) + "px";
    setTimeout(() => s.remove(), 900);
  }

  /* ---------- 尺寸 ---------- */
  function fit(){
    if(!stage || stage.offsetParent === null) return;
    const s = Math.floor(Math.min(stage.clientWidth, stage.clientHeight)) - 4;
    if(s < 40 || s === size) return;
    size = s;
    disc.style.width = disc.style.height = s + "px";
  }

  /* ---------- 點擊 ---------- */
  function down(e){
    if(!b || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    const r = svg.getBoundingClientRect(), half = r.width / 2, k = (U + PAD) / U / half;
    const x = (e.clientX - r.left - half) * k, y = (e.clientY - r.top - half) * k;
    const i = FNM.tap(b, x, y, want, TOL_PX * k);
    if(i >= 0 && onPick) onPick(i);
  }

  function init(o){
    onPick = o.onPick;
    stage = $("fnmStage"); disc = $("fnmDisc"); pops = $("fnmPops"); countEl = $("fnmCount");
    const w = U + PAD;
    svg = el("svg", { class: "fnm-svg", viewBox: (-w) + " " + (-w) + " " + (2 * w) + " " + (2 * w), "aria-label": "數字圓盤" });
    disc.insertBefore(svg, disc.firstChild);
    disc.addEventListener("pointerdown", down);
    if(window.ResizeObserver) new ResizeObserver(fit).observe(stage);
    addEventListener("resize", fit);
  }
  function reset(){ render(null); cover(false); freeze(false); count(""); }

  return { init, render, setTarget, paint, clear, pend, wrong, hint, clearHint, cover, freeze, count, pop, fit, reset };
})();
