/* ============================================================ 回收站 */
$("#btn-trash").onclick = async () => { showTrash(); syncTrashViewButtons(); await loadTrash(); };
$("#btn-trash-refresh").onclick = () => loadTrash();
$("#btn-trash-empty").onclick = async () => {
  const ok = await askConfirm("清空回收站", "将彻底删除回收站中的所有文件,不可恢复。");
  if (!ok) return;
  try { const r = await api("/api/trash/empty", { method: "POST", body: {} }); await loadTrash(); toast(`已清理 ${r.count} 项`); }
  catch (e) { toast("失败: " + e.message); }
};
function syncTrashViewButtons() {
  $$("#trash-viewmode button").forEach((b) => b.classList.toggle("on", b.dataset.view === state.trashView));
}
$$("#trash-viewmode button").forEach((b) => {
  b.onclick = () => {
    state.trashView = b.dataset.view === "grid" ? "grid" : "list";
    localStorage.setItem("linnas_trash_view", state.trashView);
    syncTrashViewButtons();
    renderTrash();
  };
});
async function loadTrash() {
  const wrap = $("#trash-list");
  wrap.className = "";
  wrap.innerHTML = '<div class="pempty">加载中…</div>';
  let items = [];
  try { items = await api("/api/trash"); } catch (e) { wrap.innerHTML = `<div class="pempty">加载失败: ${e.message}</div>`; return; }
  state.trash = items || [];
  renderTrash();
}
function trashActions(it) {
  const acts = document.createElement("div"); acts.className = "facts";
  const ab = (ic, title, fn, extra) => { const b = document.createElement("button"); b.className = "btn icon-btn " + (extra || ""); b.title = title; b.setAttribute("aria-label", title); b.innerHTML = svgIcon(ic); b.onclick = (ev) => { ev.stopPropagation(); fn(); }; acts.appendChild(b); };
  ab("refresh", "恢复", async () => {
    try { await api("/api/trash/restore", { method: "POST", body: { id: it.id, lib: it.libId } }); await loadTrash(); toast("已恢复"); }
    catch (e) { toast("失败: " + e.message); }
  });
  ab("trash", "彻底删除", async () => {
    const ok = await askConfirm("彻底删除", `永久删除「${it.name}」?不可恢复。`);
    if (!ok) return;
    try { await api("/api/trash/delete", { method: "POST", body: { id: it.id, lib: it.libId } }); await loadTrash(); toast("已删除"); }
    catch (e) { toast("失败: " + e.message); }
  }, "del");
  return acts;
}
function trashThumbUrl(it, w) {
  return apiUrl(`/api/trash/thumb?id=${enc(it.id)}&lib=${enc(it.libId)}&w=${w || 420}`);
}
function trashIconEl(it, kind, w) {
  const icon = document.createElement("div"); icon.className = "fi t-" + kind;
  if (kind === "image" || kind === "video") {
    icon.classList.add("thumb");
    const img = document.createElement("img");
    img.loading = "lazy"; img.decoding = "async"; img.alt = ""; img.draggable = false;
    img.src = trashThumbUrl(it, w);
    img.onerror = () => { icon.classList.remove("thumb"); icon.innerHTML = svgIcon(kind === "video" ? "video" : "image"); };
    icon.appendChild(img);
  } else {
    icon.innerHTML = svgIcon(kind === "dir" ? "folder" : "file");
  }
  return icon;
}
function renderTrash() {
  const wrap = $("#trash-list");
  wrap.className = "";
  wrap.innerHTML = "";
  if (!state.trash.length) { wrap.innerHTML = '<div class="pempty">回收站是空的</div>'; return; }
  const grid = state.trashView === "grid";
  if (grid) wrap.className = "file-list grid";
  for (const it of state.trash) {
    const kind = it.isDir ? "dir" : kindOf(it.name);
    if (grid) {
      const card = document.createElement("div");
      card.className = "frow" + (it.isDir ? " is-dir" : "");
      const icon = trashIconEl(it, kind, 420);
      const meta = document.createElement("div"); meta.className = "fmain";
      const nm = document.createElement("div"); nm.className = "fname"; nm.textContent = it.name;
      const sb = document.createElement("div"); sb.className = "fsub"; sb.textContent = (it.isDir ? "文件夹" : fmtSize(it.size)) + " · " + fmtTime(it.trashedAt);
      meta.appendChild(nm); meta.appendChild(sb);
      card.appendChild(icon); card.appendChild(meta); card.appendChild(trashActions(it));
      wrap.appendChild(card);
    } else {
      const row = document.createElement("div"); row.className = "vrow";
      const icon = trashIconEl(it, kind, 160);
      const meta = document.createElement("div"); meta.className = "vm";
      meta.innerHTML = `<div class="vname"></div><div class="vsub"></div>`;
      meta.querySelector(".vname").textContent = it.name;
      meta.querySelector(".vsub").textContent = (it.isDir ? "文件夹" : fmtSize(it.size)) + " · 原位置 " + (it.origPath || "") + " · " + fmtTime(it.trashedAt);
      row.appendChild(icon); row.appendChild(meta); row.appendChild(trashActions(it));
      wrap.appendChild(row);
    }
  }
}

/* ============================================================ 存储空间 */
$("#btn-storage").onclick = () => showStorage();
$("#btn-storage-refresh").onclick = () => { loadStorageSummary(); loadStorageTab(); };
$$("#storage-tabs button").forEach((b) => {
  b.onclick = () => setStorageTab(b.dataset.tab);
});

// 供总览「快捷入口」等外部调用：切换存储页签并加载对应数据
function setStorageTab(tab) {
  if (tab !== "dups" && tab !== "trend" && tab !== "patrol" && tab !== "organize" && tab !== "backup") tab = "large";
  state.storageTab = tab;
  $$("#storage-tabs button").forEach((x) => {
    x.classList.toggle("on", x.dataset.tab === state.storageTab);
  });
  $("#storage-large").hidden = state.storageTab !== "large";
  $("#storage-dups").hidden = state.storageTab !== "dups";
  const trendEl = $("#storage-trend");
  if (trendEl) trendEl.hidden = state.storageTab !== "trend";
  const patrolEl = $("#storage-patrol");
  if (patrolEl) patrolEl.hidden = state.storageTab !== "patrol";
  const orgEl = $("#storage-organize");
  if (orgEl) orgEl.hidden = state.storageTab !== "organize";
  const backupEl = $("#storage-backup");
  if (backupEl) backupEl.hidden = state.storageTab !== "backup";
  if (state.storageTab !== "patrol") stopPatrolPoll();
  if (state.storageTab !== "organize") stopOrganizePoll();
  loadStorageTab();
}

function showStorage() {
  state.view = "storage";
  showView("view-storage");
  renderSidebar();
  loadStorageSummary();
  loadStorageTab();
}
function loadStorageTab() {
  if (state.storageTab === "dups") loadDupsStatus();
  else if (state.storageTab === "trend") loadTrend();
  else if (state.storageTab === "patrol") loadPatrol();
  else if (state.storageTab === "organize") loadOrganize();
  else if (state.storageTab === "backup") loadBackup();
  else loadStorageLarge();
}

async function loadStorageSummary() {
  const el = $("#storage-overview");
  const sub = $("#storage-sub");
  try {
    const s = await api("/api/storage/summary");
    renderStorageSummary(s);
  } catch (e) {
    sub.textContent = "无法统计存储占用";
    el.innerHTML = `<div class="st-empty">${e.message || "索引未启用"}</div>`;
  }
  loadDiskHealth();
  loadBreakdown();
}
function renderStorageSummary(s) {
  const el = $("#storage-overview");
  const sub = $("#storage-sub");
  const libs = (s && s.libs) || [];
  state.storageLibs = libs;
  const libCount = (state.libs || []).length;
  const totalMB = (state.disks || []).reduce((sum, d) => sum + (d.totalMB || 0), 0);
  const freeMB = (state.disks || []).reduce((sum, d) => sum + (d.freeMB || 0), 0);
  sub.textContent = libCount
    ? `${libCount} 个存储库 · 共 ${fmtSize(totalMB * 1e6)} 容量剩余 ${fmtSize(freeMB * 1e6)} 可用`
    : `共 ${s.totalFiles || 0} 个文件 · 占用 ${fmtSize(s.totalBytes || 0)}`;
  // 存储库操作卡片（浏览/设置/移除 + 橙色容量条）与总览容量条同语义：宽度=已用占比
  renderLibCards(el, { emptyHint: "添加 H:\\、I:\\ 等目录,手机和浏览器就能开始上传、播放。" });
}

