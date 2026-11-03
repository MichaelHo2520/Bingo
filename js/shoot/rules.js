"use strict";

/* ============================================================================
   2048(射擊合併)— 規則引擎(SHT)。
   ★ 純函式,零 DOM、零 Firebase、零 MP,可單獨在 node 裡驗(CLAUDE.md 紅線 6)。
     原型是 YouTube Playables「2048 Shooter」;規則細節見 notes/plan/PLAN-2048射擊.md 第一節。

   ── 這一支負責什麼 ────────────────────────────────────────────────────────
     • 5 欄 × 8 列,方塊頂在天花板往下長(重力朝上),每欄一定是從頂端連續排下來
     • 射擊:點一欄,目前這顆貼到那欄最下面一顆的正下方
     • 合併:和上下左右的同數字一起合併,N 顆 → 數值 × 2^(N−1),落在最靠天花板那格;會連鎖
     • 方塊序列 pieceAt(seed, k):**只看 seed 與第幾發**,不看盤面 —— 同種子競速的公平就靠它
     • 盤面一律存「指數」(1 = 2、2 = 4 … 11 = 2048),快照一格一字

   ── ★★★ 會直接做錯的事 ───────────────────────────────────────────────────
     ① **pieceAt 不可以看盤面**(例如「依自己最大的方塊決定出什麼」)。
        同一局大家拿同一串方塊是競速唯一的公平保證;一看盤面,判斷不同的人
        拿到的方塊就分岔了,輸贏變成運氣。難度只能隨「第幾發」爬升。
     ② **連鎖不只看合出來的那一顆。** 合併拿掉的格子會讓下面的方塊往上補,
        補上來的每一顆都可能和新鄰居相同 —— 全部都要再檢查(dirty 佇列)。
        只看合成那顆的話會留下「兩顆一樣的貼在一起卻不合」,玩家一眼就看得出來。
        測試用「任何時刻盤面上沒有兩顆相鄰同值」這條不變式守。
     ③ **滿欄不等於不能射。** 那欄最下面一顆和目前這顆相同時照樣可以射(直接合進去);
        只有「五欄都滿、而且沒有一欄能合」才算死。死亡用**下一顆**判,射完當下就知道。
   ========================================================================== */

