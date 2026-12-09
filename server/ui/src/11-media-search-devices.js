/* ============================================================ 媒体库 */
$("#btn-media").onclick = () => { showMedia(); state.mediaOffset = 0; loadMedia(true); };
document.querySelectorAll("#media-tabs button").forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll("#media-tabs button").forEach((x) => x.classList.remove("on"));
    b.classList.add("on");
    state.mediaType = b.dataset.type; state.mediaOffset = 0; loadMedia(true);
  };
});
$("#media-sort").onchange = (e) => { state.mediaSort = e.target.value; state.mediaOffset = 0; loadMedia(true); };
$("#btn-media-more").onclick = () => loadMedia(false, true);

// 媒体库自动翻页:一次 500(后端上限),进入页面后自动拉完剩余页,
// 避免用户必须点「加载更多」才能看到同一文件夹里后面的图片。
const MEDIA_PAGE_SIZE = 500;
const MEDIA_AUTO_CAP = 2000; // 自动加载上限,防止超大库一次渲染过多卡片
// OPT-02: 非分组模式下分批渲染(每帧最多这么多行),避免一次性构建 2000 张卡片造成长任务。
const MEDIA_RENDER_CHUNK = 80;
let mediaRenderToken = 0;
let mediaLoadSeq = 0;

async function loadMedia(reset, manual) {
  const grid = $("#media-grid"), sub = $("#media-sub");
  if (manual && state.mediaLoading) return;
  if (reset) { state.mediaOffset = 0; state.mediaItems = []; grid.innerHTML = '<div class="pempty" style="grid-column:1/-1">加载中…</div>'; }
  const seq = ++mediaLoadSeq;
  state.mediaLoading = true;
  const label = { video: "视频", image: "图片", audio: "音乐" }[state.mediaType] || "媒体";
  let lastLen = 0;
  try {
    do {
      const items = await api(`/api/media?type=${enc(state.mediaType)}&sort=${enc(state.mediaSort)}&limit=${MEDIA_PAGE_SIZE}&offset=${state.mediaOffset}`);
      if (seq !== mediaLoadSeq) return; // 期间切换了分类/排序,丢弃旧结果
      lastLen = (items || []).length;
      state.mediaItems = state.mediaItems.concat(items || []);
      state.mediaOffset = state.mediaItems.length;
      const hasMore = lastLen >= MEDIA_PAGE_SIZE;
      sub.textContent = `${label} · 已加载 ${state.mediaItems.length} 项` +
        (hasMore && !manual && state.mediaItems.length < MEDIA_AUTO_CAP ? "…" : "");
      if (!hasMore) break;
      if (manual) break;                                    // 手动「加载更多」:一次一页
      if (state.mediaItems.length >= MEDIA_AUTO_CAP) break; // 已达自动上限
      if (state.view !== "media") break;                    // 用户离开了媒体库
      await new Promise((r) => setTimeout(r, 0));           // 让出主线程,避免界面卡住
    } while (true);
    if (seq !== mediaLoadSeq) return;
    renderMediaGrid();
    const capped = state.mediaItems.length >= MEDIA_AUTO_CAP && lastLen >= MEDIA_PAGE_SIZE;
    $("#btn-media-more").hidden = !capped;
    sub.textContent = `${label} · 已加载 ${state.mediaItems.length} 项` +
      (capped ? `（已到 ${MEDIA_AUTO_CAP} 项上限，可点「加载更多」继续）` : "");
  } catch (e) {
    if (seq === mediaLoadSeq) grid.innerHTML = `<div class="pempty" style="grid-column:1/-1">加载失败: ${e.message}</div>`;
  } finally {
    if (seq === mediaLoadSeq) state.mediaLoading = false;
  }
}

/* 分组折叠句柄（列数变化时重算「留一行」的边界） */
const mediaCollapseHandles = [];
let mediaResizeTimer = null;
window.addEventListener("resize", () => {
  if (!mediaCollapseHandles.length) return;
  clearTimeout(mediaResizeTimer);
  mediaResizeTimer = setTimeout(() => {
    mediaCollapseHandles.forEach((hd) => hd.apply(!!state.mediaCollapsed[hd.dir]));
  }, 120);
});

