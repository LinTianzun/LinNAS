/* ============================================================ 音乐播放器 */
/* 播放模式:三态循环切换(列表播放 → 单曲循环 → 随机播放),替代原来的「随机」+「列表循环」两个按钮 */
const MUSIC_MODES = ["all", "one", "shuffle"];
const MUSIC_MODE_META = {
  all: { icon: "⥁", label: "列表播放", title: "列表播放(播完最后一首回到第一首)" },
  one: { icon: "⥂", label: "单曲循环", title: "单曲循环(当前这首反复播放)" },
  shuffle: { icon: "⤨", label: "随机播放", title: "随机播放(随机挑选下一首)" }
};
function savedMusicMode() {
  try { const m = localStorage.getItem("linnas_music_mode"); if (MUSIC_MODES.indexOf(m) >= 0) return m; } catch (e) {}
  return "all";
}
function musicIsShuffle() { return musicState.mode === "shuffle"; }
function musicIsRepeatOne() { return musicState.mode === "one"; }

const musicState = { list: [], index: -1, playing: false, miniClosed: false, mode: savedMusicMode(), filter: "", saveAt: 0, pendingPos: 0, favOnly: false, sleepMin: 0, sleepEnd: 0, sleepTimer: null };

/* ---- 自定义歌单(服务端 /api/music/playlists,按账号隔离) ----
   曲目以 path 为 key:歌单只是路径引用列表,不复制文件。
   mplaylist.current = null 表示「全部/收藏」维度;指向歌单 id 时列表只显示该歌单曲目。 */
const mplaylist = { items: [], current: null, loaded: false, inflight: null };

async function loadPlaylists(force) {
  if (mplaylist.loaded && !force) return mplaylist.items;
  // inflight 去重:多次快速进入音乐页只发一次 GET
  if (mplaylist.inflight) return mplaylist.inflight;
  mplaylist.inflight = (async () => {
    try {
      const r = await api("/api/music/playlists");
      mplaylist.items = (r && Array.isArray(r.playlists)) ? r.playlists : [];
      mplaylist.loaded = true;
    } catch (e) {
      // 歌单接口失败不影响听歌:静默置空,仅在强制刷新时提示
      mplaylist.items = [];
      if (force) toast("歌单加载失败: " + (e && e.message ? e.message : e));
    } finally {
      mplaylist.inflight = null;
    }
    return mplaylist.items;
  })();
  return mplaylist.inflight;
}

function playlistById(id) { return mplaylist.items.find((p) => p && p.id === id) || null; }

function playlistTracks(pl) { return (pl && Array.isArray(pl.items)) ? pl.items : []; }

// 新建歌单
async function createPlaylist(name, items) {
  const body = { name: name };
  if (items) body.items = items;
  const pl = await api("/api/music/playlists", { method: "POST", body });
  await loadPlaylists(true);
  return pl;
}
async function updatePlaylist(id, patch) {
  const body = Object.assign({ id: id }, patch || {});
  const pl = await api("/api/music/playlists", { method: "PUT", body });
  await loadPlaylists(true);
  return pl;
}
async function deletePlaylist(id) {
  await api("/api/music/playlists?id=" + enc(id), { method: "DELETE" });
  await loadPlaylists(true);
}

// 把一首歌加入歌单(path 为 key,重复加入无副作用)
async function addToPlaylist(id, track) {
  const pl = playlistById(id);
  if (!pl) { toast("歌单不存在"); return; }
  const items = playlistTracks(pl).slice();
  if (items.some((t) => t.path === track.path)) { toast("已在歌单「" + pl.name + "」中"); return; }
  items.push({ path: track.path, name: track.name, size: track.size || 0, modTime: track.modTime || 0 });
  try {
    await updatePlaylist(id, { items: items });
    toast("已加入「" + pl.name + "」(" + items.length + " 首)");
  } catch (e) { toast("加入歌单失败: " + (e && e.message ? e.message : e)); }
}

// 从当前选中的歌单里移出一首
async function removeFromPlaylist(id, path) {
  const pl = playlistById(id);
  if (!pl) return;
  const items = playlistTracks(pl).filter((t) => t && t.path !== path);
  if (items.length === playlistTracks(pl).length) return;
  try {
    await updatePlaylist(id, { items: items });
    toast("已从「" + pl.name + "」移出");
  } catch (e) { toast("移出失败: " + (e && e.message ? e.message : e)); }
}

// 歌单里的曲目若不在 musicState.list(本地媒体库)里,合并追加到末尾,
// 这样 playMusic(i)/musicStep() 继续按下标工作,不需要大改。
function mergePlaylistTracksIntoList() {
  const pl = playlistById(mplaylist.current);
  if (!pl) return;
  const known = new Set(musicState.list.map((t) => t.path));
  let changed = false;
  for (const t of playlistTracks(pl)) {
    if (!t || !t.path || known.has(t.path)) continue;
    musicState.list.push({ path: t.path, name: t.name || t.path.split("/").pop() || t.path, size: t.size || 0, modTime: t.modTime || 0 });
    changed = true;
  }
  if (changed) renderMusicList();
}

