"use strict";

/* ============================================================================
   2048 — 連線 adapter(同種子競速)。
   ⚠⚠ 第二步(單機頁)時這裡還是**空殼**:只放 mp-core 一定會叫到的那幾個掛鉤,
      讓 ui-kit / mp-core 在這一頁站得起來(設定、偏好、表情面板都靠 MP)。
      進場頁的「連線競速」鈕藏著,第三步照數獨 race 的 progress 節點補完再打開。
   ========================================================================== */

const MP = MPCore.create((function(){
  let ctx = null;
  return {
    ns: { rooms: "sht_rooms", index: "sht_index" }, prefsKey: "bingo.shoot.v1", emoteAnchor: "shtStage",
    minPlayers: 2, maxPlayers: 6, winCardId: "shtWinCard",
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
    lobbyStatusText(){ return "連線競速還在施工中"; },
    readyHint(){ return ""; },
    refresh(){},
    outcome(){ return { word: "本局結束", msg: "" }; },
    ownPrefs(){ return { big: BigMode.get() }; },
    usePrefs(o){ BigMode.set(!!o.big); },
    api: {}
  };
})());
