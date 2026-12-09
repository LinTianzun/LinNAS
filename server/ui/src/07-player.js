/* ============================================================ 预览 / 播放器 */
let curPlay = { key: "", kind: "", el: null, vp: "" };
state.playlist = state.playlist || [];
state.playIndex = -1;
state.subTracks = [];
state.subIdx = -1;
state.playlistOpen = false;

function srcForItem(it) {
  return it.kind === "video" ? apiUrl("/api/stream?vpath=" + enc(it.vp)) : apiUrl("/api/raw?vpath=" + enc(it.vp));
}

function buildPlaylist(kind, vp) {
  state.playlist = [];
  state.playlistOpen = false;
  // 视频/音频混合成播放列表;图片单独成组,支持同组内上一张/下一张。
  if (kind === "video" || kind === "audio" || kind === "image") {
    const match = kind === "image"
      ? (k) => k === "image"
      : (k) => k === "video" || k === "audio";
    let items = [];
    if (state.view === "media") {
      items = state.mediaItems.filter((x) => match(x.kind)).map((x) => ({ kind: x.kind, vp: x.path, name: x.name }));
    } else if (state.view === "search") {
      items = state.searchResults.filter((x) => match(x.kind)).map((x) => ({ kind: x.kind, vp: x.path, name: x.name }));
    } else {
      const base = state.curPath.replace(/\/$/, "");
      items = state.entries.filter((e) => !e.isDir).map((e) => ({ kind: kindOf(e.name), vp: base + "/" + e.name, name: e.name })).filter((x) => match(x.kind));
    }
    if (items.length) {
      const i = items.findIndex((x) => x.vp === vp);
      state.playlist = i >= 0 ? items : [{ kind, vp, name: vp.split("/").pop() }];
    }
  }
  if (!state.playlist.length) state.playlist = [{ kind, vp, name: vp.split("/").pop() }];
}

function openPreview(kind, vp, name) {
  buildPlaylist(kind, vp);
  let idx = state.playlist.findIndex((x) => x.vp === vp);
  if (idx < 0) idx = 0;
  playItem(idx, name);
}

function playItem(idx, overrideName) {
  const it = state.playlist[idx];
  if (!it) return;
  state.playIndex = idx;
  openPreviewSrc(it.kind, srcForItem(it), overrideName || it.name, "vp:" + it.vp, it.vp);
}

let playbackLastPost = 0;
// 跨设备播放进度：服务端只接受虚拟路径（/libN/...），本地/离线播放不参与同步。
async function fetchPlayback(vp) {
  if (!vp || !String(vp).startsWith("/")) return null;
  try { return await api("/api/playback?vpath=" + enc(vp)); } catch (e) { return null; }
}
function postPlayback(vp, position, duration, force) {
  if (!vp || !String(vp).startsWith("/") || !(duration > 0) || !(position >= 0)) return;
  const now = Date.now();
  if (!force && now - playbackLastPost < 10000) return;
  playbackLastPost = now;
  api("/api/playback", { method: "POST", body: { vpath: vp, position, duration } }).catch(() => {});
}

function openPreviewSrc(kind, src, name, key, vp) {
  if (!vp) { state.playlist = [{ kind, vp: "", name }]; state.playIndex = 0; state.playlistOpen = false; }
  const modal = $("#player-modal");
  const v = $("#player-video"), a = $("#player-audio"), img = $("#player-img");
  v.pause(); a.pause();
  v.removeAttribute("src"); a.removeAttribute("src"); img.removeAttribute("src");
  v.querySelectorAll("track").forEach((t) => t.remove());
  v.hidden = true; a.hidden = true; img.hidden = true;
  curPlay = { key: key || src, kind, el: null, vp: vp || "" };
  if (kind === "video") { v.src = src; v.hidden = false; curPlay.el = v; }
  else if (kind === "audio") { a.src = src; a.hidden = false; curPlay.el = a; }
  else { img.src = src; img.hidden = false; }
  const n = state.playlist.length;
  $("#player-title").textContent = name + (n > 1 && state.playIndex >= 0 ? "  (" + (state.playIndex + 1) + "/" + n + ")" : "");
  $("#player-speed").textContent = "1×";
  if (kind === "video") v.playbackRate = 1;
  const isVid = kind === "video";
  $("#player-speed").hidden = !isVid; // 播放速度/画中画只对视频有意义
  $("#player-pip").hidden = !isVid;
  modal.hidden = false;
  renderPlaylist(); applyPlaylistVisibility();
  if (kind === "video") { loadSubtitles(v); }
  else { $("#player-sub").hidden = true; state.subTracks = []; state.subIdx = -1; }
  if (kind === "video" || kind === "audio") {
    const el = curPlay.el;
    const vp = curPlay.vp;
    el.onloadedmetadata = () => {
      const local = parseFloat(localStorage.getItem("linnas_pos:" + curPlay.key) || "0");
      const apply = (saved) => {
        if (saved > 3 && isFinite(el.duration) && saved < el.duration - 3) { try { el.currentTime = saved; } catch (e) {} }
        el.play().catch(() => {});
      };
      if (!vp) { apply(local); return; }
      fetchPlayback(vp).then((srv) => {
        const remote = srv && srv.found ? Number(srv.position) || 0 : 0;
        apply(remote > local ? remote : local);
      }).catch(() => apply(local));
    };
    el.ontimeupdate = () => {
      if (!isFinite(el.currentTime) || el.currentTime <= 0) return;
      try { localStorage.setItem("linnas_pos:" + curPlay.key, String(el.currentTime)); } catch (e) {}
      postPlayback(vp, el.currentTime, el.duration);
    };
    el.onpause = () => postPlayback(vp, el.currentTime, el.duration, true);
    el.onended = () => {
      postPlayback(vp, 0, el.duration, true);
      if (state.playIndex >= 0 && state.playIndex < state.playlist.length - 1) playItem(state.playIndex + 1);
    };
  }
}