// 「加入歌单」弹出小菜单:列出用户歌单 + 新建入口,单选加入
let mplaylistMenuEl = null;
function closePlaylistMenu() {
  if (mplaylistMenuEl && mplaylistMenuEl.parentNode) mplaylistMenuEl.parentNode.removeChild(mplaylistMenuEl);
  mplaylistMenuEl = null;
  document.removeEventListener("pointerdown", mplaylistMenuOutside, true);
}
function mplaylistMenuOutside(ev) {
  if (mplaylistMenuEl && !mplaylistMenuEl.contains(ev.target)) closePlaylistMenu();
}
async function openPlaylistMenu(anchor, track) {
  if (mplaylistMenuEl) { closePlaylistMenu(); return; }
  await loadPlaylists(false);
  const menu = document.createElement("div");
  menu.className = "mplaylist-menu";
  const head = document.createElement("div");
  head.className = "mplaylist-menu-head";
  head.textContent = "加入歌单";
  menu.appendChild(head);
  const pls = mplaylist.items;
  if (!pls.length) {
    const tip = document.createElement("div");
    tip.className = "mplaylist-menu-tip";
    tip.textContent = "还没有歌单,先新建一个吧";
    menu.appendChild(tip);
  }
  for (const pl of pls) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mplaylist-menu-item";
    const nm = document.createElement("span"); nm.className = "mplaylist-menu-name"; nm.textContent = pl.name;
    const ct = document.createElement("span"); ct.className = "mplaylist-menu-count"; ct.textContent = playlistTracks(pl).length + " 首";
    b.appendChild(nm); b.appendChild(ct);
    b.onclick = async (ev) => {
      ev.stopPropagation();
      closePlaylistMenu();
      await addToPlaylist(pl.id, track);
      renderMusicList();
    };
    menu.appendChild(b);
  }
  const mk = document.createElement("button");
  mk.type = "button";
  mk.className = "mplaylist-menu-item mplaylist-menu-new";
  mk.textContent = "+ 新建歌单并加入";
  mk.onclick = async (ev) => {
    ev.stopPropagation();
    closePlaylistMenu();
    const name = await askInput("新建歌单", "", "歌单名称");
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) { toast("歌单名称不能为空"); return; }
    try {
      const pl = await createPlaylist(trimmed, [{ path: track.path, name: track.name, size: track.size || 0, modTime: track.modTime || 0 }]);
      toast("已创建「" + trimmed + "」并加入");
      renderPlaylistBar();
      if (pl && pl.id) { /* 保持当前筛选视图不变 */ }
    } catch (e) { toast("新建歌单失败: " + (e && e.message ? e.message : e)); }
    renderMusicList();
  };
  menu.appendChild(mk);
  document.body.appendChild(menu);
  mplaylistMenuEl = menu;
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth || 180;
  const h = menu.offsetHeight || 0;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
  menu.style.top = Math.max(8, r.top - h - 8) + "px";
  setTimeout(() => document.addEventListener("pointerdown", mplaylistMenuOutside, true), 0);
}

