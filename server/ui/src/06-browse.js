/* ============================================================ 文件浏览 */
function renderCrumbs() {
  const el = $("#crumbs"); el.innerHTML = "";
  const lib = state.curLib; if (!lib) return;
  const homeA = document.createElement("a");
  homeA.href = "#"; homeA.innerHTML = svgIcon("home"); homeA.title = "主页";
  homeA.onclick = (e) => { e.preventDefault(); showHome(); };
  el.appendChild(homeA);
  const mk = (label, target, isCur) => {
    const sep = document.createElement("span"); sep.className = "sep"; sep.textContent = "/"; el.appendChild(sep);
    const a = document.createElement("a"); a.href = "#"; a.textContent = label;
    if (isCur) a.className = "cur";
    a.onclick = (e) => { e.preventDefault(); if (isCur) return; openPath(target()); };
    // 作为拖拽放置目标(移动到该目录)
    a.addEventListener("dragover", (ev) => { if (isDraggingItems()) { ev.preventDefault(); a.classList.add("drop-target"); } });
    a.addEventListener("dragleave", () => a.classList.remove("drop-target"));
    a.addEventListener("drop", (ev) => { const vps = getDragVPaths(ev); if (!vps.length) return; ev.preventDefault(); a.classList.remove("drop-target"); doTransfer(vps, target(), ev.ctrlKey); });
    el.appendChild(a);
  };
  mk(lib.name, () => "/" + lib.id, state.curPath === "/" + lib.id);
  const parts = state.curPath.slice(("/" + lib.id).length).split("/").filter(Boolean);
  let acc = "/" + lib.id;
  parts.forEach((p, i) => { acc += "/" + p; const target = acc; mk(p, () => target, i === parts.length - 1); });
}

async function loadDir() {
  const list = $("#file-list");
  list.innerHTML = ""; list.appendChild(emptyState("folder", "加载中…", "", false));
  renderCrumbs();
  try {
    const r = await api("/api/ls?vpath=" + enc(state.curPath));
    state.entries = r.entries || [];
    state.curLib = state.libs.find((l) => l.id === r.lib.id) || r.lib;
    renderCrumbs(); renderEntries();
  } catch (e) {
    list.innerHTML = ""; list.appendChild(emptyState("folder", "无法打开目录", e.message, false));
  }
}

function sortedEntries() {
  const q = state.filter.trim().toLowerCase();
  let list = state.entries;
  if (q) list = list.filter((e) => e.name.toLowerCase().includes(q));
  const tf = state.typeFilter;
  if (tf && tf !== "all") {
    if (tf === "dir") list = list.filter((e) => e.isDir);
    else list = list.filter((e) => !e.isDir && kindOf(e.name) === tf);
  }
  const dir = state.sortDir === "desc" ? -1 : 1;
  const arr = list.slice();
  arr.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    let r;
    if (state.sort === "size") r = (a.size || 0) - (b.size || 0);
    else if (state.sort === "time") r = (a.modTime || 0) - (b.modTime || 0);
    else r = a.name.localeCompare(b.name, "zh-Hans-CN", { numeric: true, sensitivity: "base" });
    return r * dir;
  });
  return arr;
}

function thumbUrl(vp, w) { return apiUrl("/api/thumb?w=" + (w || 320) + "&vpath=" + enc(vp)); }

/* 角色:admin 全部;user 可读写文件;viewer 只读。
   未启用多用户(免登录访问)时,按管理员处理。 */
function isAdmin() { return !state.auth.multiUser || state.auth.role === "admin"; }
function canWrite() { return !state.auth.multiUser || state.auth.role !== "viewer"; }
function updateRoleUI() {
  const w = canWrite();
  for (const id of ["#btn-upload", "#btn-mkdir", "#btn-sel-move", "#btn-sel-copy", "#btn-sel-cut", "#btn-sel-delete", "#btn-sel-vault"]) {
    const el = $(id);
    if (el) el.hidden = !w;
  }
  const add = $("#btn-add-lib");
  if (add) add.hidden = !isAdmin();
}

