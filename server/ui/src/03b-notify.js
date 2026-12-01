/* ============================================================ 通知中心(铃铛)
   顶栏铃铛聚合磁盘/索引/正文/上传等通知,点击跳转对应页面。
   数据来自 GET /api/notifications,无新增持久化(告警已读状态在服务端 alerts.json)。 */

const NOTIFY_LEVEL_ORDER = { error: 0, warn: 1, info: 2, success: 3 };
const NOTIFY_LINK_HANDLERS = {
  "/storage": () => showStorage(),
  "/search": () => showSearch(),
  "/browse": () => showBrowse(),
  "/settings": () => { if (typeof openSettings === "function") openSettings(); },
};
const NOTIFY_ICON = { error: "alert", warn: "alert", success: "check", info: "bell" };

function notifyLevelOf(it) {
  const lv = NOTIFY_LEVEL_ORDER[it.level] ?? 9;
  return lv;
}

function notifyActiveItems() {
  // 生效中的通知按级别(错误>告警>信息)再按时间倒序,最多 20 条。
  return (state.notifications || [])
    .filter((it) => it.active)
    .sort((a, b) => notifyLevelOf(a) - notifyLevelOf(b) || (b.time || 0) - (a.time || 0))
    .slice(0, 20);
}

function fmtNotifyTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const now = Date.now();
  const diff = now - d.getTime();
  if (diff < 60 * 1000) return "刚刚";
  if (diff < 60 * 60 * 1000) return Math.floor(diff / (60 * 1000)) + " 分钟前";
  const sameDay = d.toDateString() === new Date(now).toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameYear = d.getFullYear() === new Date(now).getFullYear();
  return d.toLocaleDateString([], sameYear ? { month: "numeric", day: "numeric" } : { year: "numeric", month: "numeric", day: "numeric" });
}

function renderNotifyBadge() {
  const badge = $("#notify-badge");
  if (!badge) return;
  const n = state.notifyUnread || 0;
  badge.hidden = n <= 0;
  if (n > 0) badge.textContent = n > 99 ? "99+" : String(n);
}

function renderNotifyList() {
  const list = $("#notify-list");
  if (!list) return;
  list.innerHTML = "";
  const items = notifyActiveItems();
  if (!items.length) {
    const p = document.createElement("p");
    p.className = "notify-empty";
    p.textContent = "暂无通知";
    list.appendChild(p);
    return;
  }
  items.forEach((it) => {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "notify-item notify-item--" + (it.level || "info");
    row.title = it.title;
    const ic = document.createElement("span");
    ic.className = "notify-ic";
    ic.innerHTML = svgIcon(NOTIFY_ICON[it.level] || "bell");
    const body = document.createElement("span");
    body.className = "notify-body";
    const name = document.createElement("span");
    name.className = "notify-name";
    name.textContent = it.title;
    body.appendChild(name);
    if (it.detail) {
      const detail = document.createElement("span");
      detail.className = "notify-detail";
      detail.textContent = it.detail;
      body.appendChild(detail);
    }
    const meta = document.createElement("span");
    meta.className = "notify-meta";
    meta.textContent = fmtNotifyTime(it.time);
    body.appendChild(meta);
    row.appendChild(ic);
    row.appendChild(body);
    row.onclick = () => {
      notifyClose();
      const fn = NOTIFY_LINK_HANDLERS[it.link];
      if (fn) fn();
    };
    list.appendChild(row);
  });
}

function renderNotifications() {
  renderNotifyBadge();
  renderNotifyList();
}

function notifyClose() {
  state.notifyOpen = false;
  const panel = $("#notify-panel");
  const btn = $("#btn-notify");
  if (panel) panel.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function notifyToggle() {
  state.notifyOpen = !state.notifyOpen;
  const panel = $("#notify-panel");
  const btn = $("#btn-notify");
  if (panel) panel.hidden = !state.notifyOpen;
  if (btn) btn.setAttribute("aria-expanded", state.notifyOpen ? "true" : "false");
  if (state.notifyOpen) {
    refreshNotifications(true);
    const ack = $("#btn-notify-ack");
    if (ack) ack.disabled = !(state.notifyUnread > 0);
  }
}

async function refreshNotifications(force) {
  const seq = ++state.notifySeq;
  let resp;
  try {
    resp = await api("/api/notifications");
  } catch (e) {
    return;
  }
  if (seq !== state.notifySeq) return;
  state.notifications = resp.items || [];
  state.notifyUnread = resp.unread || 0;
  renderNotifications();
  const ack = $("#btn-notify-ack");
  if (ack) ack.disabled = !(state.notifyUnread > 0);
  void force;
}

// 全部已读:调用 /api/alerts/ack(all=true) 把磁盘告警标记已读,再刷新通知。
async function ackAllNotifications() {
  try {
    await api("/api/alerts/ack", { method: "POST", body: { all: true } });
    await refreshNotifications(true);
    toast("已全部标记为已读");
  } catch (e) {
    toast("失败: " + e.message);
  }
}

function startNotifyPolling() {
  if (state.notifyTimer) return;
  refreshNotifications(true);
  state.notifyTimer = setInterval(() => {
    if (document.hidden) return;
    refreshNotifications(true);
  }, 30000);
}

function stopNotifyPolling() {
  if (state.notifyTimer) {
    clearInterval(state.notifyTimer);
    state.notifyTimer = null;
  }
}

function bindNotify() {
  const btn = $("#btn-notify");
  const panel = $("#notify-panel");
  const ack = $("#btn-notify-ack");
  const refresh = $("#btn-notify-refresh");
  const close = $("#btn-notify-close");
  if (btn) {
    btn.onclick = (ev) => { ev.stopPropagation(); notifyToggle(); };
  }
  if (ack) ack.onclick = () => ackAllNotifications();
  if (refresh) refresh.onclick = () => refreshNotifications(true);
  if (close) close.onclick = () => notifyClose();
  if (panel) {
    panel.addEventListener("click", (ev) => ev.stopPropagation());
  }
  document.addEventListener("click", (ev) => {
    if (state.notifyOpen && !ev.target.closest("#notify-wrap")) notifyClose();
  });
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && state.notifyOpen) notifyClose();
  });
}