// 歌单栏 DOM:插在 .music-list-wrap 里 #music-chips 之前,只构建一次
let mplaylistBarBuilt = false;
function ensurePlaylistBar() {
  if (mplaylistBarBuilt) return;
  const chips = $("#music-chips");
  if (!chips || !chips.parentNode) return;
  const bar = document.createElement("div");
  bar.className = "mplaylist-bar";
  bar.id = "mplaylist-bar";

  const headRow = document.createElement("div");
  headRow.className = "mplaylist-head";
  const label = document.createElement("span");
  label.className = "mplaylist-label";
  label.textContent = "歌单";
  headRow.appendChild(label);
  const btnNew = document.createElement("button");
  btnNew.type = "button";
  btnNew.className = "btn small mplaylist-new";
  btnNew.id = "mplaylist-new";
  btnNew.innerHTML = svgIcon("plus") + "<span>新建歌单</span>";
  btnNew.onclick = async () => {
    const name = await askInput("新建歌单", "", "歌单名称");
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) { toast("歌单名称不能为空"); return; }
    try {
      await createPlaylist(trimmed);
      toast("已创建歌单「" + trimmed + "」");
      renderPlaylistBar();
    } catch (e) { toast("新建歌单失败: " + (e && e.message ? e.message : e)); }
  };
  headRow.appendChild(btnNew);
  bar.appendChild(headRow);

  // 歌单 chip 列表:「全部歌曲」「收藏」来自原有 #music-chips,这里只放用户歌单
  const row = document.createElement("div");
  row.className = "mplaylist-chips";
  row.id = "mplaylist-chips";
  bar.appendChild(row);

  // 选中歌单时出现:保存当前筛选结果 / 重命名 / 删除
  const tools = document.createElement("div");
  tools.className = "mplaylist-tools";
  tools.id = "mplaylist-tools";
  tools.hidden = true;

  const btnSave = document.createElement("button");
  btnSave.type = "button";
  btnSave.className = "btn small";
  btnSave.id = "mplaylist-save";
  btnSave.innerHTML = svgIcon("check") + "<span>保存当前筛选到歌单</span>";
  btnSave.title = "把当前列表(筛选后)的曲目覆盖写入该歌单";
  btnSave.onclick = async () => {
    const pl = playlistById(mplaylist.current);
    if (!pl) return;
    const tracks = musicCurrentViewTracks();
    if (!tracks.length) { toast("当前筛选结果为空,无法保存"); return; }
    try {
      await updatePlaylist(pl.id, { items: tracks.map((t) => ({ path: t.path, name: t.name, size: t.size || 0, modTime: t.modTime || 0 })) });
      toast("已保存 " + tracks.length + " 首到「" + pl.name + "」");
      renderPlaylistBar();
    } catch (e) { toast("保存歌单失败: " + (e && e.message ? e.message : e)); }
  };
  tools.appendChild(btnSave);

  const btnRename = document.createElement("button");
  btnRename.type = "button";
  btnRename.className = "btn small";
  btnRename.id = "mplaylist-rename";
  btnRename.innerHTML = svgIcon("edit") + "<span>重命名</span>";
  btnRename.onclick = async () => {
    const pl = playlistById(mplaylist.current);
    if (!pl) return;
    const name = await askInput("重命名歌单", pl.name, "歌单名称");
    if (name === null) return;
    const trimmed = name.trim();
    if (!trimmed) { toast("歌单名称不能为空"); return; }
    try {
      await updatePlaylist(pl.id, { name: trimmed });
      toast("已重命名为「" + trimmed + "」");
      renderPlaylistBar();
    } catch (e) { toast("重命名失败: " + (e && e.message ? e.message : e)); }
  };
  tools.appendChild(btnRename);

  const btnDel = document.createElement("button");
  btnDel.type = "button";
  btnDel.className = "btn small";
  btnDel.id = "mplaylist-delete";
  btnDel.innerHTML = svgIcon("trash") + "<span>删除歌单</span>";
  btnDel.onclick = async () => {
    const pl = playlistById(mplaylist.current);
    if (!pl) return;
    const ok = await askConfirm("删除歌单", `确定删除歌单「${pl.name}」?(不删除歌曲文件)`);
    if (!ok) return;
    try {
      await deletePlaylist(pl.id);
      if (mplaylist.current === pl.id) { mplaylist.current = null; musicState.favOnly = false; syncMusicChips(); }
      toast("已删除歌单");
      renderPlaylistBar();
      renderMusicList();
    } catch (e) { toast("删除歌单失败: " + (e && e.message ? e.message : e)); }
  };
  tools.appendChild(btnDel);
  bar.appendChild(tools);

  chips.parentNode.insertBefore(bar, chips);
  mplaylistBarBuilt = true;
}

// 「保存歌单」要写入的曲目 = 用户在当前视图里看到的歌。
// 歌单视图下保存 = 覆盖为该歌单(经文本筛选后)的曲目;非歌单视图 = 全部/收藏 + 文本筛选的结果。
function musicCurrentViewTracks() {
  const q = (musicState.filter || "").trim().toLowerCase();
  const favs = musicFavSet();
  let items = musicState.list;
  if (q) items = items.filter((it) => it.name.toLowerCase().includes(q));
  if (musicState.favOnly) items = items.filter((it) => favs.has(it.path));
  const curPl = playlistById(mplaylist.current);
  if (curPl) {
    // 歌单视图:歌单里的曲目顺序就是权威顺序(path 为 key)
    const wanted = playlistTracks(curPl).map((t) => t.path);
    const byPath = new Map(items.map((it) => [it.path, it]));
    items = wanted.map((p) => byPath.get(p)).filter(Boolean);
  }
  return items;
}

// 同步「全部/收藏」两个原生 chip 的选中态(歌单选中时两个都不亮)
function syncMusicChips() {
  document.querySelectorAll("#music-chips .music-chip").forEach((c) => {
    const isAll = c.dataset.fav === "0";
    const on = !mplaylist.current && ((musicState.favOnly && !isAll) || (!musicState.favOnly && isAll));
    c.classList.toggle("on", on);
  });
}