async function loadSubtitles(v) {
  const subBtn = $("#player-sub");
  state.subTracks = []; state.subIdx = -1;
  subBtn.hidden = true; subBtn.classList.add("off"); subBtn.textContent = "字幕";
  v.querySelectorAll("track").forEach((t) => t.remove());
  if (!curPlay.vp) return;
  try {
    const tracks = await api("/api/subtitle?vpath=" + enc(curPlay.vp));
    if (!tracks || !tracks.length) return;
    state.subTracks = tracks;
    tracks.forEach((tr, i) => {
      const t = document.createElement("track");
      t.kind = "subtitles"; t.label = tr.label || "字幕"; if (tr.lang) t.srclang = tr.lang;
      t.src = apiUrl(tr.url);
      v.appendChild(t);
    });
    subBtn.hidden = false;
    setSubtitle(0);
  } catch (e) {}
}

function setSubtitle(i) {
  const v = $("#player-video");
  const tracks = v.querySelectorAll("track");
  const btn = $("#player-sub");
  state.subIdx = i;
  if (i < 0) {
    tracks.forEach((t) => { t.track.mode = "disabled"; });
    btn.classList.add("off"); btn.textContent = "字幕";
    return;
  }
  tracks.forEach((t, idx) => { t.track.mode = idx === i ? "showing" : "disabled"; });
  btn.classList.remove("off");
  btn.textContent = (state.subTracks[i] && (state.subTracks[i].label || state.subTracks[i].lang)) || "字幕";
}

function renderPlaylist() {
  const panel = $("#player-playlist");
  panel.innerHTML = "";
  if (state.playlist.length < 2) return;
  state.playlist.forEach((it, i) => {
    const d = document.createElement("div");
    d.className = "pl-item" + (i === state.playIndex ? " on" : "");
    const idx = document.createElement("span"); idx.className = "pl-idx"; idx.textContent = String(i + 1);
    const nm = document.createElement("span"); nm.className = "pl-name"; nm.textContent = it.name;
    d.appendChild(idx); d.appendChild(nm);
    d.onclick = () => playItem(i);
    panel.appendChild(d);
  });
}
function applyPlaylistVisibility() {
  const panel = $("#player-playlist");
  panel.hidden = !(state.playlistOpen && state.playlist.length > 1);
}
$("#player-playlist").onclick = () => { state.playlistOpen = !state.playlistOpen; applyPlaylistVisibility(); };
$("#player-sub").onclick = () => {
  const n = state.subTracks.length; if (!n) return;
  let i = state.subIdx + 1; if (i >= n) i = -1;
  setSubtitle(i);
};
$("#player-prev").onclick = () => { if (state.playIndex > 0) playItem(state.playIndex - 1); };
$("#player-next").onclick = () => { if (state.playIndex >= 0 && state.playIndex < state.playlist.length - 1) playItem(state.playIndex + 1); };

function savePos() {
  const el = curPlay.el;
  if (el && el.currentTime > 0) { try { localStorage.setItem("linnas_pos:" + curPlay.key, String(el.currentTime)); } catch (e) {} }
}

function closePreview() {
  savePos();
  if (curPlay.el) postPlayback(curPlay.vp, curPlay.el.currentTime || 0, curPlay.el.duration || 0, true);
  const v = $("#player-video"), a = $("#player-audio"), img = $("#player-img");
  v.pause(); a.pause();
  v.onloadedmetadata = null; v.ontimeupdate = null; a.onloadedmetadata = null; a.ontimeupdate = null;
  v.onended = null; a.onended = null;
  v.querySelectorAll("track").forEach((t) => t.remove());
  v.removeAttribute("src"); a.removeAttribute("src"); img.removeAttribute("src");
  if (v.load) v.load(); if (a.load) a.load();
  $("#player-modal").hidden = true;
  $("#player-playlist").hidden = true; state.playlistOpen = false; state.subIdx = -1;
  curPlay = { key: "", kind: "", el: null, vp: "" };
}

