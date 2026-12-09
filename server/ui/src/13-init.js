/* ============================================================ 启动 */
/* ============================================================ v1.3.0 详情 */
function infoRow(k, v) {
  const d = document.createElement("div"); d.className = "irow";
  const kk = document.createElement("div"); kk.className = "ik"; kk.textContent = k;
  const vv = document.createElement("div"); vv.className = "iv"; vv.textContent = v;
  d.appendChild(kk); d.appendChild(vv); return d;
}
function fmtDur(sec) {
  if (!sec || !isFinite(sec)) return "";
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const p = (x) => String(x).padStart(2, "0");
  return (h ? h + ":" + p(m) : String(m)) + ":" + p(s);
}
async function showInfo(vp) {
  const body = $("#info-body");
  body.innerHTML = '<div class="irow"><div class="iv">读取中…</div></div>';
  $("#dlg-info").showModal();
  let inf;
  try { inf = await api("/api/info?vpath=" + enc(vp)); }
  catch (e) { body.innerHTML = ""; body.appendChild(infoRow("错误", e.message)); return; }
  body.innerHTML = "";
  const head = document.createElement("div"); head.className = "ihead";
  const ic = document.createElement("div"); ic.className = "fi t-" + (inf.kind || (inf.isDir ? "dir" : "file"));
  const im = { dir: "folder", video: "video", image: "image", audio: "music", archive: "archive", other: "file" };
  ic.innerHTML = svgIcon(im[inf.kind] || "file");
  const nm = document.createElement("div"); nm.className = "iname"; nm.textContent = inf.name;
  head.appendChild(ic); head.appendChild(nm); body.appendChild(head);
  body.appendChild(infoRow("类型", inf.isDir ? "文件夹" : (inf.kind === "video" ? "视频" : inf.kind === "image" ? "图片" : inf.kind === "audio" ? "音频" : (inf.ext ? inf.ext.toUpperCase() + " 文件" : "文件"))));
  body.appendChild(infoRow("位置", inf.path));
  body.appendChild(infoRow("修改时间", inf.modTime ? new Date(inf.modTime * 1000).toLocaleString() : "-"));
  if (inf.isDir) {
    body.appendChild(infoRow("包含", `${inf.dirs || 0} 个文件夹,${inf.files || 0} 个文件`));
    body.appendChild(infoRow("总大小", fmtSize(inf.totalBytes || 0)));
  } else {
    body.appendChild(infoRow("大小", fmtSize(inf.size)));
    if (inf.width && inf.height) body.appendChild(infoRow("分辨率", inf.width + " × " + inf.height));
    if (inf.duration) body.appendChild(infoRow("时长", fmtDur(inf.duration)));
    if (inf.fps) body.appendChild(infoRow("帧率", inf.fps + " fps"));
    if (inf.videoCodec) body.appendChild(infoRow("视频编码", inf.videoCodec));
    if (inf.audioCodec) body.appendChild(infoRow("音频编码", inf.audioCodec));
    if (inf.bitRate) body.appendChild(infoRow("总码率", Math.round(inf.bitRate / 1000) + " kbps"));
  }
}
$("#info-close").onclick = () => $("#dlg-info").close();
$("#dlg-info").addEventListener("click", (e) => { if (e.target === $("#dlg-info")) $("#dlg-info").close(); });

/* ============================================================ v1.3.0 可编辑路径 */
function resolveUserPath(raw) {
  if (!raw) return null;
  const s = raw.trim();
  if (!s) return null;
  if (s.startsWith("/")) return s;
  const norm = s.replace(/\//g, "\\").replace(/\\+$/, "");
  for (const lib of state.libs) {
    const lp = (lib.path || "").replace(/\//g, "\\").replace(/\\+$/, "");
    if (!lp) continue;
    if (norm.toLowerCase() === lp.toLowerCase()) return "/" + lib.id;
    if (norm.toLowerCase().startsWith(lp.toLowerCase() + "\\")) {
      const rel = norm.slice(lp.length + 1).split("\\").filter(Boolean).join("/");
      return "/" + lib.id + "/" + rel;
    }
  }
  return null;
}
function startPathEdit() {
  const inp = $("#in-path");
  inp.value = state.curPath;
  $("#crumbs").hidden = true; $("#btn-editpath").hidden = true;
  inp.hidden = false; inp.focus(); inp.select();
}
function endPathEdit() {
  const inp = $("#in-path");
  inp.hidden = true; $("#crumbs").hidden = false; $("#btn-editpath").hidden = false;
}
$("#btn-editpath").onclick = startPathEdit;
$("#in-path").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const v = resolveUserPath($("#in-path").value);
    if (v) { endPathEdit(); openPath(v); }
    else toast("无法识别的路径,请输入 /lib1/… 或存储库内的绝对路径");
  } else if (e.key === "Escape") { endPathEdit(); }
});
$("#in-path").addEventListener("blur", () => { if (!$("#in-path").hidden) endPathEdit(); });

/* ============================================================ v1.3.0 媒体分组 */
state.mediaGroup = false;
$("#media-group").onclick = () => {
  state.mediaGroup = !state.mediaGroup;
  $("#media-group").classList.toggle("primary", state.mediaGroup);
  if (!state.mediaGroup) state.mediaCollapsed = Object.create(null);
  renderMediaGrid();
};

