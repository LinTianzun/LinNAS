/* ============================================================ 主题（6 套 + 跟随系统） */
const THEMES = [
  { id: "dark",     name: "墨绿",   swatch: "#06100C", dark: true,  meta: "#0b0d0c" },
  { id: "blue",     name: "墨蓝",   swatch: "#0B0D11", dark: true,  meta: "#0B0D11" },
  { id: "amber",    name: "琥珀",   swatch: "#100D08", dark: true,  meta: "#100D08" },
  { id: "graphite", name: "石墨紫", swatch: "#0F0D14", dark: true,  meta: "#0F0D14" },
  { id: "forest",   name: "森林绿", swatch: "#0A120E", dark: true,  meta: "#0A120E" },
  { id: "light",    name: "云白",   swatch: "#F4F6FA", dark: false, meta: "#f5f3ee" },
  { id: "mono",     name: "青瓷",   swatch: "#E8F1ED", dark: false, meta: "#E8F1ED" },
  { id: "warm",     name: "暖沙",   swatch: "#FAF6F1", dark: false, meta: "#FAF6F1" },
  { id: "papyrus",  name: "纸莎草", swatch: "#F6F0E4", dark: false, meta: "#F6F0E4" },
  { id: "minimal",  name: "极简灰", swatch: "#F4F4F5", dark: false, meta: "#F4F4F5" },
];
function resolvedTheme() {
  if (state.theme === "system") return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  return THEMES.some((t) => t.id === state.theme) ? state.theme : "dark";
}
function applyTheme() {
  const r = resolvedTheme();
  document.documentElement.dataset.theme = r;
  const meta = THEMES.find((t) => t.id === r) || THEMES[0];
  const mt = document.querySelector('meta[name="theme-color"]');
  if (mt) mt.setAttribute("content", meta.meta);
  const btn = $("#btn-theme");
  if (btn) { btn.innerHTML = svgIcon(meta.dark ? "moon" : "sun"); btn.title = "主题"; }
  renderThemeMenu();
}
function setTheme(t) { state.theme = t; localStorage.setItem("linnas_theme", t); applyTheme(); closeThemeMenu(); }
function renderThemeMenu() {
  const menu = $("#thememenu");
  if (!menu) return;
  menu.innerHTML = "";
  const title = document.createElement("div");
  title.className = "tm-title"; title.textContent = "主题";
  menu.appendChild(title);
  for (const th of THEMES) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "tm-item" + (state.theme === th.id ? " active" : "");
    b.setAttribute("role", "menuitemradio"); b.setAttribute("aria-checked", state.theme === th.id ? "true" : "false");
    const sw = document.createElement("span"); sw.className = "tm-swatch"; sw.style.background = th.swatch;
    const nm = document.createElement("span"); nm.textContent = th.name;
    b.appendChild(sw); b.appendChild(nm);
    if (state.theme === th.id) { const ck = document.createElement("span"); ck.className = "tm-check"; ck.textContent = "✓"; b.appendChild(ck); }
    b.onclick = () => setTheme(th.id);
    menu.appendChild(b);
  }
  const sep = document.createElement("div"); sep.className = "tm-sep"; menu.appendChild(sep);
  const sys = document.createElement("button");
  sys.type = "button"; sys.className = "tm-item" + (state.theme === "system" ? " active" : "");
  sys.setAttribute("role", "menuitemradio"); sys.setAttribute("aria-checked", state.theme === "system" ? "true" : "false");
  const sy = document.createElement("span"); sy.className = "tm-swatch"; sy.style.background = "linear-gradient(135deg,#F4F6FA 50%,#0B0D11 50%)";
  const sn = document.createElement("span"); sn.textContent = "跟随系统";
  sys.appendChild(sy); sys.appendChild(sn);
  if (state.theme === "system") { const ck = document.createElement("span"); ck.className = "tm-check"; ck.textContent = "✓"; sys.appendChild(ck); }
  sys.onclick = () => setTheme("system");
  menu.appendChild(sys);
}
function closeThemeMenu() {
  const menu = $("#thememenu"); const btn = $("#btn-theme");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}
