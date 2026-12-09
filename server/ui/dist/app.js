// linNas Web UI v0.5 — 单页应用(无构建步骤)
"use strict";

/* ============================================================ 基础状态 */
const state = {
  token: localStorage.getItem("linnas_token") || "",
  version: "",
  libs: [],
  disks: [],
  view: "home",            // home | browse | vault
  curLib: null,
  curPath: "/",
  entries: [],
  filter: "",
  sort: localStorage.getItem("linnas_sort") || "name",
  sortDir: localStorage.getItem("linnas_sortdir") || "asc",
  typeFilter: localStorage.getItem("linnas_type") || "all",
  mode: localStorage.getItem("linnas_mode") || "list",
  theme: localStorage.getItem("linnas_theme") || "system",
  uploading: [],
  upHidden: false,
  selectMode: false,
  selected: new Set(),
  clipboard: null,         // {mode:'copy'|'cut', items:[{vpath,name,isDir}]}
  editLibId: null,
  dirPickCB: null,
  folderPickCB: null,
  settings: null,
  vault: {
    exists: false,
    unlocked: false,
    token: localStorage.getItem("linnas_vault_token") || "",
    entries: [],
    path: "",
  },
  mediaType: "video",
  mediaSort: "name",
  mediaOffset: 0,
  mediaItems: [],
  mediaCollapsed: Object.create(null), // 分组模式下已收起的目录
  searchResults: [],
  searchScope: "all",        // 搜索范围: file(文件名) | content(内容) | all(全部)
  searchContentStatus: null, // GET /api/content/status 的缓存结果
  searchStatusTimer: null,   // 内容索引状态轮询定时器
  searchSeq: 0,              // 防止并发搜索把旧结果覆盖新结果
  devices: [],
  trash: [],
  trashView: localStorage.getItem("linnas_trash_view") || "list",
  // 存储空间分析
  storageTab: "large",       // large | dups | trend
  storageLarge: [],
  storageDups: null,
  storageScanTimer: null,
  trendDays: 30,             // 趋势页签的时间范围(天)
  diskHealth: null,          // GET /api/disks/health 的缓存结果
  diskHealthSeq: 0,          // 防止并发请求把旧结果追加两遍
  diskLib: "libs",           // 磁盘健康按存储库过滤: libs(已添加的存储库,默认) | all(全部磁盘) | 库 id
  storageLibs: [],           // /api/storage/summary 返回的库列表(磁盘健康下拉用)
  breakdown: null,           // GET /api/storage/breakdown 的最近结果(空间构成卡片)
  breakdownGroup: "dir",     // dir | kind(空间构成按目录/按类型)
  breakdownSeq: 0,           // 防止并发请求把旧结果覆盖
  // 通知中心(铃铛)
  notifications: [],         // GET /api/notifications 的最近结果
  notifyUnread: 0,           // 未读通知数(徽标显示)
  notifySeq: 0,              // 防止并发请求把旧结果覆盖
  notifyTimer: null,         // 通知轮询定时器
  notifyOpen: false,         // 铃铛面板是否展开
  // 校验巡检(批次 2)
  patrolMode: "quick",       // quick | deep
  patrolTimer: null,         // 巡检状态轮询定时器
  patrolStatus: null,        // 最近一次 GET /api/storage/patrol/status
  patrolLast: null,          // 最近一条 GET /api/storage/patrol/last 记录
  // 自动整理(批次 4)
  organizeRules: [],         // GET /api/organize/rules 的规则列表
  organizeStatus: null,      // 最近一次 GET /api/organize/status
  organizeJobs: [],          // GET /api/organize/jobs 的作业列表
  organizePreview: null,     // 最近一次 POST /api/organize/preview 的结果
  organizePreviewRule: null, // 预览对应的规则(用于执行按钮回查 ruleId)
  organizeTimer: null,       // 整理作业状态轮询定时器
  organizeDraft: null,       // 规则编辑抽屉当前编辑的规则副本
  // v1.4.0 D 安全
  auth: { multiUser: false, userCount: 0, idleLockMinutes: 30, username: "", role: "", session: false, locked: false },
  users: [],
  audit: [],
  shares: [],
  overview: null,          // GET /api/overview 的总览数据
  overviewSeq: 0,          // 总览加载序号,用于丢弃过期的趋势补绘
};

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const enc = (s) => encodeURIComponent(s);