function renderPlaylistBar() {
  const row = $("#mplaylist-chips");
  const tools = $("#mplaylist-tools");
  if (!row) return;
  row.innerHTML = "";
  const pls = mplaylist.items;
  if (!pls.length) {
    const tip = document.createElement("span");
    tip.className = "mplaylist-tip";
    tip.textContent = "还没有歌单,点「新建歌单」创建,再把喜欢的歌加进来";
    row.appendChild(tip);
  }
  for (const pl of pls) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "mplaylist-chip" + (mplaylist.current === pl.id ? " on" : "");
    const nm = document.createElement("span"); nm.className = "mplaylist-chip-name"; nm.textContent = pl.name;
    const ct = document.createElement("span"); ct.className = "mplaylist-chip-count"; ct.textContent = playlistTracks(pl).length;
    chip.appendChild(nm); chip.appendChild(ct);
    chip.title = "查看歌单「" + pl.name + "」(" + playlistTracks(pl).length + " 首)";
    chip.onclick = () => {
      mplaylist.current = (mplaylist.current === pl.id) ? null : pl.id;
      // 进入歌单视图时关闭收藏筛选,保持筛选维度唯一,避免两个条件叠加让人困惑
      if (mplaylist.current) musicState.favOnly = false;
      syncMusicChips();
      mergePlaylistTracksIntoList();
      renderMusicList();
    };
    row.appendChild(chip);
  }
  if (tools) {
    const hasCur = !!playlistById(mplaylist.current);
    tools.hidden = !hasCur;
    if (hasCur) {
      const pl = playlistById(mplaylist.current);
      tools.dataset.name = pl.name;
    }
  }
}

// 进入音乐页时调用:构建 DOM + 拉取歌单(失败不阻塞)
function initPlaylistsUI() {
  ensurePlaylistBar();
  loadPlaylists(false).then(() => { renderPlaylistBar(); if (mplaylist.current) mergePlaylistTracksIntoList(); renderMusicList(); });
}

function fmtClock(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}
function musicAudio() { return $("#music-audio"); }

/* ---- 音量:记忆 + 百分比 + 静音 ---- */
function savedMusicVolume() {
  try { const v = parseFloat(localStorage.getItem("linnas_music_vol")); if (isFinite(v)) return Math.min(1, Math.max(0, v)); } catch (e) {}
  return 0.7;
}
function applyMusicVolume() {
  const a = musicAudio();
  const v = savedMusicVolume();
  if (a) a.volume = v;
  const mv = $("#music-vol"); if (mv) mv.value = String(v);
  const pct = $("#music-vol-pct"); if (pct) pct.textContent = Math.round(v * 100) + "%";
  const mb = $("#music-mute");
  if (mb) {
    const m = !!(a && a.muted);
    mb.classList.toggle("on", m);
    mb.textContent = m ? "🔇" : "🔊";
    mb.title = m ? "取消静音" : "静音";
    mb.setAttribute("aria-label", mb.title);
    mb.setAttribute("aria-pressed", m ? "true" : "false");
  }
}
/* ---- 收藏(localStorage 持久化) ---- */
function musicFavSet() {
  try { const arr = JSON.parse(localStorage.getItem("linnas_music_favs") || "[]"); return new Set(Array.isArray(arr) ? arr : []); } catch (e) { return new Set(); }
}
function toggleMusicFav(path) {
  const s = musicFavSet();
  if (s.has(path)) s.delete(path); else s.add(path);
  try { localStorage.setItem("linnas_music_favs", JSON.stringify([...s])); } catch (e) {}
  renderMusicList();
}
/* ---- 睡眠定时(到点暂停播放;按钮旁显示剩余时间,支持自定义分钟) ---- */
function renderSleepLeft() {
  const chip = $("#music-sleep-left");
  const sl = $("#music-sleep");
  if (musicState.sleepMin > 0 && musicState.sleepEnd > 0) {
    const left = Math.max(0, musicState.sleepEnd - Date.now());
    const text = "🌙 " + fmtClock(left / 1000);
    if (chip) { chip.hidden = false; chip.textContent = text; chip.title = "睡眠定时剩余 " + fmtClock(left / 1000) + "(点击可修改)"; }
    if (sl) { sl.title = "睡眠定时:" + fmtClock(left / 1000) + " 后暂停(点击修改)"; sl.setAttribute("aria-label", sl.title); }
  } else {
    if (chip) { chip.hidden = true; chip.textContent = ""; }
    if (sl) { sl.title = "睡眠定时:关(点击设置)"; sl.setAttribute("aria-label", sl.title); }
  }
}
function setSleepTimer(min) {
  min = Math.max(0, Math.floor(Number(min) || 0));
  musicState.sleepMin = min;
  if (musicState.sleepTimer) { clearInterval(musicState.sleepTimer); musicState.sleepTimer = null; }
  musicState.sleepEnd = min > 0 ? Date.now() + min * 60000 : 0;
  if (min > 0) {
    musicState.sleepTimer = setInterval(() => {
      const left = musicState.sleepEnd - Date.now();
      if (left <= 0) {
        clearInterval(musicState.sleepTimer); musicState.sleepTimer = null;
        const a = musicAudio(); if (a) a.pause();
        setMusicPlaying(false);
        musicState.sleepMin = 0; musicState.sleepEnd = 0;
        syncMusicToggles();
        toast("睡眠定时:已暂停播放");
        return;
      }
      renderSleepLeft();
    }, 1000);
    toast("睡眠定时:" + min + " 分钟后暂停播放");
  } else {
    toast("睡眠定时:已关闭");
  }
  renderSleepLeft();
  syncMusicToggles();
}