/**
 * OPT-02: 非分组媒体网格分批渲染。
 * 每帧只追加 MEDIA_RENDER_CHUNK 行,首屏很快可交互;剩余行在后续帧补齐(渲染总结果与一次性
 * 渲染一致,不改变可见项/行为)。配合 CSS `.file-list.grid.virt .frow { content-visibility:auto }`
 * 让屏幕外的卡片跳过布局与绘制。切换分类/排序会自增 token,旧的分批循环自动停止。
 */
function renderMediaListChunked(grid, items, mkRow) {
  const token = ++mediaRenderToken;
  let idx = 0;
  let measured = false;
  const step = () => {
    if (token !== mediaRenderToken) return; // 已被新的渲染取代
    const frag = document.createDocumentFragment();
    const end = Math.min(idx + MEDIA_RENDER_CHUNK, items.length);
    for (; idx < end; idx++) frag.appendChild(mkRow(items[idx]));
    grid.appendChild(frag);
    if (!measured && grid.firstElementChild) {
      const h = grid.firstElementChild.offsetHeight; // 实测卡片高度,给 content-visibility 占位
      if (h > 0) { grid.style.setProperty("--media-card-h", h + "px"); measured = true; }
    }
    if (idx < items.length) requestAnimationFrame(step);
  };
  step();
}

