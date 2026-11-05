"use strict";

/* ============================================================================
   2048 — 畫面切換、事件綁定與啟動(必須最後載入)
   單機與連線共用同一組盤面(SHTB)與結果卡,差別只在周邊那一列與結果卡的按鈕組,
   靠 body 的 solo-on / mp-on 兩個 class 切換(mp-on 由 mp-core 掛)。
   ========================================================================== */

const SHT_SCREENS = ["shtHome", "shtSoloBar", "shtPlay", "shtSetup"];
function showScreen(which){
  const on = {
    home:    ["shtHome"],
    connect: [],
    lobby:   ["shtSetup"],
    play:    ["shtPlay"],
    solo:    ["shtSoloBar", "shtPlay"]
  }[which] || [];
  SHT_SCREENS.forEach(id => { const el = $(id); if(el) el.classList.toggle("hidden", on.indexOf(id) < 0); });
  if(which === "home" || which === "solo")
    ["mpConnect", "mpBar", "primaryBar", "scrollArea"].forEach(id => { const el = $(id); if(el) el.classList.add("hidden"); });
  document.body.classList.toggle("solo-on", which === "solo");
  if(which === "play") dockTools("mpBar");
  else if(which === "solo") dockTools("shtSoloBar");
  else undockTools();
  BigMode.sync();                     // ⚠ 一定要排在 dockTools() 之後(見 ui-kit 的 BigMode)
  if(which === "home") showHomeLayer("pick");
  if(which === "play" || which === "solo") requestAnimationFrame(() => SHTB.fit());
  syncPageBack();
}

/* ---------- 進場選單的兩層 ---------- */
function showHomeLayer(which){
  $("shtPickMode").classList.toggle("hidden", which !== "pick");
  $("shtPickSolo").classList.toggle("hidden", which !== "solo");
  $("shtHomeHead").classList.toggle("hidden", which !== "pick");
  if(which === "solo") paintSoloCfg();
  syncPageBack();
}
/* 第二層:選項狀態 + 底下那一行白話後果 */
function paintSoloCfg(){
  const c = Solo.cfg();
  const mark = (seg, attr, v) => [...$(seg).children].forEach(b => b.classList.toggle("on", b.dataset[attr] === String(v)));
  mark("shtModeSeg", "mode", c.mode);
  mark("shtFoeSeg", "foes", c.foes);
  mark("shtLvSeg", "lv", c.lv);
  mark("shtSecsSeg", "secs", c.secs);
  document.querySelectorAll(".sht-vs-row").forEach(el => el.classList.toggle("hidden", c.mode !== "vs"));
  $("shtNoteMode").innerHTML = c.mode === "vs"
    ? "電腦拿到<b>跟你一模一樣的方塊順序</b>,各打各的,<b>時間到比分數</b>。"
    : "沒有時間限制,<b>射到五欄都塞滿為止</b>,衝最高分。";
  $("shtNoteLv").innerHTML = { 1: "偶爾會亂射,大約 1.5 秒一發", 2: "每一發都會想,大約 1 秒一發", 3: "會先看下一顆再決定,不到 1 秒一發" }[c.lv];
}
function bindSeg(id, attr, key, num){
  $(id).addEventListener("click", e => {
    const b = e.target.closest("button"); if(!b) return;
    Solo.setCfg(key, num ? +b.dataset[attr] : b.dataset[attr]);
    paintSoloCfg();
  });
}

