"use strict";

/* ============================================================================
   台灣 16 張麻將 — 畫面切換、事件綁定與啟動(必須最後載入)

   單機(對電腦)與連線**共用同一個盤面 M16B、同一條動作列 #m16Acts、同一張結果卡**,
   差別只在上面那條列(房間橫幅 vs 單機列)與結果卡的按鈕組 —— 靠 body 的
   solo-on / m16-mp 兩個 class 切換(與五子棋 / 數獨 / 消消樂同一個模式)。

   ★ 相位一律走 showScreen(),不要在 adapter.js / solo.js 裡自己 toggle("hidden")——
     有了選單 + 單機 + 連線三塊之後一定會漏掉某一塊(五子棋 v1.51.0 的教訓)。
   ========================================================================== */

const M16_SCREENS = ["m16Home", "m16Setup", "m16SoloBar", "m16Play"];
function showScreen(which){
  const on = {
    home:    ["m16Home"],
    connect: [],                          // 連線畫面本體由 mp-core 顯示
    lobby:   ["m16Setup"],
    play:    ["m16Play"],                 // 連線對戰中
    solo:    ["m16SoloBar", "m16Play"]    // 單機
  }[which] || [];
  M16_SCREENS.forEach(id=>{ const el=$(id); if(el) el.classList.toggle("hidden", on.indexOf(id)<0); });
  // 離開連線的畫面(回選單 / 進單機)時,把連線那幾塊一起收乾淨
  if(which==="home" || which==="solo"){
    ["mpConnect","mpBar","primaryBar","scrollArea"].forEach(id=>{ const el=$(id); if(el) el.classList.add("hidden"); });
  }
  document.body.classList.toggle("solo-on", which==="solo");
  /* 兩個 class 都要:m16-mp 是連線專屬(房間框的名單列要放出來),
     m16-solo 只負責把 .mj-play 放寬到 960(真麻將的桌面比消消樂需要更多橫向空間)。 */
  document.body.classList.toggle("m16-mp", which==="play");
  document.body.classList.toggle("m16-solo", which==="solo");
  // 對局中把頂列的 ⛶ / ⚙️ 收進那條列 —— 橫向原本讓它們浮在右上角,浮在房間框外面又沒對齊
  // 那條列的中線(回報「看起來好奇怪,一點都不協調」)。見 ui-kit 的 dockTools。
  // ★ v1.75.10 起由 dockTools 自己判斷頂列在不在:台灣麻將收頂列那條也掛在媒體查詢裡
  //   (landscape + max-height:560 + pointer:coarse),所以**只有手機橫向**才會搬。
  if(which==="play") dockTools("mpBar");
  else if(which==="solo") dockTools("m16SoloBar");
  else undockTools();
  /* 大牌桌:每次換畫面都**無條件**把記住的狀態重套一次(v1.174.0)。
     兩件事一行做完:進牌桌時把偏好裡記著的大牌桌套回來、離開牌桌時把 body 上的
     class 脫掉 —— 那個 class 會收掉整條頂列(遊戲名稱 + ⛶ + ⚙️),而兩顆鈕都住在
     房間框 / 單機列裡面,留著就再也關不回來。
     ⚠ 真正的守衛在 M16B.setBig() 裡(它自己看牌桌畫面在不在),所以這裡無條件傳
       現在的狀態值就對 —— 不要在這裡再判斷一次 which,條件只准有一份。
     ⚠ 一定要排在上面 dockTools() **之後**:setBig 會叫 syncTools(),而它要先知道
       這一相位「如果要搬,搬去哪」(toolsPanelId)。 */
  M16B.setBig(M16B.bigOn());
  if(which==="home") showHomeLayer("pick");    // 回主選單一律從「選玩法」開始
  syncPageBack();   // 返回鍵:換一個畫面就重算「現在在第幾層」(見 ui-kit 的 bindPageBack)
}

/* ---------- 進場選單的兩層 ----------
   第一層選玩法(連線在上)、第二層才挑難度 / 人數 / 局數。與消消樂 #mjHome 同一個模式。 */