function renderMediaGrid() {
  const grid = $("#media-grid");
  grid.innerHTML = "";
  mediaCollapseHandles.length = 0;
  grid.classList.remove("virt"); // 先清掉,仅非分组且条目多时才重新加上(避免分组模式残留屏外跳过)
  if (!state.mediaItems.length) { grid.innerHTML = '<div class="pempty" style="grid-column:1/-1">暂无媒体文件(索引建好后才有)</div>'; return; }
  const mkRow = (it) => {
    const kind = it.kind || "other";
    const row = document.createElement("div");
    row.className = "frow";
    const icon = document.createElement("div");
    icon.className = "fi t-" + kind;
    if (kind === "image" || kind === "video") {
      icon.classList.add("thumb");
      const img = document.createElement("img");
      img.loading = "lazy"; img.decoding = "async"; img.alt = ""; img.draggable = false;
      img.src = thumbUrl(it.path, 420);
      img.onerror = () => { icon.classList.remove("thumb"); icon.innerHTML = svgIcon(kind === "video" ? "video" : "image"); };
      icon.appendChild(img);
    } else { icon.innerHTML = svgIcon(kind === "audio" ? "music" : "file"); }
    const meta = document.createElement("div"); meta.className = "fmain";
    const nm = document.createElement("div"); nm.className = "fname"; nm.textContent = it.name;
    const sb = document.createElement("div"); sb.className = "fsub"; sb.textContent = fmtSize(it.size) + (it.modTime ? "  ·  " + fmtTime(it.modTime) : "");
    meta.appendChild(nm); meta.appendChild(sb);
    const acts = document.createElement("div"); acts.className = "facts";
    const ab = (ic, t, fn) => { const b = document.createElement("button"); b.className = "btn icon-btn"; b.title = t; b.setAttribute("aria-label", t); b.innerHTML = svgIcon(ic); b.onclick = (ev) => { ev.stopPropagation(); fn(); }; acts.appendChild(b); };
    const openIt = () => (kind === "audio" ? playMediaAudio(it) : openPreview(kind, it.path, it.name));
    ab("play", kind === "audio" ? "播放" : "预览", openIt);
    ab("info", "详情", () => showInfo(it.path));
    ab("download", "下载", () => { location.href = apiUrl("/api/raw?dl=1&vpath=" + enc(it.path)); });
    ab("folder", "打开所在文件夹", () => { openPath(it.path.replace(/\/[^/]*$/, "") || "/"); });
    row.appendChild(icon); row.appendChild(meta); row.appendChild(acts);
    row.onclick = () => (kind === "audio" ? playMediaAudio(it) : openPreview(kind, it.path, it.name));
    return row;
  };
  if (state.mediaGroup) {
    const frag = document.createDocumentFragment();
    const groups = new Map();
    for (const it of state.mediaItems) {
      const dir = it.path.replace(/\/[^/]*$/, "") || "/";
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir).push(it);
    }
    const dirs = Array.from(groups.keys()).sort((a, b) => a.localeCompare(b));
    for (const d of dirs) {
      const h = document.createElement("div");
      h.className = "mgroup-head";
      const b = document.createElement("b"); b.textContent = d;
      const c = document.createElement("span"); c.className = "mgroup-count"; c.textContent = groups.get(d).length + " 项";
      const label = document.createElement("span"); label.className = "mgroup-label";
      label.appendChild(b); label.appendChild(c);
      const tg = document.createElement("button");
      tg.className = "btn icon-btn mgroup-toggle";
      tg.innerHTML = `<span class="mgroup-chev">${svgIcon("arrow-down")}</span>`;
      h.appendChild(label); h.appendChild(tg);
      frag.appendChild(h);
      const rows = [];
      groups.get(d).forEach((it) => { const r = mkRow(it); rows.push(r); frag.appendChild(r); });

      const handle = { dir: d, rows, tile: null };
      const setAttrs = (now) => {
        h.classList.toggle("collapsed", now);
        tg.title = now ? "展开该组" : "收起该组";
        tg.setAttribute("aria-expanded", now ? "false" : "true");
      };
      const expand = (ev) => {
        if (ev) { ev.stopPropagation(); ev.preventDefault(); }
        state.mediaCollapsed[d] = false;
        handle.apply(false);
      };
      // 收起 = 只留第一行卡片，末位放一个「+N 展开全部」磁贴
      handle.apply = (now) => {
        rows.forEach((r) => { r.hidden = false; });
        if (handle.tile) { handle.tile.remove(); handle.tile = null; }
        if (!now || !rows.length) { setAttrs(false); return; }
        const top = rows[0].offsetTop;
        let per = 0;
        for (const r of rows) { if (r.offsetTop !== top) break; per++; }
        if (per <= 0 || per >= rows.length) { state.mediaCollapsed[d] = false; setAttrs(false); return; }
        const keep = Math.max(0, per - 1);
        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "mgroup-more";
        tile.title = "展开该组全部 " + rows.length + " 项";
        tile.innerHTML = '<span class="mm-plus">+' + (rows.length - keep) + '</span><em>展开全部</em>';
        tile.onclick = expand;
        rows[keep].parentNode.insertBefore(tile, rows[keep]);
        rows.slice(keep).forEach((r) => { r.hidden = true; });
        handle.tile = tile;
        setAttrs(true);
      };
      tg.onclick = (ev) => {
        ev.stopPropagation();
        const now = !state.mediaCollapsed[d];
        state.mediaCollapsed[d] = now;
        handle.apply(now);
      };
      mediaCollapseHandles.push(handle);
    }
    // 一次性把分组结构挂到网格(减少逐节点 append 引发的布局抖动)。
    grid.appendChild(frag);
    // 布局完成后按真实列数应用（首次渲染时行高/列数还没定）
    requestAnimationFrame(() => mediaCollapseHandles.forEach((hd) => hd.apply(!!state.mediaCollapsed[hd.dir])));
    return;
  }
  // OPT-02: 仅在条目较多时启用屏外跳过渲染(content-visibility)。
  // 小库保持原样,避免占位高度与真实高度不一致造成的滚动跳动。
  grid.classList.toggle("virt", !state.mediaGroup && state.mediaItems.length > 200);
  // 非分组:分批渲染(每帧 80 行),首屏尽快可交互,剩余行在后续帧补齐。
  renderMediaListChunked(grid, state.mediaItems, mkRow);
}

/* ============================================================ 全局搜索 */
let searchTimer = null;
$("#btn-search").onclick = () => { showSearch(); };
$("#in-global-search").oninput = (e) => {
  const q = e.target.value.trim();
  clearTimeout(searchTimer);
  if (!q) { clearSearchView(); return; }
  searchTimer = setTimeout(() => doGlobalSearch(q), 250);
};