/* 睡眠定时下拉菜单:预设 + 自定义 */
let sleepMenuEl = null;
function closeSleepMenu() {
  if (sleepMenuEl && sleepMenuEl.parentNode) sleepMenuEl.parentNode.removeChild(sleepMenuEl);
  sleepMenuEl = null;
  document.removeEventListener("pointerdown", sleepMenuOutside, true);
}
function sleepMenuOutside(ev) {
  if (sleepMenuEl && !sleepMenuEl.contains(ev.target)) closeSleepMenu();
}
function openSleepMenu(anchor) {
  if (sleepMenuEl) { closeSleepMenu(); return; }
  const menu = document.createElement("div");
  menu.className = "music-sleep-menu";
  const opts = [[15, "15 分钟"], [30, "30 分钟"], [45, "45 分钟"], [60, "60 分钟"], ["custom", "自定义…"], [0, "关闭定时"]];
  opts.forEach(([v, label]) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "msm-item" + (v !== "custom" && v !== 0 && v === musicState.sleepMin ? " on" : "");
    b.textContent = label;
    b.onclick = async (ev) => {
      ev.stopPropagation();
      closeSleepMenu();
      if (v === "custom") {
        const s = await askInput("自定义睡眠定时", String(musicState.sleepMin || 30), "分钟数(1-600)");
        if (s === null) return;
        const n = parseInt(s, 10);
        if (!isFinite(n) || n <= 0 || n > 600) { toast("请输入 1-600 之间的分钟数"); return; }
        setSleepTimer(n);
        return;
      }
      setSleepTimer(v);
    };
    menu.appendChild(b);
  });
  document.body.appendChild(menu);
  sleepMenuEl = menu;
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth || 132;
  const h = menu.offsetHeight || 0;
  menu.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
  menu.style.top = Math.max(8, r.top - h - 8) + "px";
  setTimeout(() => document.addEventListener("pointerdown", sleepMenuOutside, true), 0);
}

/* 唱片旋转交给 CSS 动画(停播就移除 class,避免每帧改 DOM) */
function startRotation() { const disc = $("#music-disc"); if (disc) disc.classList.add("spinning"); }
function stopRotation() { const disc = $("#music-disc"); if (disc) disc.classList.remove("spinning"); }

function setMusicPlaying(playing) {
  musicState.playing = playing;
  if (playing) musicState.miniClosed = false;
  const btn = $("#music-play");
  if (btn) btn.innerHTML = svgIcon(playing ? "pause" : "play");
  if (playing) startRotation(); else stopRotation();
  const eq = $("#music-eq"); if (eq) eq.classList.toggle("on", playing);
  const mini = $("#mini-player"); if (mini) mini.classList.toggle("playing", playing); // 呼吸灯签名(spec §8)
  const cur = $("#music-list li.playing .ml-idx");
  if (cur) cur.textContent = (playing && musicState.index >= 0) ? "♪" : String(musicState.index + 1);
  updateMiniPlayer();
}

/* ---- 右下角迷你播放器 ---- */
function updateMiniPlayer() {
  const box = $("#mini-player");
  if (!box) return;
  const it = musicState.list[musicState.index];
  const show = !!it && state.view !== "music" && !musicState.miniClosed;
  box.hidden = !show;
  if (!show) return;
  const t = $("#mp-title");
  if (t) t.textContent = it.name.replace(/\.[^.]+$/, "");
  const pb = $("#mp-play");
  if (pb) pb.innerHTML = svgIcon(musicState.playing ? "pause" : "play");
  const a = musicAudio();
  const bar = $("#mp-progress");
  const dur = a && isFinite(a.duration) ? a.duration : 0;
  const cur = a ? (a.currentTime || 0) : 0;
  if (bar && dur > 0) bar.style.width = ((cur / dur) * 100).toFixed(2) + "%";
  const mt = $("#mp-time");
  if (mt) mt.textContent = fmtClock(cur) + " / " + fmtClock(dur);
}

async function loadMusic() {
  const ul = $("#music-list");
  if (ul) ul.innerHTML = '<li class="music-empty">加载中…</li>';
  applyMusicVolume();
  try {
    const items = await api("/api/media?type=audio&sort=name&limit=500&offset=0");
    musicState.list = items || [];
    renderMusicList();
  } catch (e) {
    if (ul) ul.innerHTML = '<li class="music-empty">加载失败: ' + e.message + '</li>';
  }
}