function toggleThemeMenu(ev) {
  if (ev) ev.stopPropagation();
  const menu = $("#thememenu"); const btn = $("#btn-theme");
  if (!menu) return;
  const open = menu.hidden;
  menu.hidden = !open;
  if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) renderThemeMenu();
}
const themeBtn = $("#btn-theme");
if (themeBtn) themeBtn.onclick = toggleThemeMenu;
document.addEventListener("click", (e) => { const wrap = $("#theme-wrap"); if (wrap && !wrap.contains(e.target)) closeThemeMenu(); });
matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => { if (state.theme === "system") applyTheme(); });

/* ============================================================ 连接状态 */
// 把自定义服务器名应用到标题、品牌、锁屏等处
function applyServerName() {
  const nm = state.serverName || "LinNAS";
  document.title = nm;
  const bn = document.querySelector(".brand-name"); if (bn) bn.textContent = nm;
  const lb = document.querySelector(".lock-brand");
  if (lb) lb.innerHTML = '<span class="brand-led"></span> ' + nm;
  const cb = document.querySelector(".brand"); if (cb) cb.title = "回到主页 · " + nm;
}
async function checkHealth() {
  const conn = $("#conn");
  try {
    const h = await api("/api/health");
    state.version = h.version;
    state.serverName = h.name || "LinNAS";
    conn.className = "conn ok";
    $("#conn-text").textContent = "在线";
    conn.title = `${state.serverName} v${h.version}`;
    $("#ver-text").textContent = `v${h.version}`;
    applyServerName();
    return true;
  } catch (e) {
    conn.className = "conn err";
    $("#conn-text").textContent = "未连接";
    return false;
  }
}

/* ============================================================ 存储库 */
async function loadLibs() { state.libs = await api("/api/libs"); renderSidebar(); renderHome(); }
async function loadDisks() {
  try { state.disks = await api("/api/disks"); } catch (e) { state.disks = []; }
  renderHome(); renderSidebar();
}
function diskOf(id) { return state.disks.find((d) => d.id === id) || null; }

function renderSidebar() {
  const wrap = $("#lib-list");
  wrap.innerHTML = "";
  for (const lib of state.libs) {
    const d = diskOf(lib.id);
    const btn = document.createElement("button");
    btn.className = "lib-item";
    if (state.view === "browse" && state.curLib && state.curLib.id === lib.id) btn.classList.add("active");
    const free = d && d.totalMB ? fmtSize(d.freeMB * 1e6) : "—";
    btn.innerHTML = `<span class="dot"></span><span class="nm"></span><span class="sz"></span>`;
    btn.querySelector(".nm").textContent = lib.name;
    btn.querySelector(".sz").textContent = free;
    btn.onclick = () => openLib(lib.id);
    // 作为跨库拖拽的放置目标(按住 Ctrl 复制,否则移动)
    btn.addEventListener("dragover", (ev) => {
      if (!isDraggingItems()) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = ev.ctrlKey ? "copy" : "move";
      btn.classList.add("drop-target");
    });
    btn.addEventListener("dragleave", () => btn.classList.remove("drop-target"));
    btn.addEventListener("drop", (ev) => {
      const vps = getDragVPaths(ev);
      if (!vps.length) return;
      ev.preventDefault(); ev.stopPropagation();
      btn.classList.remove("drop-target");
      doTransfer(vps, "/" + lib.id, ev.ctrlKey);
    });
    wrap.appendChild(btn);
  }
  $("#btn-vault").classList.toggle("active", state.view === "vault");
  $("#btn-overview").classList.toggle("active", state.view === "overview");
  $("#btn-media").classList.toggle("active", state.view === "media");
  $("#btn-music").classList.toggle("active", state.view === "music");
  $("#btn-search").classList.toggle("active", state.view === "search");
  $("#btn-devices").classList.toggle("active", state.view === "devices");
  $("#btn-trash").classList.toggle("active", state.view === "trash");
  $("#btn-storage").classList.toggle("active", state.view === "storage");
  $("#btn-audit").classList.toggle("active", state.view === "audit");
  $("#btn-shares").classList.toggle("active", state.view === "shares");
  $("#btn-inbox").classList.toggle("active", state.view === "inbox");
  $("#btn-space").classList.toggle("active", state.view === "space");
  $("#btn-remote").classList.toggle("active", state.view === "remote");
  $("#btn-pair").classList.toggle("active", state.view === "pair");
  // v1.4.0:按角色显示管理入口
  const isAdm = isAdmin();
  const logged = !!state.auth.username;
  $("#btn-audit").hidden = !isAdm;
  $("#btn-shares").hidden = !(isAdm || (logged && canWrite()));
  $("#btn-inbox").hidden = !(isAdm || (logged && canWrite()));
  // 对话空间:任意已登录角色可用(roleAny);单用户模式 isAdm 恒 true
  $("#btn-space").hidden = !(isAdm || logged);
}

