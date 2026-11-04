"use strict";

/* ============================================================================
   2048 — 電腦對手(SHTAI)。純函式:只讀 SHT 的狀態,零 DOM / 零 Firebase。
   ★ 亂數由呼叫端傳進來(rnd),同一個 rnd 序列 → 同一串選擇,測試與自打量測才重現得出來。

   難度:
     1 新手:三成機率亂射(只挑合法的欄),其餘照「只看這一發」的評分
     2 普通:只看這一發
     3 高手:多看一步 —— 下一顆是公開的(預告),把它最好的落點一起算進來
   出手速度(每秒幾發)是 solo.js 的事,這裡只管射哪一欄。
   ========================================================================== */

const SHTAI = (function(){
  const R = (typeof SHT !== "undefined") ? SHT : require("./rules.js");
  const NOISE = { 1: 24, 2: 8, 3: 3 };

  /* 盤面評分:分數之外,看「還剩多少空間」與「接下來好不好接」 */
  function evalBoard(st){
    if(st.dead) return -1e9;
    let empty = 0, tall = 0, rough = 0, hook = 0;
    const nx = R.current(st);
    for(let x = 0; x < R.COLS; x++){
      const c = st.cols[x];
      empty += R.ROWS - c.length;
      tall = Math.max(tall, c.length);
      if(!c.length || c[c.length - 1] === nx) hook++;
      /* 欄內由上往下越來越小比較好接(大的頂在天花板,小的在下面等著被合) */
      for(let i = 1; i < c.length; i++) if(c[i] > c[i - 1]) rough += c[i] - c[i - 1];
      /* 左右相鄰只差一級 = 合一次就能連鎖 */
      if(x > 0){
        const a = st.cols[x - 1], n = Math.min(a.length, c.length);
        for(let i = 0; i < n; i++) if(Math.abs(a[i] - c[i]) === 1) hook += 0.3;
      }
    }
    return empty * 12 - tall * tall * 3 - rough * 6 + hook * 10;
  }

  function after(st, x){
    const s = R.clone(st);
    const r = R.shoot(s, x);
    return r ? { s, gain: r.gain } : null;
  }

  function scoreMove(st, x, deep){
    const a = after(st, x);
    if(!a) return -Infinity;
    let v = a.gain + evalBoard(a.s);
    if(deep && !a.s.dead){
      let best = -Infinity;
      R.legalCols(a.s).forEach(x2 => {
        const b = after(a.s, x2);
        if(b) best = Math.max(best, b.gain + evalBoard(b.s));
      });
      v = a.gain + (best === -Infinity ? -1e9 : best);
    }
    return v;
  }

  /* 回傳要射的欄;沒有合法的欄回傳 -1 */
  function pick(st, level, rnd){
    rnd = rnd || Math.random;
    const legal = R.legalCols(st);
    if(!legal.length) return -1;
    if(level <= 1 && rnd() < 0.3) return legal[Math.floor(rnd() * legal.length)];
    /* 評分加一點雜訊:同一串方塊下,好幾台電腦才不會每一步都一模一樣(對電腦 3 台時一眼就看得出來) */
    const noise = NOISE[level] || NOISE[2];
    let best = -Infinity, out = legal[0];
    legal.forEach(x => {
      const v = scoreMove(st, x, level >= 3) + rnd() * noise;
      if(v > best){ best = v; out = x; }
    });
    return out;
  }

  return { pick, evalBoard };
})();
if(typeof module !== "undefined") module.exports = SHTAI;