$("#player-close").onclick = closePreview;
$("#player-modal").onclick = (e) => { if (e.target === $("#player-modal")) closePreview(); };

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
$("#player-speed").onclick = () => {
  const v = $("#player-video");
  if (v.hidden) return;
  const cur = v.playbackRate || 1;
  const i = SPEEDS.findIndex((x) => Math.abs(x - cur) < 0.01);
  const next = SPEEDS[(i + 1) % SPEEDS.length];
  v.playbackRate = next;
  $("#player-speed").textContent = next + "×";
};
$("#player-pip").onclick = async () => {
  const v = $("#player-video");
  if (v.hidden) return;
  try { if (document.pictureInPictureElement) await document.exitPictureInPicture(); else await v.requestPictureInPicture(); }
  catch (e) { toast("画中画不可用"); }
};
$("#player-full").onclick = () => {
  const v = $("#player-video");
  const target = (!v.hidden) ? v : $("#player-modal");
  try { if (document.fullscreenElement) document.exitFullscreen(); else target.requestFullscreen(); } catch (e) {}
};
document.addEventListener("keydown", (e) => {
  const modal = $("#player-modal");
  if (modal.hidden) return;
  const v = $("#player-video");
  if (e.key === "Escape") { closePreview(); return; }
  const aEl = $("#player-audio");
  if (v.hidden && aEl && !aEl.hidden) {
    // 音频:空格播放暂停、左右 5 秒
    if (e.code === "Space") { e.preventDefault(); aEl.paused ? aEl.play().catch(() => {}) : aEl.pause(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); aEl.currentTime = Math.max(0, (aEl.currentTime || 0) - 5); }
    else if (e.key === "ArrowRight") { e.preventDefault(); aEl.currentTime = Math.min(aEl.duration || 1e9, (aEl.currentTime || 0) + 5); }
    return;
  }
  if (v.hidden) {
    // 图片预览:左右方向键切换上一张 / 下一张
    const img = $("#player-img");
    if (img && !img.hidden) {
      if (e.key === "ArrowLeft" && state.playIndex > 0) { e.preventDefault(); playItem(state.playIndex - 1); }
      else if (e.key === "ArrowRight" && state.playIndex >= 0 && state.playIndex < state.playlist.length - 1) { e.preventDefault(); playItem(state.playIndex + 1); }
    }
    return;
  }
  const pk = (e.key || "").toLowerCase();
  if (e.code === "Space") { e.preventDefault(); v.paused ? v.play().catch(() => {}) : v.pause(); }
  else if (e.key === "ArrowLeft") { v.currentTime = Math.max(0, v.currentTime - 5); }
  else if (e.key === "ArrowRight") { v.currentTime = Math.min(v.duration || 1e9, v.currentTime + 5); }
  else if (pk === "j") { v.currentTime = Math.min(v.duration || 1e9, v.currentTime + 10); }
  else if (pk === "l") { v.currentTime = Math.max(0, v.currentTime - 10); }
  else if (pk === "k") { v.paused ? v.play().catch(() => {}) : v.pause(); }
  else if (pk === "m") { v.muted = !v.muted; }
  else if (pk === "f") { $("#player-full").click(); }
  else if (pk === "p") { $("#player-pip").click(); }
  else if (pk === "n") { if (state.playIndex >= 0 && state.playIndex < state.playlist.length - 1) playItem(state.playIndex + 1); }
  else if (pk === "b") { if (state.playIndex > 0) playItem(state.playIndex - 1); }
  else if (e.key === "]" || e.key === "=" || e.key === "+") { $("#player-speed").click(); }
  else if (e.key === "[" || e.key === "-" || e.key === "_") {
    const cur = v.playbackRate || 1;
    const i = SPEEDS.findIndex((x) => Math.abs(x - cur) < 0.01);
    const prev = SPEEDS[(i <= 0 ? SPEEDS.length : i) - 1];
    v.playbackRate = prev;
    $("#player-speed").textContent = prev + "×";
  }
});