/* ============================================================ v1.4.0 D 安全:登录 / 锁屏 / 用户 / 分享 / 日志 */
/* ---------- 登录与解锁 ---------- */
let loginResolver = null;
let unlockResolver = null;
function askLogin() {
  return new Promise((resolve) => {
    loginResolver = resolve;
    $("#in-login-user").value = state.auth.username || "";
    $("#in-login-pw").value = "";
    $("#login-hint").textContent = "本服务已启用多用户,请输入账号登录。";
    $("#dlg-login").showModal();
    setTimeout(() => $("#in-login-pw").focus(), 30);
  });
}
function settleLogin(v) { if (loginResolver) { const r = loginResolver; loginResolver = null; r(v); } }
$("#btn-login-ok").onclick = () => {
  const u = $("#in-login-user").value.trim();
  const p = $("#in-login-pw").value;
  if (!u || !p) { toast("请输入用户名和密码"); return; }
  settleLogin({ username: u, password: p });
  $("#dlg-login").close();
};
$("#btn-login-cancel").onclick = () => { settleLogin(null); $("#dlg-login").close(); };
$("#dlg-login").addEventListener("cancel", (e) => { e.preventDefault(); settleLogin(null); $("#dlg-login").close(); });

/* ---------- 自助注册(需管理员批准) ---------- */
function openRegisterDialog() {
  $("#in-reg-user").value = ""; $("#in-reg-pw").value = ""; $("#in-reg-pw2").value = "";
  $("#dlg-login").close();
  $("#dlg-register").showModal();
  setTimeout(() => $("#in-reg-user").focus(), 30);
}
function backToLogin() {
  $("#dlg-register").close();
  $("#in-login-user").value = $("#in-reg-user").value.trim();
  $("#in-login-pw").value = "";
  $("#dlg-login").showModal();
  setTimeout(() => $("#in-login-pw").focus(), 30);
}
$("#btn-goto-register").onclick = openRegisterDialog;
$("#btn-reg-cancel").onclick = backToLogin;
$("#dlg-register").addEventListener("cancel", (e) => { e.preventDefault(); backToLogin(); });
async function doRegister() {
  const u = $("#in-reg-user").value.trim();
  const p = $("#in-reg-pw").value;
  const p2 = $("#in-reg-pw2").value;
  if (u.length < 2 || u.length > 32) { toast("用户名长度需为 2-32 个字符"); return; }
  if (/\s/.test(u)) { toast("用户名不能包含空格"); return; }
  if (p.length < 4) { toast("密码至少 4 位"); return; }
  if (p !== p2) { toast("两次输入的密码不一致"); return; }
  const btn = $("#btn-reg-ok");
  btn.disabled = true;
  try {
    const r = await fetch("/api/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: u, password: p }),
    }).catch(() => null);
    if (!r) { toast("无法连接服务器"); return; }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { toast(d.error || "注册失败"); return; }
    toast(d.message || "注册成功,请等待管理员审批");
    backToLogin();
  } finally { btn.disabled = false; }
}
$("#btn-reg-ok").onclick = doRegister;
$("#dlg-register").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); doRegister(); }
});

async function doLogin(creds) {
  const r = await fetch("/api/auth/login", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: creds.username, password: creds.password }),
  }).catch(() => null);
  if (!r) { toast("无法连接服务器"); return false; }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) { toast(d.error || "用户名或密码错误"); return false; }
  state.token = d.token || "";
  localStorage.setItem("linnas_token", state.token);
  state.auth.username = d.username || creds.username;
  state.auth.role = d.role || "user";
  state.auth.session = true;
  state.auth.locked = false;
  $("#lockscreen").hidden = true;
  renderUserMenu();
  updateRoleUI();
  toast("已登录:" + state.auth.username);
  try { await loadLibs(); await loadDisks(); } catch (e) { /* ignore */ }
  showOverview();
  return true;
}