function renderEntries() {
  const list = $("#file-list");
  list.className = "file-list" + (state.mode === "grid" ? " grid" : "") + (state.selectMode ? " selmode" : "");
  list.innerHTML = "";
  if (!state.entries.length) { list.appendChild(emptyState("folder", "这个文件夹是空的", "把文件拖进窗口,或点右上角「上传」添加文件。", false)); updateStatusbar(); return; }
  const rows = sortedEntries();
  if (!rows.length) { list.appendChild(emptyState("search", "没有匹配的文件", `当前目录没有包含「${state.filter.trim()}」的文件或文件夹。`, false)); updateStatusbar(); return; }

  for (const e of rows) {
    const vp = state.curPath.replace(/\/$/, "") + "/" + e.name;
    const kind = e.isDir ? "dir" : kindOf(e.name);
    const row = document.createElement("div");
    row.className = "frow" + (e.isDir ? " is-dir" : "");
    row.dataset.vpath = vp;
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    if (state.selected.has(vp)) row.classList.add("selected");

    // 多选框
    const chk = document.createElement("div");
    chk.className = "fcheck";
    chk.tabIndex = 0;
    chk.setAttribute("role", "checkbox");
    chk.setAttribute("aria-checked", state.selected.has(vp) ? "true" : "false");
    chk.setAttribute("aria-label", "选择 " + e.name);
    chk.innerHTML = svgIcon("check");
    chk.onclick = (ev) => { ev.stopPropagation(); toggleSelect(vp); };
    chk.onkeydown = (ev) => {
      if (ev.key === "Enter" || ev.key === " " || ev.code === "Space") {
        ev.preventDefault();
        ev.stopPropagation();
        toggleSelect(vp);
      }
    };

    // 图标 / 缩略图
    const iconMap = { dir: "folder", video: "video", image: "image", audio: "music", archive: "archive", file: "file" };
    const icon = document.createElement("div");
    icon.className = "fi t-" + kind;
    if ((kind === "image" || kind === "video")) {
      icon.classList.add("thumb");
      const img = document.createElement("img");
      img.loading = "lazy"; img.decoding = "async"; img.alt = ""; img.draggable = false;
      img.src = thumbUrl(vp, state.mode === "grid" ? 420 : 160);
      img.onerror = () => { icon.classList.remove("thumb"); icon.innerHTML = svgIcon(iconMap[kind]); };
      icon.appendChild(img);
    } else {
      icon.innerHTML = svgIcon(iconMap[kind]);
    }

    const meta = document.createElement("div");
    meta.className = "fmain";
    const name = document.createElement("div");
    name.className = "fname"; name.textContent = e.name;
    const sub = document.createElement("div");
    sub.className = "fsub";
    sub.textContent = (e.isDir ? "文件夹" : fmtSize(e.size)) + (e.modTime ? "  ·  " + fmtTime(e.modTime) : "");
    meta.appendChild(name); meta.appendChild(sub);

    const acts = document.createElement("div");
    acts.className = "facts";
    const addBtn = (iconName, title, fn, extra) => {
      const b = document.createElement("button");
      b.className = "btn icon-btn " + (extra || "");
      b.title = title; b.setAttribute("aria-label", title); b.innerHTML = svgIcon(iconName);
      b.onclick = (ev) => { ev.stopPropagation(); fn(); };
      acts.appendChild(b);
    };
    if (!e.isDir) {
      const kv = kindOf(e.name);
      if (kv === "video" || kv === "audio" || kv === "image") addBtn("play", "预览", () => openPreview(kv, vp, e.name));
      addBtn("download", "下载", () => { location.href = apiUrl("/api/raw?dl=1&vpath=" + enc(vp)); });
      if (canWrite()) addBtn("lock", "设为私密(存入保险箱)", () => setPrivate(vp));
    }
    if (canWrite()) addBtn("link", "分享链接", () => openShareDialog(vp, e.name));
    addBtn("info", "详情", () => showInfo(vp));
    if (canWrite()) {
      addBtn("edit", "改名", () => renameEntry(vp, e.name));
      addBtn("trash", "删除", () => deleteEntry(vp, e), "del");
    }

    // 「不在媒体库展示」开关：文件夹或媒体文件且可写时显示
    if ((e.isDir || kind === "video" || kind === "image" || kind === "audio") && canWrite()) {
      const mhBtn = document.createElement("button");
      mhBtn.className = "btn icon-btn";
      const syncMh = () => {
        const hid = !!e.mediaHidden;
        mhBtn.classList.toggle("media-hidden", hid);
        mhBtn.title = hid ? "已隐藏于媒体库（点击恢复显示）" : "不在媒体库展示（文件浏览中仍可见）";
        mhBtn.setAttribute("aria-label", mhBtn.title);
        mhBtn.innerHTML = svgIcon(hid ? "eye-off" : "eye");
        row.classList.toggle("media-hidden-row", hid);
      };
      syncMh();
      mhBtn.onclick = async (ev) => {
        ev.stopPropagation();
        const next = !e.mediaHidden;
        try {
          await api("/api/libs/media-hide", { method: "POST", body: { vpath: vp, hidden: next } });
          e.mediaHidden = next;
          syncMh();
          toast(next ? "已设为不在媒体库展示" : "已显示于媒体库");
        } catch (err) { toast("失败: " + err.message); }
      };
      acts.appendChild(mhBtn);
    }

    row.appendChild(chk); row.appendChild(icon); row.appendChild(meta); row.appendChild(acts);

    const open = () => {
      if (state.selectMode) { toggleSelect(vp); return; }
      if (e.isDir) { openPath(vp); return; }
      const kv = kindOf(e.name);
      if (kv === "video" || kv === "audio" || kv === "image") openPreview(kv, vp, e.name);
      else location.href = apiUrl("/api/raw?dl=1&vpath=" + enc(vp));
    };
    // Ctrl/⌘+单击切换单项、Shift+单击范围选择;列表模式普通单击选中、双击打开
    row.onclick = (ev) => {
      if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); toggleSelectRow(vp); return; }
      if (ev.shiftKey) { ev.preventDefault(); rangeSelectTo(vp); return; }
      if (e.isDir || state.mode === "grid") { open(); return; }
      selectOnly(vp);
    };
    if (!e.isDir && state.mode !== "grid") {
      row.ondblclick = (ev) => { if (!ev.ctrlKey && !ev.metaKey && !ev.shiftKey) open(); };
    }
    // 键盘可达:聚焦行后 Enter / Space 执行与点击相同的打开/预览动作
    row.addEventListener("keydown", (ev) => {
      if (ev.target !== row) return;
      if (ev.key === "Enter" || ev.key === " " || ev.code === "Space") {
        ev.preventDefault();
        ev.stopPropagation();
        open();
      }
    });

    // 拖拽:把文件/文件夹拖到同目录(或任意)文件夹上即移动进去
    row.draggable = true;
    row.addEventListener("dragstart", (ev) => {
      dragVPaths = (state.selected.size > 0 && state.selected.has(vp)) ? Array.from(state.selected) : [vp];
      if (ev.dataTransfer) {
        try { ev.dataTransfer.setData("application/x-linnas-drag", JSON.stringify(dragVPaths)); } catch (e) {}
        try { ev.dataTransfer.setData("text/plain", dragVPaths.join("\n")); } catch (e) {}
        ev.dataTransfer.effectAllowed = "move";
      }
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => { row.classList.remove("dragging"); $$(".drop-target").forEach((x) => x.classList.remove("drop-target")); setTimeout(() => { dragVPaths = []; }, 400); });
    if (e.isDir) {
      row.addEventListener("dragover", (ev) => {
        if (!isDraggingItems()) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
        row.classList.add("drop-target");
      });
      row.addEventListener("dragleave", (ev) => { if (!row.contains(ev.relatedTarget)) row.classList.remove("drop-target"); });
      row.addEventListener("drop", (ev) => {
        const vps = getDragVPaths(ev).filter((p) => p !== vp && !p.startsWith(vp + "/"));
        ev.preventDefault(); ev.stopPropagation(); row.classList.remove("drop-target");
        if (vps.length) doTransfer(vps, vp, ev.ctrlKey);
      });
    }
    list.appendChild(row);
  }
  updateStatusbar();
}