/* ============================================================ 键盘增强 */
function browseBaseVPath(en) { return state.curPath.replace(/\/$/, "") + "/" + en.name; }
function browseVisibleList() { return sortedEntries(); }
function browseCurrentIndex() {
  const list = browseVisibleList();
  if (!state.selected || !state.selected.size) return -1;
  const first = Array.from(state.selected)[0];
  return list.findIndex((e) => browseBaseVPath(e) === first);
}
function browseSelectIndex(i, extend) {
  const list = browseVisibleList();
  if (!list.length) return;
  i = Math.max(0, Math.min(list.length - 1, i));
  if (!extend) { state.selected.clear(); state.selAnchor = i; }
  else if (typeof state.selAnchor !== "number") state.selAnchor = i;
  const lo = extend ? Math.min(state.selAnchor, i) : i;
  const hi = extend ? Math.max(state.selAnchor, i) : i;
  for (let k = lo; k <= hi; k++) state.selected.add(browseBaseVPath(list[k]));
  $$(".frow").forEach((r) => r.classList.toggle("selected", state.selected.has(r.dataset.vpath)));
  syncRowAria();
  updateSelBar();
  const target = document.querySelector('.frow[data-vpath="' + browseBaseVPath(list[i]) + '"]');
  if (target) target.scrollIntoView({ block: "nearest" });
}
function browsePreviewSelected() {
  const vps = Array.from(state.selected || []);
  if (vps.length !== 1) return false;
  const en = browseVisibleList().find((x) => browseBaseVPath(x) === vps[0]);
  if (!en || en.isDir) return false;
  const kv = kindOf(en.name);
  if (kv !== "video" && kv !== "audio" && kv !== "image") return false;
  openPreview(kv, vps[0], en.name);
  return true;
}
/* 鼠标选择:单击选中、Ctrl/⌘+单击切换、Shift+单击范围选择 */
function rowVPathIndex(vp) { return browseVisibleList().findIndex((en) => browseBaseVPath(en) === vp); }
function syncRowSelection() {
  $$(".frow").forEach((r) => r.classList.toggle("selected", state.selected.has(r.dataset.vpath)));
  syncRowAria();
  updateSelBar();
}
function toggleSelectRow(vp) {
  if (!state.selected) state.selected = new Set();
  if (state.selected.has(vp)) state.selected.delete(vp); else state.selected.add(vp);
  state.selAnchor = rowVPathIndex(vp);
  syncRowSelection();
}
function selectOnly(vp) {
  if (!state.selected) state.selected = new Set();
  state.selected.clear(); state.selected.add(vp);
  state.selAnchor = rowVPathIndex(vp);
  syncRowSelection();
}
function rangeSelectTo(vp) {
  const list = browseVisibleList();
  const target = rowVPathIndex(vp);
  if (target < 0) return;
  if (!state.selected) state.selected = new Set();
  let anchor = state.selAnchor;
  if (typeof anchor !== "number" || anchor < 0 || anchor >= list.length) {
    const first = Array.from(state.selected)[0];
    anchor = first ? rowVPathIndex(first) : target;
  }
  if (anchor < 0) anchor = target;
  state.selAnchor = anchor;
  state.selected.clear();
  const lo = Math.min(anchor, target), hi = Math.max(anchor, target);
  for (let k = lo; k <= hi; k++) state.selected.add(browseBaseVPath(list[k]));
  syncRowSelection();
}
function browseGoUp() {
  const lib = state.curLib;
  if (!lib) return;
  const parts = state.curPath.slice(("/" + lib.id).length).split("/").filter(Boolean);
  parts.pop();
  openPath("/" + lib.id + (parts.length ? "/" + parts.join("/") : ""));
}
function showKeys() {
  const rows = [
    ["文件浏览", ""],
    ["↑ ↓ / Home End / PgUp PgDn", "移动选择"],
    ["Shift + ↑ ↓", "扩展选择"],
    ["Enter / Space", "打开 / 预览选中项"],
    ["u / n / r / v", "上传 / 新建文件夹 / 刷新 / 切换视图"],
    ["Alt + ←", "返回上一级"],
    ["Delete / F2", "删除 / 重命名"],
    ["Ctrl+C X V A", "复制 / 剪切 / 粘贴 / 全选"],
    ["/ 或 Ctrl+K", "搜索"],
    ["保险箱", ""],
    ["↑ ↓ / Home End", "移动选择"],
    ["Enter / Space", "打开文件夹 / 预览文件"],
    ["Delete / Backspace", "删除 / 返回上一级"],
    ["u / n / m / l", "上传 / 新建文件夹 / 加密迁移 / 锁定"],
    ["e / d / r", "导出 / 下载 / 刷新"],
    ["播放器", ""],
    ["Space / ← →", "播放暂停 / 前后 5 秒"],
    ["j / l", "前 / 后 10 秒"],
    ["[ ] 或 - =", "减速 / 加速"],
    ["f / p", "全屏 / 画中画"],
    ["n / b", "下一个 / 上一个"],
    ["m", "静音"],
    ["?", "显示本帮助"],
  ];
  const body = $("#keys-body");
  body.innerHTML = "";
  for (const [k, d] of rows) {
    if (!d) { const h = document.createElement("div"); h.className = "kt"; h.textContent = k; body.appendChild(h); continue; }
    const keys = document.createElement("div");
    keys.innerHTML = k.split(" / ").map((x) => x.split(" ").map((w) => `<kbd>${w}</kbd>`).join(" ")).join(" / ");
    body.appendChild(keys);
    const desc = document.createElement("div");
    desc.className = "kd"; desc.textContent = d; body.appendChild(desc);
  }
  const dlg = $("#dlg-keys");
  if (dlg && !dlg.open) dlg.showModal();
}
const btnKeys = $("#btn-keys"); if (btnKeys) btnKeys.onclick = () => showKeys();
const keysClose = $("#keys-close"); if (keysClose) keysClose.onclick = () => $("#dlg-keys").close();
/* 点击文件列表空白处清空选择 */
const fileListEl = $("#file-list");
if (fileListEl) fileListEl.addEventListener("click", (e) => { if (e.target === fileListEl) clearSelection(); });