function askUnlock() {
  return new Promise((resolve) => {
    unlockResolver = resolve;
    $("#in-lock-user").value = state.auth.username || "";
    $("#in-lock-pw").value = "";
    $("#lock-msg").textContent = "已自动锁定,请重新登录";
    $("#lockscreen").hidden = false;
    setTimeout(() => $("#in-lock-pw").focus(), 30);
  });
}
function settleUnlock(v) { if (unlockResolver) { const r = unlockResolver; unlockResolver = null; r(v); } }$("#btn-lock-ok").onclick = async () => {
  const u = $("#in-lock-user").value.trim();
  const p = $("#in-lock-pw").value;
  if (!u || !p) { toast("请输入用户名和密码"); return; }
  const ok = await doLogin({ username: u, password: p });
  if (ok) { settleUnlock(null); $("#in-lock-pw").value = ""; }
};
$("#in-lock-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#btn-lock-ok").click(); } });
$("#in-login-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); $("#btn-login-ok").click(); } });

/* ---------- 顶部用户菜单 ---------- */
function renderUserMenu() {
  const multi = state.auth.multiUser;
  $("#btn-user").hidden = !multi && !state.auth.username;
  $("#um-name").textContent = state.auth.username || "未登录";
  const roleTxt = { admin: "管理员", user: "普通用户", viewer: "只读用户" }[state.auth.role] || "";
  $("#um-role").textContent = roleTxt;
  $("#um-role").hidden = !roleTxt;
  $("#btn-um-logout").hidden = !multi;
  $("#btn-um-lock").hidden = !multi;
  $("#um-role").style.display = roleTxt ? "" : "none";
}
$("#btn-user").onclick = (e) => { e.stopPropagation(); $("#usermenu").hidden = !$("#usermenu").hidden; };
document.addEventListener("click", (e) => {
  const m = $("#usermenu");
  if (m && !m.hidden && !m.contains(e.target) && e.target !== $("#btn-user")) m.hidden = true;
});
$("#btn-um-lock").onclick = () => {
  $("#usermenu").hidden = true;
  state.auth.locked = true;
  $("#lockscreen").hidden = false;
  $("#in-lock-user").value = state.auth.username || "";
  setTimeout(() => $("#in-lock-pw").focus(), 30);
};
$("#btn-um-logout").onclick = async () => {
  $("#usermenu").hidden = true;
  try { await api("/api/auth/logout", { method: "POST", body: {} }); } catch (e) { /* ignore */ }
  state.token = ""; localStorage.removeItem("linnas_token");
  state.auth.username = ""; state.auth.role = ""; state.auth.session = false;
  renderUserMenu();
  updateRoleUI();
  showHome();
  toast("已退出登录");
};
$("#btn-um-pw").onclick = async () => {
  $("#usermenu").hidden = true;
  const oldPw = await askVaultPw({ title: "修改密码", hint: "请输入当前密码。", withConfirm: false });
  if (!oldPw) return;
  const np = await askVaultPw({ title: "设置新密码", hint: "至少 4 位。", withConfirm: true });
  if (!np) return;
  try {
    await api("/api/users/password", { method: "POST", body: { oldPassword: oldPw.password, newPassword: np.password } });
    toast("密码已修改");
  } catch (e) { toast("失败: " + e.message); }
};

/* ---------- 活跃会话板 ---------- */
function fmtRel(ts) {
  if (!ts) return "—";
  const diff = Math.floor(Date.now() / 1000) - ts;
  if (diff < 60) return "刚刚";
  if (diff < 3600) return Math.floor(diff / 60) + " 分钟前";
  if (diff < 86400) return Math.floor(diff / 3600) + " 小时前";
  return fmtTime(ts);
}
$("#btn-um-sessions").onclick = () => { $("#usermenu").hidden = true; openSessionsDialog(); };
$("#btn-sessions-close").onclick = () => $("#dlg-sessions").close();
async function openSessionsDialog() {
  const box = $("#session-list");
  box.innerHTML = '<div class="pempty">加载中…</div>';
  $("#dlg-sessions").showModal();
  await loadSessions();
}
async function loadSessions() {
  const box = $("#session-list");
  let list = [];
  try {
    const r = await api("/api/auth/sessions");
    list = r.sessions || [];
  } catch (e) {
    box.innerHTML = '<div class="pempty">加载失败:' + (e.message || "未知错误") + "</div>";
    return;
  }
  if (!list.length) { box.innerHTML = '<div class="pempty">没有活跃会话</div>'; return; }
  const roleTxt = { admin: "管理员", user: "普通用户", viewer: "只读用户" };
  const isMobile = /mobile|android|iphone|ipad|harmonyos/i.test(navigator.userAgent);
  box.innerHTML = "";
  for (const s of list) {
    const row = document.createElement("div");
    row.className = "session-row" + (s.current ? " current" : "");
    const ic = document.createElement("span");
    ic.className = "sess-ic";
    ic.innerHTML = svgIcon(isMobile ? "smartphone" : "monitor");
    const main = document.createElement("div");
    main.className = "sess-main";
    const name = document.createElement("b");
    name.textContent = s.username || "—";
    const role = document.createElement("span");
    role.className = "sess-role";
    role.textContent = roleTxt[s.role] || s.role || "";
    const sub = document.createElement("div");
    sub.className = "sess-sub";
    sub.textContent = (s.ip || "—") + " · 最近活动 " + fmtRel(s.lastSeen);
    main.append(name, document.createTextNode(" "), role, sub);
    row.append(ic, main);
    if (s.current) {
      const tag = document.createElement("span");
      tag.className = "sess-tag";
      tag.textContent = "当前";
      row.appendChild(tag);
    } else {
      const b = document.createElement("button");
      b.className = "btn ghost sm";
      b.textContent = "踢出";
      b.onclick = async () => {
        b.disabled = true;
        try {
          await api("/api/auth/revoke", { method: "POST", body: { id: s.id } });
          toast("已踢出该会话");
          await loadSessions();
        } catch (e) { toast("失败: " + e.message); b.disabled = false; }
      };
      row.appendChild(b);
    }
    box.appendChild(row);
  }
}

/* ---------- 用户管理 ---------- */
async function openUsersDialog() {
  await loadUsers();
  $("#dlg-users").showModal();
}
async function loadUsers() {
  let list = [];
  try { list = await api("/api/users"); } catch (e) { /* ignore */ }
  state.users = list || [];
  const box = $("#users-list");
  if (!box) return;
  box.innerHTML = "";
  if (!state.users.length) { box.innerHTML = '<div class="pempty">还没有用户(当前为免登录访问)</div>'; return; }
  const roleTxt = { admin: "管理员", user: "普通用户", viewer: "只读用户" };
  for (const u of state.users) {
    const row = document.createElement("div"); row.className = "userrow";
    const nm = document.createElement("span"); nm.className = "uname"; nm.textContent = u.username;
    const rl = document.createElement("span"); rl.className = "urole" + (u.role === "admin" ? " admin" : ""); rl.textContent = roleTxt[u.role] || u.role;
    row.appendChild(nm); row.appendChild(rl);
    if (u.status === "pending") {
      // 自助注册待审批:醒目徽标 + 批准动作;尚未批准前不给改角色/改密码,只留删除。
      const bd = document.createElement("span"); bd.className = "urole pending"; bd.textContent = "待审批";
      row.appendChild(bd);
      const ap = document.createElement("button"); ap.className = "btn small primary"; ap.textContent = "批准";
      ap.onclick = async () => {
        ap.disabled = true;
        try {
          await api("/api/users/update", { method: "POST", body: { id: u.id, status: "" } });
          toast("已批准「" + u.username + "」,该账号现在可以登录");
          loadUsers();
        } catch (e) { toast("失败: " + e.message); ap.disabled = false; }
      };
      row.appendChild(ap);
    } else {
      const sel = document.createElement("select");
      for (const [v, l] of Object.entries(roleTxt)) {
        const o = document.createElement("option"); o.value = v; o.textContent = l;
        if (u.role === v) o.selected = true;
        sel.appendChild(o);
      }
      sel.onchange = async () => {
        try { await api("/api/users/update", { method: "POST", body: { id: u.id, role: sel.value } }); toast("角色已更新"); }
        catch (e) { toast("失败: " + e.message); }
      };
      row.appendChild(sel);
      const pwBtn = document.createElement("button"); pwBtn.className = "btn small"; pwBtn.textContent = "改密码";
      pwBtn.onclick = async () => {
        const np = await askVaultPw({ title: "为 " + u.username + " 设置新密码", hint: "至少 4 位。", withConfirm: true });
        if (!np) return;
        try { await api("/api/users/update", { method: "POST", body: { id: u.id, password: np.password } }); toast("密码已更新"); }
        catch (e) { toast("失败: " + e.message); }
      };
      row.appendChild(pwBtn);
    }
    const delBtn = document.createElement("button"); delBtn.className = "btn small del"; delBtn.textContent = "删除";
    delBtn.onclick = async () => {
      const ok = await askConfirm("删除用户", `删除用户「${u.username}」?该用户的登录会立即失效。`, "删除");
      if (!ok) return;
      try { await api("/api/users?id=" + enc(u.id), { method: "DELETE" }); toast("已删除"); loadUsers(); }
      catch (e) { toast("失败: " + e.message); }
    };
    row.appendChild(delBtn);
    box.appendChild(row);
  }
}
$("#btn-add-user").onclick = async () => {
  const u = $("#in-new-user").value.trim();
  const p = $("#in-new-pw").value;
  const role = $("#sel-new-role").value;
  if (!u) { toast("请输入用户名"); return; }
  if (p.length < 4) { toast("密码至少 4 位"); return; }
  try {
    await api("/api/users", { method: "POST", body: { username: u, password: p, role } });
    toast("用户已创建");
    $("#in-new-user").value = ""; $("#in-new-pw").value = "";
    loadUsers();
  } catch (e) { toast("失败: " + e.message); }
};
$("#btn-users-close").onclick = () => $("#dlg-users").close();

/* ---------- 操作日志 ---------- */
/* 分页状态只放在这里:切页只重渲染列表,不整页刷新;筛选(输入框/动作)变化时回第 1 页。 */
const auditPaged = { offset: 0, limit: 50, total: 0, q: "", action: "", seq: 0, debounceTimer: null, built: false };

// #view-audit 里的筛选栏 + 分页器是动态创建的(index.html 由主 agent 并行维护,不能改)。
// built 标记保证只插入一次;样式走 features.css 的 .pager- 前缀。
function ensureAuditChrome() {
  if (auditPaged.built) return;
  const view = $("#view-audit");
  const list = $("#audit-list");
  if (!view || !list) return;
  const bar = document.createElement("div");
  bar.className = "pager-filterbar";

  const qWrap = document.createElement("div");
  qWrap.className = "search pager-qwrap";
  const qIc = document.createElement("span");
  qIc.innerHTML = svgIcon("search");
  const qInp = document.createElement("input");
  qInp.type = "search";
  qInp.id = "audit-q";
  qInp.placeholder = "按 用户 / 动作 / 目标 筛选…";
  qInp.autocomplete = "off";
  qWrap.appendChild(qIc); qWrap.appendChild(qInp);
  qInp.addEventListener("input", () => {
    clearTimeout(auditPaged.debounceTimer);
    auditPaged.debounceTimer = setTimeout(() => {
      auditPaged.q = qInp.value.trim();
      auditPaged.offset = 0;
      loadAudit();
    }, 300);
  });

  const actSel = document.createElement("select");
  actSel.id = "audit-action";
  actSel.className = "pager-actionsel";
  actSel.title = "按动作筛选";
  const blankOpt = document.createElement("option");
  blankOpt.value = "";
  blankOpt.textContent = "全部动作";
  actSel.appendChild(blankOpt);
  actSel.addEventListener("change", () => {
    auditPaged.action = actSel.value;
    auditPaged.offset = 0;
    loadAudit();
  });

  bar.appendChild(qWrap); bar.appendChild(actSel);
  list.parentNode.insertBefore(bar, list);

  const pager = document.createElement("div");
  pager.className = "pager";
  pager.id = "audit-pager";
  list.parentNode.insertBefore(pager, list.nextSibling);
  auditPaged.built = true;
}

// 动作下拉的选项:后端 /api/audit/paged 的 action 是精确匹配,这里从当前页数据
// + 常见动作名聚合,避免为了下拉单独发一次全量请求。
// knownActions 跨页累积,否则翻页后下拉里的选项会跟着当前页变化,选中的动作会"消失"。
const auditKnownActions = new Set([
  "登录", "登出", "注册", "登录拒绝", "存储库", "编辑存储库", "新建文件夹", "改名", "删除", "移动", "复制",
  "上传", "取消上传", "分享", "回收站", "保险箱", "用户管理", "吊销会话", "修改设置",
  "重建索引", "维护清理", "网络唤醒", "清空设备",
]);
function auditActionOptions() {
  for (const a of (state.audit || [])) if (a && a.action) auditKnownActions.add(a.action);
  return Array.from(auditKnownActions);
}
function syncAuditActionOptions() {
  const sel = $("#audit-action");
  if (!sel) return;
  const cur = auditPaged.action;
  sel.innerHTML = "";
  const blank = document.createElement("option");
  blank.value = ""; blank.textContent = "全部动作";
  sel.appendChild(blank);
  for (const name of auditActionOptions()) {
    const o = document.createElement("option");
    o.value = name; o.textContent = name;
    sel.appendChild(o);
  }
  sel.value = cur || "";
  if (sel.value !== (cur || "")) { sel.value = ""; auditPaged.action = ""; }
}

function renderAuditPager() {
  const pager = $("#audit-pager");
  if (!pager) return;
  pager.innerHTML = "";
  const total = auditPaged.total;
  const limit = auditPaged.limit;
  const pages = Math.max(1, Math.ceil(total / limit));
  const cur = Math.min(pages, Math.floor(auditPaged.offset / limit) + 1);
  const from = total === 0 ? 0 : auditPaged.offset + 1;
  const to = Math.min(total, auditPaged.offset + (state.audit || []).length);

  const info = document.createElement("span");
  info.className = "pager-info";
  info.textContent = `共 ${total} 条 · 第 ${from}-${to} 条`;
  pager.appendChild(info);

  const prev = document.createElement("button");
  prev.type = "button"; prev.className = "pager-btn"; prev.textContent = "上一页";
  prev.disabled = cur <= 1;
  prev.onclick = () => { auditPaged.offset = (cur - 2) * limit; loadAudit(); };
  pager.appendChild(prev);

  // 页码窗口:最多显示 7 个,超出时用省略页提示,避免页数很大时按钮挤爆
  const mkPageBtn = (n) => {
    const b = document.createElement("button");
    b.type = "button"; b.className = "pager-btn" + (n === cur ? " on" : "");
    b.textContent = String(n);
    b.setAttribute("aria-current", n === cur ? "page" : "false");
    b.onclick = () => { auditPaged.offset = (n - 1) * limit; loadAudit(); };
    return b;
  };
  const mkEll = () => { const s = document.createElement("span"); s.className = "pager-ell"; s.textContent = "…"; return s; };
  const win = 7;
  let lo = Math.max(1, cur - Math.floor(win / 2));
  let hi = Math.min(pages, lo + win - 1);
  lo = Math.max(1, hi - win + 1);
  if (lo > 1) pager.appendChild(mkPageBtn(1));
  if (lo > 2) pager.appendChild(mkEll());
  for (let n = lo; n <= hi; n++) pager.appendChild(mkPageBtn(n));
  if (hi < pages - 1) pager.appendChild(mkEll());
  if (hi < pages) pager.appendChild(mkPageBtn(pages));

  const next = document.createElement("button");
  next.type = "button"; next.className = "pager-btn"; next.textContent = "下一页";
  next.disabled = cur >= pages;
  next.onclick = () => { auditPaged.offset = cur * limit; loadAudit(); };
  pager.appendChild(next);

  const sizeSel = document.createElement("select");
  sizeSel.className = "pager-size";
  sizeSel.title = "每页条数";
  for (const n of [20, 50, 100, 200]) {
    const o = document.createElement("option");
    o.value = String(n); o.textContent = n + " 条/页";
    if (n === limit) o.selected = true;
    sizeSel.appendChild(o);
  }
  sizeSel.onchange = () => {
    auditPaged.limit = parseInt(sizeSel.value, 10) || 50;
    auditPaged.offset = 0;
    loadAudit();
  };
  pager.appendChild(sizeSel);
}

async function loadAudit() {
  ensureAuditChrome();
  const box = $("#audit-list");
  if (!box) return;
  // seq 防竞态:快速切页/改筛选时,旧的慢响应不允许覆盖新结果
  const seq = ++auditPaged.seq;
  const parts = ["offset=" + auditPaged.offset, "limit=" + auditPaged.limit];
  if (auditPaged.q) parts.push("q=" + enc(auditPaged.q));
  if (auditPaged.action) parts.push("action=" + enc(auditPaged.action));
  try {
    const r = await api("/api/audit/paged?" + parts.join("&"));
    if (seq !== auditPaged.seq) return;
    state.audit = (r && Array.isArray(r.items)) ? r.items : [];
    auditPaged.total = (r && typeof r.total === "number") ? r.total : state.audit.length;
    // limit 夹取到后端上限(契约:最大 500),避免下拉之外的值让 offset 越界
    if (r && typeof r.limit === "number") auditPaged.limit = Math.min(Math.max(1, r.limit), 500);
    if (r && typeof r.offset === "number") auditPaged.offset = Math.max(0, r.offset);
  } catch (e) {
    if (seq !== auditPaged.seq) return;
    state.audit = [];
    auditPaged.total = 0;
    box.innerHTML = "";
    // csEmpty 定义在 11-media-search-devices.js;13 个模块拼接成一个脚本,
    // 函数声明会整体提升,所以这里可以直接调用。
    box.appendChild(csEmpty("加载失败: " + (e && e.message ? e.message : "未知错误")));
    renderAuditPager();
    return;
  }
  syncAuditActionOptions();
  box.innerHTML = "";
  if (!state.audit.length) { box.innerHTML = '<div class="pempty">暂无记录</div>'; renderAuditPager(); return; }
  for (const a of state.audit) {
    const row = document.createElement("div"); row.className = "auditrow";
    const tm = document.createElement("span"); tm.className = "atime"; tm.textContent = a.time ? new Date(a.time * 1000).toLocaleString() : "";
    const us = document.createElement("span"); us.className = "auser"; us.textContent = a.user || "(未登录)";
    const ac = document.createElement("span"); ac.className = "aact"; ac.textContent = (a.action || a.path || "") + (a.target ? " · " + a.target : "");
    const st = document.createElement("span"); st.className = "astatus" + (a.status >= 400 ? " err" : ""); st.textContent = a.status || "";
    row.appendChild(tm); row.appendChild(us); row.appendChild(ac); row.appendChild(st);
    box.appendChild(row);
  }
  renderAuditPager();
}
$("#btn-audit-refresh").onclick = loadAudit;

/* ---------- 分享链接 ---------- */
async function loadShares() {
  let list = [];
  try { list = await api("/api/shares"); } catch (e) { list = []; }
  state.shares = list || [];
  const box = $("#share-list");
  box.innerHTML = "";
  if (!state.shares.length) { box.innerHTML = '<div class="pempty">还没有分享链接</div>'; return; }
  for (const s of state.shares) {
    const row = document.createElement("div"); row.className = "sharerow";
    const ic = document.createElement("div"); ic.className = "sicon"; ic.innerHTML = svgIcon(s.isDir ? "folder" : "file");
    const meta = document.createElement("div"); meta.className = "smeta";
    const nm = document.createElement("div"); nm.className = "sname"; nm.textContent = s.name;
    const sub = document.createElement("div"); sub.className = "ssub";
    const expTxt = s.expiresAt ? new Date(s.expiresAt * 1000).toLocaleString() : "永久有效";
    const dlTxt = s.oneTime ? "单次链接"
      : (Number(s.maxDownloads) > 0 ? `可下载 ${s.remaining}/${s.maxDownloads} 次` : (s.allowDownload ? "可下载" : "仅查看"));
    const statTxt = `访问 ${s.visits || 0} 次` + (s.lastVisitAt ? ` · 最近 ${new Date(s.lastVisitAt * 1000).toLocaleString()}` : "");
    sub.textContent = `${s.vpath || ""} · ${s.hasPassword ? "有密码" : "无密码"} · ${dlTxt} · ${expTxt} · ${statTxt}`;
    meta.appendChild(nm); meta.appendChild(sub);
    row.appendChild(ic); row.appendChild(meta);
    if (s.disabled) { const ex = document.createElement("span"); ex.className = "sexpired"; ex.textContent = "已失效"; row.appendChild(ex); }
    else if (s.expired) { const ex = document.createElement("span"); ex.className = "sexpired"; ex.textContent = "已过期"; row.appendChild(ex); }
    const chk = document.createElement("input");
    chk.type = "checkbox"; chk.className = "sharechk"; chk.value = s.id;
    chk.onchange = updateShareSelected;
    row.appendChild(chk);
    const copy = document.createElement("button"); copy.className = "btn small"; copy.textContent = "复制链接";
    copy.onclick = () => { copyText(location.origin + s.url); };
    row.appendChild(copy);
    const del = document.createElement("button"); del.className = "btn small del"; del.textContent = "删除";
    del.onclick = async () => {
      const ok = await askConfirm("删除分享", `删除「${s.name}」的分享链接?链接立即失效。`, "删除");
      if (!ok) return;
      try { await api("/api/shares?id=" + enc(s.id), { method: "DELETE" }); toast("已删除"); loadShares(); }
      catch (e) { toast("失败: " + e.message); }
    };
    row.appendChild(del);
    box.appendChild(row);
  }
  updateShareSelected();
}

// updateShareSelected 根据勾选数量显示「撤销所选」按钮。
function updateShareSelected() {
  const n = document.querySelectorAll("#share-list .sharechk:checked").length;
  const btn = $("#btn-share-revoke-selected");
  if (btn) btn.hidden = n === 0;
}
$("#btn-share-revoke-selected").onclick = async () => {
  const ids = Array.from(document.querySelectorAll("#share-list .sharechk:checked")).map((c) => c.value);
  if (!ids.length) return;
  const ok = await askConfirm("批量撤销", `撤销选中的 ${ids.length} 个分享链接?链接立即失效。`, "撤销");
  if (!ok) return;
  try {
    const r = await api("/api/shares?ids=" + enc(ids.join(",")), { method: "DELETE" });
    toast(`已撤销 ${r.deleted || 0} 个`);
    loadShares();
  } catch (e) { toast("失败: " + e.message); }
};
function copyText(t) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(t).then(() => toast("已复制")).catch(() => fallbackCopy(t));
  } else fallbackCopy(t);
}
function fallbackCopy(t) {
  const ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select();
  try { document.execCommand("copy"); toast("已复制"); } catch (e) { toast("复制失败,请手动复制"); }
  ta.remove();
}
$("#btn-share-refresh").onclick = loadShares;