function showHomeLayer(which){
  const pick=$("m16PickMode"), solo=$("m16PickSolo"), head=$("m16HomeHead");
  if(pick) pick.classList.toggle("hidden", which!=="pick");
  if(solo) solo.classList.toggle("hidden", which!=="solo");
  if(head) head.classList.toggle("hidden", which!=="pick");
  syncPageBack();   // 同上:第二層按返回要退回第一層,不是離開這一頁
}
/* 第二層的說明:難度文案直接讀 MJ16AI 的難度表,不另外硬編一份 */
function paintSoloHint(){
  const el=$("m16SoloHint"); if(!el) return;
  const L = MJ16AI.levelOf(Solo.level());
  const n = Solo.seats();
  el.innerHTML = "<b>"+L.emoji+" "+L.name+"</b>:"+esc(L.desc)+"<br>"+
    (n===4 ? "4 家用整副 <b>144 張</b>" : (n+" 家<b>去掉萬子</b>(108 張)"))+
    " · 你固定坐第一家。<br>"+
    "相互算台,<b>底 "+Solo.base()+" 台</b>;莊家胡牌或流局<b>連莊</b>(連 N 拉 N)。<br>"+
    "<span class=\"m16-warn\">🀄 "+esc(Solo.recText(Solo.level()))+"</span>";
}
/* 三段選擇列共用的「點一下亮起來」 */
function segPick(id, attr, fn){
  const seg = $(id); if(!seg) return;
  seg.addEventListener("click", e=>{
    const b = e.target.closest("button"); if(!b) return;
    fn(b.dataset[attr]);
    [...seg.children].forEach(x=>x.classList.toggle("on", x===b));
    paintSoloHint();
  });
}
function syncSoloSeg(){
  const set = (id, attr, val)=>{
    const seg=$(id); if(!seg) return;
    [...seg.children].forEach(b=>b.classList.toggle("on", String(b.dataset[attr])===String(val)));
  };
  set("m16LvSeg","lv",Solo.level());
  set("m16SeatSeg","seats",Solo.seats());
  set("m16SoloGoalSeg","goal",Solo.goal());
  set("m16SoloBaseSeg","base",Solo.base());
}

/* ---------- 盤面 ----------
   ★ 三個回呼都要分流到單機 / 連線。盤面本身不知道自己在哪一種模式(理由見 board.js 檔頭),
     所以「現在誰在管這一局」只有這裡知道。 */
M16B.mount({
  hostId:"m16Stage",
  onDiscard(t){ if(Solo.active()) Solo.onDiscard(t); else MP.onDiscard(t); },
  // 宣告聽牌(v1.67.0):點的那一張同時是「打出去的牌」—— 一個動作,沒有中間狀態
  onTing(t){ if(Solo.active()) Solo.onTing(t); else MP.onTing(t); },
  // 宣告視窗:在牌上換了一組(吃三四 ↔ 吃四五)→ ✔ 按鈕上的字要跟著換
  onClaimUI(){ if(Solo.active()) Solo.refreshActs(); else MP.refreshActs(); },
  // 點對手那一列:連線是傳表情給他,單機沒有對象 → 報一下他是誰
  onFoe(seat){
    if(Solo.active()){ Solo.onFoe(seat); return; }
    const id = MP.seatId(seat);
    openEmote(id || "all");
  }
});
// 盤面只知道座位號,名字由外面餵(單機用電腦的名字、連線用暱稱)
M16B.setNames(seat=> Solo.active() ? Solo.seatName(seat) : MP.seatName(seat));
// 台數同理(四家圍坐時畫在中央資訊盤)
M16B.setTai(seat=> Solo.active() ? Solo.seatTai(seat) : MP.taiOf(MP.seatId(seat)));