function renderMusicList() {
  const ul = $("#music-list");
  if (!ul) return;
  ensurePlaylistBar();
  const q = (musicState.filter || "").trim().toLowerCase();
  const favs = musicFavSet();
  const curPl = playlistById(mplaylist.current);
  let items = q ? musicState.list.filter((it) => it.name.toLowerCase().includes(q)) : musicState.list;
  if (musicState.favOnly) items = items.filter((it) => favs.has(it.path));
  if (curPl) {
    // 歌单视图:按歌单里的 path 顺序取曲目(path 为 key,不依赖数组顺序)
    const wanted = playlistTracks(curPl).map((t) => t.path);
    const byPath = new Map(items.map((it) => [it.path, it]));
    items = wanted.map((p) => byPath.get(p)).filter(Boolean);
  }
  const favCount = musicState.list.filter((it) => favs.has(it.path)).length;
  const fc = $("#music-fav-count"); if (fc) fc.textContent = favCount ? "(" + favCount + ")" : "";
  const cnt = $("#music-count");
  if (cnt) {
    let txt = "";
    if (musicState.list.length) {
      const scope = curPl ? "「" + curPl.name + "」" : (musicState.favOnly ? "收藏" : "");
      txt = (q || musicState.favOnly || curPl) ? items.length + " / " + musicState.list.length + " 首" : musicState.list.length + " 首";
      if (scope) txt = scope + " · " + txt;
    }
    cnt.textContent = txt;
  }
  ul.innerHTML = "";
  if (!items.length) {
    ul.innerHTML = '<li class="music-empty">' +
      (curPl ? "该歌单还没有歌曲(从「全部歌曲」里点 ➕ 加入)"
        : musicState.favOnly ? "还没有收藏的歌曲（点列表右侧 ♥ 即可收藏）" : musicState.list.length ? "没有匹配的歌名" : "暂无音乐文件(索引建好后才有)") + "</li>";
    return;
  }
  items.forEach((it) => {
    const i = musicState.list.indexOf(it);
    const li = document.createElement("li");
    if (i === musicState.index) li.className = "playing";
    li.innerHTML = '<span class="ml-idx"></span><span class="ml-main"><span class="ml-name"></span><span class="ml-sub"></span></span><span class="ml-ext"></span><span class="ml-ops"></span><span class="ml-fav" title="收藏 / 取消收藏">♥</span>';
    li.querySelector(".ml-idx").textContent = (i === musicState.index && musicState.playing) ? "♪" : String(i + 1);
    li.querySelector(".ml-name").textContent = it.name.replace(/\.[^.]+$/, "");
    li.querySelector(".ml-sub").textContent = fmtSize(it.size) + (it.modTime ? " · " + fmtTime(it.modTime) : "");
    const ext = (it.name.match(/\.([^.]+)$/) || [, ""])[1].toUpperCase();
    li.querySelector(".ml-ext").textContent = ext;
    // 「加入歌单」入口:每首歌都有一个,弹出歌单单选菜单
    const ops = li.querySelector(".ml-ops");
    const addBtn = document.createElement("span");
    addBtn.className = "ml-add";
    addBtn.title = "加入歌单";
    addBtn.setAttribute("aria-label", "加入歌单");
    addBtn.textContent = "➕";
    addBtn.onclick = (ev) => { ev.stopPropagation(); openPlaylistMenu(addBtn, it); };
    ops.appendChild(addBtn);
    if (curPl) {
      // 歌单视图才显示「移出歌单」,避免「全部歌曲」里误删
      const rmBtn = document.createElement("span");
      rmBtn.className = "ml-remove";
      rmBtn.title = "移出歌单「" + curPl.name + "」";
      rmBtn.setAttribute("aria-label", rmBtn.title);
      rmBtn.textContent = "➖";
      rmBtn.onclick = async (ev) => {
        ev.stopPropagation();
        await removeFromPlaylist(curPl.id, it.path);
        renderPlaylistBar();
        renderMusicList();
      };
      ops.appendChild(rmBtn);
    }
    const favEl = li.querySelector(".ml-fav");
    favEl.classList.toggle("on", favs.has(it.path));
    favEl.onclick = (ev) => { ev.stopPropagation(); toggleMusicFav(it.path); };
    li.title = it.name;
    li.onclick = () => playMusic(i);
    ul.appendChild(li);
  });
  const cur = ul.querySelector("li.playing");
  if (cur) { try { cur.scrollIntoView({ block: "nearest" }); } catch (e) {} }
}

function initMusicTrack() {
  const it = musicState.list[musicState.index];
  if (!it) return;
  const a = musicAudio();
  $("#music-title").textContent = it.name.replace(/\.[^.]+$/, "");
  let artist = (it.path || "").replace(/\/[^/]*$/, "");
  if (/^\/[^/]*$/.test(artist)) artist = ""; // 库根目录不显示为歌手
  $("#music-artist").textContent = artist;
  a.src = apiUrl("/api/raw?vpath=" + enc(it.path));
  // 音量(记忆) + 上次播放位置(记忆,>3s 才续播)
  applyMusicVolume();
  musicState.pendingPos = 0;
  try { const p = parseFloat(localStorage.getItem("linnas_mpos:" + it.path) || ""); if (isFinite(p) && p > 3) musicState.pendingPos = p; } catch (e) {}
  const seek = $("#music-seek");
  seek.max = "100"; seek.value = 0;
  $("#music-cur").textContent = "0:00";
  $("#music-dur").textContent = "0:00";
  renderMusicList();
  updateMiniPlayer();
}

