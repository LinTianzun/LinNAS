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