/* ---------- 進場選單 ---------- */
$("m16GoOnline").addEventListener("click",()=>MP.openConnect());
$("m16GoSolo").addEventListener("click",()=>{ syncSoloSeg(); paintSoloHint(); showHomeLayer("solo"); });
$("m16SoloCfgBack").addEventListener("click",()=>showHomeLayer("pick"));
segPick("m16LvSeg","lv",v=>Solo.setLevel(v));
segPick("m16SeatSeg","seats",v=>Solo.setSeats(v));
segPick("m16SoloGoalSeg","goal",v=>Solo.setGoal(v));
segPick("m16SoloBaseSeg","base",v=>Solo.setBase(v));
$("m16StartSolo").addEventListener("click",()=>{ markAudioArmed(); Sound.wake(); Solo.start(); });

/* ---------- 單機牌桌 ---------- */
$("m16SoloExit").addEventListener("click",()=>askSoloQuit());
/* 大牌桌:連線與單機各一顆鈕,同一份狀態(見 js/mahjong16/board.js 的 applyBig)。
   ⚠ 按完要 savePrefs():這是個人偏好,下次進牌桌要記得上一場是開著還是關著。
   ⚠ 兩顆鈕的字面 / .on 由 applyBig() 一起同步,這裡不要自己改 textContent。 */
["m16Big","m16SoloBig"].forEach(id=>{
  const b=$(id); if(b) b.addEventListener("click",()=>{ M16B.toggleBig(); savePrefs(); });
});
$("m16SoloAgain").addEventListener("click",()=>Solo.again());
$("m16SoloHome").addEventListener("click",()=>Solo.quit());
/* 離開確認沿用連線那張卡(#leaveVeil)—— 一整場打到一半退出,值得問一句。
   ⚠ 三顆按鈕是共用的,所以要依「現在是不是單機」分流(見下面的共用綁定)。 */
function askSoloQuit(){
  const t=$("leaveTitle"), m=$("leaveMsg"), b=$("leaveConfirm");
  if(t) t.textContent = "離開牌桌?";
  if(m) m.innerHTML = "這一場還沒打完,離開就<b>不算這場的台數</b>。";
  if(b) b.textContent = "離開牌桌";
  $("leaveVeil").classList.add("show");
}
function closeSoloQuit(){ $("leaveVeil").classList.remove("show"); }

/* ---------- 大廳設定 ---------- */
$("m16GoalSeg").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(b) MP.setGoal(b.dataset.goal);
});
$("m16BaseSeg").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(b) MP.setBase(b.dataset.base);
});
$("m16SecSeg").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(b) MP.setSec(b.dataset.sec);
});
/* ★★ 電腦補人那兩列(v2.7.0+2)—— 兩顆都是房間設定,MP 那邊自己擋「只有房主 / 只有大廳」。 */
$("m16BotSeg").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(b) MP.setBots(b.dataset.bots);
});
$("m16BotLvSeg").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(b) MP.setBotLv(b.dataset.botlv);
});
$("scoreSeg").addEventListener("click",e=>{ const b=e.target.closest("button"); if(b)MP.setScoreMode(b.dataset.score); });
$("wgMinus").addEventListener("click",()=>MP.setWinGoal(MP.winGoal()-1));
$("wgPlus").addEventListener("click",()=>MP.setWinGoal(MP.winGoal()+1));
$("resetScoreBtn").addEventListener("click",()=>MP.resetScores());

/* ---------- 設定裡的「玩法輔助」整組已經拿掉(v1.68.0) ----------
   曾經有兩顆:
     · 聽牌提醒(v1.66.0):系統偵測到你聽牌就唸「聽牌」+ 列出聽哪幾張。
       v1.67.0 改成**玩家主動宣告聽牌**之後拿掉 —— 宣告是規則動作,照吃 / 碰 / 槓一樣不給開關。
     · 聽牌提示(v1.66.0~v1.67.2):每張手牌角落顯示「打掉它之後聽幾張」。
   兩顆都是**替玩家算牌**,而這一頁的賣點正是「真的打麻將」;算牌本來就是玩家自己的事。
   ⚠ 規則層的 `MJT.tenpaiAfter()` / `tenpaiNow()` 不可以跟著刪 —— 宣告聽牌要靠它們
     算「哪幾張打掉會聽牌」與驗證宣告資格。 */