function openShareDialog(vp, name) {
  $("#share-hint").textContent = "分享「" + (name || vp) + "」,拿到链接的人无需登录即可访问。";
  $("#share-exp").value = "24";
  $("#share-pw").value = "";
  $("#share-dl").checked = true;
  $("#share-maxdl").value = "0";
  $("#share-onetime").checked = false;
  state.shareTarget = vp;
  $("#dlg-share").showModal();
}
$("#btn-share-cancel").onclick = () => $("#dlg-share").close();
$("#btn-share-ok").onclick = async () => {
  const vp = state.shareTarget;
  if (!vp) { $("#dlg-share").close(); return; }
  const hours = parseInt($("#share-exp").value, 10) || 0;
  const pw = $("#share-pw").value.trim();
  const dl = $("#share-dl").checked;
  const maxdl = Math.max(0, parseInt($("#share-maxdl").value, 10) || 0);
  const onetime = $("#share-onetime").checked;
  try {
    const r = await api("/api/shares", { method: "POST", body: { vpath: vp, expiresHours: hours, password: pw, allowDownload: dl, maxDownloads: maxdl, oneTime: onetime } });
    $("#dlg-share").close();
    const full = location.origin + (r.url || ("/s/" + r.id));
    $("#share-url").value = full;
    $("#dlg-share-done").showModal();
  } catch (e) { toast("失败: " + e.message); }
};
$("#btn-share-copy").onclick = () => copyText($("#share-url").value);
$("#btn-share-done-ok").onclick = () => $("#dlg-share-done").close();

