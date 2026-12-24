"use strict";

/* ============================================================================
   搶數字 — 盤面產生與命中判定(FNM)。純函式:零 DOM / 零 Firebase。

   盤面 = 半徑 1 的圓盤切成 n 格(Voronoi),號碼 1..n 打散在格子上。
   連線時只傳「種子 + 格數」,每一台自己算出同一張盤面。

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **不可以用 Math.sin / cos / hypot / pow**:這幾支各瀏覽器的末位可能不同,
        各台算出來的盤面就不保證一致。只用加減乘除與 Math.sqrt(IEEE 規定要精確捨入)。
        圓周的 72 邊形靠固定常數連續旋轉產生。
     ② **灑完點一定要推勻(RELAX 輪)**:不推勻時 36 格最小的那格在手機上只有 9px,根本點不到。
     ③ **挑題的門檻依格數分開**(MIN_DIA):共用 30px 的話 50 格只有 18% 的盤面過得了。
     ④ 命中判定 = 「離哪個中心點最近」,因為格子就是這樣切出來的,跟畫面必然一致。
        推勻之後**最後一次的中心點與格子要成對**(格子由最終的 pts 切出來)。
     ⑤ **judge() 只能看資料庫裡的那幾個數字**,不可以參考本機時鐘 —— 每一台各自判,答案要一樣。
   ========================================================================== */