const SHT = (function(){

  const COLS = 5;
  const ROWS = 8;
  const value = e => e > 0 ? Math.pow(2, e) : 0;

  /* ==========================================================================
     一、方塊序列(決定性,同 BUB.rng 的 xorshift32)
     ──────────────────────────────────────────────────────────────────────────
       第 k 發(從 0 起算)的指數只由 (seed, k) 決定。上限 capAt(k) 隨發數爬升,
       權重偏小(越小越常出)。數字由 tools/sim-shoot.js 讓電腦自打量測後定的。
     ========================================================================== */
  /* 2026-11-03 量測(sim-shoot,每難度 30 局):新手平均撐 260 發、普通 450、高手 880。
     上限只到 128 時普通難度能撐上千發 —— 大方塊一直不來,盤面永遠清得掉,一局停不下來。 */
  const CAP0 = 4;            // 開局最大出到 16
  const CAP_MAX = 9;         // 最多出到 512
  const RAMP = 35;           // 每 35 發上限加一級
  const capAt = k => Math.min(CAP_MAX, CAP0 + Math.floor(k / RAMP));

  function rng(seed, salt){
    let s = ((seed >>> 0) ^ Math.imul((salt >>> 0) + 1, 0x9E3779B9)) >>> 0;
    if(s === 0) s = 0x9E3779B9;
    const f = function(){
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;  s >>>= 0;
      return s / 4294967296;
    };
    f();                                // 丟掉第一個(相近的 seed 第一顆會一樣)
    return f;
  }
  /* 權重:指數 e 的權重 = cap − e + 1(cap = 4 時 2 / 4 / 8 / 16 的比例是 4:3:2:1) */
  function pieceAt(seed, k){
    const cap = capAt(k);
    const r = rng(seed, 0x2c1b3c6d ^ k)();
    const total = cap * (cap + 1) / 2;
    let x = r * total;
    for(let e = 1; e <= cap; e++){
      x -= cap - e + 1;
      if(x < 0) return e;
    }
    return cap;
  }

  /* ==========================================================================
     二、狀態
     ──────────────────────────────────────────────────────────────────────────
       cols[x] = 第 x 欄由上(天花板)往下的指數陣列,長度就是高度,沒有空洞。
       k = 已經射了幾發(= 目前這顆的序號)。
     ========================================================================== */
  function newGame(seed){
    const st = { seed: (seed >>> 0) || 1, cols: [], k: 0, score: 0, top: 0, dead: false };
    for(let x = 0; x < COLS; x++) st.cols.push([]);
    return st;
  }
  function clone(st){
    return { seed: st.seed, cols: st.cols.map(c => c.slice()), k: st.k, score: st.score, top: st.top, dead: st.dead };
  }
  const current = st => pieceAt(st.seed, st.k);
  const upcoming = st => pieceAt(st.seed, st.k + 1);

  function canShootWith(st, x, e){
    const c = st.cols[x];
    if(!c) return false;
    return c.length < ROWS || c[c.length - 1] === e;
  }
  const canShoot = (st, x) => !st.dead && canShootWith(st, x, current(st));
  function legalCols(st){
    const out = [];
    if(st.dead) return out;
    const e = current(st);
    for(let x = 0; x < COLS; x++) if(canShootWith(st, x, e)) out.push(x);
    return out;
  }

  /* ==========================================================================
     三、合併與連鎖(紅線 ②)
     ──────────────────────────────────────────────────────────────────────────
       dirty 佇列放「方塊 id」而不是座標 —— 每次合併都會讓欄內的方塊往上補,
       座標會過期。每一步輸出給畫面依序播:
         { from:[[x,i]…](合併前位置,含目標), to:[x,i], e:合成後指數, gain,
           moves:[[x, 舊 i, 新 i]…](往上補的方塊) }
     ========================================================================== */
  function resolve(cols, lx){
    let nid = 0;
    const ids = cols.map(c => c.map(() => nid++));
    const steps = [];
    let gain = 0;
    const find = id => {
      for(let x = 0; x < COLS; x++){ const i = ids[x].indexOf(id); if(i >= 0) return [x, i]; }
      return null;
    };
    const dirty = [ids[lx][ids[lx].length - 1]];
    let guard = 400;
    while(dirty.length && guard-- > 0){
      const p = find(dirty.shift());
      if(!p) continue;
      const [ax, ai] = p, e = cols[ax][ai];
      const group = [];
      [[ax, ai - 1], [ax - 1, ai], [ax + 1, ai], [ax, ai + 1]].forEach(([x, i]) => {
        if(x >= 0 && x < COLS && i >= 0 && i < cols[x].length && cols[x][i] === e) group.push([x, i]);
      });
      if(!group.length) continue;
      /* 目標 = 最靠天花板那格;同高時落在原本這顆(「左右合併」留在原地) */
      let tx = ax, ti = ai;
      group.forEach(([x, i]) => { if(i < ti) { tx = x; ti = i; } });
      const ne = e + group.length;
      const from = [[ax, ai]].concat(group);
      const g = value(ne);
      gain += g;
      /* 先寫目標,再由下往上拆掉其餘的(同欄先拆大的 i,前面的索引才不會位移) */
      cols[tx][ti] = ne;
      const newId = nid++;
      ids[tx][ti] = newId;
      const kill = from.filter(([x, i]) => !(x === tx && i === ti)).sort((a, b) => b[1] - a[1]);
      const xs = kill.map(p => p[0]).filter((x, n, a) => a.indexOf(x) === n);
      const before = {};
      xs.forEach(x => ids[x].forEach((id, i) => { before[id] = i; }));
      kill.forEach(([x, i]) => { cols[x].splice(i, 1); ids[x].splice(i, 1); });
      /* 往上補的方塊 = 拆完之後索引變小的 */
      const moves = [], moved = [];
      xs.forEach(x => ids[x].forEach((id, i) => {
        if(before[id] !== i){ moves.push([x, before[id], i]); moved.push(id); }
      }));
      steps.push({ from, to: [tx, ti], e: ne, gain: g, moves });
      dirty.unshift(newId);
      moved.forEach(id => { if(dirty.indexOf(id) < 0) dirty.push(id); });
    }
    return { steps, gain };
  }

  /* ==========================================================================
     四、射擊
     ──────────────────────────────────────────────────────────────────────────
       回傳 null = 這欄不能射(或已經死了)。成功時回傳
       { e:射出的指數, land:[x,i], steps, gain, dead }。st 就地改寫。
     ========================================================================== */
  function shoot(st, x){
    if(!canShoot(st, x)) return null;
    const e = current(st);
    st.cols[x].push(e);
    const land = [x, st.cols[x].length - 1];
    const r = resolve(st.cols, x);
    st.k++;
    st.score += r.gain;
    st.cols.forEach(c => c.forEach(v => { if(v > st.top) st.top = v; }));
    st.dead = legalCols(st).length === 0;      // 紅線 ③:用下一顆判
    return { e, land, steps: r.steps, gain: r.gain, dead: st.dead };
  }

  /* ==========================================================================
     五、快照(對手小盤 / 重整回座):COLS × ROWS 字元,欄優先,0 = 空、其餘 base36 指數
     ========================================================================== */
  function encode(st){
    let s = "";
    for(let x = 0; x < COLS; x++)
      for(let i = 0; i < ROWS; i++){
        const e = st.cols[x][i];
        s += e ? e.toString(36) : "0";
      }
    return s;
  }
  function decode(s){
    const cols = [];
    for(let x = 0; x < COLS; x++){
      const c = [];
      for(let i = 0; i < ROWS; i++){
        const ch = (s || "").charAt(x * ROWS + i);
        if(!ch || ch === "0") break;
        c.push(parseInt(ch, 36));
      }
      cols.push(c);
    }
    return cols;
  }

  return {
    COLS, ROWS, CAP0, CAP_MAX, RAMP,
    value, capAt, rng, pieceAt,
    newGame, clone, current, upcoming,
    canShoot, legalCols, resolve, shoot,
    encode, decode
  };
})();
if(typeof module !== "undefined") module.exports = SHT;
