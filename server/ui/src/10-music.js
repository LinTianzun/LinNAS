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
    if (sl) sl.title = "睡眠定时:" + fmtClock(left / 1000) + " 后暂停(点击修改)";
  } else {
    if (chip) { chip.hidden = true; chip.textContent = ""; }
    if (sl) sl.title = "睡眠定时:关(点击设置)";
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
  const q = (musicState.filter || "").trim().toLowerCase();
  const favs = musicFavSet();
  let items = q ? musicState.list.filter((it) => it.name.toLowerCase().includes(q)) : musicState.list;
  if (musicState.favOnly) items = items.filter((it) => favs.has(it.path));
  const favCount = musicState.list.filter((it) => favs.has(it.path)).length;
  const fc = $("#music-fav-count"); if (fc) fc.textContent = favCount ? "(" + favCount + ")" : "";
  $("#music-count").textContent = musicState.list.length
    ? (q || musicState.favOnly ? items.length + " / " + musicState.list.length + " 首" : musicState.list.length + " 首") : "";
  ul.innerHTML = "";
  if (!items.length) {
    ul.innerHTML = '<li class="music-empty">' +
      (musicState.favOnly ? "还没有收藏的歌曲（点列表右侧 ♥ 即可收藏）" : musicState.list.length ? "没有匹配的歌名" : "暂无音乐文件(索引建好后才有)") + "</li>";
    return;
  }
  items.forEach((it) => {
    const i = musicState.list.indexOf(it);
    const li = document.createElement("li");
    if (i === musicState.index) li.className = "playing";
    li.innerHTML = '<span class="ml-idx"></span><span class="ml-main"><span class="ml-name"></span><span class="ml-sub"></span></span><span class="ml-ext"></span><span class="ml-fav" title="收藏 / 取消收藏">♥</span>';
    li.querySelector(".ml-idx").textContent = (i === musicState.index && musicState.playing) ? "♪" : String(i + 1);
    li.querySelector(".ml-name").textContent = it.name.replace(/\.[^.]+$/, "");
    li.querySelector(".ml-sub").textContent = fmtSize(it.size) + (it.modTime ? " · " + fmtTime(it.modTime) : "");
    const ext = (it.name.match(/\.([^.]+)$/) || [, ""])[1].toUpperCase();
    li.querySelector(".ml-ext").textContent = ext;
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

$("#btn-music").onclick = () => { showMusic(); applyMusicVolume(); loadMusic(); };
$("#music-play").onclick = toggleMusic;
$("#music-prev").onclick = () => musicStep(-1);
$("#music-next").onclick = () => musicStep(1);
/* 迷你播放器控件 */
$("#mp-prev").onclick = () => musicStep(-1);
$("#mp-play").onclick = () => toggleMusic();
$("#mp-next").onclick = () => musicStep(1);
$("#mp-close").onclick = () => { const a = musicAudio(); if (a) a.pause(); setMusicPlaying(false); musicState.miniClosed = true; updateMiniPlayer(); };
$("#mp-disc").onclick = () => { showMusic(); loadMusic(); };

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
      document.querySelectorAll("#music-chips .music-chip").forEach((c) => c.classList.toggle("on", c === chip));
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

