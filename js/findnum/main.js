"use strict";

/* ============================================================================
   搶數字 — 畫面切換、事件綁定與啟動(必須最後載入)
   單機與連線共用同一組盤面(FNMB)與結果卡,差別只在周邊那一列與結果卡的按鈕組,
   靠 body 的 solo-on / mp-on 兩個 class 切換(mp-on 由 mp-core 掛)。
   ========================================================================== */

const FNM_SCREENS = ["fnmHome", "fnmSoloBar", "fnmPlay", "fnmSetup"];
function showScreen(which){
  const on = {
    home:    ["fnmHome"],
    connect: [],
    lobby:   ["fnmSetup"],
    play:    ["fnmPlay"],
    solo:    ["fnmSoloBar", "fnmPlay"]
  }[which] || [];
  FNM_SCREENS.forEach(id => { const el = $(id); if(el) el.classList.toggle("hidden", on.indexOf(id) < 0); });
  if(which === "home" || which === "solo")
    ["mpConnect", "mpBar", "primaryBar", "scrollArea"].forEach(id => { const el = $(id); if(el) el.classList.add("hidden"); });
  document.body.classList.toggle("solo-on", which === "solo");
  if(which === "play") dockTools("mpBar");
  else if(which === "solo") dockTools("fnmSoloBar");
  else undockTools();
  BigMode.sync();                     // ⚠ 一定要排在 dockTools() 之後(見 ui-kit 的 BigMode)
  if(which === "home") showHomeLayer("pick");
  if(which === "play" || which === "solo") requestAnimationFrame(() => FNMB.fit());
  syncPageBack();
}

/* ---------- 進場選單的兩層 ---------- */
function showHomeLayer(which){
  $("fnmPickMode").classList.toggle("hidden", which !== "pick");
  $("fnmPickSolo").classList.toggle("hidden", which !== "solo");
  $("fnmHomeHead").classList.toggle("hidden", which !== "pick");
  if(which === "solo") paintSoloCfg();
  syncPageBack();
}
/* 第二層:選項狀態 + 底下那一行白話後果 */
function paintSoloCfg(){
  const c = Solo.cfg(), rec = Solo.best()[c.n];
  const mark = (seg, attr, v) => [...$(seg).children].forEach(b => b.classList.toggle("on", b.dataset[attr] === String(v)));
  mark("fnmModeSeg", "mode", c.mode);
  mark("fnmSizeSeg", "n", c.n);
  mark("fnmFoeSeg", "foes", c.foes);
  mark("fnmLvSeg", "lv", c.lv);
  document.querySelectorAll(".fnm-vs-row").forEach(el => el.classList.toggle("hidden", c.mode !== "vs"));
  $("fnmNoteMode").innerHTML = c.mode === "vs"
    ? "跟電腦看<b>同一盤</b>、找<b>同一個號碼</b>,先點到的人得那一格,<b>格子多的贏</b>。"
    : "自己一個人從 1 找到底,<b>破自己的最快紀錄</b>。";
  $("fnmNoteSize").innerHTML = { 25: "格子最大,第一次玩或長輩小孩用這個", 36: "一般大小", 50: "格子比較小,手機上要點準一點" }[c.n] +
    (c.mode === "practice" && rec ? "。你的最佳紀錄 <b>" + Solo.fmt(rec) + "</b>" : "");
}
function bindSeg(id, attr, key, num){
  $(id).addEventListener("click", e => {
    const b = e.target.closest("button"); if(!b) return;
    Solo.setCfg(key, num ? +b.dataset[attr] : b.dataset[attr]);
    paintSoloCfg();
  });
}

/* ---------- 盤面 ---------- */
FNMB.init({ onPick(i){ if(Solo.running()) Solo.pick(i); else if(MP.isOnline()) MP.pick(i); } });
addEventListener("keydown", e => {
  if(e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  if((e.key === "p" || e.key === "P") && document.body.classList.contains("solo-on")) Solo.togglePause();
});

/* ---------- 進場選單 ---------- */
$("fnmGoOnline").addEventListener("click", () => MP.openConnect());
$("fnmGoSolo").addEventListener("click", () => showHomeLayer("solo"));
$("fnmSoloCfgBack").addEventListener("click", () => showHomeLayer("pick"));
bindSeg("fnmModeSeg", "mode", "mode", false);
bindSeg("fnmSizeSeg", "n", "n", true);
bindSeg("fnmFoeSeg", "foes", "foes", true);
bindSeg("fnmLvSeg", "lv", "lv", true);
$("fnmStartSolo").addEventListener("click", () => { markAudioArmed(); Sound.wake(); Solo.start(); });

/* ---------- 單機列 ---------- */
$("fnmSoloExit").addEventListener("click", () => Solo.quit());
$("fnmPauseBtn").addEventListener("click", () => Solo.togglePause());
$("fnmPaused").addEventListener("click", () => Solo.togglePause());
$("fnmSoloSettingsBtn").addEventListener("click", openSettings);
$("fnmSoloAgain").addEventListener("click", () => Solo.start());
$("fnmSoloHome").addEventListener("click", () => Solo.quit());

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
$("fnmModeSegMp").addEventListener("click", e => { const b = e.target.closest("button"); if(b) MP.setGmode(b.dataset.gmode); });
$("fnmSizeSegMp").addEventListener("click", e => { const b = e.target.closest("button"); if(b) MP.setCells(+b.dataset.cells); });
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
let fnmReactAt = 0;
$("fnmReactRow").addEventListener("click", e => {
  const b = e.target.closest("button"); if(!b) return;
  if(b.id === "winEmoteBtn"){ openEmote("all"); return; }
  const em = b.dataset.em; if(!em) return;
  const now = performance.now();
  if(now - fnmReactAt < 600) return;
  fnmReactAt = now;
  MP.sendEmote("all", em);
});

/* ---------- 共用綁定 ---------- */
bindCommonUI();
bindPageBack({ sub: "fnmPickSolo", soloBack: () => Solo.quit() });
bindAudioLifecycle();
registerSW();
paintVersion();
initUpdateCheck(() => !MP.isOnline() && !Solo.running());
initFullscreenKeep();

/* ---------- 啟動 ---------- */
buildSwatches();
/* ⚠ 一定要排在 loadPrefs() **之前** —— 偏好會回頭叫 BigMode.set() */
BigMode.init({
  cls: "fnm-big", btn: "fnm-bigbtn", name: "大盤面",
  live: () => !$("fnmPlay").classList.contains("hidden"),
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