/* 文件浏览键盘:方向键选择 / 空格预览 / 单键操作 */
document.addEventListener("keydown", (e) => {
  if (!$("#player-modal").hidden) return;
  if (document.querySelector("dialog[open]")) return;
  if (state.view !== "browse") return;
  const t = e.target;
  const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  if (typing) return;
  if (e.ctrlKey || e.metaKey) return;
  if (e.altKey) { if (e.key === "ArrowLeft") { e.preventDefault(); browseGoUp(); } return; }
  const list = browseVisibleList();
  const cur = browseCurrentIndex();
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!list.length) return;
    const next = e.key === "ArrowDown" ? (cur < 0 ? 0 : cur + 1) : (cur < 0 ? list.length - 1 : cur - 1);
    browseSelectIndex(next, e.shiftKey);
    return;
  }
  if (e.key === "Home" || e.key === "End") { e.preventDefault(); if (list.length) browseSelectIndex(e.key === "Home" ? 0 : list.length - 1, e.shiftKey); return; }
  if (e.key === "PageDown" || e.key === "PageUp") { e.preventDefault(); if (list.length) browseSelectIndex((cur < 0 ? 0 : cur) + (e.key === "PageDown" ? 10 : -10), e.shiftKey); return; }
  if (e.key === " " || e.code === "Space") { if (browsePreviewSelected()) { e.preventDefault(); } return; }
  if (e.key === "?") { e.preventDefault(); showKeys(); return; }
  const k = (e.key || "").toLowerCase();
  if (k === "u") { e.preventDefault(); $("#btn-upload").click(); }
  else if (k === "n") { e.preventDefault(); $("#btn-mkdir").click(); }
  else if (k === "r") { e.preventDefault(); loadDir(); }
  else if (k === "v") { e.preventDefault(); $("#btn-viewmode").click(); }
});

/* 保险箱键盘:选择 / 打开预览 / 上传 / 迁移 / 锁定 */
document.addEventListener("keydown", (e) => {
  if (!$("#player-modal").hidden) return;
  if (document.querySelector("dialog[open]")) return;
  if (state.view !== "vault") return;
  const t = e.target;
  const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  if (typing) return;
  const v = state.vault;
  if (!v || !v.unlocked) {
    if (e.key === "Enter") { e.preventDefault(); vaultUnlock(); }
    return;
  }
  const ents = v.entries || [];
  const sel = typeof v.sel === "number" ? v.sel : -1;
  if (e.key === "ArrowDown") { e.preventDefault(); if (ents.length) vaultSetSel(sel < 0 ? 0 : sel + 1, e.shiftKey); return; }
  if (e.key === "ArrowUp") { e.preventDefault(); if (ents.length) vaultSetSel(sel < 0 ? ents.length - 1 : sel - 1, e.shiftKey); return; }
  if (e.key === "Home") { e.preventDefault(); vaultSetSel(0, e.shiftKey); return; }
  if (e.key === "End") { e.preventDefault(); vaultSetSel(ents.length - 1, e.shiftKey); return; }
  if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A")) {
    e.preventDefault();
    v.selected = new Set(ents.map((x) => x.path));
    v.anchor = 0;
    v.sel = ents.length ? 0 : -1;
    applyVaultSelection();
    return;
  }
  if (e.key === "Escape") {
    if (vaultSelectedPaths().length) { e.preventDefault(); v.selected = new Set(); v.sel = -1; applyVaultSelection(); }
    return;
  }
  if (e.key === "Enter" || e.key === " " || e.code === "Space") {
    if (sel < 0) return;
    const en = ents[sel]; if (!en) return;
    e.preventDefault();
    if (en.isDir) vaultOpen(en.path); else openVaultPreview(sel);
    return;
  }
  if (e.key === "Backspace") { e.preventDefault(); const p = (v.path || "").split("/").filter(Boolean); p.pop(); vaultOpen(p.join("/")); return; }
  const k = (e.key || "").toLowerCase();
  if (k === "delete") {
    const paths = vaultSelectedPaths();
    if (paths.length > 1) { e.preventDefault(); vaultDeleteMany(paths); return; }
    if (paths.length === 1) {
      const en = ents.find((x) => x.path === paths[0]);
      if (en) { e.preventDefault(); vaultDelete(en.path, en.name, en.isDir); }
      return;
    }
    if (sel >= 0) { const en = ents[sel]; e.preventDefault(); vaultDelete(en.path, en.name, en.isDir); }
    return;
  }
  if (k === "u") { e.preventDefault(); $("#vault-file-input").click(); return; }
  if (k === "n") { e.preventDefault(); vaultMkdir(); return; }
  if (k === "m") { e.preventDefault(); vaultMigrate(); return; }
  if (k === "l") { e.preventDefault(); vaultLock(); return; }
  if (k === "e") {
    const paths = vaultSelectedPaths();
    if (paths.length) { e.preventDefault(); if (paths.length > 1) vaultExportMany(paths); else vaultExport(paths[0]); }
    return;
  }
  if (k === "d") {
    const paths = vaultSelectedPaths();
    const target = paths.length ? ents.find((x) => x.path === paths[0]) : (sel >= 0 ? ents[sel] : null);
    if (target && !target.isDir) { e.preventDefault(); location.href = vaultRawUrl(target.path, true); }
    return;
  }
  if (k === "r") { e.preventDefault(); loadVaultList().then(renderVault); return; }
  if (e.key === "?") { e.preventDefault(); showKeys(); }
});