/* ---------- 盤面 ---------- */
SHTB.init({ onShoot(x){ if(Solo.running()) Solo.shoot(x); else if(MP.isOnline()) MP.shoot(x); } });
/* 鍵盤:1~5 直接射那一欄(桌機玩的時候順手) */
addEventListener("keydown", e => {
  if(e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const n = +e.key;
  if(n >= 1 && n <= SHT.COLS && Solo.running()){ e.preventDefault(); Solo.shoot(n - 1); }
  else if(n >= 1 && n <= SHT.COLS && MP.isOnline()){ e.preventDefault(); MP.shoot(n - 1); }
  else if((e.key === "p" || e.key === "P") && document.body.classList.contains("solo-on")) Solo.togglePause();
});

/* ---------- 進場選單 ---------- */
$("shtGoOnline").addEventListener("click", () => MP.openConnect());
$("shtGoSolo").addEventListener("click", () => showHomeLayer("solo"));
$("shtSoloCfgBack").addEventListener("click", () => showHomeLayer("pick"));
bindSeg("shtModeSeg", "mode", "mode", false);
bindSeg("shtFoeSeg", "foes", "foes", true);
bindSeg("shtLvSeg", "lv", "lv", true);
bindSeg("shtSecsSeg", "secs", "secs", true);
$("shtStartSolo").addEventListener("click", () => { markAudioArmed(); Sound.wake(); Solo.start(); });
/* 第一次玩的引導:第一次按「開始」會自動跑;這顆是想再看一次的人用的(看完回選單) */
$("shtGuideAgain").addEventListener("click", () => { markAudioArmed(); Sound.wake(); Solo.tutorial(); });
$("shtGuide").addEventListener("click", e => { const b = e.target.closest("button[data-act]"); if(b) Solo.tutAct(b.dataset.act); });

/* ---------- 單機列 ---------- */
$("shtSoloExit").addEventListener("click", () => Solo.quit());
$("shtPauseBtn").addEventListener("click", () => Solo.togglePause());
$("shtPaused").addEventListener("click", () => Solo.togglePause());
$("shtSoloSettingsBtn").addEventListener("click", openSettings);
$("shtSoloAgain").addEventListener("click", () => Solo.start());
$("shtSoloHome").addEventListener("click", () => Solo.quit());

/* ---------- 連線 / 房間 ---------- */
$("mpCreate").addEventListener("click", () => MP.create($("mpName").value, $("mpRoomName").value));
$("mpScan").addEventListener("click", () => MP.scanRooms());
$("mpName").addEventListener("change", savePrefs);
$("mpName").addEventListener("input", () => $("mpName").classList.remove("needs-name"));
$("mpReadyBtn").addEventListener("click", () => MP.toggleReady());
$("mpLeaveBtn").addEventListener("click", () => MP.askLeave());
$("mpConnBack").addEventListener("click", () => showScreen("home"));
$("leaveConfirm").addEventListener("click", () => MP.confirmLeave());
$("leaveCancel").addEventListener("click", () => MP.cancelLeave());
$("leaveVeil").addEventListener("click", e => { if(e.target === $("leaveVeil")) MP.cancelLeave(); });
$("kickConfirm").addEventListener("click", () => MP.confirmKick());
$("kickCancel").addEventListener("click", () => MP.cancelKick());
$("kickVeil").addEventListener("click", e => { if(e.target === $("kickVeil")) MP.cancelKick(); });
$("shtSecsSegMp").addEventListener("click", e => { const b = e.target.closest("button"); if(b) MP.setSecs(+b.dataset.secs); });
$("scoreSeg").addEventListener("click", e => { const b = e.target.closest("button"); if(b) MP.setScoreMode(b.dataset.score); });
$("wgMinus").addEventListener("click", () => MP.setWinGoal(MP.winGoal() - 1));
$("wgPlus").addEventListener("click", () => MP.setWinGoal(MP.winGoal() + 1));
$("resetScoreBtn").addEventListener("click", () => MP.resetScores());

/* ---------- 結果卡 ---------- */
$("mpAgain").addEventListener("click", () => MP.again());
$("mpLeaveWin").addEventListener("click", () => MP.askLeave());
$("mpNewSeason").addEventListener("click", () => { MP.resetScores(); MP.again(); });
$("winPeek").addEventListener("click", peekBoard);
$("reopenWin").addEventListener("click", showResult);
let shtReactAt = 0;
$("shtReactRow").addEventListener("click", e => {
  const b = e.target.closest("button"); if(!b) return;
  if(b.id === "winEmoteBtn"){ openEmote("all"); return; }
  const em = b.dataset.em; if(!em) return;
  const now = performance.now();
  if(now - shtReactAt < 600) return;
  shtReactAt = now;
  MP.sendEmote("all", em);
});

/* ---------- 共用綁定 ---------- */
bindCommonUI();
bindPageBack({ sub: "shtPickSolo", soloBack: () => Solo.quit() });
bindAudioLifecycle();
registerSW();
paintVersion();
initUpdateCheck(() => !MP.isOnline() && !Solo.running());
initFullscreenKeep();

/* ---------- 啟動 ---------- */
buildSwatches();
/* ⚠ 一定要排在 loadPrefs() **之前** —— 偏好會回頭叫 BigMode.set() */
BigMode.init({
  cls: "sht-big", btn: "sht-bigbtn", name: "大盤面",
  live: () => !$("shtPlay").classList.contains("hidden"),
  save: savePrefs
});
loadPrefs();
Solo.loadOwn();
syncSettingsUI();
showScreen("home");
autoJoinFromQuery(MP);   // 從主選單的「現在有人在玩」點過來(?join=1234)→ 直接進那間房
setTimeout(maybeShowInstallTip, 1500);
/* ★ 一定要是最後一行(見 bootReady 的註解;tools/test-boot.js 在守) */
bootReady();