async function loadStorageLarge() {
  const el = $("#storage-large");
  el.innerHTML = '<div class="st-empty">加载中…</div>';
  let r;
  try { r = await api("/api/storage/large?limit=100"); }
  catch (e) { el.innerHTML = `<div class="st-empty">加载失败: ${e.message}</div>`; return; }
  state.storageLarge = (r && r.items) || [];
  el.innerHTML = "";
  const head = document.createElement("div"); head.className = "st-toolbar";
  const h = document.createElement("span"); h.className = "st-hint";
  h.textContent = `最大的 ${state.storageLarge.length} 个文件 · 合计 ${fmtSize((r && r.totalSize) || 0)}`;
  head.appendChild(h);
  el.appendChild(head);
  if (!state.storageLarge.length) { const e2 = document.createElement("div"); e2.className = "st-empty"; e2.textContent = "没有找到文件（需先建立文件索引）"; el.appendChild(e2); return; }
  const iconMap = { video: "video", image: "image", audio: "music", archive: "archive", file: "file" };
  const list = document.createElement("div"); list.className = "st-list";
  for (const it of state.storageLarge) {
    const kind = it.kind || kindOf(it.name);
    const row = document.createElement("div"); row.className = "vrow";
    const icon = document.createElement("div"); icon.className = "fi t-" + kind;
    icon.innerHTML = svgIcon(iconMap[kind] || "file");
    const meta = document.createElement("div"); meta.className = "vm";
    meta.innerHTML = `<div class="vname"></div><div class="vsub"></div>`;
    meta.querySelector(".vname").textContent = it.name;
    meta.querySelector(".vsub").textContent = it.path + " · " + fmtSize(it.size) + (it.modTime ? " · " + fmtTime(it.modTime) : "");
    const acts = document.createElement("div"); acts.className = "facts";
    const ab = (ic, title, fn) => { const b = document.createElement("button"); b.className = "btn icon-btn"; b.title = title; b.setAttribute("aria-label", title); b.innerHTML = svgIcon(ic); b.onclick = (ev) => { ev.stopPropagation(); fn(); }; acts.appendChild(b); };
    ab("folder", "打开所在文件夹", () => openPath(it.path.replace(/\/[^/]*$/, "") || "/"));
    ab("info", "详情", () => showInfo(it.path));
    ab("download", "下载", () => { location.href = apiUrl("/api/raw?dl=1&vpath=" + enc(it.path)); });
    row.appendChild(icon); row.appendChild(meta); row.appendChild(acts);
    list.appendChild(row);
  }
  el.appendChild(list);
}

function stopDupPoll() { if (state.storageScanTimer) { clearTimeout(state.storageScanTimer); state.storageScanTimer = null; } }
async function loadDupsStatus() {
  try {
    const d = await api("/api/storage/duplicates");
    renderStorageDups(d);
    if (d && d.scanning) pollDupScan();
  } catch (e) {
    $("#storage-dups").innerHTML = `<div class="st-empty">加载失败: ${e.message}</div>`;
  }
}
function pollDupScan() {
  stopDupPoll();
  state.storageScanTimer = setTimeout(async () => {
    state.storageScanTimer = null;
    if (state.view !== "storage") return;
    let d;
    try { d = await api("/api/storage/duplicates"); } catch (e) { return; }
    renderStorageDups(d);
    if (d && d.scanning) pollDupScan();
  }, 1000);
}
async function startDupScan() {
  let r;
  try { r = await api("/api/storage/duplicates/scan", { method: "POST", body: { minSizeMB: 1 } }); }
  catch (e) { toast("失败: " + e.message); return; }
  if (r && r.busy) toast("已有扫描在进行中");
  await loadDupsStatus();
}
function renderStorageDups(d) {
  const el = $("#storage-dups");
  state.storageDups = d || {};
  d = d || {};
  el.innerHTML = "";

  // 顶部工具栏
  const bar = document.createElement("div"); bar.className = "st-toolbar";
  const scanBtn = document.createElement("button"); scanBtn.className = "btn primary";
  if (d.scanning) { scanBtn.disabled = true; scanBtn.innerHTML = svgIcon("refresh") + " 扫描中…"; }
  else scanBtn.innerHTML = svgIcon("search") + " 扫描重复文件";
  scanBtn.onclick = () => startDupScan();
  bar.appendChild(scanBtn);
  const hint = document.createElement("span"); hint.className = "st-hint";
  if (d.scanning) hint.textContent = "正在扫描重复文件，请稍候…";
  else if (d.scannedAt) hint.textContent = `上次扫描 ${fmtTime(d.scannedAt)} · 最小 ${fmtSize(d.minSize || 0)} · ${d.candidateGroups || 0} 组 / ${d.candidateFiles || 0} 个文件 · 可释放 ${fmtSize(d.wastedBytes || 0)}`;
  else hint.textContent = "按大小分组 + 抽样哈希判定候选，删除前需人工确认；文件将移入回收站，可恢复。";
  bar.appendChild(hint);
  el.appendChild(bar);

  // 进度条
  if (d.scanning) {
    const pr = d.progress || { done: 0, total: 0 };
    const pct = pr.total ? Math.min(100, Math.round((pr.done / pr.total) * 100)) : 0;
    const pg = document.createElement("div"); pg.className = "st-progress";
    const track = document.createElement("div"); track.className = "st-bar";
    const fill = document.createElement("i");
    if (pr.total) fill.style.width = pct + "%"; else track.classList.add("indet");
    track.appendChild(fill);
    const pctTxt = document.createElement("span"); pctTxt.className = "st-pct";
    pctTxt.textContent = pr.total ? `${pr.done} / ${pr.total}（${pct}%）` : "扫描中…";
    pg.appendChild(track); pg.appendChild(pctTxt);
    el.appendChild(pg);
  }

  const groups = d.groups || [];
  if (!groups.length) {
    const e2 = document.createElement("div"); e2.className = "st-empty";
    e2.textContent = d.scanning ? "" : (d.scannedAt ? "未发现重复文件。" : "点击「扫描重复文件」开始检测。");
    if (e2.textContent) el.appendChild(e2);
    return;
  }

  // 分组
  groups.forEach((g) => {
    const files = g.files || [];
    const gWrap = document.createElement("div"); gWrap.className = "dup-group";
    const head = document.createElement("div"); head.className = "dup-head";
    const title = document.createElement("div"); title.className = "dh-title";
    title.textContent = `重复组 · ${files.length} 个文件 · 每个 ${fmtSize(g.size)}`;
    const meta = document.createElement("div"); meta.className = "dh-meta";
    const save = document.createElement("span"); save.className = "dh-save";
    save.textContent = `可节省 ${fmtSize((g.size || 0) * Math.max(0, files.length - 1))}`;
    meta.appendChild(save);
    head.appendChild(title); head.appendChild(meta);
    gWrap.appendChild(head);

    const filesWrap = document.createElement("div"); filesWrap.className = "dup-files";
    files.forEach((f, idx) => {
      const row = document.createElement("div"); row.className = "dup-file";
      const lab = document.createElement("label");
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.dataset.vpath = f.path;
      cb.checked = idx !== 0; // 默认勾选除第一项外的副本，至少保留一份
      const inner = document.createElement("div"); inner.className = "df-inner";
      const nm = document.createElement("span"); nm.className = "df-name"; nm.textContent = f.name;
      const pth = document.createElement("span"); pth.className = "df-path"; pth.textContent = f.path;
      inner.appendChild(nm); inner.appendChild(pth);
      lab.appendChild(cb); lab.appendChild(inner);
      const keep = document.createElement("span"); keep.className = "df-keep";
      const updKeep = () => { keep.textContent = cb.checked ? "将删除" : "保留"; keep.classList.toggle("del", cb.checked); };
      cb.addEventListener("change", () => {
        const boxes = Array.from(filesWrap.querySelectorAll('input[type="checkbox"]'));
        if (boxes.every((x) => x.checked)) { cb.checked = false; toast("每组至少保留一份"); }
        updKeep(); updateDupDeleteBtn();
      });
      updKeep();
      row.appendChild(lab); row.appendChild(keep);
      filesWrap.appendChild(row);
    });
    gWrap.appendChild(filesWrap);
    el.appendChild(gWrap);
  });

  // 底部删除
  const acts = document.createElement("div"); acts.className = "dup-actions";
  const delBtn = document.createElement("button"); delBtn.className = "btn danger"; delBtn.id = "dup-delete-btn";
  delBtn.innerHTML = svgIcon("trash") + " 删除选中副本（移入回收站）";
  delBtn.onclick = deleteSelectedDups;
  const note = document.createElement("span"); note.className = "st-hint"; note.textContent = "选中项将移入各自存储库的回收站，可随时恢复。";
  acts.appendChild(delBtn); acts.appendChild(note);
  el.appendChild(acts);
  updateDupDeleteBtn();
}
function updateDupDeleteBtn() {
  const btn = $("#dup-delete-btn");
  if (!btn) return;
  const n = $$('#storage-dups input[type="checkbox"]:checked').length;
  btn.disabled = n === 0;
  btn.title = n === 0 ? "请先勾选要删除的副本" : `删除 ${n} 个副本`;
}
async function deleteSelectedDups() {
  const paths = $$('#storage-dups input[type="checkbox"]:checked').map((b) => b.dataset.vpath).filter(Boolean);
  if (!paths.length) { toast("未选中任何副本"); return; }
  const ok = await askConfirm("删除重复副本", `将把 ${paths.length} 个副本移入回收站（可恢复）。确定继续？`, "删除");
  if (!ok) return;
  let done = 0, errs = 0;
  for (const p of paths) {
    try { await api("/api/delete", { method: "POST", body: { vpath: p } }); done++; }
    catch (e) { errs++; }
  }
  toast(errs ? `已删除 ${done} 项，${errs} 项失败` : `已删除 ${done} 项，正在重新扫描…`);
  await startDupScan();
}