/* ---------- 設定:語音(這一頁專屬,兩列) ----------
   ① **喊牌語音**(v1.62.0):碰 / 吃 / 槓 / 胡 / 自摸 / 流局 / 聽牌 / 補花唸出來
   ② **報牌名**(v1.71.0 只有字牌 → v1.72.0 三段):打出去的牌唸出來,關掉 / 只有字牌 / 全部牌
   音檔都在 mp3/mj16/voice-*.wav。★ 刻意拆成兩件事(理由見 js/mahjong16/sfx.js 檔頭)。
   ★ 兩邊改完都**順手播一聲試聽** —— 這種設定看不出效果,不試聽的話使用者要真的打到那一手
     才知道有沒有生效(而且點擊本身就是使用者手勢,順便解鎖音訊)。 */
function syncM16Voice(){
  const b=$("m16SwVoice"); if(b) b.setAttribute("aria-checked", M16Sfx.voiceOn()?"true":"false");
  const seg=$("m16TileSeg");
  if(seg) [...seg.children].forEach(x=>x.classList.toggle("on", x.dataset.tv===M16Sfx.tileMode()));
}
$("m16SwVoice").addEventListener("click",()=>{
  M16Sfx.setVoice(!M16Sfx.voiceOn());
  savePrefs(); syncM16Voice();
  const on = M16Sfx.voiceOn();
  if(on){ markAudioArmed(); Sound.wake(); M16Sfx.say("pong"); }
  showToast(on?"喊牌語音:開":"喊牌語音:關",1200);
});
$("m16TileSeg").addEventListener("click", e=>{
  const b = e.target.closest("button"); if(!b) return;
  M16Sfx.setTileMode(b.dataset.tv);
  savePrefs(); syncM16Voice();
  const m = M16Sfx.tileMode();
  if(m !== "off"){
    markAudioArmed(); Sound.wake();
    /* ★ 這裡是使用者手勢,可以放心載 —— 而且**在大廳改設定時非載不可**:
       sfx 的 setTileMode 只在「已經預載過」時才自己補載(理由見那裡的註解),
       還沒進過牌桌的話這一段就是唯一會載音檔的地方,不載下面那句試聽會是無聲。 */
    M16Sfx.preload();
    /* ★ 試聽「全部牌」時故意唸**五筒**而不是字牌:只有數字牌聽得出這一段與「只有字牌」的差別
         (選了全部牌卻聽到「紅中」,根本不知道筒條萬到底有沒有生效)。
       ⚠ 而且要**晚一點**唸 —— 切到全部牌的那一刻 27 個筒條萬才開始載(setTileMode 會 preload),
         立刻 say 的話音檔還在飛、聽到的是無聲,使用者只會以為沒生效。 */
    setTimeout(()=>M16Sfx.say(m==="all" ? "tile-d5" : "tile-jz"), 400);
  }
  showToast(m==="off" ? "報牌名:關" : (m==="all" ? "報牌名:全部牌" : "報牌名:只有字牌"), 1200);
});

/* ---------- 設定:動畫特效(v2.4.0,js/mahjong16/fx.js)----------
   碰 / 槓 / 吃 / 聽牌的漢字、胡牌的全螢幕特寫、補花花瓣、流局薄霧。
   ★ 為什麼這一頁需要一顆開關(另外十三頁的動效都沒有):**同一位使用者在暗棋
     否決過兩次同類的做法** —— 浮出「吃掉 + 棋子名字」→「一點都不像是正式發行的
     遊戲」;改成震波 + 火花 + 亂飛 →「現在這樣也很糟,看起來太亂了」(notes/19)。
     喊牌大字是麻將這個牌類的主流語彙(雀魂 / 明星三缺一都有),所以預設開;
     但現場覺得吵要**當場關得掉**,不必等下一版。
   ⚠ 它只管慶祝那一層。摸牌滑入(v2.3.3)與落桌回彈是**操作手感**,不受它管 ——
     那兩個是「牌到位了」的訊號,關掉只會讓牌桌變得沒有回饋。
   ⚠ typeof 守衛同 adapter / solo 那兩處:混合快取下 fx.js 可能還沒到,
     而這一段在啟動路徑上。 */