/* ---------- 远程访问(Tailscale / 托盘) ---------- */
function showRemote() { state.view = "remote"; showView("view-remote"); renderSidebar(); loadRemote(); }
$("#btn-remote").onclick = showRemote;
$("#btn-remote-refresh").onclick = () => loadRemote(true);

function setRow(container, key, valueNode) {
  const rows = container.querySelectorAll(".set-row");
  let row = null;
  for (const r of rows) {
    const k = r.querySelector(".k");
    if (k && k.textContent === key) { row = r; break; }
  }
  if (!row) {
    row = document.createElement("div"); row.className = "set-row";
    const kk = document.createElement("span"); kk.className = "k"; kk.textContent = key;
    const vv = document.createElement("span"); vv.className = "v";
    row.appendChild(kk); row.appendChild(vv);
    container.appendChild(row);
  }
  const vv = row.querySelector(".v");
  vv.innerHTML = "";
  if (typeof valueNode === "string") vv.textContent = valueNode; else vv.appendChild(valueNode);
  return row;
}

function linkBtn(text, url) {
  const b = document.createElement("button");
  b.className = "btn small";
  b.textContent = text;
  b.onclick = () => copyText(url);
  return b;
}

async function loadRemote(force) {
  const st = $("#remote-status"), tsBox = $("#remote-ts"), lanBox = $("#remote-lan"), trayBox = $("#remote-tray");
  st.innerHTML = "<h4>连接状态</h4>";
  setRow(st, "正在检测…", "…");
  let info;
  try { info = await api("/api/remote" + (force ? "?refresh=1" : "")); }
  catch (e) {
    st.innerHTML = "<h4>连接状态</h4>";
    setRow(st, "检测失败", e.message);
    return;
  }

  // 状态总览
  st.innerHTML = "<h4>连接状态</h4>";
  const ts = info.tailscale || {};
  setRow(st, "Tailscale", ts.ready ? "已连接" : (ts.installed ? "已安装,未连接" : "未安装"));
  setRow(st, "托盘常驻", info.tray ? "运行中(点右下角托盘图标)" : "未启用(可从「启动 linNas.bat」或托盘菜单开启)");
  setRow(st, "开机自启", info.autostart ? "已开启(开机自动启动)" : "未开启");

  // Tailscale 区块
  tsBox.innerHTML = "<h4>Tailscale(外网访问)</h4>";
  if (!ts.installed) {
    setRow(tsBox, "状态", "本机还没有安装 Tailscale");
    setRow(tsBox, "怎么用", "安装 Tailscale 并用同一账号登录后,回到这里点「刷新」,就能拿到你的专属外网地址。");
    const a = document.createElement("a");
    a.className = "btn small"; a.textContent = "前往 tailscale.com/download";
    a.href = "https://tailscale.com/download"; a.target = "_blank"; a.rel = "noreferrer";
    setRow(tsBox, "下载地址", a);
  } else {
    setRow(tsBox, "状态", ts.state + (ts.version ? `(v${ts.version})` : ""));
    if (ts.host) setRow(tsBox, "设备名", ts.host);
    if (ts.tailnetName) setRow(tsBox, "网络", ts.tailnetName);
    if (ts.ips && ts.ips.length) setRow(tsBox, "Tailscale IP", ts.ips.join(", "));
    if (ts.dnsName) {
      const wrap = document.createElement("div");
      wrap.appendChild(linkBtn("复制地址", ts.dnsUrl));
      const a = document.createElement("a");
      a.className = "btn small"; a.textContent = "打开"; a.href = ts.dnsUrl; a.target = "_blank"; a.rel = "noreferrer";
      wrap.appendChild(a);
      setRow(tsBox, "MagicDNS 地址", wrap);
    }
    if (ts.url) {
      const wrap = document.createElement("div");
      wrap.appendChild(linkBtn("复制地址", ts.url));
      const a = document.createElement("a");
      a.className = "btn small"; a.textContent = "打开"; a.href = ts.url; a.target = "_blank"; a.rel = "noreferrer";
      wrap.appendChild(a);
      setRow(tsBox, "外网访问", wrap);
    }
    if (ts.hint) setRow(tsBox, "提示", ts.hint);
    if (ts.error) setRow(tsBox, "错误", ts.error);

    // tailscale serve(HTTPS 发布)
    if (ts.ready) {
      const wrap = document.createElement("div");
      const btn = document.createElement("button");
      btn.className = "btn small" + (ts.serveOn ? " primary" : "");
      btn.textContent = ts.serveOn ? "关闭 HTTPS 发布" : "开启 HTTPS 发布";
      btn.onclick = async () => {
        try {
          const r = await api("/api/remote/serve", { method: "POST", body: { enable: !ts.serveOn } });
          toast(ts.serveOn ? "已关闭 HTTPS 发布" : "已开启:" + (r.url || ""));
          loadRemote(true);
        } catch (e) { toast("失败: " + e.message); }
      };
      wrap.appendChild(btn);
      if (ts.serveOn && ts.serveUrl) {
        const a = document.createElement("a");
        a.className = "btn small"; a.textContent = "打开"; a.href = ts.serveUrl; a.target = "_blank"; a.rel = "noreferrer";
        wrap.appendChild(a);
        wrap.appendChild(linkBtn("复制", ts.serveUrl));
      }
      setRow(tsBox, "HTTPS 发布", wrap);
    }
  }

  // 局域网地址
  lanBox.innerHTML = "<h4>局域网地址</h4>";
  const lanUrls = info.lanUrls || [];
  if (!lanUrls.length) setRow(lanBox, "地址", "未获取到局域网地址");
  for (const u of lanUrls) {
    const wrap = document.createElement("div");
    wrap.appendChild(linkBtn("复制", u));
    const a = document.createElement("a");
    a.className = "btn small"; a.textContent = "打开"; a.href = u; a.target = "_blank"; a.rel = "noreferrer";
    wrap.appendChild(a);
    setRow(lanBox, u.replace("http://", "").replace("/ui/", ""), wrap);
  }

  // 本机常驻
  trayBox.innerHTML = "<h4>本机常驻</h4>";
  setRow(trayBox, "托盘模式", info.tray ? "运行中" : "未运行(用带 -tray 参数启动即可后台常驻)");
  const adm = isAdmin();
  if (adm) {
    let autoOn = info.autostart;
    const autoBtn = document.createElement("button");
    autoBtn.className = "btn small" + (autoOn ? "" : " primary");
    autoBtn.textContent = autoOn ? "关闭开机自启" : "开启开机自启";
    autoBtn.onclick = async () => {
      try {
        const r = await api("/api/autostart", { method: "POST", body: { enable: !autoOn } });
        autoOn = !!r.enabled;
        toast(autoOn ? "已开启开机自启" : "已关闭开机自启");
        loadRemote();
      } catch (e) { toast("失败: " + e.message); }
    };
    setRow(trayBox, "开机自启", autoBtn);
    setRow(trayBox, "说明", "开机自启会在登录 Windows 后以托盘方式启动 linNas,不弹黑窗口。");
  } else {
    setRow(trayBox, "开机自启", "仅管理员可设置");
  }
}