/* 存储库操作卡片：供「存储库」页与「存储空间」页共用的渲染器 */
function renderLibCards(container, opts) {
  if (!container) return;
  opts = opts || {};
  container.innerHTML = "";
  const libs = state.libs || [];
  if (!libs.length) {
    if (opts.emptyHint) container.appendChild(emptyState("drive", "还没有存储库", opts.emptyHint, false));
    return;
  }
  for (const lib of libs) {
    const d = diskOf(lib.id);
    const pct = d && d.totalMB ? Math.max(0, Math.min(100, Math.round((d.freeMB / d.totalMB) * 100))) : 0;
    const card = document.createElement("div");
    card.className = "lib-card" + (d ? "" : " offline");
    card.innerHTML = `
      <div class="lc-top">
        <div class="lc-disc">${svgIcon("drive")}</div>
        <div class="lc-titles"><div class="lc-name"></div><div class="lc-path"></div></div>
        <span class="lc-badge"></span>
      </div>
      <div class="bar${pct < 8 ? " hot" : ""}"><i style="width:${pct}%"></i></div>
      <div class="lc-meta"><span class="mono"></span><span class="mono"></span></div>
      <div class="lc-acts">
        <button class="btn primary lc-open">${svgIcon("folder")} 浏览</button>
        <button class="btn lc-edit" title="设置">${svgIcon("settings")} 设置</button>
        <button class="btn ghost lc-del">移除</button>
      </div>`;
    const badge = card.querySelector(".lc-badge");
    badge.textContent = d ? (lib.readOnly ? "只读" : "可读写") : "离线";
    if (d && lib.readOnly) badge.classList.add("ro");
    card.querySelector(".lc-name").textContent = lib.name;
    card.querySelector(".lc-path").textContent = lib.path || "";
    card.querySelector(".lc-meta .mono:first-child").textContent = d && d.totalMB ? `已用 ${100 - pct}%` : "未挂载";
    card.querySelector(".lc-meta .mono:last-child").textContent = d && d.totalMB
      ? `可用 ${fmtSize(d.freeMB * 1e6)} / ${fmtSize(d.totalMB * 1e6)}` : "";
    card.querySelector(".lc-open").onclick = () => openLib(lib.id);
    const isAdm = isAdmin();
    const editBtn = card.querySelector(".lc-edit");
    const delBtn = card.querySelector(".lc-del");
    if (!isAdm) { editBtn.hidden = true; delBtn.hidden = true; }
    editBtn.onclick = () => openLibDialog(lib);
    delBtn.onclick = async () => {
      const ok = await askConfirm("移除存储库", `从列表中移除「${lib.name}」?不会删除磁盘上的任何文件。`, "移除");
      if (!ok) return;
      try { await api("/api/libs?id=" + enc(lib.id), { method: "DELETE" }); state.curLib = null; showHome(); await loadLibs(); await loadDisks(); toast("已移除"); }
      catch (e) { toast("失败: " + e.message); }
    };
    container.appendChild(card);
  }
}

function renderHome() {
  const cards = $("#lib-cards");
  const sub = $("#home-sub");
  if (!cards) return;
  const libs = state.libs || [];
  let totalFree = 0, totalAll = 0, diskCount = 0;
  for (const d of state.disks) { if (d.totalMB) { totalFree += d.freeMB * 1e6; totalAll += d.totalMB * 1e6; diskCount++; } }
  sub.textContent = diskCount
    ? `${libs.length} 个存储库 · 共 ${fmtSize(totalAll)} 容量,剩余 ${fmtSize(totalFree)} 可用`
    : (libs.length ? `${libs.length} 个存储库 · 磁盘信息暂不可用` : "");
  renderLibCards(cards, { emptyHint: "添加 H:\\、I:\\ 等目录,手机和浏览器就能开始上传、播放。" });
}