/* ============================================================ 存储趋势(批次 1) */
// 与后端 total 的口径一致:最后一点 - 7 天前最近一点;不足 7 天则与最早一点比
function trWeekDeltaOf(points) {
  const pts = (Array.isArray(points) ? points : []).filter((p) => p && isFinite(p.bytes));
  if (pts.length < 2) return { bytes: 0, pct: 0 };
  const last = pts[pts.length - 1];
  const cutoff = (Number(last.t) || 0) - 7 * 86400;
  let ref = pts[0];
  for (const p of pts) {
    if ((Number(p.t) || 0) >= cutoff) { ref = p; break; }
  }
  const bytes = (Number(last.bytes) || 0) - (Number(ref.bytes) || 0);
  const prev = Number(ref.bytes) || 0;
  const pct = prev > 0 ? (bytes / prev) * 100 : 0;
  return { bytes, pct };
}
function trSignedSize(n) {
  if (!isFinite(n)) n = 0;
  return (n > 0 ? "+" : n < 0 ? "-" : "") + fmtSize(Math.abs(n));
}
function trSignedPct(p) {
  if (!isFinite(p)) p = 0;
  const v = Math.round(p * 10) / 10;
  return (v > 0 ? "+" : v < 0 ? "-" : "") + Math.abs(v).toFixed(1) + "%";
}
// 手写 SVG 面积/折线图:X 轴按点等距,Y 轴默认 0..max(bytes);fitRange 时按 min..max 拉伸(用于迷你 sparkline)
function trSvgChart(points, cls, W, H, fitRange) {
  W = W || 600; H = H || 120;
  const NS = "http://www.w3.org/2000/svg";
  const raw = (Array.isArray(points) ? points : []).filter((p) => p && isFinite(p.bytes));
  const pts = raw.length === 1 ? [raw[0], raw[0]] : raw;
  if (!pts.length) return null;
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 " + W + " " + H);
  svg.setAttribute("width", String(W));
  svg.setAttribute("height", String(H));
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", cls);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "存储占用趋势");
  const pad = 4;
  const innerW = Math.max(1, W - pad * 2);
  const innerH = Math.max(1, H - pad * 2);
  const values = pts.map((p) => Math.max(0, Number(p.bytes) || 0));
  const maxB = Math.max(1, ...values);
  const minB = fitRange ? Math.min(...values) : 0;
  const range = Math.max(1, maxB - minB);
  const x = (i) => pad + (innerW * i) / (pts.length - 1);
  const y = (b) => pad + innerH - ((Math.max(0, Number(b) || 0) - minB) / range) * innerH;
  let d = "";
  pts.forEach((p, i) => { d += (i ? "L" : "M") + x(i).toFixed(1) + "," + y(p.bytes).toFixed(1); });
  const baseY = pad + innerH;
  const area = document.createElementNS(NS, "path");
  area.setAttribute("class", "tr-area");
  area.setAttribute("d", d + " L" + (pad + innerW) + "," + baseY + " L" + pad + "," + baseY + " Z");
  const line = document.createElementNS(NS, "path");
  line.setAttribute("class", "tr-line");
  line.setAttribute("d", d);
  line.setAttribute("vector-effect", "non-scaling-stroke");
  svg.appendChild(area);
  svg.appendChild(line);
  return svg;
}
function trTrendCard(name, points, delta, pct) {
  const pts = (Array.isArray(points) ? points : []).filter((p) => p && isFinite(p.bytes));
  const cur = pts.length ? fmtSize(Number(pts[pts.length - 1].bytes) || 0) : "0 B";
  const card = document.createElement("div"); card.className = "tr-card";
  const head = document.createElement("div"); head.className = "tr-head";
  head.appendChild(ovEl("span", "tr-name", name));
  head.appendChild(ovEl("span", "tr-now", cur));
  card.appendChild(head);
  const svg = trSvgChart(pts, "tr-chart", 600, 120);
  if (svg) card.appendChild(svg);
  const meta = document.createElement("div"); meta.className = "tr-meta";
  meta.textContent = "共 " + cur + " · 本周 " + trSignedSize(delta) + " · " + trSignedPct(pct);
  card.appendChild(meta);
  return card;
}
async function loadTrend() {
  const el = $("#storage-trend");
  if (!el) return;
  el.innerHTML = '<div class="st-empty">加载中…</div>';
  const days = state.trendDays || 30;
  let r;
  try { r = await api("/api/storage/trend?days=" + days); }
  catch (e) { el.innerHTML = `<div class="st-empty">加载失败: ${e.message}</div>`; return; }
  renderTrend(r || {}, days);
}
function renderTrend(r, days) {
  const el = $("#storage-trend");
  if (!el) return;
  el.innerHTML = "";
  days = days || r.days || state.trendDays || 30;

  // 7 / 30 / 90 天切换(复用 .seg 分段按钮)
  const bar = document.createElement("div"); bar.className = "st-toolbar";
  const seg = document.createElement("div"); seg.className = "seg";
  for (const d of [7, 30, 90]) {
    const b = document.createElement("button");
    b.textContent = d + " 天";
    if (d === days) b.classList.add("on");
    b.onclick = () => { if (state.trendDays !== d) { state.trendDays = d; loadTrend(); } };
    seg.appendChild(b);
  }
  bar.appendChild(seg);
  const hint = document.createElement("span"); hint.className = "st-hint";
  hint.textContent = "扫描完成后按整点记录各库占用快照(最多保留 400 天)。";
  bar.appendChild(hint);
  el.appendChild(bar);

  const libs = Array.isArray(r.libs) ? r.libs : [];
  const total = r.total || {};
  const totalPts = Array.isArray(total.points) ? total.points : [];
  const libsWithPts = libs.filter((l) => l && Array.isArray(l.points) && l.points.length);
  if (!libsWithPts.length && !totalPts.length) {
    el.appendChild(ovEl("div", "st-empty", "还没有足够的历史快照，扫描几次后即可看到趋势"));
    return;
  }

  // 全部库合计
  if (totalPts.length) {
    let tb = Number(total.weekDeltaBytes);
    let tp = Number(total.weekDeltaPct);
    const d = trWeekDeltaOf(totalPts);
    if (!isFinite(tb)) tb = d.bytes;
    if (!isFinite(tp)) tp = d.pct;
    el.appendChild(trTrendCard("全部存储库", totalPts, tb, tp));
  }
  // 每个库一条
  for (const lib of libsWithPts) {
    const d = trWeekDeltaOf(lib.points);
    el.appendChild(trTrendCard(lib.name || lib.id || "存储库", lib.points, d.bytes, d.pct));
  }
}

