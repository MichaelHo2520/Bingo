"use strict";

/* ============================================================================
   搶數字 — 電腦對手(FNMAI)。純函式:零 DOM / 零 Firebase,亂數由呼叫端傳進來。

   電腦不「看」盤面,只決定「這個號碼要找多久」:
     反應時間 + 剩下的格子裡看了幾格才看到(0 ~ 全部,均勻)× 看一格要多久
   → 越到後面剩的格子越少、找得越快,跟真人的節奏一致。
   ⚠ 每一格的時間是**估的**,還沒有真人數據;現場覺得太強 / 太弱就調 LV 的 per。
   ========================================================================== */

const FNMAI = (function(){
  const LV = {
    1: { name: "輕鬆", base: 900, per: 210 },
    2: { name: "普通", base: 650, per: 130 },
    3: { name: "硬仗", base: 480, per: 80 }
  };
  /* left = 還沒被找到的格數(含目標) */
  function findMs(level, left, rnd){
    const L = LV[level] || LV[2];
    return Math.round(L.base * (0.85 + 0.3 * rnd()) + left * rnd() * L.per);
  }
  return { LV, findMs };
})();
if(typeof module !== "undefined") module.exports = FNMAI;