/* ============================================================ 多选 + 操作 */
/* 让多选复选框的 aria-checked 始终跟随 state.selected */
function syncRowAria() {
  $$(".frow").forEach((r) => {
    const chk = r.querySelector(".fcheck");
    if (chk) chk.setAttribute("aria-checked", state.selected.has(r.dataset.vpath) ? "true" : "false");
  });
}
function toggleSelect(vp) {
  if (state.selected.has(vp)) state.selected.delete(vp); else state.selected.add(vp);
  const row = $(`.frow[data-vpath="${cssEscape(vp)}"]`);
  if (row) row.classList.toggle("selected", state.selected.has(vp));
  syncRowAria();
  updateSelBar();
}
function cssEscape(s) { return s.replace(/["\\]/g, "\\$&"); }
function clearSelection() { state.selected.clear(); state.selectMode = false; $$(".frow.selected").forEach((r) => r.classList.remove("selected")); syncRowAria(); $("#file-list").classList.remove("selmode"); $("#btn-select").classList.remove("primary"); updateSelBar(); }
function updateSelBar() {
  const n = state.selected.size;
  $("#selbar").hidden = n === 0;
  $("#sel-count").textContent = String(n);
  updateStatusbar();
}
function updatePasteBar() {
  const c = state.clipboard;
  $("#pastebar").hidden = !c || !c.items.length || state.view !== "browse";
  if (c && c.items.length) {
    $("#paste-count").textContent = String(c.items.length);
    $("#paste-mode").textContent = c.mode === "copy" ? "(复制)" : "(剪切)";
  }
}

/* 底部状态栏 */
function updateStatusbar() {
  const el = $("#stat-info"); if (!el) return;
  if (state.view !== "browse" || !state.curLib) { el.textContent = ""; return; }
  const rows = sortedEntries();
  const files = rows.filter((e) => !e.isDir);
  let bytes = 0; files.forEach((e) => { bytes += e.size || 0; });
  const dirs = rows.length - files.length;
  const nSel = state.selected.size;
  el.innerHTML = `共 <b>${rows.length}</b> 项(文件夹 ${dirs} · 文件 ${files.length}) · 文件合计 <b>${fmtSize(bytes)}</b>` + (nSel ? ` · 已选 <b>${nSel}</b> 项` : "");
}

/* 操作进度面板 + 批量执行 */
let opCanceled = false;
function showOp(title, sub) {
  $("#op-panel").hidden = false;
  $("#op-title").textContent = title;
  $("#op-sub").textContent = sub || "";
  const bar = $("#op-bar"); bar.parentElement.classList.remove("indet"); bar.style.width = "0%";
  $("#op-cancel").disabled = false;
}
function setOpIndeterminate(on) {
  const bar = $("#op-bar");
  if (on) { bar.parentElement.classList.add("indet"); }
  else { bar.parentElement.classList.remove("indet"); bar.style.width = "0%"; }
}
function setOp(pct, sub) {
  $("#op-bar").style.width = Math.max(0, Math.min(100, pct)) + "%";
  if (sub !== undefined) $("#op-sub").textContent = sub;
}
function hideOp() { $("#op-panel").hidden = true; }
$("#op-cancel").onclick = () => { opCanceled = true; $("#op-cancel").disabled = true; $("#op-sub").textContent = "正在取消…"; };
async function runBatch(title, items, worker) {
  opCanceled = false;
  showOp(title, `0 / ${items.length}`);
  let done = 0, errs = 0;
  for (const it of items) {
    if (opCanceled) break;
    try { await worker(it); } catch (e) { errs++; }
    done++;
    setOp(items.length ? (done / items.length) * 100 : 100, `${done} / ${items.length}` + (errs ? ` · ${errs} 项失败` : ""));
  }
  const canceled = opCanceled;
  hideOp();
  return { done, errs, canceled };
}
function entryIsDir(vp) {
  const base = state.curPath.replace(/\/$/, "");
  const en = state.entries.find((x) => base + "/" + x.name === vp);
  return en ? en.isDir : false;
}
async function doTransfer(vps, dest, copy) {
  if (!vps || !vps.length) return;
  const items = vps.map((vp) => ({ vpath: vp }));
  const label = copy ? "复制" : "移动";
  const destName = dest.split("/").filter(Boolean).pop() || dest;
  const endpoint = copy ? "/api/copy" : "/api/move";
  if (items.length === 1) {
    opCanceled = false;
    showOp(`正在${label} → ${destName}`, entryIsDir(vps[0]) ? "文件夹较大时可能需要一会儿…" : "处理中…");
    setOpIndeterminate(true);
    try {
      const r = await api(endpoint, { method: "POST", body: { vpaths: vps, dest } });
      toast(r.errors && r.errors.length ? `${label}完成,${r.errors.length} 项失败` : `已${label}到「${destName}」`);
    } catch (e) { toast("失败: " + e.message); }
    setOpIndeterminate(false); hideOp();
  } else {
    const res = await runBatch(`正在${label} ${items.length} 项 → ${destName}`, items, async (it) => {
      const r = await api(endpoint, { method: "POST", body: { vpaths: [it.vpath], dest } });
      if (r.errors && r.errors.length) throw new Error(r.errors[0]);
    });
    toast(res.canceled ? `已取消,完成 ${res.done} 项` : res.errs ? `完成 ${res.done} 项,${res.errs} 项失败` : `已${label} ${res.done} 项`);
  }
  if (state.view === "browse") loadDir();
}
function selectAll() {
  state.selectMode = true;
  $("#btn-select").classList.add("primary");
  $("#file-list").classList.add("selmode");
  state.selected.clear();
  const base = state.curPath.replace(/\/$/, "");
  sortedEntries().forEach((e) => state.selected.add(base + "/" + e.name));
  $$(".frow").forEach((r) => { if (state.selected.has(r.dataset.vpath)) r.classList.add("selected"); });
  syncRowAria();
  updateSelBar();
}

$("#btn-select").onclick = () => {
  state.selectMode = !state.selectMode;
  $("#btn-select").classList.toggle("primary", state.selectMode);
  $("#file-list").classList.toggle("selmode", state.selectMode);
  if (!state.selectMode) state.selected.clear(), $$(".frow.selected").forEach((r) => r.classList.remove("selected")), syncRowAria();
  updateSelBar();
};

$("#btn-sel-cancel").onclick = () => { state.selectMode = false; $("#btn-select").classList.remove("primary"); clearSelection(); };

$("#btn-sel-delete").onclick = async () => {
  const vps = Array.from(state.selected);
  if (!vps.length) return;
  const ok = await askConfirm("删除", `确定删除选中的 ${vps.length} 项?(文件夹将递归删除,可在回收站恢复)`);
  if (!ok) return;
  clearSelection();
  const res = await runBatch(`正在删除 ${vps.length} 项`, vps.map((vp) => ({ vpath: vp })), async (it) => {
    await api("/api/delete", { method: "POST", body: { vpath: it.vpath, recursive: true } });
  });
  toast(res.canceled ? `已取消,删除 ${res.done} 项` : res.errs ? `删除 ${res.done} 项,${res.errs} 项失败` : `已删除 ${res.done} 项`);
  loadDir();
};

$("#btn-sel-move").onclick = () => {
  const vps = Array.from(state.selected);
  if (!vps.length) return;
  openFolderPicker(`移动 ${vps.length} 项到…`, async (dest) => {
    clearSelection();
    await doTransfer(vps, dest, false);
  }, state.curPath);
};

$("#btn-sel-copy").onclick = () => { setClipboard("copy"); };
$("#btn-sel-cut").onclick = () => { setClipboard("cut"); };

/* 打包下载:选中项 / 当前文件夹 */
function zipFileName(vpath) {
  const base = (vpath || "").split("/").filter(Boolean).pop() || "linNas";
  return base + ".zip";
}
$("#btn-sel-zip").onclick = () => {
  const vps = Array.from(state.selected);
  if (!vps.length) return;
  location.href = apiUrl("/api/zip?vpaths=" + encodeURIComponent(vps.join(",")) + "&name=" + encodeURIComponent(zipFileName(state.curPath)));
};
$("#btn-zip-dir").onclick = () => {
  if (!state.curPath) return;
  location.href = apiUrl("/api/zip?vpaths=" + encodeURIComponent(state.curPath) + "&name=" + encodeURIComponent(zipFileName(state.curPath)));
};
function setClipboard(mode) {
  const items = Array.from(state.selected).map((vp) => ({ vpath: vp, name: vp.split("/").pop(), isDir: false }));
  state.clipboard = { mode, items };
  clearSelection(); updatePasteBar();
  toast(`已${mode === "copy" ? "复制" : "剪切"} ${items.length} 项,到目标文件夹点「粘贴」`);
}
$("#btn-paste").onclick = async () => {
  const c = state.clipboard;
  if (!c || !c.items.length) return;
  const vps = c.items.map((i) => i.vpath);
  const copy = c.mode === "copy";
  state.clipboard = null; updatePasteBar();
  await doTransfer(vps, state.curPath, copy);
};
$("#btn-paste-cancel").onclick = () => { state.clipboard = null; updatePasteBar(); };

/* 拖拽辅助 */
let dragVPaths = [];
function isDraggingItems() { return dragVPaths.length > 0; }
function getDragVPaths(ev) {
  if (dragVPaths.length) return dragVPaths.slice();
  try { return JSON.parse(ev.dataTransfer.getData("application/x-linnas-drag") || "[]"); } catch (e) { return []; }
}
async function doMove(vps, dest) { return doTransfer(vps, dest, false); }

/* ============================================================ 改名/删除 */
async function renameEntry(vp, name) {
  const next = await askInput("重命名", name, "新名称");
  if (!next || next === name) return;
  try { await api("/api/rename", { method: "POST", body: { vpath: vp, newName: next } }); loadDir(); toast("已重命名"); }
  catch (e) { toast("失败: " + e.message); }
}
async function deleteEntry(vp, e) {
  const ok = await askConfirm("删除" + (e.isDir ? "文件夹" : "文件"), e.isDir ? `将递归删除文件夹「${e.name}」及其全部内容,不可恢复。` : `将删除「${e.name}」,不可恢复。`);
  if (!ok) return;
  try { await api("/api/delete", { method: "POST", body: { vpath: vp, recursive: true } }); loadDir(); toast("已删除"); }
  catch (err) { toast("失败: " + err.message); }
}