/* ---------- 视图切换 ---------- */
function showAudit() { state.view = "audit"; showView("view-audit"); renderSidebar(); loadAudit(); }
function showShares() { state.view = "shares"; showView("view-shares"); renderSidebar(); loadShares(); }
$("#btn-audit").onclick = showAudit;
$("#btn-shares").onclick = showShares;

(async function boot() {
  applyIcons();
  applyTheme();
  $("#btn-settings").innerHTML = svgIcon("settings");
  $("#btn-viewmode").innerHTML = svgIcon(state.mode === "grid" ? "list" : "grid");
  $("#btn-viewmode").title = state.mode === "grid" ? "切换为列表" : "切换为网格";
  $("#btn-viewmode").setAttribute("aria-label", $("#btn-viewmode").title);
  sortDirIcon();
  const ok = await checkHealth();
  if (ok) {
    // v1.4.0:先探知是否多用户模式,再加载数据
    try {
      const st = await api("/api/auth/status");
      state.auth.multiUser = !!st.multiUser;
      state.auth.userCount = st.userCount || 0;
      state.auth.idleLockMinutes = st.idleLockMinutes || 30;
      if (st.multiUser) {
        try {
          const me = await api("/api/auth/me");
          if (me && me.username) {
            state.auth.username = me.username; state.auth.role = me.role; state.auth.session = true;
          }
        } catch (e) { /* 需要登录 */ }
      }
    } catch (e) { /* ignore */ }
    try { await loadLibs(); await loadDisks(); } catch (e) { /* ignore */ }
    await loadVaultStatus();
  }
  renderHome();
  renderUserMenu();
  updateRoleUI();
  bindNotify();
  startNotifyPolling();
  // 托盘菜单「远程访问…」会打开 /ui/#remote;按锚点直达对应页面。
  if (location.hash === "#remote") showRemote();
  else if (!state.auth.multiUser || state.auth.session) showOverview();
  setInterval(checkHealth, 15000);
})();