function syncM16Fx(){
  const b = $("m16SwFx"); if(!b) return;
  const on = (typeof M16Fx !== "undefined") ? M16Fx.fxOn() : true;
  b.setAttribute("aria-checked", on ? "true" : "false");
}
/* ⚠⚠ 這一顆**一定要先問在不在**,不可以照抄上面 `$("m16SwVoice").addEventListener(…)`
   那種寫法(那些元素從第一版就在,而這一列是 v2.4.0 才加的):
   e2e 跑的是 mahjong16.html 的 **DOM 快照**(tools/t-mj16-*-dom.html,產生檔)——
   快照還沒重新產生時這裡就是 null,而 `null.addEventListener` 會**在啟動路徑上炸掉**
   → 後面的 `showScreen` / `bootReady` 全部不跑,症狀是「整頁的按鈕永遠灰著」,
   而且 e2e 會紅在一堆看起來毫不相關的地方(實測紅了 10 條,其中三條在「離開牌桌
   要把大牌桌脫掉」)。同一個道理:少一顆開關是小事,整頁起不來是大事。 */
const m16FxBtn = $("m16SwFx");
if(m16FxBtn) m16FxBtn.addEventListener("click",()=>{
  if(typeof M16Fx === "undefined") return;
  M16Fx.setFx(!M16Fx.fxOn());
  savePrefs(); syncM16Fx();
  const on = M16Fx.fxOn();
  /* ★ 順手示範一次(同喊牌語音那兩顆「改完就試聽」的理由):這種設定看不出效果,
     不當場演一次的話使用者要真的打到那一手才知道有沒有生效。
     ⚠ 只在**開**的時候演,而且用最輕的那一個(吃)—— 在設定頁跳一個「胡!」
       全螢幕特寫會嚇到人,而且它是 fixed 的、會蓋住設定面板本身。 */
  if(on) M16Fx.demo("chow");
  showToast(on ? "動畫特效:開" : "動畫特效:關", 1200);
});

/* ---------- 設定:聽牌後自動摸切(v1.119.0) ----------
   個人偏好,單機與連線共用一顆旗標(M16B.autoTingOn(),見 board.js 檔頭那段註解)。
   ⚠ 這裡只負責存偏好與同步開關樣子 —— 真正「輪到我、已宣告聽牌、沒得選就自動打」
     的判斷各自在 Solo.step() / MP 的 applyGame() 裡,兩邊都只讀這一顆旗標。 */
function syncM16AutoTing(){
  const b=$("m16SwAutoTing"); if(b) b.setAttribute("aria-checked", M16B.autoTingOn()?"true":"false");
}
$("m16SwAutoTing").addEventListener("click",()=>{
  M16B.setAutoTing(!M16B.autoTingOn());
  savePrefs(); syncM16AutoTing();
  showToast(M16B.autoTingOn()?"聽牌後自動摸切:開":"聽牌後自動摸切:關",1200);
  // 開的那一刻如果剛好就卡在「已經可以自動打」的那一手,順手踢一次,不必等下一手才生效
  if(Solo.active()) Solo.kickAutoTing(); else MP.kickAutoTing();
});

/* (v1.58.2:比分列 #m16Hud 已移除 —— 台數改顯示在房間框的玩家晶片上,
    點晶片傳表情那個入口是核心 renderPlayers() 自己綁的,這裡不必再接一次) */