// 搜索范围分段: 文件名 / 文件夹 / 内容 / 全部
// 「文件夹」按钮由 JS 动态插入(index.html 由主 agent 并行维护,不能改),插完再统一用
// 事件代理处理点击:这样即便初始化跑多次,也不会重复插入按钮或重复绑定事件。
const SEARCH_SCOPE_SEG = $("#search-scope");
const SEARCH_SCOPE_ORDER = ["file", "dir", "content", "all"];
const SEARCH_SCOPE_LABEL = { file: "文件名", dir: "文件夹", content: "内容", all: "全部" };
function ensureSearchScopeButtons() {
  const seg = SEARCH_SCOPE_SEG;
  if (!seg) return;
  // 用 seg 自身的 querySelectorAll 而不是全局 $$("#search-scope button"):
  // 作用域限定在这个容器里,不依赖选择器引擎对后代组合的解析,也不会误取到别处的按钮。
  const byScope = Object.create(null);
  Array.prototype.forEach.call(seg.querySelectorAll("button"), (b) => {
    if (b.dataset && b.dataset.scope) byScope[b.dataset.scope] = b;
  });
  SEARCH_SCOPE_ORDER.forEach((scope, idx) => {
    if (byScope[scope]) return;
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.scope = scope;
    b.setAttribute("role", "tab");
    b.textContent = SEARCH_SCOPE_LABEL[scope];
    // 按 file → dir → content → all 的固定顺序插入:找后面第一个已存在的档位作为锚点。
    // 这里遍历容器内的按钮而不是用 button[data-scope=...] 选择器,避免依赖属性选择器。
    let ref = null;
    const existing = Array.prototype.slice.call(seg.querySelectorAll("button"));
    for (let i = idx + 1; i < SEARCH_SCOPE_ORDER.length && !ref; i++) {
      const want = SEARCH_SCOPE_ORDER[i];
      for (const cand of existing) {
        if (cand.dataset && cand.dataset.scope === want) { ref = cand; break; }
      }
    }
    if (ref) seg.insertBefore(b, ref); else seg.appendChild(b);
    byScope[scope] = b;
  });
}
if (SEARCH_SCOPE_SEG) {
  ensureSearchScopeButtons();
  SEARCH_SCOPE_SEG.addEventListener("click", (ev) => {
    const b = (ev.target && ev.target.closest) ? ev.target.closest("button") : null;
    if (!b || !SEARCH_SCOPE_SEG.contains(b) || !b.dataset.scope) return;
    setSearchScope(b.dataset.scope);
  });
}
function setSearchScope(s) {
  state.searchScope = (s === "file" || s === "dir" || s === "content") ? s : "all";
  syncSearchScope();
  const q = $("#in-global-search").value.trim();
  if (q) doGlobalSearch(q); else clearSearchView();
}
function syncSearchScope() {
  const scope = state.searchScope || "all";
  $$("#search-scope button").forEach((b) => {
    b.classList.toggle("on", (b.dataset.scope || "all") === scope);
    b.setAttribute("aria-selected", (b.dataset.scope || "all") === scope ? "true" : "false");
  });
}

// 内容索引状态(搜索页顶部小字): GET /api/content/status
async function loadSearchContentStatus() {
  const el = $("#search-content-status");
  if (!el) return;
  clearTimeout(state.searchStatusTimer);
  let st = null;
  try { st = await api("/api/content/status"); } catch (e) { st = null; }
  state.searchContentStatus = st;
  renderSearchContentStatus();
  const running = st && Number(st.running) > 0;
  if (running && state.view === "search" && st.enabled !== false) {
    state.searchStatusTimer = setTimeout(() => { if (state.view === "search") loadSearchContentStatus(); }, 2000);
  }
}
function renderSearchContentStatus() {
  const el = $("#search-content-status");
  if (!el) return;
  const st = state.searchContentStatus;
  if (!st) { el.textContent = ""; return; }
  if (st.enabled === false) { el.textContent = "内容索引：未启用"; return; }
  const qn = Number(st.queued) || 0, rn = Number(st.running) || 0;
  el.textContent = `内容索引：队列 ${qn} / 进行中 ${rn}`;
}

function clearSearchView() {
  state.searchResults = [];
  const sub = $("#search-sub"); if (sub) sub.textContent = "";
  const list = $("#search-list");
  if (list) { list.className = "file-list"; list.innerHTML = ""; }
}