async function playMusic(i) {
  musicState.index = i;
  initMusicTrack();
  const a = musicAudio();
  try { await a.play(); setMusicPlaying(true); }
  catch (e) { setMusicPlaying(false); toast("无法播放: " + (e && e.message ? e.message : e)); }
}

function toggleMusic() {
  const a = musicAudio();
  if (!musicState.list.length) { loadMusic(); return; }
  if (musicState.index < 0) { playMusic(0); return; }
  if (a.paused) { a.play().then(() => setMusicPlaying(true)).catch((e) => toast("无法播放: " + e.message)); }
  else { a.pause(); setMusicPlaying(false); }
}

function musicStep(delta) {
  const n = musicState.list.length;
  if (!n) return;
  if (musicIsShuffle() && n > 1 && delta > 0) {
    let k = musicState.index;
    for (let t = 0; t < 8; t++) { const r = Math.floor(Math.random() * n); if (r !== musicState.index) { k = r; break; } }
    if (k === musicState.index) k = (musicState.index + 1) % n;
    playMusic(k);
    return;
  }
  playMusic((musicState.index + delta + n) % n);
}

/* 播放模式 / 睡眠定时 / 音量 / 筛选 状态与按钮同步 */
function syncMusicToggles() {
  const md = $("#music-mode");
  if (md) {
    const meta = MUSIC_MODE_META[musicState.mode] || MUSIC_MODE_META.all;
    md.textContent = meta.icon;
    md.dataset.mode = musicState.mode;
    md.classList.toggle("on", musicState.mode !== "all");
    md.setAttribute("aria-pressed", musicState.mode !== "all" ? "true" : "false");
    md.title = meta.title + "(点击切换:列表播放 → 单曲循环 → 随机播放)";
    md.setAttribute("aria-label", md.title);
  }
  const sl = $("#music-sleep");
  if (sl) {
    const on = musicState.sleepMin > 0;
    sl.classList.toggle("on", on);
    sl.setAttribute("aria-pressed", on ? "true" : "false");
  }
  renderSleepLeft();
}
function refreshMusicPos() {
  const a = musicAudio();
  if (!a || !isFinite(a.duration)) return;
  $("#music-cur").textContent = fmtClock(a.currentTime);
  $("#music-seek").value = String(a.currentTime || 0);
  try {
    const now = Date.now();
    if (now - musicState.saveAt > 3000) {
      musicState.saveAt = now;
      const it = musicState.list[musicState.index];
      if (it && a.currentTime > 0) localStorage.setItem("linnas_mpos:" + it.path, String(a.currentTime));
    }
  } catch (e) {}
}

$("#btn-music").onclick = () => { showMusic(); applyMusicVolume(); initPlaylistsUI(); loadMusic(); };
$("#music-play").onclick = toggleMusic;
$("#music-prev").onclick = () => musicStep(-1);
$("#music-next").onclick = () => musicStep(1);
/* 迷你播放器控件 */
$("#mp-prev").onclick = () => musicStep(-1);
$("#mp-play").onclick = () => toggleMusic();
$("#mp-next").onclick = () => musicStep(1);
$("#mp-close").onclick = () => { const a = musicAudio(); if (a) a.pause(); setMusicPlaying(false); musicState.miniClosed = true; updateMiniPlayer(); };
$("#mp-disc").onclick = () => { showMusic(); initPlaylistsUI(); loadMusic(); };