/* ---------- 連線 / 房間 ---------- */
$("mpCreate").addEventListener("click",()=>MP.create($("mpName").value,$("mpRoomName").value));
$("mpScan").addEventListener("click",()=>MP.scanRooms());
$("mpName").addEventListener("change",savePrefs);
$("mpName").addEventListener("input",()=>$("mpName").classList.remove("needs-name"));
$("mpRoomName").addEventListener("keydown",e=>{ if(e.key==="Enter")MP.create($("mpName").value,$("mpRoomName").value); });
$("mpReadyBtn").addEventListener("click",()=>MP.toggleReady());
$("mpLeaveBtn").addEventListener("click",()=>MP.askLeave());
$("mpConnBack").addEventListener("click",()=>showScreen("home"));
$("leaveConfirm").addEventListener("click",()=>{ if(Solo.active()){ closeSoloQuit(); Solo.quit(); } else MP.confirmLeave(); });
$("leaveCancel").addEventListener("click",()=>{ if(Solo.active()) closeSoloQuit(); else MP.cancelLeave(); });
$("leaveVeil").addEventListener("click",e=>{
  if(e.target!==$("leaveVeil")) return;
  if(Solo.active()) closeSoloQuit(); else MP.cancelLeave();
});
$("kickConfirm").addEventListener("click",()=>MP.confirmKick());
$("kickCancel").addEventListener("click",()=>MP.cancelKick());
$("kickVeil").addEventListener("click",e=>{ if(e.target===$("kickVeil"))MP.cancelKick(); });

/* ---------- 結果卡 ---------- */
/* 續局中(打一圈 / 一將的中間局)這顆是「繼續」:不回大廳、直接標成準備好,
   全部人看完房主就開下一局 —— MP.seeDone() 回 true 就代表它接手了。
   最後一局 / 只打一局才是原本的「下一局」= 各自回大廳重新準備。 */
$("mpAgain").addEventListener("click",()=>{ if(!MP.seeDone()) MP.again(); });
$("mpLeaveWin").addEventListener("click",()=>MP.askLeave());
$("mpNewSeason").addEventListener("click",()=>{ MP.resetScores(); MP.again(); });
$("winPeek").addEventListener("click",peekBoard);
$("reopenWin").addEventListener("click",showResult);
let reactAt=0;
$("m16ReactRow").addEventListener("click",e=>{
  const b=e.target.closest("button"); if(!b)return;
  if(b.id==="winEmoteBtn"){ openEmote("all"); return; }
  const em=b.dataset.em; if(!em)return;
  const now=performance.now();
  if(now-reactAt<600)return;
  reactAt=now;
  markAudioArmed(); Sound.wake();
  MP.sendEmote("all",em);
  b.classList.remove("sent"); void b.offsetWidth; b.classList.add("sent");
});

/* ---------- 共用綁定 ---------- */
bindCommonUI();
bindPageBack({sub:"m16PickSolo", soloBack:()=>askSoloQuit()});  // 單機對局中先跳確認卡(這一頁的返回鈕就是這個行為)
bindAudioLifecycle();
registerSW();
paintVersion();
// 更新檢查:連線中或單機打到一半都不要重載(重載會把整場丟掉)
initUpdateCheck(()=>!MP.isOnline() && !Solo.playing());
initFullscreenKeep();

/* ---------- 啟動 ---------- */
buildSwatches();
loadPrefs();
Solo.loadOwn();
syncSettingsUI();
syncM16Voice();      // ⚠ loadPrefs() 之後才同步(偏好裡的喊牌語音開關要先讀進來)
syncM16AutoTing();   // 同上,聽牌後自動摸切的開關樣子也要等偏好讀進來才同步
syncM16Fx();         // 同上(v2.4.0):動畫特效那顆開關
syncSoloSeg();
showScreen("home");
autoJoinFromQuery(MP);
setTimeout(maybeShowInstallTip,1500);
/* ★ 一定要是最後一行:同步啟動都跑完了,按鈕才真的能按(見 bootReady 的註解)。
   ⚠ 漏掉這一行的下場是「這一頁的按鈕永遠灰著」—— tools/test-boot.js 在守。 */
bootReady();