const FNM = (function(){
  const SIZES = [25, 36, 50];
  const RELAX = 5;
  /* 最小一格的內切圓直徑 / 圓盤直徑(以 340px 的圓盤換算 = 34 / 32 / 26px) */
  const MIN_DIA = { 25: 0.100, 36: 0.094, 50: 0.0765 };
  const MAX_TRY = 60;
  const FREEZE_MS = 2000;               // 點錯停手多久
  const HINT_MS = 20000;                // 這麼久沒人找到就提示一次
  const HINT_AGAIN = 10000;             // 還是沒找到,隔這麼久再提示
  const CAP_MS = 800;                   // 連線搶:點擊最多往前認這麼久 → 第一筆送達再過這麼久,這格就定案
  const VOID_MS = 5000;                 // 晚這麼久才送達的(斷線後補送)整筆不算
  const KEEP_MS = 300000;               // 對時樣本留多久

  function rng(seed, salt){
    let s = ((seed >>> 0) ^ Math.imul((salt >>> 0) + 1, 0x9E3779B9)) >>> 0;
    if(s === 0) s = 0x9E3779B9;
    const f = function(){
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;  s >>>= 0;
      return s / 4294967296;
    };
    f();
    return f;
  }

  /* 圓周:72 邊形。cos5° / sin5° 寫死(紅線 ①) */
  const RIM = (function(){
    const C = 0.9961946980917455, S = 0.08715574274765817, out = [];
    let x = 1, y = 0;
    for(let i = 0; i < 72; i++){ out.push([x, y]); const nx = x * C - y * S; y = x * S + y * C; x = nx; }
    return out;
  })();

  /* 第 i 個點的格子:圓盤逐一被「與其他點的中垂線」切掉一半 */
  function cellOf(pts, i){
    const a = pts[i];
    let poly = RIM;
    for(let j = 0; j < pts.length; j++){
      if(j === i) continue;
      const b = pts[j], nx = b[0] - a[0], ny = b[1] - a[1];
      const c = (b[0] * b[0] + b[1] * b[1] - a[0] * a[0] - a[1] * a[1]) / 2;
      const out = [];
      for(let k = 0; k < poly.length; k++){
        const u = poly[k], v = poly[(k + 1) % poly.length];
        const du = u[0] * nx + u[1] * ny - c, dv = v[0] * nx + v[1] * ny - c;
        if(du <= 0) out.push(u);
        if((du < 0 && dv > 0) || (du > 0 && dv < 0)){
          const t = du / (du - dv);
          out.push([u[0] + (v[0] - u[0]) * t, u[1] + (v[1] - u[1]) * t]);
        }
      }
      poly = out;
    }
    return poly;
  }
  function centroid(P){
    let A = 0, x = 0, y = 0;
    for(let k = 0; k < P.length; k++){
      const u = P[k], v = P[(k + 1) % P.length], w = u[0] * v[1] - v[0] * u[1];
      A += w; x += (u[0] + v[0]) * w; y += (u[1] + v[1]) * w;
    }
    return [x / (3 * A), y / (3 * A)];
  }
  /* 點 q 到格子最近一條邊的距離(在裡面是正的) */
  function edgeDist(P, q){
    let m = Infinity;
    for(let k = 0; k < P.length; k++){
      const u = P[k], v = P[(k + 1) % P.length], ex = v[0] - u[0], ey = v[1] - u[1];
      const l = Math.sqrt(ex * ex + ey * ey);
      if(l < 1e-9) continue;
      const d = (ex * (q[1] - u[1]) - ey * (q[0] - u[0])) / l;
      if(d < m) m = d;
    }
    return m;
  }
  /* 塞得下的最大圓:圓心(= 號碼擺的位置)與半徑。從重心往外找更好的位置 */
  function inscribed(P){
    let c = centroid(P), r = edgeDist(P, c), s = 0.05;
    while(s > 0.0005){
      let moved = false;
      const near = [[s, 0], [-s, 0], [0, s], [0, -s]];
      for(let i = 0; i < 4; i++){
        const q = [c[0] + near[i][0], c[1] + near[i][1]], d = edgeDist(P, q);
        if(d > r){ r = d; c = q; moved = true; }
      }
      if(!moved) s /= 2;
    }
    return { c, r };
  }

  /* 一張盤面:
       pts[i] 中心點 · cells[i] 多邊形 · mid[i] 號碼擺哪 · dia[i] 可點大小(÷圓盤直徑)
       num[i] 這一格的號碼 · at[k] 號碼 k 在哪一格(at[0] 不用) */
  function build(seed, n){
    const r = rng(seed, 0x51ab);
    let pts = [];
    while(pts.length < n){
      const x = r() * 2 - 1, y = r() * 2 - 1;
      if(x * x + y * y < 0.94) pts.push([x, y]);
    }
    for(let l = 0; l < RELAX; l++){
      const from = pts;
      pts = from.map((_, i) => centroid(cellOf(from, i)));
    }
    const cells = pts.map((_, i) => cellOf(pts, i));
    const ins = cells.map(inscribed);
    const num = [];
    for(let i = 0; i < n; i++) num.push(i + 1);
    const r2 = rng(seed, 0x7e11);
    for(let i = n - 1; i > 0; i--){
      const j = Math.floor(r2() * (i + 1)), t = num[i]; num[i] = num[j]; num[j] = t;
    }
    const at = [-1];
    num.forEach((k, i) => { at[k] = i; });
    const dia = ins.map(o => o.r);      // 半徑 ÷ 半徑 1 = 直徑 ÷ 直徑
    return { seed: seed >>> 0, n, pts, cells, mid: ins.map(o => o.c), dia, minDia: Math.min.apply(null, dia), num, at };
  }

  /* 從 base 起往後找第一個「最小格夠大」的種子;都不夠大就用裡面最好的那個。
     由開局那台呼叫一次,把挑好的 seed 傳給大家(別台直接 build(seed, n),不必再挑) */
  function pickSeed(base, n){
    let best = base >>> 0, bd = -1;
    for(let i = 0; i < MAX_TRY; i++){
      const s = (base + i) >>> 0, d = build(s, n).minDia;
      if(d >= MIN_DIA[n]) return s;
      if(d > bd){ bd = d; best = s; }
    }
    return best;
  }

  /* 點 (x,y)(圓心 0,0、半徑 1)落在哪一格;盤面外回 -1 */
  function hit(b, x, y){
    if(x * x + y * y > 1) return -1;
    let best = -1, bd = Infinity;
    for(let i = 0; i < b.n; i++){
      const dx = x - b.pts[i][0], dy = y - b.pts[i][1], d = dx * dx + dy * dy;
      if(d < bd){ bd = d; best = i; }
    }
    return best;
  }
  /* 寬容命中:點歪了一點點(離目標格的邊界不到 tol)也算點到目標。
     盤面外緣也一樣放寬 —— 邊上的格子手指很容易壓出去。 */
  function tap(b, x, y, want, tol){
    if(want >= 0 && edgeDist(b.cells[want], [x, y]) >= -tol) return want;
    return hit(b, x, y);
  }

  /* 提示:目標格 + 附近幾格一起閃(不直接指出是哪一格)。
     以目標的某個鄰居為中心取最近的一群,所以目標不一定在正中間;每一台算出來都一樣。 */
  function hintGroup(b, k){
    const want = b.at[k], size = Math.max(5, Math.round(b.n / 6));
    const byDist = c => b.pts.map((p, i) => [(p[0] - c[0]) * (p[0] - c[0]) + (p[1] - c[1]) * (p[1] - c[1]), i])
      .sort((p, q) => p[0] - q[0] || p[1] - q[1]).map(o => o[1]);
    const near = byDist(b.pts[want]);
    const pivot = near[Math.floor(rng(b.seed, 0x3300 + k)() * 4)];
    const g = byDist(b.pts[pivot]).slice(0, size);
    if(g.indexOf(want) < 0) g[g.length - 1] = want;
    return g;
  }

  /* ---------- 連線搶:這一格算誰的 ----------
     p = { at: 按下的遊戲時間(毫秒), sv: 伺服器收到的時間 };base = 遊戲時間 0 的伺服器時間。
     按下的時間是各台自己報的,所以用「伺服器收到的時間」夾住:不會比收到還晚,也不能早超過 CAP_MS。
     回傳算數的時間;整筆不算回 null。 */
  function tapTime(p, base){
    if(!p || typeof p.at !== "number" || typeof p.sv !== "number") return null;
    const arr = p.sv - base;
    if(arr - p.at > VOID_MS) return null;
    return Math.max(arr - CAP_MS, Math.min(arr, p.at));
  }
  /* row = { 座位: p };skip = 不看哪個座位。最早的人拿走,同時就座位小的。沒有人回 null */
  function judge(row, base, skip){
    let best = null;
    for(const k in row || {}){
      const s = +k, t = s === skip ? null : tapTime(row[k], base);
      if(t === null) continue;
      if(!best || t < best.t || (t === best.t && s < best.s)) best = { s, t };
    }
    return best;
  }
  /* 對時:來回最快的那一次最準(誤差不會超過來回的一半)。list = [{ off, rtt, at }],沒有可用的回 null */
  function pickOffset(list, now){
    let best = null;
    list.forEach(o => { if(now - o.at <= KEEP_MS && (!best || o.rtt <= best.rtt)) best = o; });
    return best ? best.off : null;
  }

  return { CAP_MS, VOID_MS, tapTime, judge, pickOffset, SIZES, MIN_DIA, FREEZE_MS, HINT_MS, HINT_AGAIN, rng, build, pickSeed, hit, tap, hintGroup, edgeDist };
})();
if(typeof module !== "undefined") module.exports = FNM;