/* 全局搜索快捷键:Ctrl/⌘+K 或 / 随时唤起搜索 */
document.addEventListener("keydown", (e) => {
  if (!$("#player-modal").hidden) return;
  const t = e.target;
  const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  if (typing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && (e.key === "k" || e.key === "K")) { e.preventDefault(); $("#btn-search").click(); }
  else if (e.key === "/" && !document.querySelector("dialog[open]")) { e.preventDefault(); $("#btn-search").click(); }
});

/* 全局快捷键(仅在文件浏览视图、且无播放器/对话框/输入框聚焦时生效) */
document.addEventListener("keydown", (e) => {
  if (!$("#player-modal").hidden) return;
  if (document.querySelector("dialog[open]")) return;
  const t = e.target;
  const typing = t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
  if (typing) { if (e.key === "Escape") t.blur(); return; }
  if (state.view !== "browse") return;
  const mod = e.ctrlKey || e.metaKey;
  const findEntry = (vp) => state.entries.find((x) => state.curPath.replace(/\/$/, "") + "/" + x.name === vp);
  if (e.key === "Delete" || e.key === "Backspace") {
    if (state.selected.size) { e.preventDefault(); $("#btn-sel-delete").click(); }
  } else if (e.key === "F2") {
    if (state.selected.size === 1) {
      e.preventDefault();
      const vp = Array.from(state.selected)[0]; const en = findEntry(vp);
      if (en) renameEntry(vp, en.name);
    }
  } else if (mod && (e.key === "c" || e.key === "C")) {
    if (state.selected.size) { e.preventDefault(); setClipboard("copy"); }
  } else if (mod && (e.key === "x" || e.key === "X")) {
    if (state.selected.size) { e.preventDefault(); setClipboard("cut"); }
  } else if (mod && (e.key === "v" || e.key === "V")) {
    if (state.clipboard) { e.preventDefault(); $("#btn-paste").click(); }
  } else if (mod && (e.key === "a" || e.key === "A")) {
    e.preventDefault(); selectAll();
  } else if (e.key === "Enter") {
    const vps = Array.from(state.selected);
    if (vps.length === 1) {
      e.preventDefault();
      const vp = vps[0]; const en = findEntry(vp);
      if (en) {
        if (en.isDir) openPath(vp);
        else { const kv = kindOf(en.name); if (kv === "video" || kv === "audio" || kv === "image") openPreview(kv, vp, en.name); else location.href = apiUrl("/api/raw?dl=1&vpath=" + enc(vp)); }
      }
    }
  } else if (e.key === "Escape") {
    clearSelection();
  }
});

