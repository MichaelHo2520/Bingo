"use strict";

/* ============================================================================
   搶數字 — 連線 adapter。
   ⚠⚠ 第一步(單機頁)時這裡是**空殼**:只放 mp-core 一定會叫到的那幾個掛鉤,
      讓 ui-kit / mp-core 在這一頁站得起來(設定、偏好、表情面板都靠 MP)。
      進場頁的「連線對戰」鈕藏著;同盤搶 + 競速照 notes/plan/EVAL-2026-12-24-搶數字.md 第四節補完再打開。
   ========================================================================== */

const MP = MPCore.create((function(){
  let ctx = null;
  return {
    ns: { rooms: "fnm_rooms", index: "fnm_index" }, prefsKey: "bingo.findnum.v1", emoteAnchor: "fnmStage",
    minPlayers: 2, maxPlayers: 6, winCardId: "fnmWinCard",
    init(c){ ctx = c; },
    roomFields(){ return {}; },
    readRoom(){},
    lobbyGame(){ return {}; },
    newGame(){ return {}; },
    resetRound(){},
    applyGame(){},
    openConnect(){ showScreen("connect"); },
    enterLobby(){ showScreen("lobby"); },
    backToLobby(){ showScreen("lobby"); },
    enterPlaying(){ showScreen("play"); },
    onLeave(){ showScreen("home"); },
    syncSetup(){},
    updateGoal(){},
    chipTail(){ return ""; },
    lobbyStatusText(){ return "連線對戰還在施工中"; },
    readyHint(){ return ""; },
    refresh(){},
    outcome(){ return { word: "本局結束", msg: "" }; },
    ownPrefs(){ return { big: BigMode.get() }; },
    usePrefs(o){ BigMode.set(!!o.big); },
    api: {}
  };
})());