/* 媒体库里的音乐:点击即在音乐播放器中后台播放 */
async function playMediaAudio(it) {
  if (!musicState.list.length) await loadMusic();
  let idx = musicState.list.findIndex((x) => x.path === it.path);
  if (idx < 0) { musicState.list.push(it); idx = musicState.list.length - 1; renderMusicList(); }
  musicState.miniClosed = false;
  playMusic(idx);
}
(function bindMusicAudio() {
  const a = $("#music-audio");
  if (!a) return;
  a.addEventListener("loadedmetadata", () => {
    const d = isFinite(a.duration) ? a.duration : 0;
    $("#music-seek").max = String(d || 100);
    $("#music-dur").textContent = fmtClock(d);
    if (musicState.pendingPos > 0 && d > 0 && musicState.pendingPos < d - 3) {
      try { a.currentTime = musicState.pendingPos; } catch (e) {}
    }
    musicState.pendingPos = 0;
    updateMiniPlayer();
  });
  a.addEventListener("timeupdate", () => {
    if (!a.paused) refreshMusicPos();
    if (!$("#mini-player").hidden) updateMiniPlayer();
  });
  a.addEventListener("ended", () => {
    if (musicIsRepeatOne()) { try { a.currentTime = 0; } catch (e) {} a.play().catch(() => {}); return; }
    const n = musicState.list.length;
    if (musicIsShuffle() && n > 1) { musicStep(1); return; }
    if (musicState.index < n - 1) { musicStep(1); return; }
    if (musicState.mode === "all" && n > 0) { playMusic(0); return; }
    setMusicPlaying(false);
  });
  a.addEventListener("play", () => setMusicPlaying(true));
  a.addEventListener("pause", () => setMusicPlaying(false));
})();
(function bindMusicSeek() {
  const seek = $("#music-seek");
  if (!seek) return;
  seek.addEventListener("input", () => {
    const a = musicAudio();
    if (isFinite(a.duration)) $("#music-cur").textContent = fmtClock(seek.value);
  });
  seek.addEventListener("change", () => {
    const a = musicAudio();
    const t = parseFloat(seek.value) || 0;
    if (isFinite(a.duration)) a.currentTime = t;
    if (musicState.playing) a.play().catch(() => {});
  });
})();
window.addEventListener("beforeunload", () => stopRotation());

/* 播放模式 / 音量 / 筛选 / 睡眠定时 / 迷你播放器拖动进度 / 音乐页快捷键 */
(function bindMusicExtras() {
  const mode = $("#music-mode"), vol = $("#music-vol"), filter = $("#music-filter");
  if (mode) mode.onclick = () => {
    musicState.mode = MUSIC_MODES[(MUSIC_MODES.indexOf(musicState.mode) + 1) % MUSIC_MODES.length];
    try { localStorage.setItem("linnas_music_mode", musicState.mode); } catch (e) {}
    syncMusicToggles();
    toast("播放模式:" + MUSIC_MODE_META[musicState.mode].label);
  };
  if (vol) vol.oninput = () => {
    const a = musicAudio(); const v = parseFloat(vol.value);
    if (a) a.volume = isFinite(v) ? Math.min(1, Math.max(0, v)) : 1;
    const pct = $("#music-vol-pct"); if (pct) pct.textContent = Math.round((isFinite(v) ? v : 1) * 100) + "%";
    try { localStorage.setItem("linnas_music_vol", String(isFinite(v) ? v : 1)); } catch (e) {}
  };
  const mute = $("#music-mute");
  if (mute) mute.onclick = () => { const a = musicAudio(); if (a) a.muted = !a.muted; applyMusicVolume(); };
  const sleep = $("#music-sleep");
  if (sleep) sleep.onclick = (ev) => { ev.stopPropagation(); openSleepMenu(sleep); };
  document.querySelectorAll("#music-chips .music-chip").forEach((chip) => {
    chip.onclick = () => {
      musicState.favOnly = chip.dataset.fav === "1";
      // 点「全部歌曲 / 收藏」即退出歌单视图:筛选维度只能有一个,避免条件叠加
      mplaylist.current = null;
      syncMusicChips();
      renderPlaylistBar();
      renderMusicList();
    };
  });
  applyMusicVolume();
  if (filter) filter.oninput = () => { musicState.filter = filter.value; renderMusicList(); };
  syncMusicToggles();

  // 迷你播放器:点击/拖动进度条跳转
  const bar = $("#mp-bar");
  if (bar) {
    const seekTo = (ev) => {
      const a = musicAudio();
      if (!a || !isFinite(a.duration) || a.duration <= 0) return;
      const r = bar.getBoundingClientRect();
      const ratio = Math.min(Math.max((ev.clientX - r.left) / Math.max(1, r.width), 0), 1);
      try { a.currentTime = ratio * a.duration; } catch (e) {}
      updateMiniPlayer();
    };
    bar.addEventListener("pointerdown", (ev) => {
      ev.preventDefault();
      try { bar.setPointerCapture(ev.pointerId); } catch (e) {}
      seekTo(ev);
      const mv = (e2) => seekTo(e2);
      const up = () => { bar.removeEventListener("pointermove", mv); bar.removeEventListener("pointerup", up); };
      bar.addEventListener("pointermove", mv);
      bar.addEventListener("pointerup", up);
    });
  }

  // 音乐视图快捷键:空格播放/暂停,←/→ ±5 秒
  document.addEventListener("keydown", (e) => {
    if (state.view !== "music") return;
    if (!$("#player-modal").hidden || document.querySelector("dialog[open]")) return;
    const t = e.target;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const a = musicAudio();
    if (!a) return;
    if (e.code === "Space") { e.preventDefault(); toggleMusic(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); try { a.currentTime = Math.max(0, (a.currentTime || 0) - 5); } catch (er) {} }
    else if (e.key === "ArrowRight") { e.preventDefault(); try { a.currentTime = Math.min(a.duration || 1e9, (a.currentTime || 0) + 5); } catch (er) {} }
  });
})();