async function doGlobalSearch(q) {
  q = (q || "").trim();
  if (!q) { clearSearchView(); return; }
  const scope = state.searchScope || "all";
  const seq = (state.searchSeq || 0) + 1;
  state.searchSeq = seq;
  const list = $("#search-list");
  list.className = "file-list";
  list.innerHTML = '<div class="pempty">搜索中…</div>';
  $("#search-sub").textContent = "";
  try {
    if (scope === "file") {
      const items = await api("/api/search?q=" + enc(q) + "&limit=200");
      if (seq !== state.searchSeq) return;
      state.searchResults = Array.isArray(items) ? items : [];
      renderSearchResults();
      $("#search-sub").textContent = `找到 ${state.searchResults.length} 个文件`;
    } else if (scope === "dir") {
      // 只搜文件夹:type=dir 时后端只返回目录条目
      const items = await api("/api/search?q=" + enc(q) + "&type=dir&limit=200");
      if (seq !== state.searchSeq) return;
      state.searchResults = Array.isArray(items) ? items : [];
      renderSearchDirResults();
      $("#search-sub").textContent = `找到 ${state.searchResults.length} 个文件夹`;
    } else if (scope === "content") {
      const r = await api("/api/search/content?q=" + enc(q) + "&limit=50");
      if (seq !== state.searchSeq) return;
      renderContentResults(q, r);
    } else {
      // 全部:一次 type=all 请求拿回文件 + 文件夹(前端按 isDir 分组),
      // 内容命中来自内容索引,是另一份数据源,仍然并进来以免「全部」丢掉内容搜索。
      const both = await Promise.all([
        api("/api/search?q=" + enc(q) + "&type=all&limit=200").catch(() => []),
        api("/api/search/content?q=" + enc(q) + "&limit=50").catch(() => ({ hits: [], total: 0 })),
      ]);
      if (seq !== state.searchSeq) return;
      state.searchResults = Array.isArray(both[0]) ? both[0] : [];
      renderSearchAll(q, state.searchResults, both[1] || { hits: [], total: 0 });
    }
  } catch (e) {
    if (seq !== state.searchSeq) return;
    list.className = "file-list";
    list.innerHTML = "";
    list.appendChild(csEmpty("搜索失败：" + (e && e.message ? e.message : "未知错误")));
  }
}

// 单个文件名搜索结果行(复用现有样式)
function fileResultRow(it) {
  const kind = it.kind || "other";
  const row = document.createElement("div"); row.className = "frow sr-row";
  const icon = document.createElement("div"); icon.className = "fi t-" + kind;
  icon.innerHTML = svgIcon(kind === "video" ? "video" : kind === "image" ? "image" : kind === "audio" ? "music" : kind === "dir" ? "folder" : "file");
  const meta = document.createElement("div"); meta.className = "fmain";
  const nm = document.createElement("div"); nm.className = "fname"; nm.textContent = it.name;
  const sp = document.createElement("div"); sp.className = "spath"; sp.textContent = it.path;
  meta.appendChild(nm); meta.appendChild(sp);
  const acts = document.createElement("div"); acts.className = "facts";
  const ab = (ic, t, fn) => { const b = document.createElement("button"); b.className = "btn icon-btn"; b.title = t; b.setAttribute("aria-label", t); b.innerHTML = svgIcon(ic); b.onclick = (ev) => { ev.stopPropagation(); fn(); }; acts.appendChild(b); };
  if (kind === "video" || kind === "audio" || kind === "image") ab("play", "预览", () => openPreview(kind, it.path, it.name));
  ab("folder", "打开位置", () => { openPath(it.path.replace(/\/[^/]*$/, "") || "/"); });
  row.appendChild(icon); row.appendChild(meta); row.appendChild(acts);
  if (kind === "video" || kind === "audio" || kind === "image") row.onclick = () => openPreview(kind, it.path, it.name);
  return row;
}