/* ============================================================ 工具栏 */
$("#btn-viewmode").onclick = () => {
  state.mode = state.mode === "grid" ? "list" : "grid";
  localStorage.setItem("linnas_mode", state.mode);
  $("#btn-viewmode").innerHTML = svgIcon(state.mode === "grid" ? "list" : "grid");
  $("#btn-viewmode").title = state.mode === "grid" ? "切换为列表" : "切换为网格";
  $("#btn-viewmode").setAttribute("aria-label", $("#btn-viewmode").title);
  if (state.entries.length) renderEntries();
};
$("#in-search").oninput = (e) => { state.filter = e.target.value; renderEntries(); };
$("#sel-sort").value = state.sort;
$("#sel-sort").onchange = (e) => { state.sort = e.target.value; localStorage.setItem("linnas_sort", state.sort); renderEntries(); };
$("#sel-type").value = state.typeFilter;
$("#sel-type").onchange = (e) => { state.typeFilter = e.target.value; localStorage.setItem("linnas_type", state.typeFilter); renderEntries(); };
function sortDirIcon() {
  const b = $("#btn-sortdir"); if (!b) return;
  b.innerHTML = svgIcon(state.sortDir === "desc" ? "arrow-down" : "arrow-up");
  b.title = state.sortDir === "desc" ? "当前:降序(点击升序)" : "当前:升序(点击降序)";
  b.setAttribute("aria-label", b.title);
}
$("#btn-sortdir").onclick = () => {
  state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
  localStorage.setItem("linnas_sortdir", state.sortDir);
  sortDirIcon(); renderEntries();
};
$("#btn-dirsize").onclick = async () => {
  if (!state.curLib) { toast("先打开一个存储库"); return; }
  const btn = $("#btn-dirsize"); const old = btn.textContent;
  btn.disabled = true; btn.textContent = "计算中…";
  try {
    const r = await api("/api/size?vpath=" + enc(state.curPath));
    $("#stat-info").innerHTML = `本目录合计 <b>${fmtSize(r.bytes)}</b> · 文件 <b>${r.files}</b> 个 · 文件夹 <b>${r.dirs}</b> 个`;
    toast(`本目录共 ${r.files} 个文件、${r.dirs} 个文件夹,合计 ${fmtSize(r.bytes)}`);
  } catch (e) { toast("失败: " + e.message); }
  finally { btn.disabled = false; btn.textContent = old; }
};
$("#btn-back").onclick = () => {
  if (!state.curLib) { showHome(); return; }
  const root = "/" + state.curLib.id;
  if (state.curPath === root || state.curPath === "/") { showHome(); return; }
  const i = state.curPath.lastIndexOf("/");
  openPath(state.curPath.slice(0, i) || root);
};
$("#btn-brand").onclick = showOverview;
$("#btn-mkdir").onclick = async () => {
  if (!state.curLib) { toast("先打开一个存储库"); return; }
  const name = await askInput("新建文件夹", "", "文件夹名称");
  if (!name) return;
  try { await api("/api/mkdir", { method: "POST", body: { vpath: state.curPath.replace(/\/$/, "") + "/" + name } }); loadDir(); toast("已创建"); }
  catch (e) { toast("失败: " + e.message); }
};

/* ============================================================ 上传(分块+断点续传,支持并发/暂停/取消/重试) */
const CHUNK = 5 * 1024 * 1024;
const MAX_PARALLEL = 3;   // 同时上传的文件数
const RETRY_LIMIT = 3;   // 单个文件最多自动重试次数