/* ============================================================ 磁盘健康(批次 1) */
async function loadDiskHealth(lib) {
  if (lib === undefined) lib = state.diskLib || "libs";
  state.diskLib = lib || "libs";
  const seq = (state.diskHealthSeq || 0) + 1;
  state.diskHealthSeq = seq;
  let h = null;
  // libs(默认): 不传参数 → 后端只返回承载已添加存储库的磁盘; all: 全部磁盘; 其它: 指定库
  let q = "";
  if (state.diskLib === "all") q = "?lib=all";
  else if (state.diskLib && state.diskLib !== "libs") q = "?lib=" + enc(state.diskLib);
  try { h = await api("/api/disks/health" + q); } catch (e) { h = null; }
  if (seq !== state.diskHealthSeq) return; // 已有更新的请求,丢弃旧结果
  state.diskHealth = h;
  renderDiskHealth();
}
function renderDiskHealth() {
  const host = $("#storage-overview");
  if (!host) return;
  const old = $("#storage-health");
  if (old) old.remove();
  const h = state.diskHealth;
  if (!h || h.supported !== true) return; // 不支持或接口不可用:整段隐藏
  const disks = Array.isArray(h.disks) ? h.disks : [];

  const card = document.createElement("div"); card.className = "dh-card"; card.id = "storage-health";
  const anyBad = disks.some((dk) => (dk.healthStatus || "") !== "Healthy");
  if (anyBad) card.classList.add("warn");
  const head = document.createElement("div"); head.className = "dh-head";
  head.appendChild(ovEl("span", "dh-h", "磁盘健康"));

  // 存储库下拉: 已添加的存储库(默认) + 各库 + 全部磁盘
  const tools = document.createElement("div"); tools.className = "dh-tools";
  const libs = (Array.isArray(state.storageLibs) && state.storageLibs.length)
    ? state.storageLibs
    : (Array.isArray(state.libs) ? state.libs : []);
  const known = state.diskLib === "libs" || state.diskLib === "all" || libs.some((l) => l && l.id === state.diskLib);
  if (!known) state.diskLib = "libs";
  const sel = document.createElement("select");
  sel.className = "dh-lib-select"; sel.title = "按存储库筛选磁盘";
  sel.setAttribute("aria-label", "按存储库筛选磁盘");
  const optLibs = document.createElement("option"); optLibs.value = "libs"; optLibs.textContent = "已添加的存储库"; sel.appendChild(optLibs);
  for (const lib of libs) {
    if (!lib || !lib.id) continue;
    const o = document.createElement("option"); o.value = lib.id; o.textContent = lib.name || lib.id; sel.appendChild(o);
  }
  const optAll = document.createElement("option"); optAll.value = "all"; optAll.textContent = "全部磁盘"; sel.appendChild(optAll);
  sel.value = state.diskLib || "libs";
  sel.onchange = () => { loadDiskHealth(sel.value); };
  tools.appendChild(sel);
  if (h.at) tools.appendChild(ovEl("span", "dh-at", "检测于 " + fmtTime(h.at)));
  head.appendChild(tools);
  card.appendChild(head);

  if (h.note) card.appendChild(ovEl("div", "dh-note", h.note));

  if (!disks.length) {
    if (!h.note) {
      const msg = state.diskLib === "libs"
        ? "尚未添加存储库，或存储库所在磁盘不在本机物理磁盘列表内"
        : (state.diskLib && state.diskLib !== "all")
          ? "该存储库所在磁盘不在本机物理磁盘列表内"
          : "未检测到本机物理磁盘信息";
      card.appendChild(ovEl("div", "dh-empty", msg));
    }
    host.appendChild(card);
    return;
  }

  const list = document.createElement("div"); list.className = "dh-list";
  for (const dk of disks) {
    const bad = (dk.healthStatus || "") !== "Healthy";
    const row = document.createElement("div"); row.className = "dh-item" + (bad ? " warn" : "");

    // 第一行:盘符 · 型号 · 介质 · 健康状态
    const top = document.createElement("div"); top.className = "dh-row";
    const parts = [
      ["dh-drive", dk.drive || "—"],
      ["dh-model", dk.model || "未知型号"],
      ["dh-media", dk.mediaType || "—"],
      ["dh-health", dk.healthStatus || "—"],
    ];
    parts.forEach(([cls, txt], i) => {
      if (i) top.appendChild(ovEl("span", "dh-sep", "·"));
      top.appendChild(ovEl("span", cls, txt));
    });
    row.appendChild(top);

    // 第二行:容量进度条 + 已用/可用/总量(与存储库卡片一致:绿条=剩余可用)
    const totalGB = Number(dk.totalGB), freeGB = Number(dk.freeGB);
    const hasCap = isFinite(totalGB) && totalGB > 0 && isFinite(freeGB) && freeGB >= 0;
    if (hasCap) {
      const freePct = Math.max(0, Math.min(100, Math.round((freeGB / totalGB) * 100)));
      const usedPct = 100 - freePct;
      const cap = document.createElement("div"); cap.className = "dh-cap";
      const bar = document.createElement("div"); bar.className = "bar" + (freePct < 8 ? " hot" : "");
      const fill = document.createElement("i"); fill.style.width = freePct + "%";
      bar.appendChild(fill);
      cap.appendChild(bar);
      cap.appendChild(ovEl("span", "dh-cap-text",
        `已用 ${usedPct}% · 可用 ${fmtSize(freeGB * 1073741824)} / ${fmtSize(totalGB * 1073741824)}`));
      row.appendChild(cap);
    } else {
      const sz = Number(dk.sizeGB);
      row.appendChild(ovEl("span", "dh-cap-text dh-cap-na",
        isFinite(sz) && sz > 0 ? `物理磁盘 ${Math.round(sz)} GB` : "容量未知"));
    }
    list.appendChild(row);
  }
  card.appendChild(list);
  host.appendChild(card);
}

/* ============================================================ 校验巡检(批次 2) */
function stopPatrolPoll() { if (state.patrolTimer) { clearTimeout(state.patrolTimer); state.patrolTimer = null; } }

function patrolElapsed(st) {
  if (!st || !st.startedAt) return "0:00";
  const end = st.running ? Math.floor(Date.now() / 1000) : (st.finishedAt || st.startedAt);
  let sec = end - st.startedAt;
  if (!isFinite(sec) || sec < 0) sec = 0;
  return fmtDur(sec) || "0:00";
}

async function loadPatrol() {
  const el = $("#storage-patrol");
  if (!el) return;
  if (!state.patrolStatus) el.innerHTML = '<div class="st-empty">读取巡检状态…</div>';
  let st = null;
  try { st = await api("/api/storage/patrol/status"); } catch (e) { st = null; }
  if (st) state.patrolStatus = st;
  renderPatrol(state.patrolStatus);
  if (state.patrolStatus && state.patrolStatus.running) pollPatrol();
  else loadPatrolLast();
}

function pollPatrol() {
  stopPatrolPoll();
  state.patrolTimer = setTimeout(async () => {
    state.patrolTimer = null;
    if (state.view !== "storage" || state.storageTab !== "patrol") return;
    let st = null;
    try { st = await api("/api/storage/patrol/status"); } catch (e) { st = null; }
    if (!st) return;
    state.patrolStatus = st;
    renderPatrol(st);
    if (st.running) pollPatrol();
    else loadPatrolLast();
  }, 1200);
}

async function loadPatrolLast() {
  let r = null;
  try { r = await api("/api/storage/patrol/last?limit=1"); } catch (e) { r = null; }
  const items = (r && r.items) || [];
  state.patrolLast = items[0] || null;
  renderPatrolLast();
}

async function startPatrol() {
  const mode = state.patrolMode || "quick";
  try { await api("/api/storage/patrol/start?mode=" + enc(mode), { method: "POST" }); }
  catch (e) {
    if (/already running|已有/i.test(e.message || "")) toast("已有巡检在进行");
    else toast("启动失败：" + (e.message || "未知错误"));
    return;
  }
  toast("巡检已开始（" + (mode === "deep" ? "深度" : "快速") + "）");
  await loadPatrol();
}

async function cancelPatrol() {
  try { await api("/api/storage/patrol/cancel", { method: "POST" }); toast("已请求取消巡检"); }
  catch (e) { toast("取消失败：" + (e.message || "未知错误")); }
  loadPatrol();
}

function patrolGroups(st) {
  const wrap = document.createElement("div"); wrap.className = "pt-groups";
  wrap.appendChild(patrolGroup("内容已变化", "changed", (st && st.changed) || []));
  wrap.appendChild(patrolGroup("文件缺失", "missing", (st && st.missing) || []));
  wrap.appendChild(patrolGroup("读取失败", "failed", (st && st.failed) || []));
  return wrap;
}

function patrolGroup(title, cls, items) {
  const arr = Array.isArray(items) ? items : [];
  const g = document.createElement("div"); g.className = "pt-group pt-" + cls;
  const head = document.createElement("div"); head.className = "pt-group-head";
  head.appendChild(ovEl("span", "pt-group-title", title));
  head.appendChild(ovEl("span", "pt-group-count", arr.length + " 项"));
  g.appendChild(head);
  if (!arr.length) { g.appendChild(ovEl("div", "pt-empty", "无")); return g; }
  const rows = document.createElement("div"); rows.className = "pt-rows";
  for (const it of arr) {
    const row = document.createElement("div"); row.className = "pt-row";
    row.title = "点击跳到文件所在目录";
    row.appendChild(ovEl("div", "pt-path", it.path || it.name || ""));
    if (it.reason) row.appendChild(ovEl("div", "pt-reason", it.reason));
    row.onclick = () => patrolJump(it);
    rows.appendChild(row);
  }
  g.appendChild(rows);
  return g;
}

function patrolJump(it) {
  let vp = it && it.path ? String(it.path) : "";
  if (vp && vp.charAt(0) !== "/" && it && it.libId) vp = "/" + it.libId + "/" + vp.replace(/^\/+/, "");
  if (vp && /^\/lib[^/]+/.test(vp)) {
    const dir = vp.replace(/\/[^/]*$/, "") || "/";
    openPath(dir);
    return;
  }
  if (vp) { copyText(vp); toast("已复制路径，无法自动定位目录"); return; }
  toast("无法定位该文件");
}

