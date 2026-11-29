/* ============================================================ 主题 */
function resolvedTheme() {
  if (state.theme === "system") return matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  return state.theme;
}
function applyTheme() {
  const r = resolvedTheme();
  document.documentElement.dataset.theme = r;
  document.querySelector('meta[name="theme-color"]').setAttribute("content", r === "light" ? "#f5f3ee" : "#0b0d0c");
  const btn = $("#btn-theme");
  if (btn) { btn.innerHTML = svgIcon(r === "light" ? "moon" : "sun"); btn.title = r === "light" ? "切换到深色" : "切换到浅色"; }
}
function setTheme(t) { state.theme = t; localStorage.setItem("linnas_theme", t); applyTheme(); }
$("#btn-theme").onclick = () => setTheme(resolvedTheme() === "light" ? "dark" : "light");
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
  $("#btn-remote").classList.toggle("active", state.view === "remote");
  $("#btn-pair").classList.toggle("active", state.view === "pair");
  // v1.4.0:按角色显示管理入口
  const isAdm = isAdmin();
  const logged = !!state.auth.username;
  $("#btn-audit").hidden = !isAdm;
  $("#btn-shares").hidden = !(isAdm || (logged && canWrite()));
}

function renderHome() {
  const cards = $("#lib-cards");
  const sub = $("#home-sub");
  cards.innerHTML = "";
  const libs = state.libs;
  if (!libs.length) {
    sub.textContent = "";
    cards.appendChild(emptyState("drive", "还没有存储库", "添加 H:\\、I:\\ 等目录,手机和浏览器就能开始上传、播放。", true));
    return;
  }
  let totalFree = 0, totalAll = 0, diskCount = 0;
  for (const d of state.disks) { if (d.totalMB) { totalFree += d.freeMB * 1e6; totalAll += d.totalMB * 1e6; diskCount++; } }
  sub.textContent = diskCount
    ? `${libs.length} 个存储库 · 共 ${fmtSize(totalAll)} 容量,剩余 ${fmtSize(totalFree)} 可用`
    : `${libs.length} 个存储库 · 磁盘信息暂不可用`;

  for (const lib of libs) {
    const d = diskOf(lib.id);
    const card = document.createElement("div");
    card.className = "lib-card" + (d ? "" : " offline");
    const pct = d && d.totalMB ? Math.min(100, Math.round((d.freeMB / d.totalMB) * 100)) : 0;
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
    cards.appendChild(card);
  }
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
const VIEWS = ["view-overview", "view-home", "view-browse", "view-vault", "view-media", "view-music", "view-search", "view-devices", "view-trash", "view-storage", "view-audit", "view-shares", "view-remote", "view-pair"];
function showView(target) {
  VIEWS.forEach((v) => { const el = document.getElementById(v); if (el) el.hidden = v !== target; });
  if (typeof updateMiniPlayer === "function") updateMiniPlayer();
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