function renderSearchResults() {
  const list = $("#search-list"); list.className = "file-list"; list.innerHTML = "";
  if (!state.searchResults.length) { list.innerHTML = '<div class="pempty">没有找到匹配文件</div>'; return; }
  for (const it of state.searchResults) list.appendChild(fileResultRow(it));
}

// 文件夹搜索结果行:文件夹图标,整行点击即进入该目录(复用 openPath)
function dirResultRow(it) {
  const row = document.createElement("div");
  row.className = "frow sr-row cs-folder-row";
  const icon = document.createElement("div");
  icon.className = "fi t-dir";
  icon.innerHTML = svgIcon("folder");
  const meta = document.createElement("div"); meta.className = "fmain";
  const nm = document.createElement("div"); nm.className = "fname"; nm.textContent = it.name;
  const sp = document.createElement("div"); sp.className = "spath"; sp.textContent = it.path;
  meta.appendChild(nm); meta.appendChild(sp);
  const acts = document.createElement("div"); acts.className = "facts";
  const open = document.createElement("button");
  open.className = "btn icon-btn"; open.title = "打开该文件夹"; open.setAttribute("aria-label", "打开该文件夹");
  open.innerHTML = svgIcon("folder");
  open.onclick = (ev) => { ev.stopPropagation(); openBookmarkDir(it); };
  acts.appendChild(open);
  row.appendChild(icon); row.appendChild(meta); row.appendChild(acts);
  row.title = "打开文件夹 " + (it.name || "");
  row.onclick = () => openBookmarkDir(it);
  return row;
}

// 进入搜索结果里的文件夹:文件夹条目 path 就是目录自身的虚拟路径
function openBookmarkDir(it) {
  const vp = it && it.path ? String(it.path) : "";
  if (!vp) { toast("无法定位该文件夹"); return; }
  if (vp.charAt(0) !== "/") {
    if (it.libId) { openPath("/" + it.libId + "/" + vp.replace(/^\/+/, "")); return; }
    openPath("/" + vp);
    return;
  }
  openPath(vp);
}

// 只显示文件夹(搜索范围「文件夹」档)
function renderSearchDirResults() {
  const list = $("#search-list"); list.className = "file-list"; list.innerHTML = "";
  if (!state.searchResults.length) { list.innerHTML = '<div class="pempty">没有找到匹配文件夹</div>'; return; }
  for (const it of state.searchResults) list.appendChild(dirResultRow(it));
}