function renderPatrol(st) {
  const el = $("#storage-patrol");
  if (!el) return;
  el.innerHTML = "";
  const running = !!(st && st.running);
  const mode = running ? ((st && st.mode) || state.patrolMode || "quick") : (state.patrolMode || "quick");

  const card = document.createElement("div"); card.className = "pt-card";
  const bar = document.createElement("div"); bar.className = "pt-bar";

  // 模式分段(运行中禁用)
  const seg = document.createElement("div"); seg.className = "seg pt-mode";
  [["quick", "快速"], ["deep", "深度"]].forEach(([v, label]) => {
    const b = document.createElement("button"); b.type = "button"; b.textContent = label;
    if (v === mode) b.classList.add("on");
    b.disabled = running;
    b.onclick = () => { if (state.patrolMode !== v) { state.patrolMode = v; renderPatrol(state.patrolStatus); } };
    seg.appendChild(b);
  });
  bar.appendChild(seg);

  const startBtn = document.createElement("button"); startBtn.className = "btn primary pt-start";
  startBtn.innerHTML = svgIcon("search") + " 开始巡检";
  startBtn.disabled = running;
  startBtn.onclick = () => startPatrol();
  bar.appendChild(startBtn);

  if (running) {
    const cancelBtn = document.createElement("button"); cancelBtn.className = "btn danger pt-cancel";
    cancelBtn.textContent = "取消";
    cancelBtn.onclick = () => cancelPatrol();
    bar.appendChild(cancelBtn);
  }
  card.appendChild(bar);

  // 进度 + 状态行
  const done = Number((st && st.done) || 0);
  const total = Number((st && st.total) || 0);
  if (running || done || total) {
    const prog = document.createElement("div"); prog.className = "pt-progress";
    const track = document.createElement("div"); track.className = "pt-track";
    const fill = document.createElement("i"); fill.className = "pt-fill";
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : (running ? 0 : 100);
    if (total > 0 || !running) fill.style.width = pct + "%"; else track.classList.add("indet");
    track.appendChild(fill);
    prog.appendChild(track);
    const stat = document.createElement("span"); stat.className = "pt-stat";
    stat.textContent = `${done}/${total || "?"} · ${pct}% · 已用时 ${patrolElapsed(st)}`;
    prog.appendChild(stat);
    card.appendChild(prog);
  }
  if (running && st && st.current) card.appendChild(ovEl("div", "pt-current", "当前：" + st.current));
  if (!running && st && st.lastError) card.appendChild(ovEl("div", "pt-current err", "上次错误：" + st.lastError));
  el.appendChild(card);

  el.appendChild(patrolGroups(st));

  const last = document.createElement("div"); last.className = "pt-last"; last.id = "pt-last";
  el.appendChild(last);
  renderPatrolLast();
}

function renderPatrolLast() {
  const el = $("#pt-last");
  if (!el) return;
  el.innerHTML = "";
  el.appendChild(ovEl("div", "pt-last-head", "上次巡检"));
  const it = state.patrolLast;
  if (!it) { el.appendChild(ovEl("div", "pt-last-empty", "暂无巡检记录")); return; }
  const bits = [];
  bits.push(it.startedAt ? fmtTime(it.startedAt) : "—");
  bits.push(it.mode === "deep" ? "深度" : "快速");
  if (it.cancelled) bits.push("已取消");
  if (it.durationSec !== undefined && it.durationSec !== null) bits.push("耗时 " + (fmtDur(it.durationSec) || Math.round(it.durationSec) + " 秒"));
  el.appendChild(ovEl("div", "pt-last-meta", bits.join(" · ")));
  const stats = document.createElement("div"); stats.className = "pt-last-stats";
  const add = (cls, label, n) => stats.appendChild(ovEl("span", "pt-last-stat pt-" + cls, label + " " + (Number(n) || 0)));
  add("changed", "内容已变化", it.changed);
  add("missing", "文件缺失", it.missing);
  add("failed", "读取失败", it.failed);
  el.appendChild(stats);
}

/* ============================================================ 自动整理(批次 4) */
const ORG_GROUP_LABELS = { ext: "按扩展名", kind: "按类型", "year-month": "按年月", none: "不分组" };
const ORG_KIND_LABELS = { video: "视频", image: "图片", audio: "音频", other: "其它" };

function stopOrganizePoll() {
  if (state.organizeTimer) { clearTimeout(state.organizeTimer); state.organizeTimer = null; }
}

async function loadOrganize() {
  if (!isAdmin()) {
    const el = $("#storage-organize");
    if (el) el.innerHTML = "";
    return;
  }
  try {
    const [rules, st] = await Promise.all([
      api("/api/organize/rules"),
      api("/api/organize/status"),
    ]);
    state.organizeRules = rules.rules || [];
    state.organizeStatus = st;
    renderOrganize();
    if (st && st.running) pollOrganize();
    else {
      stopOrganizePoll();
      const jobs = await api("/api/organize/jobs");
      state.organizeJobs = jobs.items || [];
      renderOrganizeJobs();
    }
  } catch (e) {
    toast("加载自动整理失败: " + e.message);
  }
}

function pollOrganize() {
  stopOrganizePoll();
  state.organizeTimer = setTimeout(async () => {
    if (state.view !== "storage" || state.storageTab !== "organize") return;
    try {
      const st = await api("/api/organize/status");
      state.organizeStatus = st;
      renderOrganize();
      if (st && st.running) pollOrganize();
      else {
        const jobs = await api("/api/organize/jobs");
        state.organizeJobs = jobs.items || [];
        renderOrganizeJobs();
        toast(st.kind === "undo" ? "撤销完成" : "整理完成");
      }
    } catch { pollOrganize(); }
  }, 1200);
}

function orgLibName(id) {
  const lib = (state.storageLibs || []).find((l) => l.id === id);
  if (lib) return lib.name || lib.id;
  const all = state.libs || [];
  const l2 = all.find((x) => x.id === id);
  return l2 ? (l2.name || l2.id) : (id || "—");
}

function orgRuleSummary(r) {
  const m = r.match || {}, a = r.action || {};
  const bits = [];
  if (m.matchPathPrefix) bits.push("目录 " + m.matchPathPrefix);
  if (m.exts && m.exts.length) bits.push("扩展名 " + m.exts.join("/"));
  if (m.nameContains) bits.push("名称含 " + m.nameContains);
  if (m.kind) bits.push("类型 " + (ORG_KIND_LABELS[m.kind] || m.kind));
  if (m.minSizeMB) bits.push("≥" + m.minSizeMB + "MB");
  if (m.maxSizeMB) bits.push("≤" + m.maxSizeMB + "MB");
  if (m.olderThanDays) bits.push("早于 " + m.olderThanDays + " 天");
  if (!bits.length) bits.push("全部文件");
  bits.push("→ " + (a.moveTo || "/") + (a.groupBy && a.groupBy !== "none" ? " · " + (ORG_GROUP_LABELS[a.groupBy] || a.groupBy) : ""));
  return bits.join(" · ");
}