$("#btn-upload").onclick = () => { if (!state.curLib) { toast("先打开一个存储库"); return; } $("#file-input").click(); };
$("#file-input").onchange = (e) => { const files = Array.from(e.target.files || []); e.target.value = ""; files.forEach(enqueueUpload); };
function enqueueUpload(file) {
  if (state.view !== "browse" || !state.curLib) { toast("请先打开一个存储库再上传"); return; }
  const task = {
    file, id: null, sent: 0, size: file.size, state: "排队中",
    speed: 0, lastT: performance.now(), lastB: 0,
    dir: state.curPath, paused: false, canceled: false, retries: 0, ctrl: null,
  };
  state.uploading.push(task);
  state.upHidden = false;
  renderUploads();
  pumpUploads();
}
// pumpUploads 启动排队中的任务(最多 MAX_PARALLEL 个并行)
function pumpUploads() {
  const running = state.uploading.filter((t) => t.state === "上传中" || t.state === "准备中").length;
  let free = MAX_PARALLEL - running;
  for (const t of state.uploading) {
    if (free <= 0) break;
    if (t.state === "排队中" && !t.paused && !t.canceled) { free--; runUpload(t, t.dir); }
  }
}
async function runUpload(task, dir) {
  task.ctrl = new AbortController();
  try {
    task.state = "准备中"; renderUploads();
    const init = await api("/api/upload/init", { method: "POST", body: { vpath: dir, name: task.file.name, size: task.file.size } });
    task.id = init.uploadId; task.sent = init.received || 0;
    const chunkSize = init.chunkSize || CHUNK;
    task.state = "上传中"; task.lastT = performance.now(); task.lastB = task.sent; renderUploads();
    while (task.sent < task.file.size) {
      if (task.canceled) { task.state = "已取消"; renderUploads(); return; }
      if (task.paused) { task.state = "已暂停"; renderUploads(); await waitResume(task); continue; }
      const start = task.sent, end = Math.min(start + chunkSize, task.file.size);
      const blob = task.file.slice(start, end);
      const res = await fetch(apiUrl(`/api/upload/chunk?id=${enc(task.id)}&offset=${start}`), {
        method: "POST", body: blob, signal: task.ctrl.signal,
      });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || `HTTP ${res.status}`); }
      const d = await res.json(); task.sent = d.received;
      const now = performance.now(), dt = (now - task.lastT) / 1000;
      if (dt > 0.25) { task.speed = (task.sent - task.lastB) / dt; task.lastT = now; task.lastB = task.sent; }
      renderUploads();
    }
    await api("/api/upload/complete", { method: "POST", body: { uploadId: task.id } });
    task.state = "完成"; task.speed = 0; renderUploads();
    if (state.view === "browse" && state.curPath === dir) loadDir();
  } catch (e) {
    if (task.canceled) { task.state = "已取消"; abortUpload(task); }
    else if (e.name === "AbortError") task.state = task.paused ? "已暂停" : "已取消";
    else {
      task.retries++;
      if (task.retries <= RETRY_LIMIT) {
        task.state = `失败(${task.retries}/${RETRY_LIMIT} 自动重试中): ${e.message}`;
        task.sent = 0; task.id = null;
        renderUploads();
        setTimeout(() => { if (task.canceled) return; task.state = "排队中"; renderUploads(); pumpUploads(); }, 1000 * task.retries);
      } else {
        task.state = "失败: " + e.message;
      }
    }
    renderUploads();
  } finally {
    task.ctrl = null;
    pumpUploads();
  }
}
function abortUpload(task) {
  if (!task.id) return;
  const id = task.id;
  task.id = null;
  api("/api/upload/abort", { method: "POST", body: { uploadId: id } }).catch(() => {});
}
function waitResume(task) {
  return new Promise((resolve) => {
    const iv = setInterval(() => {
      if (!task.paused || task.canceled) { clearInterval(iv); resolve(); }
    }, 200);
  });
}
function renderUploads() {
  const panel = $("#up-panel"), list = $("#up-list");
  const active = state.uploading.filter((t) => t.state !== "完成" && !t.state.startsWith("失败") && t.state !== "已取消").length;
  $("#up-count").textContent = state.uploading.length ? `${active}/${state.uploading.length}` : "";
  panel.hidden = state.upHidden || !state.uploading.length;
  list.innerHTML = "";
  for (const t of state.uploading) {
    const pct = t.size ? Math.min(100, Math.round((t.sent / t.size) * 100)) : 0;
    const div = document.createElement("div");
    div.className = "up-item";
    if (t.state === "完成") div.classList.add("done");
    else if (t.state.startsWith("失败")) div.classList.add("failed");
    const speedTxt = t.speed > 0 ? " · " + fmtSize(t.speed) + "/s" : "";
    div.innerHTML = `<div class="un"></div>
      <div class="us"><span class="state"></span><span class="prog"></span></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="uacts"></div>`;
    div.querySelector(".un").textContent = t.file.name;
    div.querySelector(".state").textContent = t.state + speedTxt;
    div.querySelector(".prog").textContent = `${fmtSize(t.sent)} / ${fmtSize(t.size)}`;
    const acts = div.querySelector(".uacts");
    const ab = (label, fn, cls) => { const b = document.createElement("button"); b.className = "btn uact " + (cls || ""); b.textContent = label; b.onclick = fn; acts.appendChild(b); };
    if (t.state === "上传中" || t.state === "准备中") {
      ab("暂停", () => { t.paused = true; if (t.ctrl) t.ctrl.abort(); renderUploads(); });
      ab("取消", () => { t.canceled = true; t.paused = false; if (t.ctrl) t.ctrl.abort(); abortUpload(t); renderUploads(); }, "u-cancel");
    } else if (t.state === "已暂停") {
      ab("继续", () => { t.paused = false; t.state = "上传中"; runUpload(t, t.dir); renderUploads(); });
      ab("取消", () => { t.canceled = true; t.state = "已取消"; abortUpload(t); renderUploads(); }, "u-cancel");
    } else if (t.state === "排队中") {
      ab("取消", () => { t.canceled = true; t.state = "已取消"; renderUploads(); }, "u-cancel");
    } else if (t.state.startsWith("失败") && t.retries > RETRY_LIMIT) {
      ab("重试", () => { t.retries = 0; t.sent = 0; t.id = null; t.state = "排队中"; renderUploads(); pumpUploads(); });
      ab("移除", () => { state.uploading = state.uploading.filter((x) => x !== t); renderUploads(); }, "u-cancel");
    }
    list.appendChild(div);
  }
  // 总览页「传输中」卡跟随上传进度实时刷新(spec §7.17)
  if (state.view === "overview") renderOverviewTransfers();
}
$("#up-clear").onclick = () => {
  state.uploading = state.uploading.filter((t) => t.state !== "完成" && !t.state.startsWith("失败") && t.state !== "已取消");
  renderUploads();
};
$("#up-close").onclick = () => { state.upHidden = true; renderUploads(); };

/* 外部文件拖拽上传 */
let dragDepth = 0;
const isFileDrag = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!isFileDrag(e)) return;
  dragDepth++;
  if (state.view === "browse") { $("#drop-path").textContent = state.curPath; $("#drop-overlay").hidden = false; }
});
window.addEventListener("dragleave", () => { dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) $("#drop-overlay").hidden = true; });
window.addEventListener("dragover", (e) => { if (isFileDrag(e)) e.preventDefault(); });
window.addEventListener("drop", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault(); dragDepth = 0; $("#drop-overlay").hidden = true;
  const files = Array.from(e.dataTransfer.files || []);
  if (!files.length) return;
  if (state.view !== "browse") { toast("先打开一个存储库再上传"); return; }
  files.forEach(enqueueUpload);
});

