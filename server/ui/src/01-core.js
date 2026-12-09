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