function renderOrganize() {
  const el = $("#storage-organize");
  if (!el) return;
  el.innerHTML = "";
  const st = state.organizeStatus || {};
  const running = !!st.running;

  // 进度卡片(运行中)
  if (running) {
    const card = ovEl("div", "pt-card");
    const head = ovEl("div", "pt-last-head", st.kind === "undo" ? "正在撤销…" : "正在整理…");
    card.appendChild(head);
    const pct = st.total > 0 ? Math.round((st.done / st.total) * 100) : 0;
    const prog = ovEl("div", "pt-progress");
    const track = ovEl("div", "pt-track");
    const fill = ovEl("div", "pt-fill");
    fill.style.width = pct + "%";
    track.appendChild(fill);
    prog.appendChild(track);
    prog.appendChild(ovEl("div", "pt-stat", st.done + "/" + st.total + " · " + pct + "%"));
    card.appendChild(prog);
    if (st.current) card.appendChild(ovEl("div", "pt-current", st.current));
    if (st.lastError) card.appendChild(ovEl("div", "pt-current err", st.lastError));
    const bar = ovEl("div", "pt-bar");
    const cancelBtn = ovEl("button", "btn danger");
    cancelBtn.innerHTML = svgIcon("refresh") + " 请求取消";
    cancelBtn.onclick = async () => {
      try { await api("/api/organize/cancel", { method: "POST" }); toast("已请求取消"); }
      catch (e) { toast("取消失败: " + e.message); }
    };
    bar.appendChild(cancelBtn);
    card.appendChild(bar);
    el.appendChild(card);
  }

  // 规则列表卡片
  const card = ovEl("div", "pt-card");
  const bar = ovEl("div", "pt-bar");
  const title = ovEl("div", "pt-last-head", "整理规则");
  bar.appendChild(title);
  const addBtn = ovEl("button", "btn primary");
  addBtn.innerHTML = svgIcon("folder-plus") + " 新建规则";
  addBtn.disabled = running;
  addBtn.onclick = () => openOrganizeEditor(null);
  bar.appendChild(addBtn);
  card.appendChild(bar);
  if (!state.organizeRules.length) {
    card.appendChild(ovEl("div", "pt-empty", "还没有规则。新建一条规则,把指定文件自动移动到目标目录。"));
  } else {
    const groups = ovEl("div", "pt-groups");
    for (const r of state.organizeRules) {
      const g = ovEl("div", "pt-group" + (r.enabled ? "" : " pt-disabled"));
      const head = ovEl("div", "pt-group-head");
      const t = ovEl("div", "pt-group-title", (r.name || r.id) + "（" + orgLibName(r.libId) + "）");
      head.appendChild(t);
      head.appendChild(ovEl("div", "pt-group-count", r.enabled ? "启用" : "停用"));
      g.appendChild(head);
      const rows = ovEl("div", "pt-rows");
      const row = ovEl("div", "pt-row");
      row.appendChild(ovEl("div", "pt-path", orgRuleSummary(r)));
      row.appendChild(ovEl("div", "pt-reason", "目标 " + orgLibName(r.libId) + ":" + (r.action && r.action.moveTo || "/")));
      rows.appendChild(row);
      g.appendChild(rows);
      const ops = ovEl("div", "pt-bar org-ops");
      const editBtn = ovEl("button", "btn");
      editBtn.textContent = "编辑";
      editBtn.disabled = running;
      editBtn.onclick = () => openOrganizeEditor(r);
      const previewBtn = ovEl("button", "btn");
      previewBtn.textContent = "预览";
      previewBtn.disabled = running;
      previewBtn.onclick = () => runOrganizePreview(r.id);
      const runBtn = ovEl("button", "btn primary");
      runBtn.textContent = "执行";
      runBtn.disabled = running;
      runBtn.onclick = () => confirmOrganizeRun(r.id);
      const delBtn = ovEl("button", "btn danger");
      delBtn.textContent = "删除";
      delBtn.disabled = running;
      delBtn.onclick = async () => {
        const ok = await askConfirm("删除规则", `删除整理规则「${r.name || r.id}」?不会移动任何文件。`, "删除");
        if (!ok) return;
        try {
          await api("/api/organize/rules?id=" + enc(r.id), { method: "DELETE" });
          toast("已删除规则");
          loadOrganize();
        } catch (e) { toast("删除失败: " + e.message); }
      };
      ops.appendChild(editBtn); ops.appendChild(previewBtn); ops.appendChild(runBtn); ops.appendChild(delBtn);
      g.appendChild(ops);
      groups.appendChild(g);
    }
    card.appendChild(groups);
  }
  el.appendChild(card);

  // 作业历史卡片
  const jobsCard = ovEl("div", "pt-card");
  jobsCard.appendChild(ovEl("div", "pt-last-head", "整理作业"));
  if (!state.organizeJobs.length) {
    jobsCard.appendChild(ovEl("div", "pt-empty", "还没有作业记录。"));
  } else {
    const rows = ovEl("div", "pt-rows");
    for (const j of state.organizeJobs) {
      const row = ovEl("div", "pt-row");
      const bits = [];
      bits.push(j.kind === "undo" ? "撤销" : "整理");
      if (j.ruleName) bits.push(j.ruleName);
      bits.push(fmtTime(j.startedAt));
      bits.push("移动 " + (j.moved || 0) + (j.failed ? " · 失败 " + j.failed : "") + (j.skipped ? " · 跳过 " + j.skipped : "") + (j.cancelled ? " · 已取消" : ""));
      if (j.durationSec !== undefined && j.durationSec !== null) bits.push("耗时 " + (fmtDur(j.durationSec) || Math.round(j.durationSec) + " 秒"));
      row.appendChild(ovEl("div", "pt-path", bits.join(" · ")));
      if (j.canUndo) {
        const undoBtn = ovEl("button", "btn");
        undoBtn.textContent = "撤销";
        undoBtn.disabled = running;
        undoBtn.onclick = () => confirmOrganizeUndo(j.jobId, j);
        row.appendChild(undoBtn);
      }
      rows.appendChild(row);
    }
    jobsCard.appendChild(rows);
  }
  el.appendChild(jobsCard);

  // 预览结果卡片
  renderOrganizePreview(el, running);
}

function renderOrganizePreview(el, running) {
  const p = state.organizePreview;
  if (!p) return;
  const card = ovEl("div", "pt-card");
  const bits = [];
  bits.push("预览 " + (p.total || 0) + " 个文件");
  if (p.totalBytes) bits.push("共 " + fmtSize(p.totalBytes));
  if (p.skippedCount) bits.push("跳过 " + p.skippedCount);
  if (p.conflicts) bits.push("同名冲突 " + p.conflicts + "（自动加序号）");
  if (p.truncated) bits.push("仅显示前 " + (p.items || []).length + " 条");
  const head = ovEl("div", "pt-last-head", "预览结果");
  card.appendChild(head);
  card.appendChild(ovEl("div", "pt-last-meta", bits.join(" · ")));
  const groups = ovEl("div", "pt-groups");
  const items = (p.items || []).slice(0, 50);
  if (items.length) {
    const g = ovEl("div", "pt-group");
    g.appendChild(ovEl("div", "pt-group-head", ""));
    const rows = ovEl("div", "pt-rows");
    for (const it of items) {
      const row = ovEl("div", "pt-row");
      row.appendChild(ovEl("div", "pt-path", it.from));
      row.appendChild(ovEl("div", "pt-reason", "→ " + it.to));
      rows.appendChild(row);
    }
    g.appendChild(rows);
    groups.appendChild(g);
  }
  const sk = (p.skipped || []).slice(0, 20);
  if (sk.length) {
    const g = ovEl("div", "pt-group pt-missing");
    const rows = ovEl("div", "pt-rows");
    for (const it of sk) {
      const row = ovEl("div", "pt-row");
      row.appendChild(ovEl("div", "pt-path", it.from));
      row.appendChild(ovEl("div", "pt-reason", it.reason || "跳过"));
      rows.appendChild(row);
    }
    g.appendChild(rows);
    groups.appendChild(g);
  }
  card.appendChild(groups);
  const runBtn = ovEl("button", "btn primary");
  runBtn.textContent = "按此预览执行";
  runBtn.disabled = running || !(p.items || []).length;
  runBtn.onclick = () => confirmOrganizeRun(state.organizePreviewRule);
  card.appendChild(runBtn);
  if (el) el.appendChild(card);
}

async function runOrganizePreview(ruleId) {
  try {
    const p = await api("/api/organize/preview", { method: "POST", body: { ruleId } });
    state.organizePreview = p;
    state.organizePreviewRule = ruleId;
    renderOrganize();
    const el = $("#storage-organize");
    if (el) { const cards = el.querySelectorAll(".pt-card"); if (cards.length) cards[cards.length - 1].scrollIntoView({ behavior: "smooth", block: "nearest" }); }
  } catch (e) { toast("预览失败: " + e.message); }
}

async function confirmOrganizeRun(ruleId) {
  const r = (state.organizeRules || []).find((x) => x.id === ruleId) || {};
  const p = state.organizePreview;
  const same = p && state.organizePreviewRule === ruleId;
  let msg;
  if (same && p.total !== undefined) {
    msg = `将按规则「${r.name || ruleId}」移动 ${p.total} 个文件（共 ${fmtSize(p.totalBytes || 0)}${p.skippedCount ? "，另有 " + p.skippedCount + " 个跳过" : ""}）。移动会记入作业日志,可整体撤销。确定执行?`;
  } else {
    msg = `将执行规则「${r.name || ruleId}」（单次最多移动 5000 个文件）。移动会记入作业日志,可整体撤销。确定执行?`;
  }
  const ok = await askConfirm("执行整理", msg, "执行");
  if (!ok) return;
  try {
    const res = await api("/api/organize/run", { method: "POST", body: { ruleId } });
    toast(`开始整理,共 ${res.total} 个文件`);
    state.organizePreview = null;
    loadOrganize();
  } catch (e) {
    if (e.status === 409) toast("已有整理作业在运行");
    else toast("执行失败: " + e.message);
  }
}

async function confirmOrganizeUndo(jobId, job) {
  const ok = await askConfirm("撤销整理", `撤销作业「${(job && job.ruleName) || jobId}」的移动,把文件搬回原位置(目标被占用时会跳过并逐条报告)。确定撤销?`, "撤销");
  if (!ok) return;
  try {
    await api("/api/organize/undo", { method: "POST", body: { jobId } });
    toast("开始撤销");
    loadOrganize();
  } catch (e) {
    if (e.status === 409) toast("已有整理作业在运行");
    else toast("撤销失败: " + e.message);
  }
}

function renderOrganizeJobs() {
  // 作业列表在 renderOrganize 内随规则卡一起渲染;这里仅在非运行态刷新时重绘整页
  renderOrganize();
}