// ---- 内容搜索结果(批次 3) ----
function escHtml(s) {
  return String(s === null || s === undefined ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function csEmpty(text) {
  const d = document.createElement("div"); d.className = "cs-empty"; d.textContent = text; return d;
}
function csGroupHead(title, count) {
  const h = document.createElement("div"); h.className = "cs-group-head";
  const t = document.createElement("span"); t.className = "cs-group-title"; t.textContent = title; h.appendChild(t);
  if (count !== undefined && count !== null) {
    const c = document.createElement("span"); c.className = "cs-group-count"; c.textContent = count + " 项"; h.appendChild(c);
  }
  return h;
}
// 先 HTML 转义，再对命中区间用 <mark> 包裹，避免 XSS
function highlightSnippet(text, start, len, q) {
  text = String(text === null || text === undefined ? "" : text);
  const s = (typeof start === "number" && start >= 0 && start < text.length) ? start : -1;
  const L = (typeof len === "number" && len > 0) ? len : 0;
  if (s >= 0 && L > 0 && s + L <= text.length) {
    return escHtml(text.slice(0, s)) + "<mark>" + escHtml(text.slice(s, s + L)) + "</mark>" + escHtml(text.slice(s + L));
  }
  // 后端未给区间时的兜底: 按查询词首个命中位置高亮
  const sq = q ? String(q) : "";
  if (!sq) return escHtml(text);
  const idx = text.toLowerCase().indexOf(sq.toLowerCase());
  if (idx < 0) return escHtml(text);
  return escHtml(text.slice(0, idx)) + "<mark>" + escHtml(text.slice(idx, idx + sq.length)) + "</mark>" + escHtml(text.slice(idx + sq.length));
}
function contentHitEl(hit, q) {
  hit = hit || {};
  const el = document.createElement("div");
  el.className = "cs-hit"; el.tabIndex = 0; el.setAttribute("role", "button");
  el.title = "跳转到文件所在目录";
  const head = document.createElement("div"); head.className = "cs-file";
  const ic = document.createElement("div"); ic.className = "cs-ic"; ic.innerHTML = svgIcon("file");
  const meta = document.createElement("div"); meta.className = "cs-meta";
  const nm = document.createElement("div"); nm.className = "cs-name";
  nm.textContent = hit.name || (hit.path ? String(hit.path).split("/").pop() : "文件");
  const sub = document.createElement("div"); sub.className = "cs-path";
  const bits = [];
  if (hit.path) bits.push(String(hit.path));
  if (hit.size !== undefined && hit.size !== null) bits.push(fmtSize(hit.size));
  if (hit.modTime) bits.push(fmtTime(hit.modTime));
  sub.textContent = bits.join(" · ");
  meta.appendChild(nm); meta.appendChild(sub);
  head.appendChild(ic); head.appendChild(meta);
  el.appendChild(head);
  const snips = Array.isArray(hit.snippets) ? hit.snippets : [];
  if (snips.length) {
    const box = document.createElement("div"); box.className = "cs-snippets";
    for (const sn of snips) {
      const d = document.createElement("div"); d.className = "cs-snippet";
      d.innerHTML = highlightSnippet(sn && sn.text, sn && sn.start, sn && sn.len, q);
      box.appendChild(d);
    }
    el.appendChild(box);
  }
  el.onclick = () => openContentHit(hit);
  el.onkeydown = (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openContentHit(hit); } };
  return el;
}
// 点击内容命中: 跳到所在目录(复用 openPath); 不可靠时复制路径 + toast
function openContentHit(hit) {
  if (!hit) { toast("无法定位该文件"); return; }
  let vp = hit.path ? String(hit.path) : "";
  if (/^[A-Za-z]:[\\/]/.test(vp)) { copyText(vp); toast("已复制路径，无法自动定位目录"); return; }
  if (vp && vp.charAt(0) !== "/" && hit.libId) vp = "/" + hit.libId + "/" + vp.replace(/^\/+/, "");
  if (vp && /^\/lib[^/]+/.test(vp)) {
    const dir = vp.replace(/\/[^/]*$/, "") || "/";
    openPath(dir);
    return;
  }
  if (vp) { copyText(vp); toast("已复制路径，无法自动定位目录"); return; }
  toast("无法定位该文件");
}
const CONTENT_EMPTY_HINT = "仅索引 UTF-8 文本类文档，PDF 未支持";
function renderContentResults(q, r) {
  const list = $("#search-list"); list.className = "file-list"; list.innerHTML = "";
  const hits = (r && Array.isArray(r.hits)) ? r.hits : [];
  const total = (r && typeof r.total === "number") ? r.total : hits.length;
  if (!hits.length) {
    $("#search-sub").textContent = "内容搜索：没有找到匹配";
    list.appendChild(csEmpty(CONTENT_EMPTY_HINT));
    return;
  }
  $("#search-sub").textContent = `内容搜索：${total} 个文件${(r && r.truncated) ? "（已截断）" : ""}`;
  for (const h of hits) list.appendChild(contentHitEl(h, q));
  if (r && r.truncated) list.appendChild(csEmpty("结果较多，仅显示前 " + hits.length + " 个文件"));
}
// 「全部」档:type=all 一次返回文件 + 文件夹,这里按 isDir 分成两组,
// 文件夹组在前(用户搜目录时通常更关心),每组带标题与计数。
function renderSearchAll(q, fileItems, contentR) {
  const list = $("#search-list"); list.className = "file-list"; list.innerHTML = "";
  const items = Array.isArray(fileItems) ? fileItems : [];
  const hits = (contentR && Array.isArray(contentR.hits)) ? contentR.hits : [];
  const cTotal = (contentR && typeof contentR.total === "number") ? contentR.total : hits.length;
  const dirs = items.filter((it) => it && (it.isDir === true || it.kind === "dir"));
  const files = items.filter((it) => it && !(it.isDir === true || it.kind === "dir"));

  const dg = document.createElement("div"); dg.className = "cs-group";
  dg.appendChild(csGroupHead("文件夹", dirs.length));
  if (dirs.length) { for (const it of dirs) dg.appendChild(dirResultRow(it)); }
  else dg.appendChild(csEmpty("没有匹配的文件夹"));
  list.appendChild(dg);

  const fg = document.createElement("div"); fg.className = "cs-group";
  fg.appendChild(csGroupHead("文件", files.length));
  if (files.length) { for (const it of files) fg.appendChild(fileResultRow(it)); }
  else fg.appendChild(csEmpty("没有匹配的文件"));
  list.appendChild(fg);

  const cg = document.createElement("div"); cg.className = "cs-group";
  cg.appendChild(csGroupHead("内容匹配", cTotal));
  if (hits.length) { for (const h of hits) cg.appendChild(contentHitEl(h, q)); }
  else cg.appendChild(csEmpty(CONTENT_EMPTY_HINT));
  list.appendChild(cg);

  $("#search-sub").textContent = `文件夹 ${dirs.length} 个 · 文件 ${files.length} 个 · 内容 ${cTotal} 个文件${(contentR && contentR.truncated) ? "（已截断）" : ""}`;
}

/* ============================================================ 设备管理 */
$("#btn-devices").onclick = async () => { showDevices(); await loadDevices(); };
$("#btn-dev-refresh").onclick = () => loadDevices();
$("#btn-dev-clear").onclick = async () => {
  const ok = await askConfirm("清空设备记录", "将清空设备列表(不影响正在连接的设备)。");
  if (!ok) return;
  try { await api("/api/devices/clear", { method: "POST", body: {} }); await loadDevices(); toast("已清空"); }
  catch (e) { toast("失败: " + e.message); }
};
async function loadDevices() {
  try { state.devices = await api("/api/devices"); } catch (e) { state.devices = []; }
  renderDevices();
}
function deviceName(ua) {
  ua = ua || "";
  let os = "未知系统";
  if (/Android/.test(ua)) os = "Android";
  else if (/iPhone|iPad|iOS/.test(ua)) os = "iOS";
  else if (/Windows NT 10/.test(ua)) os = "Windows 10/11";
  else if (/Windows/.test(ua)) os = "Windows";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/Linux/.test(ua)) os = "Linux";
  let br = "";
  if (/Edg\//.test(ua)) br = "Edge";
  else if (/Chrome\//.test(ua)) br = "Chrome";
  else if (/Firefox\//.test(ua)) br = "Firefox";
  else if (/Safari\//.test(ua)) br = "Safari";
  else if (/curl|Wget|python|Go-http|okhttp/i.test(ua)) br = "程序";
  else if (ua) br = "浏览器";
  return br ? br + " · " + os : os;
}
function deviceIcon(ua) {
  ua = ua || "";
  if (/Android|iPhone|Mobile/.test(ua)) return "smartphone";
  if (/iPad|Tablet/.test(ua)) return "tablet";
  if (/SmartTV|TV|AppleTV/.test(ua)) return "tv";
  return "monitor";
}
function renderDevices() {
  const wrap = $("#device-list"); wrap.innerHTML = "";
  if (!state.devices.length) { wrap.innerHTML = '<div class="pempty">暂无设备记录</div>'; return; }
  state.devices.forEach((d) => {
    const row = document.createElement("div"); row.className = "devrow";
    const ic = document.createElement("div"); ic.className = "dicon"; ic.innerHTML = svgIcon(deviceIcon(d.ua));
    const meta = document.createElement("div"); meta.className = "dmeta";
    const nm = document.createElement("div"); nm.className = "dname"; nm.textContent = deviceName(d.ua);
    const sb = document.createElement("div"); sb.className = "dsub"; sb.textContent = `${d.ip} · 访问 ${d.count} 次 · 首次 ${fmtTime(d.first)}`;
    meta.appendChild(nm); meta.appendChild(sb);
    const when = document.createElement("div"); when.className = "dwhen"; when.textContent = "最近 " + fmtTime(d.last);
    row.title = d.ua || "";
    row.appendChild(ic); row.appendChild(meta); row.appendChild(when);
    wrap.appendChild(row);
  });
}