function emptyState(icon, title, hint, withAdd) {
  const div = document.createElement("div");
  div.className = "empty";
  div.innerHTML = `<div class="em-ic">${svgIcon(icon)}</div><div><b></b><br><span class="hint"></span></div>`;
  div.querySelector("b").textContent = title;
  div.querySelector(".hint").textContent = hint;
  if (withAdd) {
    const b = document.createElement("button");
    b.className = "btn primary";
    b.innerHTML = svgIcon("plus") + " 添加目录";
    b.onclick = () => openLibDialog(null);
    div.appendChild(b);
  }
  return div;
}

/* ============================================================ 视图切换 */
// view-inbox 原先缺失:showView 对不在列表的目标无兜底,点「收集箱」会隐藏全部视图
// 却从不取消 view-inbox 的 hidden → 页面全空(修复)。view-space 为对话空间。
const VIEWS = ["view-overview", "view-home", "view-browse", "view-vault", "view-media", "view-music", "view-search", "view-devices", "view-trash", "view-storage", "view-audit", "view-shares", "view-inbox", "view-space", "view-remote", "view-pair"];
function showView(target) {
  VIEWS.forEach((v) => { const el = document.getElementById(v); if (el) el.hidden = v !== target; });
  if (typeof updateMiniPlayer === "function") updateMiniPlayer();
  // 对话空间:进入视图打开 SSE,离开视图转未读轮询(15-space.js)
  if (typeof spaceViewChanged === "function") spaceViewChanged(target);
}
function showHome() { state.view = "home"; showView("view-home"); renderSidebar(); renderHome(); }
function showBrowse() { state.view = "browse"; showView("view-browse"); renderSidebar(); }
function showVault() { state.view = "vault"; showView("view-vault"); renderSidebar(); }
function showMedia() { state.view = "media"; showView("view-media"); renderSidebar(); }
function showMusic() { state.view = "music"; showView("view-music"); renderSidebar(); }
function showSearch() {
  state.view = "search"; showView("view-search"); renderSidebar();
  syncSearchScope();
  loadSearchContentStatus();
  setTimeout(() => $("#in-global-search").focus(), 60);
}
function showDevices() { state.view = "devices"; showView("view-devices"); renderSidebar(); }
function showTrash() { state.view = "trash"; showView("view-trash"); renderSidebar(); }

/* ============================================================ 窄屏侧栏抽屉
   手机/平板竖屏(<900px)侧栏默认藏在左侧,由顶栏汉堡按钮滑出;宽屏仍常驻。 */
const NAV_MOBILE_MAX = 899;
function showSpace() { state.view = "space"; showView("view-space"); renderSidebar(); spaceOpen(); }

let navMaskTimer = 0;
function navIsMobile() { return window.innerWidth <= NAV_MOBILE_MAX; }
function navSetOpen(open) {
  const sb = $("#sidebar"), mask = $("#nav-mask"), btn = $("#btn-nav");
  if (!sb || !btn) return;
  const on = !!open && navIsMobile();
  sb.classList.toggle("open", on);
  document.body.classList.toggle("nav-open", on);
  btn.setAttribute("aria-expanded", on ? "true" : "false");
  btn.setAttribute("aria-label", on ? "关闭菜单" : "打开菜单");
  btn.title = on ? "关闭菜单" : "菜单";
  btn.innerHTML = svgIcon(on ? "x" : "list");
  if (!mask) return;
  clearTimeout(navMaskTimer);
  if (on) {
    mask.hidden = false;
    requestAnimationFrame(() => mask.classList.add("show"));
  } else {
    mask.classList.remove("show");
    navMaskTimer = setTimeout(() => { if (!$("#sidebar").classList.contains("open")) mask.hidden = true; }, 220);
  }
}
function navClose() { if ($("#sidebar") && $("#sidebar").classList.contains("open")) navSetOpen(false); }
function navToggle() { navSetOpen(!$("#sidebar").classList.contains("open")); }
if ($("#btn-nav")) $("#btn-nav").onclick = (ev) => { ev.stopPropagation(); navToggle(); };
if ($("#nav-mask")) $("#nav-mask").onclick = () => navClose();
$("#sidebar").addEventListener("click", (ev) => {
  // 选中任一条目后自动收起抽屉,避免挡住内容
  if (navIsMobile() && ev.target.closest("button, .side-head-btn")) navClose();
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") navClose(); });
window.addEventListener("resize", () => { if (!navIsMobile()) navSetOpen(false); });