/* ============================================================ 图标 */
const ICONS = {
  plus: { d: '<path d="M12 5v14M5 12h14"/>' },
  "chevron-left": { d: '<path d="M15 18l-6-6 6-6"/>' },
  "chevron-right": { d: '<path d="M9 6l6 6-6 6"/>' },
  search: { d: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>' },
  x: { d: '<path d="M18 6L6 18M6 6l12 12"/>' },
  upload: { d: '<path d="M12 15V4M6 9l6-6 6 6"/><path d="M4 20h16"/>' },
  download: { d: '<path d="M12 4v11M6 11l6 6 6-6"/><path d="M4 20h16"/>' },
  play: { d: '<path d="M8 5v14l11-7z"/>', fill: true },
  pause: { d: '<path d="M8 5h3v14H8zM13 5h3v14h-3z"/>', fill: true },
  edit: { d: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13 7l4 4"/>' },
  trash: { d: '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12h10l1-12"/><path d="M9 7V5h6v2"/>' },
  folder: { d: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>' },
  "folder-plus": { d: '<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v8a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><path d="M12 11v6M9 14h6"/>' },
  file: { d: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>' },
  video: { d: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M10 9.5l5 2.5-5 2.5z"/>' },
  image: { d: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M3 17l5-5 4 4 3-3 6 6"/>' },
  music: { d: '<path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/>' },
  archive: { d: '<path d="M4 4h16v4H4z"/><path d="M6 8v12h12V8"/><path d="M10 12h4"/>' },
  check: { d: '<path d="M20 6L9 17l-5-5"/>' },
  grid: { d: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>' },
  list: { d: '<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01" stroke-width="2.6"/>' },
  drive: { d: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="12" cy="12" r="3"/><path d="M7 17h.01M17 7h.01"/>' },
  home: { d: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>' },
  lock: { d: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>' },
  unlock: { d: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 7.5-2"/>' },
  "check-square": { d: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 12l3 3 5-6"/>' },
  move: { d: '<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>' },
  copy: { d: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>' },
  cut: { d: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8 16L19 4M16 16L5 4"/>' },
  paste: { d: '<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M8 5H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/>' },
  settings: { d: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>' },
  sun: { d: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>' },
  moon: { d: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>' },
  refresh: { d: '<path d="M21 12a9 9 0 1 1-3-6.7M21 4v5h-5"/>' },
  "arrow-up": { d: '<path d="M12 19V5M6 11l6-6 6 6"/>' },
  "arrow-down": { d: '<path d="M12 5v14M6 13l6 6 6-6"/>' },
  logout: { d: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/>' },
  eye: { d: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>' },
  "eye-off": { d: '<path d="M3 3l18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.5 10.5 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2"/><path d="M6.6 6.6A17.6 17.6 0 0 0 2 12s3.5 7 10 7a10.5 10.5 0 0 0 4.1-.8"/>' },
  film: { d: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16M17 4v16M2 9h5M2 15h5M17 9h5M17 15h5"/>' },
  monitor: { d: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>' },
  smartphone: { d: '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M12 18h.01"/>' },
  tablet: { d: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M12 18h.01"/>' },
  tv: { d: '<rect x="2" y="7" width="20" height="13" rx="2"/><path d="M8 2l4 5 4-5"/>' },
  pip: { d: '<rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="12" width="8" height="6" rx="1"/>' },
  maximize: { d: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M16 21h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>' },
  info: { d: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>' },
  prev: { d: '<path d="M18 5v14l-10-7z"/><path d="M6 5v14"/>' },
  next: { d: '<path d="M6 5v14l10-7z"/><path d="M18 5v14"/>' },
  user: { d: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>' },
  key: { d: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3L20 3l1.5 1.5L19 6l1.5 1.5L19 9l1 1-8.3 8.3"/>' },
  bell: { d: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>' },
  "bell-off": { d: '<path d="M13.7 21a2 2 0 0 1-3.4 0"/><path d="M18 8a6 6 0 0 0-9.33-5"/><path d="M6.26 6.26A6 6 0 0 0 6 8c0 7-3 9-3 9h14"/><path d="M1 1l22 22"/>' },
  alert: { d: '<path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>' },
  "chevrons-down": { d: '<path d="M7 6l5 5 5-5"/><path d="M7 13l5 5 5-5"/>' },
  list: { d: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>' },
  link: { d: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>' },
  chat: { d: '<path d="M20 15a3 3 0 0 1-3 3H8l-4 3V6a3 3 0 0 1 3-3h10a3 3 0 0 1 3 3z"/>' },
  globe: { d: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18z"/>' },
  wifi: { d: '<path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><path d="M12 19.5h.01"/>' },
};

function svgIcon(name, cls = "ic") {
  const it = ICONS[name];
  if (!it) return "";
  const fill = it.fill ? 'fill="currentColor" stroke="none"' : 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
  return `<svg class="${cls}" viewBox="0 0 24 24" ${fill} aria-hidden="true">${it.d}</svg>`;
}
function applyIcons(root = document) {
  root.querySelectorAll("[data-icon]").forEach((el) => { el.innerHTML = svgIcon(el.dataset.icon); });
}

/* ============================================================ 工具 */
function fmtSize(n) {
  if (n === null || n === undefined) return "-";
  const u = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)) + " " + u[i];
}
function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts * 1000);
  const p = (x) => String(x).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
let toastTimer = null;
function toast(msg, ms = 2600) {
  const el = $("#toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}
const VIDEO_EXT = ["mp4","mkv","mov","avi","wmv","flv","webm","m4v","ts","m2ts","rmvb","rm","mpg","mpeg","vob","3gp","ogv","asf"];
const AUDIO_EXT = ["mp3","flac","wav","aac","ogg","m4a","wma","opus"];
const IMAGE_EXT = ["jpg","jpeg","png","gif","webp","bmp","heic","avif","svg","tiff"];
const ARCHIVE_EXT = ["zip","rar","7z","tar","gz","bz2","xz"];
function ext(name) { const i = name.lastIndexOf("."); return i >= 0 ? name.slice(i + 1).toLowerCase() : ""; }
function kindOf(name) {
  const x = ext(name);
  if (VIDEO_EXT.includes(x)) return "video";
  if (AUDIO_EXT.includes(x)) return "audio";
  if (IMAGE_EXT.includes(x)) return "image";
  if (ARCHIVE_EXT.includes(x)) return "archive";
  return "file";
}

/* ============================================================ API */
function apiUrl(path) {
  if (!state.token) return path;
  const sep = path.includes("?") ? "&" : "?";
  return path + sep + "token=" + enc(state.token);
}
async function api(path, opts = {}, retry = 0) {
  const res = await fetch(apiUrl(path), {
    method: opts.method || "GET",
    headers: opts.body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401) {
    // 多用户模式:弹登录框/锁屏;单用户(全局口令)模式:弹口令框
    if (state.auth.multiUser) {
      if (retry >= 3) throw new Error("需要登录");
      const creds = state.auth.session ? await askUnlock() : await askLogin();
      if (!creds) throw new Error("需要登录");
      const ok = await doLogin(creds);
      if (!ok) throw new Error("登录失败");
      if (state.auth.session) settleUnlock(null);
      return api(path, opts, retry + 1);
    }
    if (retry >= 3) throw new Error("访问口令不正确");
    const t = await askToken();
    if (t === null) throw new Error("需要访问口令");
    state.token = t; localStorage.setItem("linnas_token", t);
    return api(path, opts, retry + 1);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

/* ============================================================ 对话框封装 */
let inputResolver = null;
function askInput(title, value = "", placeholder = "") {
  return new Promise((resolve) => {
    inputResolver = resolve;
    $("#dlg-input-title").textContent = title;
    const inp = $("#in-input");
    inp.value = value; inp.placeholder = placeholder;
    $("#dlg-input").showModal();
    setTimeout(() => { inp.focus(); inp.select(); }, 30);
  });
}
function settleInput(v) { if (inputResolver) { const r = inputResolver; inputResolver = null; r(v); } }
$("#btn-input-ok").onclick = () => { settleInput($("#in-input").value.trim() || null); $("#dlg-input").close(); };
$("#btn-input-cancel").onclick = () => { settleInput(null); $("#dlg-input").close(); };
$("#dlg-input").addEventListener("cancel", (e) => { e.preventDefault(); settleInput(null); $("#dlg-input").close(); });

let confirmResolver = null;
function askConfirm(title, msg, okText = "删除") {
  return new Promise((resolve) => {
    confirmResolver = resolve;
    $("#confirm-title").textContent = title;
    $("#confirm-msg").textContent = msg;
    $("#btn-confirm-ok").textContent = okText;
    $("#dlg-confirm").showModal();
  });
}
function settleConfirm(v) { if (confirmResolver) { const r = confirmResolver; confirmResolver = null; r(v); } }
$("#btn-confirm-ok").onclick = () => { settleConfirm(true); $("#dlg-confirm").close(); };
$("#btn-confirm-cancel").onclick = () => { settleConfirm(false); $("#dlg-confirm").close(); };
$("#dlg-confirm").addEventListener("cancel", (e) => { e.preventDefault(); settleConfirm(false); $("#dlg-confirm").close(); });

let tokenResolver = null;
function askToken() {
  return new Promise((resolve) => {
    tokenResolver = resolve;
    $("#in-token").value = "";
    $("#dlg-token").showModal();
    setTimeout(() => $("#in-token").focus(), 30);
  });
}
function settleToken(v) { if (tokenResolver) { const r = tokenResolver; tokenResolver = null; r(v); } }
$("#btn-token-ok").onclick = () => { settleToken($("#in-token").value.trim() || null); $("#dlg-token").close(); };
$("#btn-token-cancel").onclick = () => { settleToken(null); $("#dlg-token").close(); };
$("#dlg-token").addEventListener("cancel", (e) => { e.preventDefault(); settleToken(null); $("#dlg-token").close(); });

let vaultPwResolver = null;
let vaultPwWithConfirm = false;
let vaultPwWithOld = false;
function askVaultPw({ title, hint, withConfirm, withOld }) {
  return new Promise((resolve) => {
    vaultPwResolver = resolve; vaultPwWithConfirm = !!withConfirm; vaultPwWithOld = !!withOld;
    $("#vaultpw-title").textContent = title;
    $("#vaultpw-hint").textContent = hint || "";
    $("#in-vault-pw").value = ""; $("#in-vault-pw2").value = ""; $("#in-vault-old").value = "";
    $("#vaultpw-pw2-wrap").hidden = !withConfirm;
    $("#vaultpw-old-wrap").hidden = !withOld;
    $("#in-vault-pw").type = "password"; $("#in-vault-pw2").type = "password"; $("#in-vault-old").type = "password";
    $("#dlg-vaultpw").showModal();
    setTimeout(() => (withOld ? $("#in-vault-old") : $("#in-vault-pw")).focus(), 30);
  });
}
function settleVaultPw(v) { if (vaultPwResolver) { const r = vaultPwResolver; vaultPwResolver = null; r(v); } }
$("#btn-vaultpw-ok").onclick = () => {
  const pw = $("#in-vault-pw").value;
  const oldPw = $("#in-vault-old").value;
  if (vaultPwWithOld && !oldPw) { toast("请输入原密码"); return; }
  if (vaultPwWithConfirm) {
    const pw2 = $("#in-vault-pw2").value;
    if (pw.length < 4) { toast("密码至少 4 位"); return; }
    if (pw !== pw2) { toast("两次输入的密码不一致"); return; }
  } else if (!pw) { toast("请输入密码"); return; }
  settleVaultPw({ password: pw, oldPassword: oldPw });
  $("#dlg-vaultpw").close();
};
$("#dlg-vaultpw-cancel").onclick = () => { settleVaultPw(null); $("#dlg-vaultpw").close(); };
$("#dlg-vaultpw").addEventListener("cancel", (e) => { e.preventDefault(); settleVaultPw(null); $("#dlg-vaultpw").close(); });

/* 对话框内回车确认:输入框里按 Enter = 点主按钮(密码 / 输入 / 确认 / 分享等) */
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing || e.defaultPrevented) return;
  const t = e.target;
  if (!t || !t.closest) return;
  const dlg = t.closest("dialog[open]");
  if (!dlg) return;
  const isTextArea = t.tagName === "TEXTAREA";
  if (isTextArea) {
    if (!(e.ctrlKey || e.metaKey)) return;
  } else if (t.tagName !== "INPUT") {
    return; // 按钮 / 下拉等交给浏览器原生行为
  }
  const primary = dlg.querySelector("button.btn.primary");
  if (!primary || primary.disabled) return;
  e.preventDefault();
  primary.click();
});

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
/* ============================================================
   上传收集箱:创建只上传、不浏览的收集入口,外人免登录投递文件,
   创建者审核后归档到目标目录。管理页参考「分享链接」视图。
   ============================================================ */

let inboxItems = [];

function showInbox() { state.view = "inbox"; showView("view-inbox"); renderSidebar(); loadInbox(); }

/* 拉取并渲染收集箱列表(含每个箱的待审核文件)。 */
async function loadInbox() {
  let list = [];
  try { const r = await api("/api/inbox"); list = (r && r.items) || []; } catch (e) { list = []; }
  inboxItems = list || [];
  const box = $("#inbox-list");
  if (!box) return;
  box.innerHTML = "";
  if (!inboxItems.length) { box.innerHTML = '<div class="pempty">还没有收集箱,点右上角「新建收集箱」创建一个。</div>'; return; }
  for (const ib of inboxItems) box.appendChild(renderInboxCard(ib));
}

/* 渲染单个收集箱卡片:信息 + 复制链接 + 删除 + 待审核文件(勾选归档/丢弃)。 */
function renderInboxCard(ib) {
  const card = document.createElement("div"); card.className = "inboxcard";
  const head = document.createElement("div"); head.className = "inboxhead";
  const ic = document.createElement("div"); ic.className = "sicon"; ic.innerHTML = svgIcon("archive");
  head.appendChild(ic);
  const meta = document.createElement("div"); meta.className = "smeta";
  const nm = document.createElement("div"); nm.className = "sname"; nm.textContent = ib.name || "上传收集箱";
  const sub = document.createElement("div"); sub.className = "ssub";
  const expTxt = ib.expiresAt ? "有效期至 " + new Date(ib.expiresAt * 1000).toLocaleString() : "长期有效";
  const limTxt = "最多 " + (ib.maxFiles || 0) + " 个 · 单文件 ≤ " + (ib.maxFileMb || 0) + "MB · " +
    (ib.allowedExts && ib.allowedExts.length ? ib.allowedExts.join("/") : "类型不限") +
    (ib.hasPassword ? " · 有密码" : "");
  sub.textContent = `目标 ${ib.targetName || ib.targetVpath || ""} · ${limTxt} · ${expTxt}`;
  meta.appendChild(nm); meta.appendChild(sub);
  head.appendChild(meta);

  const copy = document.createElement("button"); copy.className = "btn small"; copy.textContent = "复制链接";
  copy.title = "把收集链接发给投递人(免登录上传)";
  copy.onclick = () => copyText(location.origin + "/c/" + ib.id);
  head.appendChild(copy);

  const del = document.createElement("button"); del.className = "btn small del"; del.textContent = "删除";
  del.onclick = async () => {
    const ok = await askConfirm("删除收集箱", `删除收集箱「${ib.name || ib.id}」?其中的待审核文件会一并删除。`, "删除");
    if (!ok) return;
    try { await api("/api/inbox?id=" + enc(ib.id), { method: "DELETE" }); toast("已删除"); loadInbox(); }
    catch (e) { toast("失败: " + e.message); }
  };
  head.appendChild(del);
  card.appendChild(head);

  // 待审核文件区
  const pend = ib.pending || [];
  const pendWrap = document.createElement("div"); pendWrap.className = "inboxpend";
  const pendHead = document.createElement("div"); pendHead.className = "inboxpend-head";
  const pendTitle = document.createElement("span");
  pendTitle.textContent = `待审核 ${pend.length} 个` + (ib.pendingBytes ? ` · ${fmtSize(ib.pendingBytes)}` : "") +
    (ib.received ? ` · 已收 ${ib.received} 个` : "");
  pendHead.appendChild(pendTitle);
  const pendBtns = document.createElement("span"); pendBtns.className = "inboxpend-btns";
  const archiveBtn = document.createElement("button"); archiveBtn.className = "btn small primary"; archiveBtn.textContent = "归档所选";
  archiveBtn.onclick = () => inboxBulk(ib, "archive");
  const discardBtn = document.createElement("button"); discardBtn.className = "btn small del"; discardBtn.textContent = "丢弃所选";
  discardBtn.onclick = () => inboxBulk(ib, "discard");
  pendBtns.appendChild(archiveBtn); pendBtns.appendChild(discardBtn);
  pendHead.appendChild(pendBtns);
  pendWrap.appendChild(pendHead);

  if (!pend.length) {
    const none = document.createElement("div"); none.className = "pempty"; none.textContent = "暂无待审核文件";
    pendWrap.appendChild(none);
  } else {
    const list = document.createElement("div"); list.className = "inboxfiles";
    for (const f of pend) {
      const row = document.createElement("label"); row.className = "inboxfile";
      const chk = document.createElement("input"); chk.type = "checkbox"; chk.className = "inboxchk";
      chk.value = f.name; chk.dataset.inbox = ib.id;
      const fn = document.createElement("span"); fn.className = "inboxfile-nm"; fn.textContent = f.name;
      const fs = document.createElement("span"); fs.className = "inboxfile-sz"; fs.textContent = fmtSize(f.size || 0);
      row.appendChild(chk); row.appendChild(fn); row.appendChild(fs);
      list.appendChild(row);
    }
    pendWrap.appendChild(list);
  }
  card.appendChild(pendWrap);
  return card;
}

/* 归档 / 丢弃所选待审核文件。 */
async function inboxBulk(ib, kind) {
  const names = Array.from(document.querySelectorAll(`#inbox-list .inboxchk[data-inbox="${ib.id}"]:checked`)).map((c) => c.value);
  if (!names.length) { toast("请先勾选文件"); return; }
  const isArch = kind === "archive";
  const ok = await askConfirm(isArch ? "归档所选" : "丢弃所选",
    (isArch ? `把选中的 ${names.length} 个文件归档到「${ib.targetName || ib.targetVpath}」?` : `丢弃选中的 ${names.length} 个文件?丢弃后不可恢复。`),
    isArch ? "归档" : "丢弃");
  if (!ok) return;
  try {
    const r = await api(isArch ? "/api/inbox/archive" : "/api/inbox/discard", { method: "POST", body: { id: ib.id, names } });
    const moved = r.moved != null ? r.moved : r.removed;
    const errs = (r.errors || []).length ? `\n失败 ${r.errors.length} 个` : "";
    toast(isArch ? `已归档 ${moved != null ? moved : names.length} 个${errs}` : `已丢弃 ${r.removed != null ? r.removed : names.length} 个`);
    loadInbox();
  } catch (e) { toast("失败: " + e.message); }
}

/* 新建收集箱:选目标目录 → 填限制 → 提交。 */
async function openInboxCreate() {
  const target = await openDirPicker("/");
  if (!target) return;
  $("#inbox-target").textContent = target;
  state.inboxTarget = target;
  $("#inbox-name").value = "";
  $("#inbox-exp").value = "72";
  $("#inbox-maxfiles").value = "50";
  $("#inbox-maxmb").value = "512";
  $("#inbox-exts").value = "";
  $("#inbox-pw").value = "";
  $("#dlg-inbox").showModal();
}

$("#btn-inbox").onclick = showInbox;
$("#btn-inbox-refresh").onclick = loadInbox;
$("#btn-inbox-create").onclick = openInboxCreate;
$("#btn-inbox-cancel").onclick = () => $("#dlg-inbox").close();
$("#btn-inbox-ok").onclick = async () => {
  const target = state.inboxTarget;
  if (!target) { $("#dlg-inbox").close(); return; }
  const body = {
    name: $("#inbox-name").value.trim(),
    targetVpath: target,
    expiresHours: parseInt($("#inbox-exp").value, 10) || 0,
    maxFiles: Math.max(0, parseInt($("#inbox-maxfiles").value, 10) || 0),
    maxFileMb: Math.max(0, parseInt($("#inbox-maxmb").value, 10) || 0),
    allowedExts: $("#inbox-exts").value.trim() ? $("#inbox-exts").value.split(/[,;\s]+/).filter(Boolean) : [],
    password: $("#inbox-pw").value,
  };
  try {
    const r = await api("/api/inbox", { method: "POST", body });
    $("#dlg-inbox").close();
    const link = location.origin + (r.url || ("/c/" + r.id));
    $("#inbox-link").value = link;
    $("#dlg-inbox-done").showModal();
    loadInbox();
  } catch (e) { toast("失败: " + e.message); }
};
$("#btn-inbox-copy").onclick = () => copyText($("#inbox-link").value);
$("#btn-inbox-done-ok").onclick = () => $("#dlg-inbox-done").close();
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


/* ============================================================ 总览(overview) */
function ovEl(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined && text !== null) el.textContent = text;
  return el;
}

function showOverview() {
  state.view = "overview";
  showView("view-overview");
  renderSidebar();
  loadOverview();
}

async function loadOverview() {
  const sub = $("#ov-sub");
  const alerts = $("#ov-alerts");
  if (sub) sub.textContent = "正在读取总览数据…";
  if (alerts) alerts.innerHTML = "";
  state.overviewSeq = (state.overviewSeq || 0) + 1;
  const seq = state.overviewSeq;
  try {
    const ov = await api("/api/overview");
    state.overview = ov || {};
    renderOverview(state.overview);
    loadOverviewSparkline(seq); // 异步补绘趋势；接口不可用时静默跳过
    loadOverviewHealth(seq);   // 异步补绘磁盘健康剩余可用
    loadOverviewDevices(seq);  // 异步补绘设备连接
    loadOverviewTransfers(seq); // 异步补绘传输中(上传队列+整理作业)
    loadOverviewPatrol(seq);   // 异步补绘校验巡检状态(系统状态行)
  } catch (e) {
    state.overview = null;
    if (sub) sub.textContent = "无法读取总览数据";
    if (alerts) {
      const el = ovEl("div", "ov-alert warn");
      el.appendChild(ovEl("span", "ov-alert-ic", "!"));
      el.appendChild(ovEl("span", "ov-alert-txt", "总览数据加载失败:" + (e && e.message ? e.message : "未知错误")));
      const retry = document.createElement("button");
      retry.className = "btn small";
      retry.textContent = "重试";
      retry.onclick = () => loadOverview();
      el.appendChild(retry);
      alerts.appendChild(el);
    }
  }
}

function renderOverview(ov) {
  ov = ov || {};
  const totals = ov.totals || {};
  const libs = Array.isArray(ov.libs) ? ov.libs : [];
  const kinds = ov.kinds || {};
  const idx = ov.index || null;
  const trash = ov.trash || {};
  const shares = ov.shares || {};
  const devices = ov.devices || {};
  const recent = Array.isArray(ov.recent) ? ov.recent : [];
  const alerts = Array.isArray(ov.alerts) ? ov.alerts : [];

  const totalB = (totals.totalMB || 0) * 1e6;
  const freeB = (totals.freeMB || 0) * 1e6;
  const usedB = Math.max(0, totalB - freeB);
  let usedPct = Number(totals.usedPct);
  if (!isFinite(usedPct)) usedPct = totalB > 0 ? (usedB / totalB) * 100 : 0;
  usedPct = Math.max(0, Math.min(100, usedPct));
  const pctText = (Math.round(usedPct * 10) / 10).toFixed(usedPct % 1 === 0 ? 0 : 1);

  // 三段式容量：非存储占用 = 磁盘已用 - 存储库索引占用；存储库占用 = 各库索引字节和
  const libBytesB = libs.reduce((s, l) => s + (Number(l.bytes) || 0), 0);
  const libUsedB = Math.min(libBytesB, usedB);
  const nonLibB = Math.max(0, usedB - libUsedB);
  const seg = (v) => totalB > 0 ? Math.max(0, Math.min(100, (v / totalB) * 100)) : 0;

  const sub = $("#ov-sub");
  if (sub) sub.textContent = `${libs.length} 个存储库 · ${totals.files || 0} 个文件 · 已用 ${pctText}%`;

  // hero 横幅
  const heroTitle = $("#ov-hero-title");
  if (heroTitle) heroTitle.textContent = state.serverName || "LinNasPro";
  const heroSub = $("#ov-hero-sub");
  if (heroSub) heroSub.textContent = "所有文件都保存在你自己的硬盘上，局域网内随时访问。";
  const heroStatus = $("#ov-hero-status");
  if (heroStatus) heroStatus.textContent = "家庭云盘 · 运行中";
  const chips = $("#ov-hero-chips");
  if (chips) {
    chips.innerHTML = "";
    const chipData = [
      ["版本", ov.version || state.version || "—"],
      ["存储库", `${libs.length} 个`],
      ["设备在线", `${devices.count || 0} 台`],
      ["索引", idx ? (idx.scanning ? "扫描中" : (idx.fileCount ? "就绪" : "未扫描")) : "未启用"],
    ];
    for (const [k, v] of chipData) {
      const c = ovEl("span", "ov-chip");
      c.appendChild(ovEl("span", null, k));
      c.appendChild(ovEl("b", null, v));
      chips.appendChild(c);
    }
  }
  const ringV = $("#ov-ring-v");
  if (ringV) ringV.textContent = pctText + "%";
  const ringFg = $("#ov-ring-fg");
  if (ringFg) {
    const C = 2 * Math.PI * 52; // r=52，与 index.html 中 circle 一致
    ringFg.style.strokeDasharray = String(C);
    ringFg.style.strokeDashoffset = String(C * (1 - usedPct / 100));
  }

  // 告警
  const alertsEl = $("#ov-alerts");
  if (alertsEl) {
    alertsEl.innerHTML = "";
    for (const a of alerts) {
      const el = ovEl("div", "ov-alert " + (a.level === "warn" || a.level === "error" ? "warn" : "info"));
      el.appendChild(ovEl("span", "ov-alert-ic", a.level === "warn" || a.level === "error" ? "!" : "i"));
      el.appendChild(ovEl("span", "ov-alert-txt", a.text || ""));
      alertsEl.appendChild(el);
    }
    if (Array.isArray(ov.alerts) && ov.alerts.some((a) => !a.acked)) {
      const ack = document.createElement("button");
      ack.className = "btn small";
      ack.textContent = "全部已读";
      ack.onclick = async () => {
        try { await api("/api/alerts/ack", { method: "POST", body: { ids: [], all: true } }); loadOverview(); }
        catch (e) { toast("失败: " + e.message); }
      };
      alertsEl.appendChild(ack);
    }
  }

  // 8 个 KPI 磁贴（两行 × 4）
  const kpis = $("#ov-kpis");
  if (kpis) {
    kpis.innerHTML = "";
    const items = [
      { ic: "archive", l: "已用容量", v: fmtSize(usedB), tone: "" },
      { ic: "check-square", l: "可用容量", v: fmtSize(freeB), tone: "tone-ok" },
      { ic: "file", l: "文件总数", v: String(totals.files || 0), tone: "" },
      { ic: "search", l: "索引文件", v: String(idx && idx.fileCount ? idx.fileCount : 0), tone: "" },
      { ic: "link", l: "分享链接", v: String(shares.count || 0), tone: "" },
      { ic: "drive", l: "存储库", v: String(libs.length), tone: "" },
      { ic: "trash", l: "回收站条目", v: String(trash.count || 0), tone: "" },
      { ic: "monitor", l: "活跃设备", v: String(devices.count || 0), tone: "" },
    ];
    for (const it of items) {
      // 设计规范 §7.2：KPI 为纯数字卡，无图标圆、无色块（原则 3）
      const tile = ovEl("div", "ov-kpi");
      tile.appendChild(ovEl("div", "ov-kpi-l", it.l));
      tile.appendChild(ovEl("div", "ov-kpi-v", it.v));
      kpis.appendChild(tile);
    }
  }

  // 存储容量概览：每库进度条 + 合计三段条 + 图例
  const cap = $("#ov-capacity-body");
  if (cap) {
    cap.innerHTML = "";
    for (const lib of libs) {
      const lt = (Number(lib.totalMB) || 0) * 1e6;
      const lf = (Number(lib.freeMB) || 0) * 1e6;
      const lu = Math.max(0, lt - lf);
      const lp = lt > 0 ? Math.max(0, Math.min(100, (lu / lt) * 100)) : 0;
      const row = ovEl("div", "ov-lib");
      const head = ovEl("div", "ov-lib-head");
      head.appendChild(ovEl("span", "ov-lib-name", lib.name || lib.id));
      head.appendChild(ovEl("span", "ov-lib-pct", Math.round(lp) + "%"));
      row.appendChild(head);
      if (lib.path) row.appendChild(ovEl("div", "ov-lib-path", lib.path));
      const bar = ovEl("div", "ov-bar");
      const fill = document.createElement("i");
      fill.style.width = lp + "%";
      bar.appendChild(fill);
      row.appendChild(bar);
      const meta = ovEl("div", "ov-lib-meta");
      meta.appendChild(ovEl("span", null, "可用 " + fmtSize(lf)));
      meta.appendChild(ovEl("span", null, "共 " + fmtSize(lt)));
      row.appendChild(meta);
      cap.appendChild(row);
    }
    const tot = ovEl("div", "ov-lib ov-lib-total");
    const thead = ovEl("div", "ov-cap-total");
    thead.appendChild(ovEl("span", "lbl", "合计"));
    thead.appendChild(ovEl("span", "val", fmtSize(totalB) + " · " + pctText + "%"));
    tot.appendChild(thead);
    const triple = ovEl("div", "ov-triple");
    const sn = document.createElement("i"); sn.className = "seg-non"; sn.style.width = seg(nonLibB) + "%";
    const su = document.createElement("i"); su.className = "seg-used"; su.style.width = seg(libUsedB) + "%";
    const sf = document.createElement("i"); sf.className = "seg-free"; sf.style.width = seg(freeB) + "%";
    triple.appendChild(sn); triple.appendChild(su); triple.appendChild(sf);
    tot.appendChild(triple);
    const legend = ovEl("div", "ov-cap-legend");
    const legendData = [
      ["lg-non", "非存储库占用", fmtSize(nonLibB)],
      ["lg-used", "存储库占用", fmtSize(libUsedB)],
      ["lg-free", "可用", fmtSize(freeB)],
    ];
    for (const [cls, label, val] of legendData) {
      const s = ovEl("span");
      s.appendChild(ovEl("i", cls));
      s.appendChild(ovEl("span", null, label + " " + val));
      legend.appendChild(s);
    }
    tot.appendChild(legend);
    cap.appendChild(tot);
  }

  // 媒体与内容统计
  const content = $("#ov-content-body");
  if (content) {
    content.innerHTML = "";
    const kindBox = ovEl("div", "ov-kinds");
    const kindItems = [
      { l: "视频", v: kinds.video || 0 },
      { l: "图片", v: kinds.image || 0 },
      { l: "音频", v: kinds.audio || 0 },
      { l: "其他", v: kinds.other || 0 },
      { l: "文件夹", v: kinds.dir || 0 },
    ];
    for (const k of kindItems) {
      const cell = ovEl("div", "ov-kind");
      cell.appendChild(ovEl("div", "ov-kind-v", String(k.v)));
      cell.appendChild(ovEl("div", "ov-kind-l", k.l));
      kindBox.appendChild(cell);
    }
    content.appendChild(kindBox);
    const sys = ovEl("div", "ov-sys");
    const rows = [
      ["系统版本", ov.version || state.version || "—"],
      ["索引状态", idx ? (idx.scanning ? "扫描中" : (idx.fileCount ? "已就绪" : "未扫描")) : "未启用"],
      ["上次索引", idx && idx.lastScan ? fmtTime(idx.lastScan) : "—"],
      ["校验巡检", ""], // 值由 loadOverviewPatrol 异步填充
    ];
    for (const r of rows) {
      const line = ovEl("div", "ov-sys-row");
      line.appendChild(ovEl("span", "k", r[0]));
      const v = ovEl("span", "v", r[1]);
      if (r[0] === "校验巡检") v.id = "ov-patrol-v";
      line.appendChild(v);
      sys.appendChild(line);
    }
    content.appendChild(sys);
  }

  // 快捷入口 6 项
  const actGrid = $("#ov-act-grid");
  if (actGrid) {
    actGrid.innerHTML = "";
    const canShare = !state.auth || !state.auth.multiUser || state.auth.role !== "viewer";
    const acts = [
      { icon: "folder", label: "文件浏览", run: () => showHome() },
      { icon: "film", label: "媒体库", run: () => showMedia() },
      { icon: "drive", label: "存储空间", run: () => showStorage() },
      { icon: "link", label: "分享链接", needShare: true, run: () => showShares() },
      { icon: "trash", label: "回收站", run: () => showTrash() },
      { icon: "music", label: "音乐", run: () => showMusic() },
    ];
    for (const a of acts) {
      if (a.needShare && !canShare) continue;
      const b = document.createElement("button");
      b.className = "ov-act";
      const ic = ovEl("span", "ov-act-ic");
      ic.innerHTML = svgIcon(a.icon);
      b.appendChild(ic);
      b.appendChild(ovEl("span", "ov-act-t", a.label));
      b.onclick = a.run;
      actGrid.appendChild(b);
    }
  }

  // 近期活动
  const actBody = $("#ov-activity-body");
  if (actBody) {
    actBody.innerHTML = "";
    if (!recent.length) actBody.appendChild(ovEl("div", "ov-empty", "暂无近期活动"));
    else {
      const log = ovEl("div", "ov-log");
      for (const r of recent) {
        const row = ovEl("div", "ov-log-row");
        row.appendChild(ovEl("span", "ov-log-time", r.time ? fmtTime(r.time) : "—"));
        row.appendChild(ovEl("span", "ov-log-user", r.user || "—"));
        row.appendChild(ovEl("span", "ov-log-what", (r.action || "") + (r.target ? " · " + r.target : "") + (r.status ? " · " + r.status : "")));
        log.appendChild(row);
      }
      actBody.appendChild(log);
    }
  }
}

/* 设备连接：异步补绘，展示最近访问的设备 + 在线状态(spec §7.17) */
async function loadOverviewDevices(seq) {
  const body = $("#ov-devices-body");
  if (!body) return;
  try {
    const list = await api("/api/devices");
    if (seq !== state.overviewSeq) return;
    body.innerHTML = "";
    const items = Array.isArray(list) ? list : [];
    if (!items.length) { body.appendChild(ovEl("div", "ov-empty", "暂无设备记录")); return; }
    const now = Date.now() / 1000;
    const ONLINE = 5 * 60; // 5 分钟内有访问视为在线
    const listEl = ovEl("div", "ov-dev");
    for (const d of items.slice(0, 4)) {
      const online = (now - (d.last || 0)) < ONLINE;
      const row = ovEl("div", "ov-dev-row");
      row.appendChild(ovEl("span", "ov-dev-dot" + (online ? " on" : ""), ""));
      const meta = ovEl("div", "ov-dev-meta");
      meta.appendChild(ovEl("div", "ov-dev-name", d.alias || d.name || deviceName(d.ua) || "未知设备"));
      meta.appendChild(ovEl("div", "ov-dev-sub", `${d.ip || "—"} · 访问 ${d.count || 0} 次 · 最近 ${fmtTime(d.last)}`));
      row.appendChild(meta);
      row.appendChild(ovEl("span", "ov-dev-state" + (online ? " on" : ""), online ? "在线" : "离线"));
      listEl.appendChild(row);
    }
    body.appendChild(listEl);
  } catch (e) {
    if (seq !== state.overviewSeq) return;
    body.innerHTML = "";
    body.appendChild(ovEl("div", "ov-empty", "设备信息暂不可用"));
  }
}

/* 传输中：上传队列 + 运行中的整理作业，纯读 state 实时刷新(spec §7.17) */
function renderOverviewTransfers() {
  const body = $("#ov-transfers-body");
  if (!body) return;
  const active = (state.uploading || []).filter((t) => t.state !== "完成" && !t.state.startsWith("失败") && t.state !== "已取消");
  const org = state.organizeStatus && state.organizeStatus.running ? state.organizeStatus : null;
  body.innerHTML = "";
  if (!active.length && !org) { body.appendChild(ovEl("div", "ov-empty", "当前没有进行中的传输")); return; }
  const list = ovEl("div", "ov-tr");
  for (const t of active) {
    const pct = t.size ? Math.min(100, Math.round((t.sent / t.size) * 100)) : 0;
    const row = ovEl("div", "ov-tr-row");
    row.appendChild(ovEl("div", "ov-tr-name", t.file && t.file.name ? t.file.name : "上传"));
    const bar = ovEl("div", "ov-tr-bar");
    const fill = document.createElement("i"); fill.style.width = pct + "%"; bar.appendChild(fill);
    row.appendChild(bar);
    const speedTxt = t.speed > 0 ? " · " + fmtSize(t.speed) + "/s" : "";
    row.appendChild(ovEl("div", "ov-tr-meta", `${t.state}${speedTxt} · ${fmtSize(t.sent)} / ${fmtSize(t.size)}`));
    list.appendChild(row);
  }
  if (org) {
    const pct = org.total > 0 ? Math.round((org.done / org.total) * 100) : 0;
    const row = ovEl("div", "ov-tr-row");
    row.appendChild(ovEl("div", "ov-tr-name", "自动整理"));
    const bar = ovEl("div", "ov-tr-bar");
    const fill = document.createElement("i"); fill.style.width = pct + "%"; bar.appendChild(fill);
    row.appendChild(bar);
    row.appendChild(ovEl("div", "ov-tr-meta", `${org.done}/${org.total} · ${pct}%`));
    list.appendChild(row);
  }
  body.appendChild(list);
}

async function loadOverviewTransfers(seq) {
  const body = $("#ov-transfers-body");
  if (!body) return;
  try {
    const st = await api("/api/organize/status");
    if (seq !== state.overviewSeq) return;
    state.organizeStatus = st || null;
  } catch (e) { /* 整理状态不可用时忽略,仍显示上传队列 */ }
  if (seq === state.overviewSeq) renderOverviewTransfers();
}

/* 存储趋势：异步补绘 sparkline 与周增量 */
async function loadOverviewSparkline(seq) {
  try {
    const r = await api("/api/storage/trend?days=30");
    if (seq !== state.overviewSeq) return;
    const body = $("#ov-trend-body");
    const deltaEl = $("#ov-trend-delta");
    if (!body) return;
    body.innerHTML = "";
    const total = (r && r.total) || {};
    const pts = Array.isArray(total.points) ? total.points.slice(-14) : [];
    if (!pts.length) { body.appendChild(ovEl("div", "ov-empty", "暂无趋势数据")); return; }
    const svg = trSvgChart(pts, "tr-spark", 120, 32, true);
    if (svg) body.appendChild(svg);
    if (deltaEl) {
      let delta = Number(total.weekDeltaBytes);
      if (!isFinite(delta)) delta = trWeekDeltaOf(pts).bytes;
      deltaEl.textContent = "较上周 " + trSignedSize(delta);
      deltaEl.className = "ov-trend-delta " + (delta > 0 ? "up" : delta < 0 ? "down" : "flat");
    }
  } catch (e) { /* 静默 */ }
}

/* 磁盘健康：异步补绘，直接标注「还剩多少可用」 */
async function loadOverviewHealth(seq) {
  const body = $("#ov-health-body");
  if (!body) return;
  try {
    const h = await api("/api/disks/health");
    if (seq !== state.overviewSeq) return;
    body.innerHTML = "";
    if (!h || !h.supported || !Array.isArray(h.disks) || !h.disks.length) {
      body.appendChild(ovEl("div", "ov-empty", h && h.reason ? h.reason : "当前系统不支持磁盘健康检测"));
      return;
    }
    for (const d of h.disks) {
      const row = ovEl("div", "ov-health-row");
      const top = ovEl("div", "ov-health-top");
      const left = ovEl("div");
      left.appendChild(ovEl("span", "ov-health-name", (d.drive || "—") + ": "));
      left.appendChild(ovEl("span", "ov-health-model", d.model || "未知型号"));
      top.appendChild(left);
      const totalGB = Number(d.totalGB) || 0;
      const freeGB = Number(d.freeGB) || 0;
      top.appendChild(ovEl("span", "ov-health-free", "还剩 " + freeGB.toFixed(freeGB >= 100 ? 0 : 1) + " GB 可用"));
      row.appendChild(top);
      const meta = ovEl("div", "ov-health-meta");
      const healthy = d.healthStatus === "Healthy";
      meta.appendChild(ovEl("span", "ov-health-state" + (healthy ? "" : " warn"), healthy ? "正常" : (d.healthStatus || "未知")));
      meta.appendChild(ovEl("span", null, "已用 " + Math.max(0, totalGB - freeGB).toFixed(totalGB >= 100 ? 0 : 1) + " GB / 共 " + totalGB.toFixed(totalGB >= 100 ? 0 : 1) + " GB"));
      row.appendChild(meta);
      const bar = ovEl("div", "ov-health-bar" + (healthy ? "" : " warn"));
      const fill = document.createElement("i");
      fill.style.width = (totalGB > 0 ? Math.max(0, Math.min(100, (freeGB / totalGB) * 100)) : 0) + "%";
      bar.appendChild(fill);
      row.appendChild(bar);
      body.appendChild(row);
    }
    if (h.at) body.appendChild(ovEl("div", "ov-health-meta", "检测于 " + fmtTime(h.at)));
  } catch (e) {
    body.innerHTML = "";
    body.appendChild(ovEl("div", "ov-empty", "磁盘健康信息暂不可用"));
  }
}

/* 校验巡检：异步补绘系统状态里的「校验巡检」行（spec §9.2），/api/storage/patrol/status */
async function loadOverviewPatrol(seq) {
  const v = $("#ov-patrol-v");
  if (!v) return;
  try {
    const st = (await api("/api/storage/patrol/status")) || {};
    if (seq !== state.overviewSeq) return;
    if (st.running) {
      const pct = st.total > 0 ? Math.round((st.done / st.total) * 100) : 0;
      v.textContent = `巡检中 ${st.done}/${st.total} · ${pct}%`;
    } else if (st.finishedAt) {
      const bad = (st.changed || []).length + (st.missing || []).length + (st.failed || []).length;
      const when = fmtTime(st.finishedAt);
      v.textContent = bad > 0 ? `上次 ${when} · ${bad} 项异常` : `上次 ${when} · 无异常`;
    } else {
      v.textContent = "未运行";
    }
  } catch (e) {
    if (seq !== state.overviewSeq) return;
    v.textContent = "—";
  }
}

$("#btn-overview").onclick = () => showOverview();
$("#btn-overview-refresh").onclick = () => loadOverview();
const ovActivityAll = $("#ov-activity-all");
if (ovActivityAll) ovActivityAll.onclick = (e) => {
  e.preventDefault();
  if (state.auth && state.auth.multiUser && state.auth.role !== "admin") { toast("仅管理员可查看操作日志"); return; }
  showAudit();
};
const ovDevicesAll = $("#ov-devices-all");
if (ovDevicesAll) ovDevicesAll.onclick = (e) => { e.preventDefault(); showDevices(); };
const sideLibsHead = document.querySelector('.side-head-btn[data-nav="libs"]');
if (sideLibsHead) {
  const goHome = () => showHome();
  sideLibsHead.addEventListener("click", goHome);
  sideLibsHead.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goHome(); }
  });
}
function openLib(id) {
  const lib = state.libs.find((l) => l.id === id);
  if (!lib) return;
  state.curLib = lib; state.curPath = "/" + id;
  state.filter = ""; $("#in-search").value = "";
  clearSelection(); state.clipboard = state.clipboard; // keep clipboard across navigation
  showBrowse(); loadDir(); updatePasteBar();
}
function openPath(vp) { state.curPath = vp; showBrowse(); loadDir(); updatePasteBar(); }
/* ============================================================ 添加/编辑存储库 */
function openLibDialog(lib) {
  state.editLibId = lib ? lib.id : null;
  $("#dlg-lib-title").textContent = lib ? "存储库设置" : "添加存储库";
  $("#in-lib-path").value = lib ? lib.path : "";
  $("#in-lib-name").value = lib ? lib.name : "";
  $("#in-lib-ro").checked = lib ? lib.readOnly : false;
  $("#in-lib-exclude").value = lib && lib.exclude ? lib.exclude.join("\n") : "";
  $("#dlg-lib-ok").textContent = lib ? "保存" : "添加";
  $("#dlg-lib").showModal();
}
$("#btn-add-lib").onclick = () => { if (!canWrite()) { toast("只读用户不能添加存储库"); return; } openLibDialog(null); };
$("#btn-add-lib2").onclick = () => { if (!canWrite()) { toast("只读用户不能添加存储库"); return; } openLibDialog(null); };
$("#dlg-lib-cancel").onclick = () => $("#dlg-lib").close();
$("#dlg-lib").addEventListener("cancel", () => $("#dlg-lib").close());
$("#btn-pick-dir").onclick = async () => {
  const p = await openDirPicker($("#in-lib-path").value || "");
  if (p) {
    $("#in-lib-path").value = p;
    if (!$("#in-lib-name").value.trim()) $("#in-lib-name").value = p.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
  }
};
$("#dlg-lib-ok").onclick = async () => {
  const path = $("#in-lib-path").value.trim();
  if (!path) { toast("请选择目录"); return; }
  const exclude = $("#in-lib-exclude").value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const body = { name: $("#in-lib-name").value.trim() || path, path, readOnly: $("#in-lib-ro").checked, exclude };
  try {
    if (state.editLibId) {
      await api("/api/libs/update", { method: "POST", body: { id: state.editLibId, ...body, enabled: true } });
      toast("已保存");
    } else {
      await api("/api/libs", { method: "POST", body });
      toast("已添加");
    }
    $("#dlg-lib").close();
    await loadLibs(); await loadDisks();
  } catch (e) { toast("失败: " + e.message); }
};

/* ============================================================ 服务器目录选择器 */
function openDirPicker(startPath) {
  return new Promise((resolve) => {
    state.dirPickCB = resolve;
    $("#dlg-dirpick").showModal();
    loadDirPicker(startPath);
  });
}
async function loadDirPicker(path) {
  let data;
  try { data = await api("/api/fs/dirs?path=" + enc(path || "")); }
  catch (e) { toast("读取失败: " + e.message); return; }
  state.dirPickPath = data.path || "";
  $("#dir-path").textContent = data.path || "(选择磁盘)";
  // 盘符
  const dr = $("#dir-drives");
  dr.innerHTML = "";
  for (const d of data.drives || []) {
    const b = document.createElement("div");
    b.className = "drive";
    b.textContent = d.letter + (d.type === "removable" ? " 移动盘" : d.type === "network" ? " 网络" : "");
    b.onclick = () => loadDirPicker(d.letter);
    dr.appendChild(b);
  }
  // 子目录
  const list = $("#dir-list");
  list.innerHTML = "";
  if (!data.path) { list.innerHTML = '<div class="pempty">请选择一个磁盘</div>'; }
  else {
    for (const d of data.dirs || []) {
      const it = document.createElement("div");
      it.className = "pitem";
      it.innerHTML = `${svgIcon("folder")}<span class="nm"></span>`;
      it.querySelector(".nm").textContent = d.name;
      it.onclick = () => loadDirPicker(d.path);
      list.appendChild(it);
    }
    if (!(data.dirs || []).length) list.innerHTML = '<div class="pempty">此目录下没有子文件夹</div>';
  }
  $("#btn-dir-up").disabled = !data.parent;
  $("#btn-dir-up").onclick = () => { if (data.parent) loadDirPicker(data.parent); };
}
$("#btn-dir-ok").onclick = () => {
  const p = state.dirPickPath;
  if (!p) { toast("请先选择磁盘"); return; }
  const cb = state.dirPickCB; state.dirPickCB = null;
  $("#dlg-dirpick").close();
  if (cb) cb(p);
};
$("#dlg-dirpick-cancel").onclick = () => { const cb = state.dirPickCB; state.dirPickCB = null; $("#dlg-dirpick").close(); if (cb) cb(null); };
$("#dlg-dirpick").addEventListener("cancel", () => { const cb = state.dirPickCB; state.dirPickCB = null; if (cb) cb(null); });

/* ============================================================ 目标文件夹选择器(虚拟路径) */
function openFolderPicker(title, cb, startVpath = "/") {
  state.folderPickCB = cb;
  $("#fpick-title").textContent = title || "选择目标文件夹";
  $("#dlg-folderpick").showModal();
  loadFolderPicker(startVpath || "/");
  return;
}
async function loadFolderPicker(vp) {
  state.fpickPath = vp;
  $("#fpick-path").textContent = vp;
  const list = $("#fpick-list");
  list.innerHTML = "";
  if (vp === "/") {
    for (const lib of state.libs) {
      const it = document.createElement("div");
      it.className = "pitem";
      it.innerHTML = `${svgIcon("drive")}<span class="nm"></span>`;
      it.querySelector(".nm").textContent = lib.name;
      it.onclick = () => loadFolderPicker("/" + lib.id);
      list.appendChild(it);
    }
    if (!state.libs.length) list.innerHTML = '<div class="pempty">没有存储库</div>';
    $("#btn-fpick-up").disabled = true;
    return;
  }
  // 当前目录内容(只要子目录)
  let data;
  try { data = await api("/api/ls?vpath=" + enc(vp)); }
  catch (e) { toast("读取失败: " + e.message); return; }
  const dirs = (data.entries || []).filter((e) => e.isDir);
  for (const d of dirs) {
    const it = document.createElement("div");
    it.className = "pitem";
    it.innerHTML = `${svgIcon("folder")}<span class="nm"></span>`;
    it.querySelector(".nm").textContent = d.name;
    it.onclick = () => loadFolderPicker(vp.replace(/\/$/, "") + "/" + d.name);
    list.appendChild(it);
  }
  if (!dirs.length) list.innerHTML = '<div class="pempty">此目录下没有子文件夹</div>';
  // 上级:库根 → "/"
  const seg = vp.replace(/^\/+|\/+$/g, "").split("/");
  const parent = seg.length <= 1 ? "/" : "/" + seg.slice(0, -1).join("/");
  $("#btn-fpick-up").disabled = false;
  $("#btn-fpick-up").onclick = () => loadFolderPicker(parent);
}
$("#btn-fpick-ok").onclick = () => {
  const p = state.fpickPath || "/";
  if (p === "/") { toast("请选择具体文件夹"); return; }
  const cb = state.folderPickCB; state.folderPickCB = null;
  $("#dlg-folderpick").close();
  if (cb) cb(p);
};
$("#dlg-fpick-cancel").onclick = () => { state.folderPickCB = null; $("#dlg-folderpick").close(); };
$("#dlg-folderpick").addEventListener("cancel", () => { state.folderPickCB = null; });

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

/* ============================================================ 隐私保险箱 */
async function loadVaultStatus() {
  try {
    const st = await api("/api/vault/status" + (state.vault.token ? "?vt=" + enc(state.vault.token) : ""));
    state.vault.exists = st.exists;
    state.vault.unlocked = st.unlocked;
    if (!st.unlocked) { state.vault.token = ""; localStorage.removeItem("linnas_vault_token"); }
  } catch (e) { /* ignore */ }
}
$("#btn-vault").onclick = async () => { state.vault.path = ""; showVault(); await loadVaultStatus(); if (state.vault.unlocked) await loadVaultList(); renderVault(); };

/* 手机连接:独立页面(实时二维码 + 地址选择 + 热点) */
const pairState = { info: null, ip: "", hs: null, lastHsReason: "" };
async function showPair() { state.view = "pair"; showView("view-pair"); renderSidebar(); await loadPair(); }
async function loadPair() {
  const cap = $("#pair-qr-cap"); if (cap) cap.textContent = "正在读取本机地址…";
  try {
    const info = await api("/api/pair");
    pairState.info = info;
    if (!pairState.ip || !(info.ips || []).includes(pairState.ip)) {
      pairState.ip = (info.ips && info.ips[0]) || location.hostname;
    }
    $("#pair-port").textContent = "端口 " + info.port;
    renderPairAddrs();
    setPairQR();
  } catch (e) {
    if (cap) cap.textContent = "无法获取本机地址:" + e.message;
  }
  renderHotspot();
}
function setPairQR() {
  const ip = pairState.ip;
  $("#pair-qr").src = apiUrl("/api/pair/qr?size=340&ip=" + enc(ip));
  const port = pairState.info ? pairState.info.port : "";
  $("#pair-qr-cap").textContent = "扫码连接 · " + (state.serverName ? state.serverName + " · " : "") + ip + ":" + port;
}
function renderPairAddrs() {
  const box = $("#pair-addrs"); box.innerHTML = "";
  const ips = (pairState.info && pairState.info.ips) || [];
  if (!ips.length) { box.innerHTML = '<div class="addr-empty">未检测到局域网地址</div>'; return; }
  ips.forEach((ip, i) => {
    const row = document.createElement("button");
    row.className = "addr-item" + (ip === pairState.ip ? " on" : "");
    row.innerHTML = '<span class="ai-main"><b></b><em></em></span><span class="ai-tag"></span>';
    row.querySelector("b").textContent = ip;
    row.querySelector("em").textContent = "http://" + ip + ":" + pairState.info.port;
    if (i === 0) row.querySelector(".ai-tag").textContent = "推荐";
    row.onclick = () => { pairState.ip = ip; renderPairAddrs(); setPairQR(); };
    box.appendChild(row);
  });
}
const HS_REASON = {
  "wifi-off": "无线网卡未开启:请先在系统里打开 Wi-Fi(或用笔记本的无线开关),再回来点「开启热点」。",
  "disabled": "这台电脑的无线网卡不支持或已关闭移动热点。",
  "no-internet": "当前没有可共享的上网连接(先连上网络再开热点)。",
  "band-unavailable": "所选网络波段不可用(2.4GHz 与 5GHz 都尝试过)。请确认无线网卡支持热点,或先在 Windows「移动热点」里手动开一次。",
  "op-operationinprogress": "热点正在切换中,请等几秒再点一次。",
  "op-entitlementcheckfailure": "运营商/网络策略不允许开热点。",
  "op-bluetoothdeviceoff": "请先打开蓝牙(系统要求蓝牙协处理器可用)。",
  "unknown": "无法识别热点能力。",
  "error": "热点功能暂不可用(可能是服务端版本较旧,重建后生效)。",
};
function hsChip(text, on) { const c = $("#hs-chip"); c.textContent = text; c.className = "pn-chip" + (on === true ? " on" : on === false ? " off" : ""); }
let hsSeq = 0;
async function renderHotspot() {
  const my = ++hsSeq;
  const body = $("#hs-body");
  hsChip("检测中…");
  let hs;
  try { hs = await api("/api/hotspot"); }
  catch (e) { hs = { supported: false, reason: "error", error: e.message }; }
  if (my !== hsSeq) return;
  pairState.hs = hs;
  if (!hs || !hs.supported) {
    hsChip("不可用", false);
    const why = HS_REASON[hs && hs.reason] || "热点不可用";
    body.innerHTML = '<p class="hs-tip"></p><div class="hs-actions"><button class="btn" id="hs-open"><span data-icon="settings"></span>打开 Windows 移动热点设置</button></div>' +
      '<p class="pn-hint">打开后开启「移动热点」,记住热点名称与密码;手机连上该 Wi-Fi 后,再回到本页扫描上方配对二维码。</p>';
    body.querySelector(".hs-tip").textContent = why;
    applyIcons(body);
    $("#hs-open").onclick = openHotspotSettings;
    return;
  }
  if (hs.running) {
    pairState.lastHsReason = "";
    hsChip("已开启", true);
    const wifi = "WIFI:T:" + (hs.auth === "Open" ? "nopass" : "WPA") + ";S:" + (hs.ssid || "") + ";P:" + (hs.password || "") + ";;";
    body.innerHTML =
      '<div class="hs-on"><div class="hs-qr"><img alt="Wi-Fi 二维码" src="' + apiUrl("/api/qr?size=260&text=" + enc(wifi)) + '"></div>' +
      '<div class="hs-oninfo"><div class="hs-ssid"><b></b></div>' +
      '<div class="hs-pw">密码 <code></code> <button class="btn ghost small" id="hs-copy">复制</button></div>' +
      '<div class="pn-hint">手机扫这个 Wi-Fi 二维码就能自动加入热点。<span id="hs-clients"></span></div></div></div>' +
      '<div class="hs-actions"><button class="btn" id="hs-stop"><span data-icon="logout"></span>关闭热点</button></div>';
    body.querySelector(".hs-ssid b").textContent = hs.ssid || "(未命名)";
    body.querySelector(".hs-pw code").textContent = hs.password || "—";
    const cl = $("#hs-clients"); if (cl) cl.textContent = " 已连接 " + (hs.clients || 0) + "/" + (hs.maxClients || "?") + " 台";
    applyIcons(body);
    $("#hs-copy").onclick = () => copyText(hs.password || "");
    $("#hs-stop").onclick = () => hotspotAction("stop");
    return;
  }
  hsChip("可用", true);
  const hsReason = (hs.reason || pairState.lastHsReason || "");
  const hsWarn = (hsReason && HS_REASON[hsReason]) ? `<p class="hs-warn">${HS_REASON[hsReason]}</p>` : "";
  body.innerHTML =
    hsWarn +
    '<p class="hs-tip">手机和电脑不在同一网络时,让电脑开一个热点:手机先连上这个热点,再扫上面的配对码即可。</p>' +
    '<label class="hs-field"><span>热点名称</span><input id="hs-ssid" maxlength="32" autocomplete="off"></label>' +
    '<label class="hs-field"><span>热点密码</span><input id="hs-pw" maxlength="63" placeholder="至少 8 位" autocomplete="off"></label>' +
    '<div class="hs-actions"><button class="btn primary" id="hs-start"><span data-icon="wifi"></span>开启热点</button>' +
    '<button class="btn ghost" id="hs-open2">系统设置</button></div>' +
    '<p class="pn-hint">开启后本页会显示 Wi-Fi 二维码,手机扫一下即可自动连上。</p>';
  applyIcons(body);
  $("#hs-ssid").value = hs.ssid || "linNas-Hotspot";
  var hsDefaultPw = "linNas" + "8888";
  $("#hs-pw").value = (hs.password && hs.password.length >= 8) ? hs.password : hsDefaultPw;
  $("#hs-start").onclick = () => hotspotAction("start", $("#hs-ssid").value.trim(), $("#hs-pw").value);
  $("#hs-open2").onclick = openHotspotSettings;
}
async function hotspotAction(action, ssid, password) {
  hsChip(action === "start" ? "开启中…" : "关闭中…");
  let res = null;
  try { res = await api("/api/hotspot", { method: "POST", body: { action: action, ssid: ssid || "", password: password || "" } }); }
  catch (e) { toast("热点操作失败:" + e.message); return await renderHotspot(); }
  if (res && action === "start") {
    if (!res.running) {
      pairState.lastHsReason = res.reason || "unknown";
      toast(HS_REASON[res.reason] || (res.error ? "开启失败:" + res.error : "热点未能开启"));
    } else {
      pairState.lastHsReason = "";
    }
  }
  await renderHotspot();
}
async function openHotspotSettings() {
  try { await api("/api/system/open", { method: "POST", body: { target: "mobilehotspot" } }); toast("已在电脑上打开「移动热点」设置"); }
  catch (e) { toast("无法打开系统设置:" + e.message); }
}
function copyText(t) {
  if (!t) return;
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(t).then(() => toast("已复制"), () => toast("复制失败"));
  else toast(t);
}
$("#btn-pair").onclick = () => showPair();
$("#pair-refresh").onclick = () => loadPair();

function joinRel(dir, name) {
  dir = (dir || "").replace(/^\/+|\/+$/g, "");
  return dir ? dir + "/" + name : name;
}

function vaultOpen(rel) {
  state.vault.path = rel || "";
  state.vault.sel = -1;
  state.vault.anchor = undefined;
  state.vault.selected = new Set();
  loadVaultList().then(renderVault);
}

function vaultChip(text, kind) { const c = $("#vault-chip"); if (!c) return; c.hidden = false; c.textContent = text; c.className = "vchip " + (kind || ""); }
function vaultSub(html) { const s = $("#vault-sub"); if (s) s.innerHTML = html; }

function renderVault() {
  const body = $("#vault-body");
  const acts = $("#vault-actions");
  body.innerHTML = ""; acts.innerHTML = "";
  const v = state.vault;
  if (!v.exists) {
    vaultChip("未创建", "off");
    vaultSub("保险箱内容存放在<b>存储库内的隐藏目录</b>(如 H:\\NAS\\.linNasVault),普通浏览和搜索都看不到;需密码解锁后访问。");
    body.innerHTML = `<div class="vault-hero vh-tall"><div class="vlock">${svgIcon("lock")}</div>` +
      `<div class="vh-text"><b>还没有保险箱</b><span>设置一个密码即可创建。之后存放进来的文件不会出现在普通浏览和搜索中,只有输入密码才能访问。</span></div></div>`;
    const b = document.createElement("button"); b.className = "btn primary"; b.innerHTML = svgIcon("lock") + " 设置保险箱密码"; b.onclick = vaultSetup;
    body.querySelector(".vault-hero").appendChild(b);
    return;
  }
  if (!v.unlocked) {
    vaultChip("已锁定", "off");
    vaultSub("保险箱已锁定。输入密码后即可查看、上传、导出其中的文件;解锁状态在 <b>2 小时</b>后自动失效。");
    body.innerHTML = `<div class="vault-hero vh-tall"><div class="vlock locked">${svgIcon("lock")}</div>` +
      `<div class="vh-text"><b>保险箱已锁定</b><span>其中的文件受密码保护,不会出现在普通浏览与搜索里。点击下方解锁。</span></div></div>`;
    const b = document.createElement("button"); b.className = "btn primary"; b.innerHTML = svgIcon("unlock") + " 解锁保险箱"; b.onclick = () => vaultUnlock();
    body.querySelector(".vault-hero").appendChild(b);
    return;
  }
  vaultChip("已解锁", "on");
  // 已解锁:操作按钮
  const up = document.createElement("button"); up.className = "btn primary"; up.innerHTML = svgIcon("upload") + " 上传"; up.onclick = () => $("#vault-file-input").click();
  const mk = document.createElement("button"); mk.className = "btn"; mk.innerHTML = svgIcon("folder-plus") + " 新建文件夹"; mk.onclick = vaultMkdir;
  const imp = document.createElement("button"); imp.className = "btn"; imp.innerHTML = svgIcon("folder") + " 导入文件"; imp.onclick = vaultImportFiles;
  const mig = document.createElement("button"); mig.className = "btn"; mig.innerHTML = svgIcon("lock") + " 加密现有文件"; mig.onclick = vaultMigrate;
  const chpw = document.createElement("button"); chpw.className = "btn"; chpw.innerHTML = svgIcon("key") + " 修改密码"; chpw.onclick = vaultChangePw;
  const expAll = document.createElement("button"); expAll.className = "btn"; expAll.innerHTML = svgIcon("download") + " 导出全部"; expAll.onclick = vaultExportAll;
  const lock = document.createElement("button"); lock.className = "btn"; lock.innerHTML = svgIcon("logout") + " 锁定"; lock.onclick = vaultLock;
  acts.appendChild(up); acts.appendChild(mk); acts.appendChild(imp); acts.appendChild(mig); acts.appendChild(chpw); acts.appendChild(expAll); acts.appendChild(lock);

  // 面包屑
  const crumb = document.createElement("div");
  crumb.className = "crumbs";
  crumb.style.marginBottom = "8px";
  const rootA = document.createElement("a"); rootA.href = "#"; rootA.textContent = "保险箱";
  rootA.onclick = (e) => { e.preventDefault(); vaultOpen(""); };
  crumb.appendChild(rootA);
  const parts = (v.path || "").split("/").filter(Boolean);
  let acc = "";
  parts.forEach((p, i) => {
    acc = joinRel(acc, p);
    const sep = document.createElement("span"); sep.className = "sep"; sep.textContent = "/"; crumb.appendChild(sep);
    const a = document.createElement("a"); a.href = "#"; a.textContent = p;
    if (i === parts.length - 1) a.className = "cur";
    a.onclick = (e) => { e.preventDefault(); vaultOpen(acc); };
    crumb.appendChild(a);
  });
  body.appendChild(crumb);

  let vTotal = 0, vFiles = 0, vDirs = 0;
  for (const e of v.entries) { if (e.isDir) vDirs++; else { vFiles++; vTotal += (e.size || 0); } }
  vaultSub(`已解锁 · 共 <b>${v.entries.length}</b> 项(文件夹 ${vDirs} / 文件 ${vFiles}) · 合计 <b>${fmtSize(vTotal)}</b>;解锁状态在 2 小时后自动失效。`);

  if (!v.entries.length) {
    body.insertAdjacentHTML("beforeend", `<div class="vault-hero vh-tall"><div class="vlock">${svgIcon("folder")}</div><div class="vh-text"><b>这个文件夹是空的</b><span>点右上角「上传」放文件,或用「新建文件夹」「导入文件」。</span></div></div>`);
    return;
  }
  body.insertAdjacentHTML("beforeend", `<div class="vault-stat"><span>当前文件夹 <b>${v.entries.length}</b> 项</span><span>合计 <b>${fmtSize(vTotal)}</b></span><span class="vs-tip">已解锁 · 2 小时后自动锁定</span></div>`);
  const list = document.createElement("div");
  list.className = "vault-list";
  if (typeof v.sel !== "number" || v.sel >= v.entries.length) v.sel = v.entries.length ? Math.max(0, Math.min(v.sel || 0, v.entries.length - 1)) : -1;
  v.entries.forEach((e, idx) => {
    const kind = e.isDir ? "dir" : kindOf(e.name);
    const row = document.createElement("div");
    row.className = "vrow";
    row.dataset.vidx = String(idx);
    if (v.sel === idx || (v.selected && v.selected.has(e.path))) row.classList.add("selected");
    row.style.cursor = "pointer";
    const iconMap = { dir: "folder", video: "video", image: "image", audio: "music", archive: "archive", file: "file" };
    const icon = document.createElement("div");
    icon.className = "fi t-" + kind;
    if (!e.isDir && (kind === "image" || kind === "video")) {
      icon.classList.add("thumb");
      const img = document.createElement("img");
      img.loading = "lazy"; img.decoding = "async"; img.alt = ""; img.draggable = false;
      img.src = vaultThumbUrl(e.path, 160);
      img.onerror = () => { icon.classList.remove("thumb"); icon.innerHTML = svgIcon(iconMap[kind]); };
      icon.appendChild(img);
    } else {
      icon.innerHTML = svgIcon(iconMap[kind]);
    }
    const meta = document.createElement("div");
    meta.className = "vm";
    meta.innerHTML = `<div class="vname"></div><div class="vsub"></div>`;
    meta.querySelector(".vname").textContent = e.name;
    meta.querySelector(".vsub").textContent = (e.isDir ? "文件夹" : fmtSize(e.size)) + (!e.isDir && !e.encrypted ? "  ·  未加密" : "") + (e.modTime ? "  ·  " + fmtTime(e.modTime) : "");
    const acts2 = document.createElement("div");
    acts2.className = "facts";
    const ab = (ic, title, fn, extra) => { const b = document.createElement("button"); b.className = "btn icon-btn " + (extra || ""); b.title = title; b.setAttribute("aria-label", title); b.innerHTML = svgIcon(ic); b.onclick = (ev) => { ev.stopPropagation(); fn(); }; acts2.appendChild(b); };
    const previewable = !e.isDir && (kind === "video" || kind === "audio" || kind === "image");
    // Ctrl/⌘+单击切换单项、Shift+单击范围选择;普通单击选中并打开/预览
    row.onclick = (ev) => {
      if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); vaultToggleSelect(idx); return; }
      if (ev.shiftKey) { ev.preventDefault(); vaultRangeSelect(idx); return; }
      v.selected = new Set([e.path]);
      v.sel = idx;
      v.anchor = idx;
      applyVaultSelection();
      if (e.isDir) { vaultOpen(e.path); return; }
      if (previewable) openVaultPreview(idx);
    };
    if (e.isDir) {
      ab("move", "导出整个文件夹到存储库…", () => vaultExport(e.path));
    } else {
      if (previewable) ab("play", "预览", () => openVaultPreview(idx));
      ab("download", "下载", () => { location.href = vaultRawUrl(e.path, true); });
      ab("move", "导出到存储库…", () => vaultExport(e.path));
    }
    ab("trash", "删除", () => vaultDelete(e.path, e.name, e.isDir), "del");
    row.appendChild(icon); row.appendChild(meta); row.appendChild(acts2);
    list.appendChild(row);
  });
  body.appendChild(list);
}

async function vaultMkdir() {
  const name = await askInput("新建文件夹", "", "文件夹名称");
  if (!name) return;
  try {
    await api("/api/vault/mkdir?vt=" + enc(state.vault.token), { method: "POST", body: { path: joinRel(state.vault.path, name) } });
    await loadVaultList(); renderVault(); toast("已创建文件夹");
  } catch (e) { toast("失败: " + e.message); }
}

function vaultRawUrl(rel, dl) { return apiUrl("/api/vault/raw?path=" + enc(rel) + (dl ? "&dl=1" : "") + "&vt=" + enc(state.vault.token)); }
function vaultThumbUrl(rel, w) { return apiUrl("/api/vault/thumb?w=" + (w || 160) + "&path=" + enc(rel) + "&vt=" + enc(state.vault.token)); }

/* 保险箱预览:图片 / 视频 / 音频直接打开播放器,不需要先点「播放」按钮 */
function openVaultPreview(idx) {
  const e = (state.vault.entries || [])[idx];
  if (!e || e.isDir) return;
  const kv = kindOf(e.name);
  if (kv !== "video" && kv !== "audio" && kv !== "image") return;
  state.vault.sel = idx;
  openPreviewSrc(kv, vaultRawUrl(e.path), e.name);
}

/* 保险箱选择:Ctrl/⌘+单击切换、Shift+单击范围、方向键移动(Shift 扩选) */
function vaultEntries() { return state.vault.entries || []; }
function vaultSelectedPaths() {
  return Array.from(state.vault.selected || []).filter((p) => vaultEntries().some((e) => e.path === p));
}
function applyVaultSelection() {
  const v = state.vault;
  $$("#vault-body .vrow").forEach((r) => {
    const i = Number(r.dataset.vidx);
    const e = vaultEntries()[i];
    r.classList.toggle("selected", !!e && ((v.selected && v.selected.has(e.path)) || v.sel === i));
  });
}
function vaultToggleSelect(idx) {
  const e = vaultEntries()[idx];
  if (!e) return;
  const v = state.vault;
  if (!v.selected) v.selected = new Set();
  if (v.selected.has(e.path)) v.selected.delete(e.path); else v.selected.add(e.path);
  v.sel = idx; v.anchor = idx;
  applyVaultSelection();
}
function vaultRangeSelect(idx) {
  const v = state.vault;
  const list = vaultEntries();
  if (!list[idx]) return;
  let anchor = typeof v.anchor === "number" ? v.anchor : idx;
  if (anchor < 0 || anchor >= list.length) anchor = idx;
  v.anchor = anchor;
  v.selected = new Set();
  const lo = Math.min(anchor, idx), hi = Math.max(anchor, idx);
  for (let k = lo; k <= hi; k++) v.selected.add(list[k].path);
  v.sel = idx;
  applyVaultSelection();
}
function vaultSetSel(idx, extend) {
  const list = vaultEntries();
  const n = list.length;
  if (!n) return;
  idx = Math.max(0, Math.min(n - 1, idx));
  const v = state.vault;
  if (extend) {
    if (typeof v.anchor !== "number") v.anchor = idx;
    v.selected = new Set();
    const lo = Math.min(v.anchor, idx), hi = Math.max(v.anchor, idx);
    for (let k = lo; k <= hi; k++) v.selected.add(list[k].path);
  } else {
    v.selected = new Set([list[idx].path]);
    v.anchor = idx;
  }
  v.sel = idx;
  applyVaultSelection();
  const row = document.querySelector('#vault-body .vrow[data-vidx="' + idx + '"]');
  if (row) row.scrollIntoView({ block: "nearest" });
}

async function vaultSetup() {
  const r = await askVaultPw({ title: "设置保险箱密码", hint: "至少 4 位;请记牢,忘记无法找回。", withConfirm: true });
  if (!r) return;
  try {
    await api("/api/vault/setup", { method: "POST", body: { password: r.password } });
    // setup 后必须标记 exists,否则 renderVault() 仍走「还没有保险箱」分支,界面停在校验前
    state.vault.exists = true;
    toast("保险箱已创建");
    await vaultUnlock(r.password);
  } catch (e) { toast("失败: " + e.message); }
}
async function vaultUnlock(preset) {
  let pw = (preset && typeof preset === "string") ? preset : "";
  if (!pw) { const r = await askVaultPw({ title: "解锁保险箱", hint: "输入保险箱密码。", withConfirm: false }); if (!r) return; pw = r.password; }
  try {
    const res = await api("/api/vault/unlock", { method: "POST", body: { password: pw } });
    state.vault.token = res.token; state.vault.unlocked = true;
    localStorage.setItem("linnas_vault_token", res.token);
    await loadVaultList(); renderVault();
    toast("已解锁");
  } catch (e) { toast("解锁失败: " + e.message); }
}
async function vaultLock() {
  try { await api("/api/vault/lock?vt=" + enc(state.vault.token), { method: "POST", body: { token: state.vault.token } }); } catch (e) { /* ignore */ }
  state.vault.token = ""; state.vault.unlocked = false; state.vault.entries = [];
  localStorage.removeItem("linnas_vault_token");
  renderVault(); toast("已锁定");
}
async function loadVaultList() {
  const q = "/api/vault/ls?vt=" + enc(state.vault.token) + (state.vault.path ? "&path=" + enc(state.vault.path) : "");
  try { state.vault.entries = await api(q); }
  catch (e) { state.vault.entries = []; if (/401|未解锁/.test(e.message)) state.vault.unlocked = false; }
}
$("#vault-file-input").onchange = async (e) => {
  const files = Array.from(e.target.files || []); e.target.value = "";
  if (!files.length) return;
  let okN = 0;
  for (const f of files) {
    try {
      const url = apiUrl("/api/vault/upload?name=" + enc(f.name) + "&path=" + enc(state.vault.path || "") + "&vt=" + enc(state.vault.token));
      const res = await fetch(url, { method: "POST", body: f });
      if (!res.ok) { const d = await res.json().catch(() => ({})); throw new Error(d.error || res.status); }
      okN++;
    } catch (err) { toast(`「${f.name}」上传失败: ` + err.message); }
  }
  await loadVaultList(); renderVault();
  if (okN) toast(`已上传 ${okN} 个文件`);
};
async function vaultDelete(rel, name, isDir) {
  const ok = await askConfirm("删除", `从保险箱删除${isDir ? "文件夹「" + name + "」" : "「" + name + "」"}?不可恢复。`);
  if (!ok) return;
  try { await api("/api/vault/delete?vt=" + enc(state.vault.token), { method: "POST", body: { paths: [rel] } }); await loadVaultList(); renderVault(); toast("已删除"); }
  catch (e) { toast("失败: " + e.message); }
}
/* 批量删除保险箱内容 */
async function vaultDeleteMany(paths) {
  if (!paths || !paths.length) return;
  const ok = await askConfirm("删除", `从保险箱删除选中的 ${paths.length} 项?不可恢复。`);
  if (!ok) return;
  try {
    const r = await api("/api/vault/delete?vt=" + enc(state.vault.token), { method: "POST", body: { paths } });
    await loadVaultList(); renderVault();
    toast(`已删除 ${r.count || 0} 项`);
  } catch (e) { toast("失败: " + e.message); }
}
/* 批量导出保险箱内容到存储库 */
function vaultExportMany(paths) {
  if (!paths || !paths.length) return;
  openFolderPicker(`导出 ${paths.length} 项到…`, async (dest) => {
    try {
      const r = await api("/api/vault/export?vt=" + enc(state.vault.token), { method: "POST", body: { paths, dest } });
      if (r.errors && r.errors.length) toast(`已导出 ${r.count} 项,${r.errors.length} 项失败: ` + r.errors[0]);
      else toast(`已导出 ${r.count} 项`);
      await loadVaultList(); renderVault();
    } catch (e) { toast("失败: " + e.message); }
  }, "/");
}
function vaultExport(rel) {
  openFolderPicker("导出到…", async (dest) => {
    try {
      const r = await api("/api/vault/export?vt=" + enc(state.vault.token), { method: "POST", body: { paths: [rel], dest } });
      toast(r.errors && r.errors.length ? "导出失败: " + r.errors[0] : "已导出");
      await loadVaultList(); renderVault();
    } catch (e) { toast("失败: " + e.message); }
  }, "/");
}

/* 导出当前文件夹的全部内容到存储库(导出后从保险箱移除,在普通浏览中可见) */
function vaultExportAll() {
  const ents = (state.vault.entries || []).filter((e) => e.path);
  if (!ents.length) { toast("当前文件夹没有可导出的内容"); return; }
  const paths = ents.map((e) => e.path);
  openFolderPicker("导出全部到…", async (dest) => {
    try {
      const r = await api("/api/vault/export?vt=" + enc(state.vault.token), { method: "POST", body: { paths, dest } });
      if (r.errors && r.errors.length) toast(`已导出 ${r.count} 项,${r.errors.length} 项失败: ` + r.errors[0]);
      else toast(`已导出 ${r.count} 项到存储库`);
      await loadVaultList(); renderVault();
    } catch (e) { toast("失败: " + e.message); }
  }, "/");
}

/* 修改保险箱密码:成功后服务端会清空所有解锁会话,需要用新密码重新解锁 */
async function vaultChangePw() {
  const r = await askVaultPw({
    title: "修改保险箱密码",
    hint: "输入原密码与新密码。新密码至少 4 位;修改后需用新密码重新解锁。",
    withConfirm: true, withOld: true,
  });
  if (!r) return;
  try {
    await api("/api/vault/password", { method: "POST", body: { oldPassword: r.oldPassword, newPassword: r.password } });
    toast("保险箱密码已更新");
    await vaultUnlock(r.password);
  } catch (e) { toast("修改失败: " + e.message); }
}

/* 加密保险箱里尚未加密的旧文件:先 dry-run 统计,确认后执行(会重写并删除旧文件) */
async function vaultMigrate() {
  let dry;
  try { dry = await api("/api/vault/migrate?vt=" + enc(state.vault.token), { method: "POST", body: {} }); }
  catch (e) { toast("失败: " + e.message); return; }
  if (!dry.files) { toast("所有文件都已加密,无需迁移"); return; }
  const ok = await askConfirm("加密现有文件",
    `还有 ${dry.files} 个文件未加密(${fmtSize(dry.bytes || 0)}):旧明文 ${dry.plaintext || 0} 个、旧格式容器 ${dry.legacyContainers || 0} 个。` +
    `加密会重写这些文件并删除旧文件,期间请勿关闭页面。立即加密?`);
  if (!ok) return;
  toast("正在加密…");
  try {
    const r = await api("/api/vault/migrate?vt=" + enc(state.vault.token), { method: "POST", body: { confirm: true } });
    if (r.errors && r.errors.length) toast(`已加密 ${r.migrated} 个,${r.errors.length} 个失败: ` + r.errors[0]);
    else toast(`已加密 ${r.migrated} 个文件`);
    await loadVaultList(); renderVault();
  } catch (e) { toast("失败: " + e.message); }
}

/* ---- 导入文件到保险箱:从存储库挑文件(可多选) ---- */
let vaultPickPath = "/", vaultPickSel = new Set();
function vaultImportFiles() { vaultPickSel = new Set(); $("#dlg-vaultpick").showModal(); loadVaultPick("/"); }
async function loadVaultPick(vp) {
  vaultPickPath = vp;
  $("#vaultpick-path").textContent = vp;
  const list = $("#vaultpick-list"); list.innerHTML = "";
  if (vp === "/") {
    for (const lib of state.libs) {
      const it = document.createElement("div"); it.className = "pitem";
      it.innerHTML = `${svgIcon("drive")}<span class="nm"></span>`;
      it.querySelector(".nm").textContent = lib.name;
      it.onclick = () => loadVaultPick("/" + lib.id);
      list.appendChild(it);
    }
    $("#btn-vpick-up").disabled = true;
    return;
  }
  let data; try { data = await api("/api/ls?vpath=" + enc(vp)); } catch (e) { toast("读取失败: " + e.message); return; }
  const ents = data.entries || [];
  for (const d of ents.filter((e) => e.isDir)) {
    const it = document.createElement("div"); it.className = "pitem";
    it.innerHTML = `${svgIcon("folder")}<span class="nm"></span>`;
    it.querySelector(".nm").textContent = d.name;
    it.onclick = () => loadVaultPick(vp.replace(/\/$/, "") + "/" + d.name);
    list.appendChild(it);
  }
  for (const f of ents.filter((e) => !e.isDir)) {
    const full = vp.replace(/\/$/, "") + "/" + f.name;
    const it = document.createElement("div"); it.className = "pitem";
    const box = document.createElement("span"); box.className = "fcheck"; box.style.display = "grid"; box.innerHTML = svgIcon("check");
    it.appendChild(box);
    const nm = document.createElement("span"); nm.className = "nm"; nm.textContent = f.name; it.appendChild(nm);
    if (vaultPickSel.has(full)) it.classList.add("pick-on");
    it.onclick = () => {
      if (vaultPickSel.has(full)) { vaultPickSel.delete(full); it.classList.remove("pick-on"); }
      else { vaultPickSel.add(full); it.classList.add("pick-on"); }
      $("#btn-vaultpick-ok").textContent = `导入选中 ${vaultPickSel.size} 项`;
    };
    list.appendChild(it);
  }
  if (!ents.length) list.innerHTML = '<div class="pempty">空目录</div>';
  const seg = vp.replace(/^\/+|\/+$/g, "").split("/");
  const parent = seg.length <= 1 ? "/" : "/" + seg.slice(0, -1).join("/");
  $("#btn-vpick-up").disabled = false;
  $("#btn-vpick-up").onclick = () => loadVaultPick(parent);
  $("#btn-vaultpick-ok").textContent = `导入选中 ${vaultPickSel.size} 项`;
}
$("#btn-vaultpick-ok").onclick = async () => {
  const vps = Array.from(vaultPickSel);
  if (!vps.length) { toast("请选择文件"); return; }
  $("#dlg-vaultpick").close();
  await importToVault(vps, state.vault.path || "");
};
$("#dlg-vaultpick-cancel").onclick = () => $("#dlg-vaultpick").close();
$("#dlg-vaultpick").addEventListener("cancel", () => {});

async function importToVault(vps, dest) {
  try {
    const r = await api("/api/vault/import?vt=" + enc(state.vault.token), { method: "POST", body: { vpaths: vps, dest: dest || "" } });
    toast(r.errors && r.errors.length ? `导入 ${r.count} 项,${r.errors.length} 项失败` : `已导入保险箱 ${r.count} 项`);
    if (state.view === "vault") { await loadVaultList(); renderVault(); }
    else if (state.view === "browse") loadDir();
  } catch (e) { toast("失败: " + e.message); }
}

/* ---- 保险箱目标文件夹选择器 ---- */
let vaultDestResolver = null, vaultDestPath = "";
function openVaultDestPicker(start) {
  return new Promise((resolve) => { vaultDestResolver = resolve; vaultDestPath = start || ""; $("#dlg-vaultdest").showModal(); loadVaultDest(vaultDestPath); });
}
async function loadVaultDest(rel) {
  vaultDestPath = rel || "";
  $("#vaultdest-path").textContent = "保险箱 / " + vaultDestPath;
  const list = $("#vaultdest-list"); list.innerHTML = "";
  let data = [];
  try { data = await api("/api/vault/ls?vt=" + enc(state.vault.token) + (vaultDestPath ? "&path=" + enc(vaultDestPath) : "")); } catch (e) {}
  for (const d of data.filter((e) => e.isDir)) {
    const it = document.createElement("div"); it.className = "pitem";
    it.innerHTML = `${svgIcon("folder")}<span class="nm"></span>`;
    it.querySelector(".nm").textContent = d.name;
    it.onclick = () => loadVaultDest(d.path);
    list.appendChild(it);
  }
  if (!data.some((e) => e.isDir)) list.innerHTML = '<div class="pempty">(此层没有子文件夹,可直接存入)</div>';
  const seg = vaultDestPath.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  const parent = seg.length <= 1 ? "" : seg.slice(0, -1).join("/");
  $("#btn-vdest-up").disabled = !vaultDestPath;
  $("#btn-vdest-up").onclick = () => loadVaultDest(parent);
}
$("#btn-vaultdest-ok").onclick = () => { const cb = vaultDestResolver; vaultDestResolver = null; $("#dlg-vaultdest").close(); if (cb) cb(vaultDestPath); };
$("#dlg-vaultdest-cancel").onclick = () => { const cb = vaultDestResolver; vaultDestResolver = null; $("#dlg-vaultdest").close(); if (cb) cb(null); };
$("#dlg-vaultdest").addEventListener("cancel", () => { const cb = vaultDestResolver; vaultDestResolver = null; if (cb) cb(null); });

async function setPrivate(vp) {
  if (!(await ensureVaultUnlocked())) return;
  const dest = await openVaultDestPicker(state.vault.path || "");
  if (dest === null) return;
  await importToVault([vp], dest);
}

/* ============================================================ 系统设置 */
$("#btn-settings").onclick = () => { openSettings(); };
$("#dlg-settings-close").onclick = () => $("#dlg-settings").close();
$("#dlg-settings").addEventListener("cancel", () => $("#dlg-settings").close());

async function openSettings() {
  $("#settings-body").innerHTML = '<div class="pempty">加载中…</div>';
  $("#dlg-settings").showModal();
  let s;
  try { s = await api("/api/settings"); } catch (e) { $("#settings-body").innerHTML = `<div class="pempty">加载失败: ${e.message}</div>`; return; }
  state.settings = s;
  const idx = s.index || {};
  const stats = (idx.stats || {});
  const body = $("#settings-body");
  body.innerHTML = "";

  const group = (title, rows) => {
    const g = document.createElement("div"); g.className = "set-group";
    const h = document.createElement("h4"); h.textContent = title; g.appendChild(h);
    for (const r of rows) g.appendChild(r);
    body.appendChild(g);
    return g;
  };
  const row = (k, vNode) => {
    const r = document.createElement("div"); r.className = "set-row";
    const kk = document.createElement("span"); kk.className = "k"; kk.textContent = k;
    const vv = document.createElement("span"); vv.className = "v";
    if (typeof vNode === "string") vv.textContent = vNode; else vv.appendChild(vNode);
    r.appendChild(kk); r.appendChild(vv); return r;
  };

  // 关于
  const aboutGroup = group("关于", [
    row("版本", "v" + s.version),
    row("监听端口", String(s.port)),
    row("数据目录", s.dataDir),
    row("Go 运行时", s.goos + "/" + s.goarch),
    row("ffmpeg", s.ffmpeg ? "已检测到(缩略图/转码可用)" : "未安装(仅图标)"),
    row("存储库", String(s.libCount) + " 个"),
  ]);
  // 服务器名称:自定义显示名(替代默认的 linNas / IP)
  const nameInput = document.createElement("input");
  nameInput.type = "text"; nameInput.value = s.serverName || "";
  nameInput.placeholder = "默认 LinNAS"; nameInput.maxLength = 40;
  nameInput.style.cssText = "padding:6px 9px;background:var(--bg-soft);color:var(--text);border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px;width:180px";
  if (!isAdmin()) nameInput.disabled = true;
  const nameSave = document.createElement("button"); nameSave.className = "btn primary"; nameSave.textContent = "保存"; nameSave.disabled = !isAdmin();
  nameSave.onclick = async () => {
    try {
      const r = await api("/api/settings", { method: "POST", body: { serverName: nameInput.value } });
      state.serverName = r.serverName || "LinNAS"; applyServerName(); toast("服务器名称已更新");
    } catch (e) { toast("失败: " + e.message); }
  };
  const nameWrap = document.createElement("div"); nameWrap.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
  nameWrap.appendChild(nameInput); nameWrap.appendChild(nameSave);
  aboutGroup.appendChild(row("服务器名称", nameWrap));

  // 索引
  const idxGroup = group("文件索引", [
    row("已索引文件", String(idx.fileCount != null ? idx.fileCount : (stats.other || 0) + (stats.video || 0) + (stats.image || 0) + (stats.audio || 0))),
    row("视频 / 图片 / 音频", `${stats.video || 0} / ${stats.image || 0} / ${stats.audio || 0}`),
    row("状态", idx.scanning ? "扫描中…" : (idx.note || "—")),
  ]);
  const reBtn = document.createElement("button"); reBtn.className = "btn"; reBtn.innerHTML = svgIcon("refresh") + " 重建索引";
  reBtn.onclick = async () => { try { await api("/api/reindex", { method: "POST", body: {} }); toast("已开始后台重建索引"); } catch (e) { toast("失败: " + e.message); } };
  idxGroup.appendChild(reBtn);

  // 存储与维护:回收站保留天数 + 转码缓存上限 + 立即清理
  const numInput = (val, min, max, w) => {
    const i = document.createElement("input");
    i.type = "number"; i.min = String(min); i.max = String(max); i.value = String(val);
    i.style.cssText = "padding:6px 9px;background:var(--bg-soft);color:var(--text);border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px;width:" + (w || 90) + "px";
    if (!isAdmin()) i.disabled = true;
    return i;
  };
  // 索引自动刷新:每 N 秒增量对账一次(0 = 关闭) + 立即刷新索引
  const refreshInput = numInput(s.indexRefreshSeconds != null ? s.indexRefreshSeconds : 120, 0, 86400, 90);
  const refreshWrap = document.createElement("div"); refreshWrap.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
  const refreshUnit = document.createElement("span"); refreshUnit.textContent = "秒自动对账一次(0 = 关闭)"; refreshUnit.style.cssText = "font-size:12.5px;color:var(--muted)";
  const refreshSave = document.createElement("button"); refreshSave.className = "btn primary"; refreshSave.textContent = "保存"; refreshSave.disabled = !isAdmin();
  refreshSave.onclick = async () => {
    const v = Math.max(0, Math.min(86400, parseInt(refreshInput.value, 10) || 0));
    try { await api("/api/settings", { method: "POST", body: { indexRefreshSeconds: v } }); toast(v > 0 ? `索引每 ${v} 秒自动刷新` : "已关闭索引自动刷新"); }
    catch (e) { toast("失败: " + e.message); }
  };
  const refreshNow = document.createElement("button"); refreshNow.className = "btn"; refreshNow.textContent = "立即刷新索引";
  refreshNow.onclick = async () => {
    try { await api("/api/index/refresh", { method: "POST", body: {} }); toast("已触发索引刷新"); }
    catch (e) { toast("失败: " + e.message); }
  };
  refreshWrap.appendChild(refreshInput); refreshWrap.appendChild(refreshUnit); refreshWrap.appendChild(refreshSave); refreshWrap.appendChild(refreshNow);
  idxGroup.appendChild(row("自动刷新", refreshWrap));

  const daysInput = numInput(s.trashRetentionDays != null ? s.trashRetentionDays : 30, 0, 3650, 90);
  const daysWrap = document.createElement("div"); daysWrap.style.cssText = "display:flex;gap:8px;align-items:center";
  daysWrap.appendChild(daysInput);
  const daysUnit = document.createElement("span"); daysUnit.textContent = "天后自动清理(0 = 不自动清理)"; daysUnit.style.cssText = "font-size:12.5px;color:var(--muted)";
  daysWrap.appendChild(daysUnit);

  const mbInput = numInput(s.transcodeCacheMB != null ? s.transcodeCacheMB : 2048, 0, 1048576, 100);
  const mbWrap = document.createElement("div"); mbWrap.style.cssText = "display:flex;gap:8px;align-items:center";
  mbWrap.appendChild(mbInput);
  const mbUnit = document.createElement("span"); mbUnit.textContent = "MB 上限,超出按最久未用淘汰(0 = 不限)"; mbUnit.style.cssText = "font-size:12.5px;color:var(--muted)";
  mbWrap.appendChild(mbUnit);

  // 空间告警阈值(批次 1):可用空间百分比低于阈值时在总览提示
  const warnInput = numInput(s.spaceWarnPercent != null ? s.spaceWarnPercent : 10, 1, 50, 70);
  const warnWrap = document.createElement("div"); warnWrap.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
  warnWrap.appendChild(warnInput);
  const warnUnit = document.createElement("span"); warnUnit.textContent = "% 可用空间低于此值时提醒(1-50)"; warnUnit.style.cssText = "font-size:12.5px;color:var(--muted)";
  warnWrap.appendChild(warnUnit);

  const critInput = numInput(s.spaceCriticalPercent != null ? s.spaceCriticalPercent : 3, 1, 20, 70);
  const critWrap = document.createElement("div"); critWrap.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap";
  critWrap.appendChild(critInput);
  const critUnit = document.createElement("span"); critUnit.textContent = "% 可用空间低于此值时严重提醒(1-20)"; critUnit.style.cssText = "font-size:12.5px;color:var(--muted)";
  critWrap.appendChild(critUnit);
  const spaceSave = document.createElement("button"); spaceSave.className = "btn primary"; spaceSave.textContent = "保存"; spaceSave.disabled = !isAdmin();
  spaceSave.onclick = async () => {
    const w = Math.max(1, Math.min(50, parseInt(warnInput.value, 10) || 10));
    const c = Math.max(1, Math.min(20, parseInt(critInput.value, 10) || 3));
    try { await api("/api/settings", { method: "POST", body: { spaceWarnPercent: w, spaceCriticalPercent: c } }); toast(`已保存:空间告警阈值 ${w}%,严重阈值 ${c}%`); }
    catch (e) { toast("失败: " + e.message); }
  };
  critWrap.appendChild(spaceSave);

  const maintWrap = document.createElement("div"); maintWrap.style.cssText = "display:flex;gap:8px;flex-wrap:wrap";
  const maintSave = document.createElement("button"); maintSave.className = "btn primary"; maintSave.textContent = "保存"; maintSave.disabled = !isAdmin();
  maintSave.onclick = async () => {
    const d = Math.max(0, Math.min(3650, parseInt(daysInput.value, 10) || 0));
    const mb = Math.max(0, Math.min(1048576, parseInt(mbInput.value, 10) || 0));
    try { await api("/api/settings", { method: "POST", body: { trashRetentionDays: d, transcodeCacheMB: mb } }); toast("已保存:回收站保留 " + d + " 天,转码缓存上限 " + mb + " MB"); }
    catch (e) { toast("失败: " + e.message); }
  };
  const cleanNow = document.createElement("button"); cleanNow.className = "btn"; cleanNow.textContent = "立即清理";
  cleanNow.onclick = async () => {
    try {
      const r = await api("/api/maintenance/cleanup", { method: "POST", body: {} });
      toast(`已清理:回收站 ${r.trashRemoved} 项,转码缓存 ${r.transcodeRemoved} 个(释放 ${(r.freedMB || 0).toFixed(1)} MB)`);
    } catch (e) { toast("失败: " + e.message); }
  };
  maintWrap.appendChild(maintSave); maintWrap.appendChild(cleanNow);
  group("存储与维护", [
    row("回收站", daysWrap),
    row("转码缓存", mbWrap),
    row("空间告警阈值 %", warnWrap),
    row("严重阈值 %", critWrap),
    row("维护", maintWrap),
  ]);

  // 外观
  const themeSeg = document.createElement("div"); themeSeg.className = "seg";
  [["system", "跟随系统"], ["dark", "深色"], ["light", "浅色"]].forEach(([val, label]) => {
    const b = document.createElement("button"); b.textContent = label;
    if (state.theme === val) b.classList.add("on");
    b.onclick = () => { setTheme(val); Array.from(themeSeg.children).forEach((x) => x.classList.remove("on")); b.classList.add("on"); };
    themeSeg.appendChild(b);
  });
  const viewSeg = document.createElement("div"); viewSeg.className = "seg";
  [["list", "列表"], ["grid", "网格"]].forEach(([val, label]) => {
    const b = document.createElement("button"); b.textContent = label;
    if (state.mode === val) b.classList.add("on");
    b.onclick = () => { state.mode = val; localStorage.setItem("linnas_mode", val); $("#btn-viewmode").innerHTML = svgIcon(val === "grid" ? "list" : "grid"); Array.from(viewSeg.children).forEach((x) => x.classList.remove("on")); b.classList.add("on"); if (state.entries.length) renderEntries(); };
    viewSeg.appendChild(b);
  });
  group("外观", [row("主题", themeSeg), row("默认视图", viewSeg)]);

  // 访问口令
  const pwWrap = document.createElement("div"); pwWrap.style.display = "flex"; pwWrap.style.gap = "8px"; pwWrap.style.alignItems = "center";
  const pwInput = document.createElement("input"); pwInput.type = "text"; pwInput.placeholder = s.tokenSet ? "已启用,输入新口令(留空=关闭)" : "留空=不启用口令";
  pwInput.style.cssText = "padding:6px 9px;background:var(--bg-soft);color:var(--text);border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px;width:200px;max-width:44vw";
  const pwSave = document.createElement("button"); pwSave.className = "btn primary"; pwSave.textContent = "保存";
  pwSave.onclick = async () => {
    try {
      const t = pwInput.value;
      await api("/api/settings", { method: "POST", body: { token: t } });
      state.token = t; if (t) localStorage.setItem("linnas_token", t); else localStorage.removeItem("linnas_token");
      toast(t ? "已启用访问口令" : "已关闭访问口令"); pwInput.value = "";
    } catch (e) { toast("失败: " + e.message); }
  };
  pwWrap.appendChild(pwInput); pwWrap.appendChild(pwSave);
  group("访问口令", [row("保护", pwWrap), row("说明", "启用后手机/浏览器首次访问需输入口令")]);

  // 保险箱
  const vc = document.createElement("div"); vc.style.display = "flex"; vc.style.gap = "8px"; vc.style.flexWrap = "wrap";
  if (s.vaultExists) {
    const ch = document.createElement("button"); ch.className = "btn"; ch.textContent = "修改密码";
    ch.onclick = async () => {
      const old = await askVaultPw({ title: "修改保险箱密码", hint: "先输入原密码。", withConfirm: false });
      if (!old) return;
      const np = await askVaultPw({ title: "设置新密码", hint: "至少 4 位。", withConfirm: true });
      if (!np) return;
      try { await api("/api/vault/password", { method: "POST", body: { oldPassword: old.password, newPassword: np.password } }); toast("密码已修改,请重新解锁"); state.vault.token = ""; state.vault.unlocked = false; localStorage.removeItem("linnas_vault_token"); $("#dlg-settings").close(); showVault(); renderVault(); }
      catch (e) { toast("失败: " + e.message); }
    };
    vc.appendChild(ch);
    const open = document.createElement("button"); open.className = "btn"; open.textContent = "打开保险箱"; open.onclick = () => { $("#dlg-settings").close(); $("#btn-vault").click(); };
    vc.appendChild(open);
  } else {
    const cr = document.createElement("button"); cr.className = "btn primary"; cr.textContent = "创建保险箱";
    cr.onclick = async () => { $("#dlg-settings").close(); const r = await askVaultPw({ title: "设置保险箱密码", hint: "至少 4 位;请记牢,忘记无法找回。", withConfirm: true }); if (!r) return; try { await api("/api/vault/setup", { method: "POST", body: { password: r.password } }); toast("保险箱已创建"); } catch (e) { toast("失败: " + e.message); } };
    vc.appendChild(cr);
  }
  group("隐私保险箱", [row("状态", s.vaultExists ? "已创建" : "未创建"), row("位置", s.vaultDir || "—"), row("操作", vc)]);

  // v1.4.0 安全
  const secWrap = document.createElement("div"); secWrap.style.display = "flex"; secWrap.style.gap = "8px"; secWrap.style.flexWrap = "wrap";
  const isAdm = isAdmin();
  if (isAdm) {
    const ub = document.createElement("button"); ub.className = "btn primary"; ub.textContent = "用户管理";
    ub.onclick = () => { $("#dlg-settings").close(); openUsersDialog(); };
    secWrap.appendChild(ub);
  }
  if (state.auth.username) {
    const pb = document.createElement("button"); pb.className = "btn"; pb.textContent = "修改我的密码";
    pb.onclick = () => { $("#dlg-settings").close(); $("#btn-um-pw").click(); };
    secWrap.appendChild(pb);
  }
  const sb = document.createElement("button"); sb.className = "btn"; sb.textContent = "分享链接管理";
  sb.onclick = () => { $("#dlg-settings").close(); showShares(); };
  secWrap.appendChild(sb);
  if (isAdm) {
    const ab2 = document.createElement("button"); ab2.className = "btn"; ab2.textContent = "操作日志";
    ab2.onclick = () => { $("#dlg-settings").close(); showAudit(); };
    secWrap.appendChild(ab2);
  }
  const idleInput = document.createElement("input");
  idleInput.type = "number"; idleInput.min = "1"; idleInput.max = "1440";
  idleInput.value = String(s.idleLockMinutes || 30);
  idleInput.style.cssText = "padding:6px 9px;background:var(--bg-soft);color:var(--text);border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px;width:90px";
  idleInput.disabled = !isAdm;
  const idleWrap = document.createElement("div"); idleWrap.style.display = "flex"; idleWrap.style.gap = "8px"; idleWrap.style.alignItems = "center";
  idleWrap.appendChild(idleInput);
  const unit = document.createElement("span"); unit.textContent = "分钟无操作后自动锁定"; unit.style.fontSize = "12.5px"; unit.style.color = "var(--muted)";
  idleWrap.appendChild(unit);
  const idleSave = document.createElement("button"); idleSave.className = "btn primary"; idleSave.textContent = "保存"; idleSave.disabled = !isAdm;
  idleSave.onclick = async () => {
    const m = Math.max(1, Math.min(1440, parseInt(idleInput.value, 10) || 30));
    try { await api("/api/settings", { method: "POST", body: { token: state.token, idleLockMinutes: m } }); toast("自动锁定已设为 " + m + " 分钟"); }
    catch (e) { toast("失败: " + e.message); }
  };
  idleWrap.appendChild(idleSave);
  group("安全与账号", [
    row("多用户", s.multiUser ? `已启用(${s.userCount || 0} 个账号)` : "未启用(免登录访问)"),
    row("当前身份", state.auth.username ? `${state.auth.username}(${state.auth.role})` : "未登录"),
    row("自动锁定", idleWrap),
    row("管理", secWrap),
  ]);

  // v1.5.0 远程访问
  const rmBtn = document.createElement("button"); rmBtn.className = "btn"; rmBtn.textContent = "远程访问设置";
  rmBtn.onclick = () => { $("#dlg-settings").close(); showRemote(); };
  group("远程访问", [
    row("Tailscale", "出门在外用 Tailscale 地址访问,不用公网 IP"),
    row("托盘常驻", "开机自启后以托盘方式后台运行,随时双击图标打开"),
    row("打开", rmBtn),
  ]);

  // 网络唤醒(Wake-on-LAN)
  const wolInputCss = "padding:6px 9px;background:var(--bg-soft);color:var(--text);border:1px solid var(--line);border-radius:8px;font:inherit;font-size:13px";
  const wolWrap = document.createElement("div");
  wolWrap.style.cssText = "display:flex;flex-direction:column;gap:8px;min-width:280px";
  const wolList = document.createElement("div");
  wolList.style.cssText = "display:flex;flex-direction:column;gap:6px";
  wolWrap.appendChild(wolList);
  const renderWol = (hosts) => {
    wolList.innerHTML = "";
    if (!hosts.length) {
      const e = document.createElement("div");
      e.textContent = isAdm ? "还没有添加主机,可在下方添加" : "还没有添加主机";
      e.style.cssText = "font-size:12.5px;color:var(--muted)";
      wolList.appendChild(e); return;
    }
    hosts.forEach((h) => {
      const rowEl = document.createElement("div");
      rowEl.style.cssText = "display:flex;align-items:center;gap:8px;padding:6px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg-soft)";
      const nm = document.createElement("span"); nm.textContent = h.name;
      nm.style.cssText = "flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px";
      rowEl.appendChild(nm);
      const macEl = document.createElement("span"); macEl.textContent = h.mac;
      macEl.style.cssText = "font-size:11.5px;color:var(--faint);font-family:var(--font-mono)";
      rowEl.appendChild(macEl);
      if (isAdm) {
        const wake = document.createElement("button"); wake.className = "btn sm primary"; wake.textContent = "唤醒";
        wake.onclick = async () => { try { await api("/api/wol/send", { method: "POST", body: { mac: h.mac } }); toast("已发送唤醒包到 " + h.name); } catch (e) { toast("失败: " + e.message); } };
        rowEl.appendChild(wake);
        const del = document.createElement("button"); del.className = "btn sm del"; del.textContent = "删除";
        del.onclick = async () => { try { await api("/api/wol?id=" + enc(h.id), { method: "DELETE" }); toast("已删除"); loadWol(); } catch (e) { toast("失败: " + e.message); } };
        rowEl.appendChild(del);
      }
      wolList.appendChild(rowEl);
    });
  };
  const loadWol = async () => { try { const r = await api("/api/wol"); renderWol(r.hosts || []); } catch (e) { renderWol([]); } };
  if (isAdm) {
    const addWrap = document.createElement("div"); addWrap.style.cssText = "display:flex;gap:8px;flex-wrap:wrap;align-items:center";
    const nameIn = document.createElement("input"); nameIn.placeholder = "名称(如 客厅电脑)"; nameIn.style.cssText = wolInputCss + ";width:130px";
    const macIn = document.createElement("input"); macIn.placeholder = "MAC 地址"; macIn.style.cssText = wolInputCss + ";width:150px";
    const addBtn = document.createElement("button"); addBtn.className = "btn primary"; addBtn.textContent = "添加";
    addBtn.onclick = async () => {
      try { await api("/api/wol", { method: "POST", body: { name: nameIn.value, mac: macIn.value } }); nameIn.value = ""; macIn.value = ""; toast("已添加主机"); loadWol(); }
      catch (e) { toast("失败: " + e.message); }
    };
    addWrap.appendChild(nameIn); addWrap.appendChild(macIn); addWrap.appendChild(addBtn);
    wolWrap.appendChild(addWrap);
  }
  loadWol();
  group("网络唤醒 (Wake-on-LAN)", [
    row("说明", "记录主机的 MAC,一键发送唤醒包(需在目标机 BIOS/网卡开启 Wake-on-LAN)"),
    row("主机", wolWrap),
  ]);
}

/* ============================================================ 存入保险箱 / 批量导入 */
async function ensureVaultUnlocked() {
  if (!state.vault.exists) { toast("请先在「隐私保险箱」里设置密码"); showVault(); renderVault(); return false; }
  if (!state.vault.unlocked) { await vaultUnlock(); return state.vault.unlocked; }
  return true;
}
$("#btn-sel-vault").onclick = async () => {
  const vps = Array.from(state.selected);
  if (!vps.length) return;
  if (!(await ensureVaultUnlocked())) return;
  const dest = await openVaultDestPicker(state.vault.path || "");
  if (dest === null) return;
  await importToVault(vps, dest);
  clearSelection();
};
function vaultImport() { /* 兼容占位:改用 vaultImportFiles / 存入保险箱 */ }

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
})();/* ============================================================ v1.9.6 首次启动初始化向导
   检测 /api/setup/status;若 needsSetup,覆盖全屏引导而非主界面。
   流程:欢迎 → 选存储库 → 建管理员 → 完成(显示一次性密码,提示改密)。 */
(function () {
  const $ = (sel) => document.querySelector(sel);

  let selectedLibs = new Map(); // path -> {path, name}
  let setupActive = false;

  function showStep(id) {
    document.querySelectorAll(".setup-step").forEach((el) => { el.hidden = el.id !== id; });
  }

  async function checkSetup() {
    try {
      const r = await fetch("/api/setup/status").catch(() => null);
      if (!r) return false;
      const d = await r.json().catch(() => ({}));
      return !!d.needsSetup;
    } catch (e) { return false; }
  }

  // 探测常见候选目录(H:\ I:\ D:\ 等),方便一键勾选。
  async function probeLibs() {
    try {
      const r = await fetch("/api/fs/dirs").catch(() => null);
      if (!r || !r.ok) return [];
      const d = await r.json().catch(() => ({}));
      const drives = (d && d.drives) || [];
      return drives
        .map((dr) => ({ path: dr.letter || "", name: (dr.name || dr.letter || "").replace(/\\+$/, "") }))
        .filter((x) => x.path);
    } catch (e) { return []; }
  }

  function renderLibs(libs) {
    const wrap = $("#setup-libs");
    if (!wrap) return;
    wrap.innerHTML = "";
    libs.forEach((lib) => {
      const el = document.createElement("div");
      el.className = "setup-lib" + (selectedLibs.has(lib.path) ? " sel" : "");
      el.innerHTML =
        '<span class="drive-ic">' + svgIcon("drive") + "</span>" +
        '<div class="lib-info"><div class="lib-name"></div><div class="lib-path"></div></div>' +
        '<span class="lib-check">' + svgIcon("check") + "</span>";
      el.querySelector(".lib-name").textContent = lib.name;
      el.querySelector(".lib-path").textContent = lib.path;
      el.onclick = () => {
        if (selectedLibs.has(lib.path)) selectedLibs.delete(lib.path);
        else selectedLibs.set(lib.path, lib);
        el.classList.toggle("sel");
      };
      wrap.appendChild(el);
    });
  }

  async function startSetup() {
    setupActive = true;
    $("#setup-wizard").hidden = false;
    showStep("setup-step-welcome");
    // 预探测候选目录,用户到第 2 步时直接看到
    const libs = await probeLibs().catch(() => []);
    if (libs.length) selectedLibs = new Map(libs.map((l) => [l.path, l]));
    renderLibs(libs);
  }

  async function completeSetup() {
    const user = ($("#setup-admin-user").value || "").trim() || "admin";
    const pw = $("#setup-admin-pw").value.trim();
    const pw2 = $("#setup-admin-pw2").value.trim();
    if (pw && pw !== pw2) { toast("两次输入的密码不一致"); return; }
    const btn = $("#setup-admin-next");
    btn.disabled = true; btn.textContent = "正在完成…";
    const libs = Array.from(selectedLibs.values());
    try {
      const r = await fetch("/api/setup/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          libraries: libs.map((l) => ({ path: l.path, name: l.name })),
          adminPassword: pw,
          setPassword: !!pw,
          username: user,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { toast(d.error || "初始化失败"); btn.disabled = false; btn.textContent = "完成设置"; return; }
      // 显示一次性凭据
      $("#setup-done-user").textContent = d.username || "admin";
      $("#setup-done-pw").textContent = d.generated ? (d.password || "") : "已设置";
      $("#setup-done-warn").hidden = !d.generated;
      $("#setup-done-enter").dataset.pw = d.generated ? (d.password || "") : "";
      showStep("setup-step-done");
    } catch (e) {
      toast("无法连接服务器"); btn.disabled = false; btn.textContent = "完成设置";
    }
  }

  function enterApp() {
    $("#setup-wizard").hidden = true;
    setupActive = false;
    // 重新初始化主界面(此时已有账号/库,不再需要引导)
    if (typeof boot === "function") {
      // boot 是 IIFE,无法重调;直接刷新页面最稳
      location.reload();
    }
  }

  // 事件绑定
  $("#setup-start")?.addEventListener("click", () => showStep("setup-step-libs"));
  $("#setup-libs-back")?.addEventListener("click", () => showStep("setup-step-welcome"));
  $("#setup-libs-next")?.addEventListener("click", () => showStep("setup-step-admin"));
  $("#setup-admin-back")?.addEventListener("click", () => showStep("setup-step-libs"));
  $("#setup-admin-next")?.addEventListener("click", completeSetup);
  $("#setup-done-enter")?.addEventListener("click", enterApp);
  $("#setup-add-lib-btn")?.addEventListener("click", () => {
    const inp = $("#setup-lib-path");
    const p = (inp.value || "").trim();
    if (!p) return;
    if (selectedLibs.has(p)) { inp.value = ""; return; }
    const lib = { path: p, name: p.replace(/\\+$/, "") };
    selectedLibs.set(p, lib);
    const libs = Array.from(selectedLibs.values());
    renderLibs(libs);
    inp.value = "";
  });

  // 启动时优先检查初始化状态
  (async function setupBoot() {
    if (await checkSetup()) {
      await startSetup();
    }
  })();
})();
/* ============================================================ 对话空间(BL-010 Web 端)
   与 Android 端共用 space.go 后端:
   - GET  /api/space/messages?after=&before=&limit=   消息分页(after 取新页,before 取更旧页)
   - POST /api/space/messages {text,clientId,attachments,replyTo}  clientId 幂等去重
   - GET  /api/space/events?after=N                    SSE 实时推送(catchup/message + 20s 心跳)
   - GET  /api/space/status                            未读数与配额
   - POST /api/space/read {seq}                        已读水位(单调向前)
   - POST /api/space/messages/delete {seq}             删自己的消息(管理员可删任意)
   - 附件三步:/api/space/upload/init → /api/upload/chunk → /api/upload/complete(落 space/files)
   图片内联展示走 GET /api/space/attachment?id=(dl=1 下载);URL 相对路径必须经 apiUrl() 补 token。 */
const space = {
  open: false,
  pollTimer: null,   // 视图未打开时的未读轮询(30s)
  es: null,          // EventSource
  seq: 0,            // 加载序号,丢弃过期响应
  loading: false,    // 向上翻页进行中
  latest: 0,         // 服务端最新序号
  readSeq: 0,        // 已读水位
  msgs: [],          // 升序
  replyTo: 0,
  replyName: "",
  replyText: "",
  pending: [],       // 已上传待发送附件 [{id,name,size}]
  retry: null,       // 发送失败的幂等重试 {key,cid}
  atBottom: true,
  oldScrollH: 0,
};

/* 每标签页稳定 clientId:同一发送尝试的网络重试共用一个 id,服务端据此去重 */
function spaceCid() {
  try {
    let v = sessionStorage.getItem("linnas_space_cid");
    if (!v) {
      v = (typeof crypto !== "undefined" && crypto.randomUUID)
        ? crypto.randomUUID()
        : "c" + Date.now() + "-" + Math.random().toString(36).slice(2);
      sessionStorage.setItem("linnas_space_cid", v);
    }
    return v;
  } catch (e) {
    return "c" + Date.now() + "-" + Math.random().toString(36).slice(2);
  }
}
function spaceNewCid() {
  const v = (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID()
    : "c" + Date.now() + "-" + Math.random().toString(36).slice(2);
  try { sessionStorage.setItem("linnas_space_cid_last", v); } catch (e) { /* ignore */ }
  return v;
}
/* 门控:多用户未登录不发请求,避免弹登录框;单用户交给 api() 统一 401 处理 */
function spaceAuthed() {
  return !(state.auth.multiUser && !state.auth.username);
}
function spEsc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}
function spHM(ts) {
  const d = new Date(ts * 1000), p = (x) => String(x).padStart(2, "0");
  return p(d.getHours()) + ":" + p(d.getMinutes());
}
function spDay(ts) {
  const d = new Date(ts * 1000), now = new Date();
  const p = (x) => String(x).padStart(2, "0");
  const key = (x) => x.getFullYear() + "-" + x.getMonth() + "-" + x.getDate();
  if (key(d) === key(now)) return "今天";
  const y = new Date(now.getTime() - 86400000);
  if (key(d) === key(y)) return "昨天";
  return (d.getMonth() + 1) + "月" + d.getDate() + "日";
}

/* ---------- 打开 / 关闭(由 showView 经 spaceViewChanged 驱动) ---------- */
async function spaceOpen() {
  if (space.open) return;
  space.open = true;
  spaceStopPoll();
  try { await spaceLoad(); } catch (e) { spaceRenderError(e); return; }
  spaceStatus().catch(() => {});
  spaceMarkRead();
  spaceConnect();
}
function spaceClose() {
  if (!space.open) return;
  space.open = false;
  spaceDisconnect();
  spaceStartPoll();
}
function spaceViewChanged(target) {
  if (target === "view-space") spaceOpen();
  else spaceClose();
}
async function spaceRefresh() {
  try { await spaceLoad(); spaceRender(); spaceStatus().catch(() => {}); spaceMarkRead(); } catch (e) { spaceRenderError(e); }
}

/* ---------- 数据加载 ---------- */
async function spaceLoad(before) {
  const mySeq = ++space.seq;
  let path = "/api/space/messages?limit=50";
  if (before) path += "&before=" + before;
  const d = await api(path);
  if (mySeq !== space.seq) return; // 过期响应丢弃
  if (before) {
    const seen = new Set(space.msgs.map((m) => m.seq));
    const older = (d.messages || []).filter((m) => !seen.has(m.seq));
    space.msgs = older.concat(space.msgs);
  } else {
    space.msgs = d.messages || [];
    space.latest = d.latest || space.latest;
  }
  if (!before) space.latest = Math.max(space.latest, d.latest || 0);
  spaceRender(before ? "prepend" : "full");
}
/* SSE 推送后增量拉新 */
async function spacePull() {
  if (space.loading) return;
  space.loading = true;
  const mySeq = ++space.seq;
  try {
    const d = await api("/api/space/messages?after=" + space.latest + "&limit=50");
    if (mySeq !== space.seq) return;
    // 去重:发送成功后本地已 push,SSE 又会推同一条,按 seq 过滤防重复渲染
    const seen = new Set(space.msgs.map((m) => m.seq));
    const fresh = (d.messages || []).filter((m) => !seen.has(m.seq));
    if (fresh.length) {
      space.msgs = space.msgs.concat(fresh);
      space.latest = Math.max(space.latest, d.latest || fresh[fresh.length - 1].seq);
      spaceRender("append");
      if (space.open && !document.hidden) spaceMarkRead();
    } else if (d.latest) {
      space.latest = Math.max(space.latest, d.latest);
    }
    spaceStatus().catch(() => {});
  } catch (e) { /* 忽略:下个事件再试 */ } finally { space.loading = false; }
}
async function spaceStatus() {
  if (!spaceAuthed()) return;
  const st = await api("/api/space/status");
  space.readSeq = st.readSeq || 0;
  const unread = st.unread || 0;
  const badge = $("#space-badge");
  if (badge) {
    badge.hidden = unread <= 0;
    badge.textContent = unread > 99 ? "99+" : String(unread);
  }
  const usage = $("#space-usage");
  if (usage) usage.textContent = "附件 " + fmtSize(st.attachmentBytes || 0) + " / " + fmtSize(st.quotaBytes || 0);
  const quota = $("#space-quota");
  if (quota) quota.textContent = fmtSize(st.quotaBytes || 0) + " 配额 · 单文件 ≤ " + fmtSize(st.maxFileBytes || 0);
  if (st.latest) space.latest = Math.max(space.latest, st.latest);
  return st;
}
function spaceMarkRead() {
  if (!space.open || document.hidden || !space.latest) return;
  if (space.latest <= space.readSeq) return;
  space.readSeq = space.latest;
  const badge = $("#space-badge");
  if (badge) badge.hidden = true;
  api("/api/space/read", { method: "POST", body: { seq: space.latest } }).catch(() => {});
}

/* ---------- SSE ---------- */
function spaceConnect() {
  if (space.es || !spaceAuthed() || typeof EventSource === "undefined") return;
  try {
    const es = new EventSource(apiUrl("/api/space/events?after=" + space.latest));
    space.es = es;
    const onEv = () => spacePull();
    es.addEventListener("catchup", onEv);
    es.addEventListener("message", onEv);
    /* onerror 不处理:EventSource 按服务端 retry:3000 自动重连 */
  } catch (e) { /* 无 SSE 环境时退化为打开时拉取 */ }
}
function spaceDisconnect() {
  if (space.es) { try { space.es.close(); } catch (e) { /* ignore */ } space.es = null; }
}
function spaceStartPoll(immediate) {
  if (space.pollTimer) return;
  if (immediate !== false && spaceAuthed()) spaceStatus().catch(() => {});
  space.pollTimer = setInterval(() => {
    if (document.hidden || space.open) return;
    if (!spaceAuthed()) return;
    spaceStatus().catch(() => {});
  }, 30000);
}
function spaceStopPoll() {
  if (space.pollTimer) { clearInterval(space.pollTimer); space.pollTimer = null; }
}

/* ---------- 渲染 ---------- */
function spaceRender(mode) {
  const box = $("#space-list");
  if (!box) return;
  if (!space.msgs.length) {
    box.innerHTML = '<div class="sp-empty">还没有消息——发第一条吧,文字、图片、文件都可以。</div>';
    return;
  }
  const prevH = box.scrollHeight;
  const prevTop = box.scrollTop;
  let html = "";
  let lastDay = "", lastSender = "", lastSeq = 0;
  for (let i = 0; i < space.msgs.length; i++) {
    const m = space.msgs[i];
    const day = spDay(m.created);
    if (day !== lastDay) {
      html += '<div class="sp-day"><span>' + spEsc(day) + "</span></div>";
      lastDay = day; lastSender = ""; //跨天重新分组
    }
    const mine = m.sender === state.auth.username && state.auth.username !== "";
    const sameGroup = m.sender === lastSender && (m.seq - lastSeq) <= 5 && i > 0;
    if (!sameGroup) {
      if (lastSender !== "") html += "</div>"; // 关闭上一组
      const dev = m.deviceName ? ' title="' + spEsc(m.deviceName + (m.platform ? " · " + m.platform : "")) + '"' : "";
      html += '<div class="sp-group' + (mine ? " mine" : "") + '" data-sender="' + spEsc(m.sender) + '">'
        + '<div class="sp-gh"' + dev + "><b>" + spEsc(m.sender || "匿名") + "</b>"
        + (m.deviceName ? '<span class="sp-dev">' + spEsc(m.deviceName) + "</span>" : "")
        + '<span class="sp-t">' + spHM(m.created) + "</span></div>";
      lastSender = m.sender;
    }
    lastSeq = m.seq;
    html += spaceMsgHTML(m, mine, i);
  }
  if (lastSender !== "") html += "</div>";
  box.innerHTML = html;

  if (mode === "prepend") {
    box.scrollTop = prevTop + (box.scrollHeight - prevH); // 保持视觉位置
  } else if (mode === "append" && space.atBottom) {
    box.scrollTop = box.scrollHeight;
  } else if (mode === "full") {
    box.scrollTop = box.scrollHeight;
  }
  spaceUpdatePill();
}
function spaceMsgHTML(m, mine, idx) {
  let inner = "";
  if (m.replyTo) {
    inner += '<div class="sp-q"><b>' + spEsc(m.replySender || "已删除的消息") + "</b>"
      + "<span>" + spEsc((m.replyText || "").slice(0, 120)) + "</span></div>";
  }
  if (m.text) inner += '<div class="sp-txt">' + spEsc(m.text).replace(/\n/g, "<br>") + "</div>";
  (m.attachments || []).forEach((a) => {
    const u = apiUrl(a.url || ("/api/space/attachment?id=" + enc(a.id)));
    if ((a.mime || "").startsWith("image/")) {
      inner += '<a class="sp-img" href="' + spEsc(u) + '" target="_blank" rel="noopener">'
        + '<img src="' + spEsc(u) + '" alt="' + spEsc(a.name) + '" loading="lazy"></a>';
    } else {
      const dl = spEsc(u + (u.includes("?") ? "&" : "?") + "dl=1");
      inner += '<a class="sp-file" href="' + dl + '" download="' + spEsc(a.name) + '">'
        + '<span data-icon="file"></span><span class="sp-fn">' + spEsc(a.name) + "</span>"
        + '<span class="sp-fs">' + fmtSize(a.size) + "</span></a>";
    }
  });
  const canDel = isAdmin() || (state.auth.username && m.sender === state.auth.username);
  inner += '<div class="sp-acts">'
    + '<button class="sp-act" data-act="reply" data-seq="' + m.seq + '">回复</button>'
    + (canDel ? '<button class="sp-act del" data-act="del" data-seq="' + m.seq + '">删除</button>' : "")
    + "</div>";
  return '<div class="sp-msg' + (mine ? " mine" : "") + '" data-seq="' + m.seq + '">' + inner + "</div>";
}
function spaceRenderError(e) {
  const box = $("#space-list");
  if (box) box.innerHTML = '<div class="sp-empty err">加载失败:' + spEsc(e && e.message || e) + "</div>";
}
function spaceRenderPending() {
  const box = $("#space-pending");
  if (!box) return;
  if (!space.pending.length) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  box.innerHTML = space.pending.map((p, i) =>
    '<span class="sp-chip"><span data-icon="file"></span>' + spEsc(p.name)
    + '<b>' + fmtSize(p.size) + '</b><button data-i="' + i + '" title="移除">×</button></span>'
  ).join("");
  box.querySelectorAll("button").forEach((b) => {
    b.onclick = () => { space.pending.splice(Number(b.dataset.i), 1); spaceRenderPending(); };
  });
  applyIcons(box);
}
function spaceUpdatePill() {
  let pill = $("#space-newpill");
  if (space.atBottom) { if (pill) pill.hidden = true; return; }
  if (!pill) {
    pill = document.createElement("button");
    pill.id = "space-newpill";
    pill.className = "sp-new";
    pill.textContent = "有新消息 ↓";
    pill.onclick = () => {
      const box = $("#space-list");
      box.scrollTop = box.scrollHeight;
      space.atBottom = true; spaceUpdatePill();
    };
    const wrap = $(".sp-wrap");
    if (wrap) wrap.appendChild(pill);
  }
  pill.hidden = false;
}

/* ---------- 发送 ---------- */
async function spaceSend() {
  const input = $("#space-input");
  if (!input) return;
  const text = input.value.trim();
  if (!text && !space.pending.length) return;
  if (!spaceAuthed()) { toast("请先登录"); return; }
  const atts = space.pending.map((p) => p.id);
  const replyTo = space.replyTo || 0;
  const key = JSON.stringify([text, atts, replyTo]);
  const cid = (space.retry && space.retry.key === key) ? space.retry.cid : spaceNewCid();
  const btn = $("#btn-space-send");
  if (btn) btn.disabled = true;
  try {
    const body = { text, clientId: cid };
    if (atts.length) body.attachments = atts;
    if (replyTo) body.replyTo = replyTo;
    const m = await api("/api/space/messages", { method: "POST", body });
    space.retry = null;
    input.value = ""; spaceAutoGrow(input);
    space.pending = []; spaceRenderPending();
    spaceClearQuote();
    if (m && m.seq) {
      // 竞态防护:服务端在 POST 处理中即发布 SSE,EventSource 可能先于 fetch
      // 回调被处理,pull 已把这条 append 进来——本地 push 前按 seq 查重
      if (!space.msgs.some((x) => x.seq === m.seq)) space.msgs.push(m);
      space.latest = Math.max(space.latest, m.seq);
      spaceRender("append");
      const box = $("#space-list");
      if (box) box.scrollTop = box.scrollHeight;
      space.atBottom = true;
    }
    spaceStatus().catch(() => {});
  } catch (e) {
    space.retry = { key, cid }; // 同内容重发复用 clientId,服务端去重
    toast("发送失败:" + (e && e.message || e));
  } finally {
    if (btn) btn.disabled = false;
  }
}
function spaceSetQuote(seq) {
  const m = space.msgs.find((x) => x.seq === seq);
  if (!m) return;
  space.replyTo = m.seq;
  space.replyName = m.sender || "匿名";
  space.replyText = (m.text || (m.attachments && m.attachments[0] ? "[附件] " + m.attachments[0].name : "") || "").slice(0, 120);
  $("#space-quote-name").textContent = space.replyName;
  $("#space-quote-text").textContent = space.replyText;
  $("#space-quote").hidden = false;
  $("#space-input").focus();
}
function spaceClearQuote() {
  space.replyTo = 0; space.replyName = ""; space.replyText = "";
  const q = $("#space-quote");
  if (q) q.hidden = true;
}
async function spaceDelete(seq) {
  if (!confirm("删除这条消息?(附件一并移除)")) return;
  try {
    await api("/api/space/messages/delete", { method: "POST", body: { seq } });
    space.msgs = space.msgs.filter((m) => m.seq !== seq);
    spaceRender("full");
    spaceStatus().catch(() => {});
  } catch (e) { toast("删除失败:" + (e && e.message || e)); }
}
function spaceAutoGrow(el) {
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 140) + "px";
}

/* ---------- 附件上传(三步: init → chunk → complete) ---------- */
async function spaceUploadFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return;
  if (!spaceAuthed()) { toast("请先登录"); return; }
  for (const f of list) {
    if (space.pending.length >= 8) { toast("单条消息最多 8 个附件"); break; }
    try {
      const init = await api("/api/space/upload/init", {
        method: "POST",
        body: { name: f.name, size: f.size, mime: f.type || "" },
      });
      let sent = init.received || 0;
      const cs = init.chunkSize || (16 << 20);
      while (sent < f.size) {
        const end = Math.min(sent + cs, f.size);
        const res = await fetch(apiUrl(`/api/upload/chunk?id=${enc(init.uploadId)}&offset=${sent}`), {
          method: "POST", body: f.slice(sent, end),
        });
        if (!res.ok) {
          const d = await res.json().catch(() => ({}));
          throw new Error(d.error || "HTTP " + res.status);
        }
        const d = await res.json();
        sent = d.received;
      }
      const done = await api("/api/upload/complete", { method: "POST", body: { uploadId: init.uploadId } });
      const att = (done && done.attachment) || {};
      space.pending.push({ id: att.id || init.uploadId, name: att.name || f.name, size: att.size || f.size });
      spaceRenderPending();
      spaceStatus().catch(() => {});
    } catch (e) {
      toast(`附件「${f.name}」上传失败:` + (e && e.message || e), 3600);
    }
  }
  const inp = $("#space-file");
  if (inp) inp.value = "";
}

/* ---------- 事件接线 ---------- */
$("#btn-space").onclick = showSpace;
$("#btn-space-refresh").onclick = () => spaceRefresh();
$("#btn-space-send").onclick = () => spaceSend();
$("#btn-space-attach").onclick = () => { const i = $("#space-file"); if (i) i.click(); };
$("#space-file").onchange = (e) => spaceUploadFiles(e.target.files);
$("#space-quote-x").onclick = () => spaceClearQuote();
(function () {
  const input = $("#space-input");
  if (!input) return;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); spaceSend(); }
  });
  input.addEventListener("input", () => spaceAutoGrow(input));
})();
(function () {
  const box = $("#space-list");
  if (!box) return;
  box.addEventListener("scroll", () => {
    space.atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
    spaceUpdatePill();
    if (box.scrollTop < 40 && space.msgs.length >= 50 && !space.loading && space.msgs[0].seq > 1) {
      space.loading = true;
      spaceLoad(space.msgs[0].seq).catch(() => {}).finally(() => { space.loading = false; });
    }
  });
  box.addEventListener("click", (e) => {
    const b = e.target.closest(".sp-act");
    if (!b) return;
    const seq = Number(b.dataset.seq);
    if (b.dataset.act === "reply") spaceSetQuote(seq);
    else if (b.dataset.act === "del") spaceDelete(seq);
  });
})();
/* 启动未读轮询:只挂定时器不立即请求——boot(13-init 的 async IIFE)此时可能
   还在鉴权探知途中,立即发请求会在单用户模式提前弹口令框;首个 tick 在 30s 后。 */
spaceStartPoll(false);