/* ---- 规则编辑抽屉 ---- */
function openOrganizeEditor(rule) {
  const isNew = !rule;
  const base = rule || { id: "", name: "", enabled: true, libId: (state.storageLibs || [])[0] && (state.storageLibs[0].id || state.storageLibs[0].ID) || "", match: { matchPathPrefix: "", exts: [], nameContains: "", kind: "", minSizeMB: 0, maxSizeMB: 0, olderThanDays: 0 }, action: { moveTo: "", groupBy: "none" }, intervalHours: 0 };
  state.organizeDraft = JSON.parse(JSON.stringify(base));
  state.organizeDraft._isNew = isNew;

  const dlg = document.createElement("dialog");
  dlg.className = "wide";
  dlg.innerHTML = `
    <h3>${isNew ? "新建整理规则" : "编辑整理规则"}</h3>
    <div class="org-form">
      <label class="org-fld"><span>规则名称</span><input id="org-name" maxlength="60" placeholder="例如:照片归档"></label>
      <label class="org-fld"><span>存储库</span><select id="org-lib"></select></label>
      <label class="org-fld"><span>只处理目录(可选,库内相对路径)</span><input id="org-prefix" placeholder="例如:Downloads"></label>
      <label class="org-fld"><span>扩展名(逗号分隔,可选)</span><input id="org-exts" placeholder="例如:jpg, png, mp4"></label>
      <label class="org-fld"><span>文件名包含(可选)</span><input id="org-namec" placeholder="例如:截图"></label>
      <label class="org-fld"><span>类型</span><select id="org-kind">
        <option value="">不限</option><option value="video">视频</option><option value="image">图片</option><option value="audio">音频</option><option value="other">其它</option>
      </select></label>
      <label class="org-fld org-2col"><span>大小下限(MB,0 不限)</span><input id="org-min" type="number" min="0" step="0.1"></label>
      <label class="org-fld org-2col"><span>大小上限(MB,0 不限)</span><input id="org-max" type="number" min="0" step="0.1"></label>
      <label class="org-fld org-2col"><span>早于(天,0 不限)</span><input id="org-days" type="number" min="0"></label>
      <label class="org-fld"><span>目标目录(库内相对路径)</span>
        <div class="org-move-row"><input id="org-move" placeholder="例如:归档/2024"><button class="btn" id="org-pick" type="button">选择…</button></div>
      </label>
      <label class="org-fld"><span>子目录分组</span><select id="org-group">
        <option value="none">不分组(直接放入目标目录)</option>
        <option value="ext">按扩展名(如 jpg/)</option>
        <option value="kind">按类型(video/ image/…)</option>
        <option value="year-month">按年月(2024-05/)</option>
      </select></label>
      <label class="org-fld org-switch"><input id="org-enabled" type="checkbox"><span>启用规则</span></label>
    </div>
    <div class="dlg-actions">
      <button class="btn" id="org-cancel">取消</button>
      <button class="btn primary" id="org-save">保存规则</button>
    </div>`;
  document.body.appendChild(dlg);

  const libSel = dlg.querySelector("#org-lib");
  const libs = state.storageLibs && state.storageLibs.length ? state.storageLibs : (state.libs || []);
  for (const l of libs) {
    const id = l.id || l.ID;
    const opt = document.createElement("option");
    opt.value = id;
    opt.textContent = (l.name || l.Name || id) + (l.readOnly ? "（只读）" : "");
    libSel.appendChild(opt);
  }
  const d = state.organizeDraft;
  dlg.querySelector("#org-name").value = d.name || "";
  libSel.value = d.libId || (libs[0] && (libs[0].id || libs[0].ID)) || "";
  dlg.querySelector("#org-prefix").value = (d.match && d.match.matchPathPrefix) || "";
  dlg.querySelector("#org-exts").value = ((d.match && d.match.exts) || []).join(", ");
  dlg.querySelector("#org-namec").value = (d.match && d.match.nameContains) || "";
  dlg.querySelector("#org-kind").value = (d.match && d.match.kind) || "";
  dlg.querySelector("#org-min").value = (d.match && d.match.minSizeMB) || 0;
  dlg.querySelector("#org-max").value = (d.match && d.match.maxSizeMB) || 0;
  dlg.querySelector("#org-days").value = (d.match && d.match.olderThanDays) || 0;
  dlg.querySelector("#org-move").value = (d.action && d.action.moveTo) || "";
  dlg.querySelector("#org-group").value = (d.action && d.action.groupBy) || "none";
  dlg.querySelector("#org-enabled").checked = d.enabled !== false;

  dlg.querySelector("#org-pick").onclick = () => {
    const libId = libSel.value;
    const start = "/" + libId + "/" + (dlg.querySelector("#org-move").value || "").replace(/^\/+|\/+$/g, "");
    openFolderPicker("选择目标目录（" + orgLibName(libId) + "）", (vp) => {
      if (!vp) return;
      const prefix = "/" + libId;
      let rel = vp.startsWith(prefix + "/") ? vp.slice(prefix.length + 1) : "";
      dlg.querySelector("#org-move").value = rel;
    }, start);
  };

  dlg.querySelector("#org-cancel").onclick = () => { dlg.close(); dlg.remove(); };
  dlg.addEventListener("cancel", () => { dlg.remove(); });
  dlg.querySelector("#org-save").onclick = async () => {
    const rule = {
      id: d.id || "",
      name: dlg.querySelector("#org-name").value.trim(),
      enabled: dlg.querySelector("#org-enabled").checked,
      libId: libSel.value,
      match: {
        matchPathPrefix: dlg.querySelector("#org-prefix").value.trim(),
        exts: dlg.querySelector("#org-exts").value.split(/[,，;；\s]+/).map((s) => s.trim().replace(/^\./, "").toLowerCase()).filter(Boolean),
        nameContains: dlg.querySelector("#org-namec").value.trim(),
        kind: dlg.querySelector("#org-kind").value,
        minSizeMB: Number(dlg.querySelector("#org-min").value) || 0,
        maxSizeMB: Number(dlg.querySelector("#org-max").value) || 0,
        olderThanDays: Math.max(0, Math.round(Number(dlg.querySelector("#org-days").value) || 0)),
      },
      action: {
        moveTo: dlg.querySelector("#org-move").value.trim(),
        groupBy: dlg.querySelector("#org-group").value || "none",
      },
      intervalHours: 0,
    };
    if (!rule.name) { toast("请填写规则名称"); return; }
    if (!rule.action.moveTo) { toast("请填写或选择目标目录"); return; }
    try {
      if (d._isNew) await api("/api/organize/rules", { method: "POST", body: rule });
      else await api("/api/organize/rules", { method: "PUT", body: rule });
      toast(d._isNew ? "已创建规则" : "已保存规则");
      dlg.close(); dlg.remove();
      loadOrganize();
    } catch (e) { toast("保存失败: " + e.message); }
  };
  dlg.showModal();
}

/* ============================================================ 空间构成(按目录/按类型) */
async function loadBreakdown() {
  const host = $("#storage-overview");
  if (!host) return;
  const seq = ++state.breakdownSeq;
  const q = new URLSearchParams({ group: state.breakdownGroup, limit: String(12) });
  let bd;
  try {
    bd = await api("/api/storage/breakdown?" + q.toString());
  } catch (e) {
    bd = null;
  }
  if (seq !== state.breakdownSeq) return; // 已有更新的请求,丢弃旧结果
  state.breakdown = bd;
  renderBreakdown();
}

function bdRenderRow(it, maxBytes) {
  const row = document.createElement("div");
  row.className = "bd-row" + ((it.dir || (it.key && it.key.indexOf("/") >= 0)) ? " bd-row--dir" : "");
  const label = document.createElement("span"); label.className = "bd-label"; label.textContent = it.name || it.key;
  const bar = document.createElement("div"); bar.className = "bd-bar";
  const fill = document.createElement("div"); fill.className = "bd-fill";
  fill.style.width = Math.max(2, Math.min(100, ((it.bytes || 0) / maxBytes) * 100)) + "%";
  bar.appendChild(fill);
  const meta = document.createElement("span"); meta.className = "bd-meta";
  meta.textContent = fmtSize(it.bytes || 0) + " · " + (it.files || 0);
  row.appendChild(label); row.appendChild(bar); row.appendChild(meta);
  row.title = `${it.name || it.key}：${fmtSize(it.bytes || 0)}，${(it.files || 0)} 个文件`;
  return row;
}

function bdRenderBody(bd, withDrill) {
  const body = document.createElement("div"); body.className = "bd-body";
  if (!bd) {
    body.appendChild(ovEl("div", "bd-empty", "索引未启用或读取失败"));
    return body;
  }
  const total = document.createElement("div"); total.className = "bd-total";
  total.textContent = `共 ${fmtSize(bd.totalBytes || 0)} · ${(bd.totalFiles || 0).toLocaleString()} 个文件`;
  body.appendChild(total);
  const items = (bd.items || []).filter((it) => (it.bytes || 0) > 0);
  if (!items.length) {
    body.appendChild(ovEl("div", "bd-empty", "暂无可统计的文件"));
    return body;
  }
  const list = document.createElement("div"); list.className = "bd-list";
  const maxBytes = items.reduce((m, it) => Math.max(m, it.bytes || 0), 1);
  items.forEach((it) => {
    const row = bdRenderRow(it, maxBytes);
    if (withDrill && state.breakdownGroup === "dir" && it.dir && it.key) {
      row.classList.add("bd-row--click");
      row.onclick = () => drillBreakdown(it.key);
    }
    list.appendChild(row);
  });
  body.appendChild(list);
  return body;
}

function bdRenderCard(withDrill, crumb) {
  const host = $("#storage-overview");
  if (!host) return;
  const old = $("#storage-breakdown");
  if (old) old.remove();
  const card = document.createElement("div"); card.className = "bd-card"; card.id = "storage-breakdown";
  const head = document.createElement("div"); head.className = "bd-head";
  head.appendChild(ovEl("span", "bd-h", "空间构成"));
  const seg = document.createElement("div"); seg.className = "seg bd-group";
  const mk = (v, label) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.className = "bd-gseg" + (state.breakdownGroup === v ? " on" : "");
    b.setAttribute("role", "tab");
    b.onclick = () => {
      if (state.breakdownGroup === v) return;
      state.breakdownGroup = v;
      loadBreakdown();
    };
    return b;
  };
  seg.appendChild(mk("dir", "按目录"));
  seg.appendChild(mk("kind", "按类型"));
  head.appendChild(seg);
  card.appendChild(head);
  if (crumb) card.appendChild(crumb);
  card.appendChild(bdRenderBody(state.breakdown, withDrill));
  host.appendChild(card);
}

function renderBreakdown() {
  bdRenderCard(true, null);
}

async function drillBreakdown(path) {
  const seq = ++state.breakdownSeq;
  const q = new URLSearchParams({ group: "dir", path: path, limit: String(12) });
  let bd;
  try { bd = await api("/api/storage/breakdown?" + q.toString()); }
  catch (e) { bd = null; }
  if (seq !== state.breakdownSeq) return;
  state.breakdown = bd;
  const crumb = document.createElement("div"); crumb.className = "bd-crumb";
  const back = ovEl("button", "bd-crumb-back", "‹ 返回");
  back.onclick = () => loadBreakdown();
  crumb.appendChild(back);
  crumb.appendChild(ovEl("span", "bd-crumb-path", bd && bd.path ? bd.path : path));
  bdRenderCard(true, crumb);
}

// ============ 异地备份(backup)页签 ============
const BACKUP_HEALTH_TEXT = {
  disabled: "未启用",
  unconfigured: "已启用,但未设置目标目录",
  failed: "最近一次备份失败",
  stale: "备份已超过预期时间未更新",
  ok: "正常",
  idle: "尚未备份",
};

async function loadBackup() {
  const el = $("#storage-backup");
  if (!el) return;
  try {
    const b = await api("/api/system/backup/status");
    renderBackup(b);
  } catch (e) {
    el.innerHTML = `<div class="bd-empty">无法加载备份状态:${e.message || ""}</div>`;
  }
}

function renderBackup(b) {
  const el = $("#storage-backup");
  el.innerHTML = "";
  if (!b) return;

  const card = ovEl("div", "bd-card");
  const head = ovEl("div", "bd-head");
  head.appendChild(ovEl("span", "bd-h", "异地备份"));
  const health = ovEl("span", "bd-bk-health bd-bk-" + (b.health || "idle"), BACKUP_HEALTH_TEXT[b.health] || b.health || "");
  head.appendChild(health);
  card.appendChild(head);

  // ---- 配置表单 ----
  const form = ovEl("div", "bd-bk-form");

  const row = (label, input) => {
    const r = ovEl("label", "bd-bk-row");
    r.appendChild(ovEl("span", "bd-bk-lb", label));
    r.appendChild(input);
    return r;
  };
  const mkInput = (type, value, ph) => {
    const i = document.createElement("input");
    i.type = type;
    if (value !== undefined && value !== null) i.value = value;
    if (ph) i.placeholder = ph;
    return i;
  };

  const inTarget = mkInput("text", b.target || "", "\\\\NAS\\backup 或 D:\\backup");
  const inInterval = mkInput("number", b.intervalHours || 24, "24");
  inInterval.min = "1"; inInterval.max = "168";
  const inKeep = mkInput("number", b.keep || 7, "7");
  inKeep.min = "1"; inKeep.max = "60";
  const inPw = mkInput("password", "", b.hasPassword ? "已设置(留空保持不变)" : "留空则不加密");
  const chkEnabled = document.createElement("input");
  chkEnabled.type = "checkbox"; chkEnabled.checked = !!b.enabled;

  const enRow = ovEl("label", "bd-bk-row");
  enRow.appendChild(ovEl("span", "bd-bk-lb", "启用自动备份"));
  const enWrap = ovEl("span", "bd-bk-en");
  enWrap.appendChild(chkEnabled);
  enRow.appendChild(enWrap);
  form.appendChild(enRow);
  form.appendChild(row("备份目标目录", inTarget));
  form.appendChild(row("备份间隔(小时)", inInterval));
  form.appendChild(row("保留份数", inKeep));
  form.appendChild(row("归档加密口令", inPw));

  const btns = ovEl("div", "btns");
  const mkBtn = (label, cls, fn) => {
    const btn = ovEl("button", cls || "btn", label);
    btn.onclick = fn;
    return btn;
  };
  const btnSave = mkBtn("保存配置", "btn", async () => {
    const body = {
      backupEnabled: chkEnabled.checked,
      backupTarget: inTarget.value.trim(),
      backupIntervalHours: parseInt(inInterval.value, 10) || 24,
      backupKeep: parseInt(inKeep.value, 10) || 7,
    };
    if (inPw.value.trim() !== "") body.backupPassword = inPw.value.trim();
    try {
      await api("/api/settings", { method: "POST", body: JSON.stringify(body) });
      toast("备份配置已保存");
      loadBackup();
    } catch (e) {
      toast("保存失败:" + (e.message || ""), 3600);
    }
  });
  const btnRun = mkBtn("立即备份", "btn", async () => {
    if (!b.target) { toast("请先设置备份目标目录"); return; }
    btnRun.disabled = true; btnRun.textContent = "备份中…";
    try {
      const r = await api("/api/system/backup/run", { method: "POST", body: "{}" });
      if (r && r.ok) toast("备份完成:" + (r.file || ""));
      else toast("备份失败:" + ((r && r.error) || "未知原因"), 4000);
    } catch (e) {
      toast("备份失败:" + (e.message || ""), 4000);
    }
    btnRun.disabled = false; btnRun.textContent = "立即备份";
    loadBackup();
  });
  const btnVerify = mkBtn("校验归档", "btn", async () => {
    try {
      const r = await api("/api/system/backup/verify", { method: "POST", body: "{}" });
      if (r && r.ok) toast("校验通过:" + (r.file || ""));
      else toast("校验失败:" + ((r && r.error) || "未知原因"), 4000);
    } catch (e) {
      toast("校验失败:" + (e.message || ""), 4000);
    }
  });
  btns.appendChild(btnSave);
  btns.appendChild(btnRun);
  btns.appendChild(btnVerify);
  form.appendChild(btns);
  card.appendChild(form);

  // ---- 状态摘要 ----
  const meta = ovEl("div", "bd-bk-meta");
  const stat = (k, v) => {
    const s = ovEl("span", "bd-bk-stat");
    s.appendChild(ovEl("span", "bd-bk-stat-k", k));
    s.appendChild(ovEl("span", "bd-bk-stat-v", v));
    meta.appendChild(s);
  };
  stat("上次成功", b.lastSuccessAt ? fmtTime(b.lastSuccessAt) : "—");
  stat("下次计划", b.nextRunAt ? fmtTime(b.nextRunAt) : "—");
  stat("归档数量", (b.archiveCount || 0) + " 个");
  stat("归档体积", fmtSize(b.archiveBytes || 0));
  if (b.lastRun) {
    stat("最近结果", (b.lastRun.ok ? "成功" : "失败") + (b.lastRun.files ? " · " + b.lastRun.files + " 文件" : ""));
    if (!b.lastRun.ok && b.lastRun.error) stat("错误", b.lastRun.error);
  }
  card.appendChild(meta);

  // ---- 历史 ----
  const hist = b.history || [];
  if (hist.length) {
    card.appendChild(ovEl("div", "bd-h", "备份历史(最近 " + hist.length + " 次)"));
    const list = ovEl("div", "bd-bk-hist");
    hist.forEach((run) => {
      const r = ovEl("div", "bd-bk-hitem" + (run.ok ? "" : " bad"));
      const left = ovEl("span", "bd-bk-hleft");
      left.appendChild(ovEl("span", "bd-bk-hok", run.ok ? "✓" : "✗"));
      left.appendChild(ovEl("span", "bd-bk-hfile", run.file || run.id || ""));
      r.appendChild(left);
      const right = ovEl("span", "bd-bk-hright");
      right.appendChild(ovEl("span", "bd-bk-hmeta", fmtTime(run.finishedAt)));
      right.appendChild(ovEl("span", "bd-bk-hmeta", fmtSize(run.bytes || 0)));
      if (run.encrypted) right.appendChild(ovEl("span", "bd-bk-henc", "加密"));
      r.appendChild(right);
      list.appendChild(r);
    });
    card.appendChild(list);
  }

  el.appendChild(card);
}

