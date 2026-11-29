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
    loadOverviewSparkline(seq); // 异步补绘迷你趋势;接口不可用时静默跳过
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
  if (!isFinite(usedPct)) usedPct = totalB ? Math.round((usedB / totalB) * 100) : 0;
  usedPct = Math.max(0, Math.min(100, Math.round(usedPct)));

  // 副标题
  const sub = $("#ov-sub");
  if (sub) sub.textContent = `${libs.length} 个存储库 · ${totals.files || 0} 个文件 · 已用 ${usedPct}%`;

  // 告警条(逐条)
  const alertBox = $("#ov-alerts");
  if (alertBox) {
    alertBox.innerHTML = "";
    for (const a of alerts) {
      const el = ovEl("div", "ov-alert " + (a && a.level === "warn" ? "warn" : "info"));
      el.appendChild(ovEl("span", "ov-alert-ic", a && a.level === "warn" ? "!" : "i"));
      el.appendChild(ovEl("span", "ov-alert-txt", (a && a.text) || ""));
      alertBox.appendChild(el);
    }
    // 有未读告警时,在条内右侧提供「全部已读」
    if ((Number(ov.unreadAlerts) || 0) > 0) {
      const ackBtn = document.createElement("button");
      ackBtn.className = "btn small";
      ackBtn.textContent = "全部已读";
      ackBtn.onclick = async () => {
        ackBtn.disabled = true;
        try {
          await api("/api/alerts/ack", { method: "POST", body: { ids: [], all: true } });
          await loadOverview();
        } catch (e) {
          ackBtn.disabled = false;
          toast("失败: " + (e && e.message ? e.message : "未知错误"));
        }
      };
      let host = alertBox.lastElementChild;
      if (!host) {
        host = ovEl("div", "ov-alert info");
        host.appendChild(ovEl("span", "ov-alert-ic", "i"));
        host.appendChild(ovEl("span", "ov-alert-txt", "有未读的空间告警"));
        alertBox.appendChild(host);
      }
      host.appendChild(ackBtn);
    }
  }

  // KPI 磁贴
  const kpis = $("#ov-kpis");
  if (kpis) {
    kpis.innerHTML = "";
    const items = [
      { v: fmtSize(totalB), l: "总容量" },
      { v: fmtSize(usedB), l: "已用" },
      { v: fmtSize(freeB), l: "可用" },
      { v: String(totals.files || 0), l: "文件总数" },
      { v: idx ? String(idx.fileCount || 0) : "—", l: "索引文件" },
      { v: String(libs.length), l: "存储库" },
    ];
    for (const it of items) {
      const k = ovEl("div", "ov-kpi");
      k.appendChild(ovEl("div", "ov-kpi-v", it.v));
      k.appendChild(ovEl("div", "ov-kpi-l", it.l));
      kpis.appendChild(k);
    }
  }

  // 存储容量概览
  const cap = $("#ov-capacity-body");
  if (cap) {
    cap.innerHTML = "";
    if (!libs.length) {
      cap.appendChild(ovEl("div", "ov-empty", "还没有存储库"));
    }
    for (const lib of libs) {
      const lt = lib.totalMB || 0;
      const lf = lib.freeMB || 0;
      const pct = lt ? Math.max(0, Math.min(100, Math.round(((lt - lf) / lt) * 100))) : 0;
      const row = ovEl("div", "ov-lib");
      const head = ovEl("div", "ov-lib-head");
      head.appendChild(ovEl("span", "ov-lib-name", lib.name || lib.id || "存储库"));
      head.appendChild(ovEl("span", "ov-lib-pct", pct + "%"));
      row.appendChild(head);
      if (lib.path) row.appendChild(ovEl("div", "ov-lib-path", lib.path));
      const bar = ovEl("div", "ov-bar");
      const fill = document.createElement("i");
      fill.style.width = pct + "%";
      bar.appendChild(fill);
      row.appendChild(bar);
      const meta = ovEl("div", "ov-lib-meta");
      meta.appendChild(ovEl("span", null, "可用 " + fmtSize(lf * 1e6)));
      meta.appendChild(ovEl("span", null, "共 " + fmtSize(lt * 1e6)));
      row.appendChild(meta);
      cap.appendChild(row);
    }
    const tot = ovEl("div", "ov-lib ov-lib-total");
    const thead = ovEl("div", "ov-lib-head");
    thead.appendChild(ovEl("span", "ov-lib-name", "合计"));
    thead.appendChild(ovEl("span", "ov-lib-pct", usedPct + "%"));
    tot.appendChild(thead);
    const tbar = ovEl("div", "ov-bar");
    const tfill = document.createElement("i");
    tfill.style.width = usedPct + "%";
    tbar.appendChild(tfill);
    tot.appendChild(tbar);
    const tmeta = ovEl("div", "ov-lib-meta");
    tmeta.appendChild(ovEl("span", null, "可用 " + fmtSize(freeB)));
    tmeta.appendChild(ovEl("span", null, "共 " + fmtSize(totalB)));
    tot.appendChild(tmeta);
    cap.appendChild(tot);
  }

  // 媒体与内容统计 + 系统状态
  const content = $("#ov-content-body");
  if (content) {
    content.innerHTML = "";
    const kindBox = ovEl("div", "ov-kinds");
    const kindItems = [
      { l: "视频", v: kinds.video || 0 },
      { l: "图片", v: kinds.image || 0 },
      { l: "音乐", v: kinds.audio || 0 },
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

    const idxState = idx ? (idx.scanning ? "扫描中" : (idx.lastScan ? "已就绪" : "未扫描")) : "未启用";
    const refreshTxt = idx && idx.refreshSeconds ? idx.refreshSeconds + " 秒" : "已关闭";
    const sys = ovEl("div", "ov-sys");
    const rows = [
      ["服务版本", ov.version || state.version || "—"],
      ["索引状态", idxState],
      ["上次索引", idx && idx.lastScan ? fmtTime(idx.lastScan) : "—"],
      ["自动对账间隔", refreshTxt],
      ["活跃设备", String(devices.count || 0) + " 台"],
      ["分享链接", String(shares.count || 0) + " 个"],
      ["回收站", String(trash.count || 0) + " 项 · " + fmtSize(trash.bytes || 0)],
    ];
    for (const r of rows) {
      const line = ovEl("div", "ov-sys-row");
      line.appendChild(ovEl("span", "k", r[0]));
      line.appendChild(ovEl("span", "v", r[1]));
      sys.appendChild(line);
    }
    content.appendChild(sys);
  }

  // 快捷入口
  const actGrid = $("#ov-act-grid");
  if (actGrid) {
    actGrid.innerHTML = "";
    const acts = [
      { icon: "upload", label: "上传文件", run: () => {
          if (!state.curLib) { toast("请先打开一个存储库"); return; }
          showBrowse();
          $("#file-input").click();
        } },
      { icon: "search", label: "扫描重复文件", run: () => { showStorage(); setStorageTab("dups"); } },
      { icon: "trash", label: "查看回收站", run: () => { $("#btn-trash").click(); } },
      { icon: "link", label: "分享链接管理", run: () => { $("#btn-shares").click(); }, needShare: true },
      { icon: "lock", label: "隐私保险箱", run: () => { $("#btn-vault").click(); } },
    ];
    for (const a of acts) {
      if (a.needShare && !isAdmin() && !(state.auth.username && canWrite())) continue;
      const b = document.createElement("button");
      b.className = "ov-act";
      b.appendChild(ovEl("span", "ov-act-ic", ""));
      b.querySelector(".ov-act-ic").innerHTML = svgIcon(a.icon);
      b.appendChild(ovEl("span", "ov-act-t", a.label));
      b.onclick = a.run;
      actGrid.appendChild(b);
    }
  }

  // 近期活动
  const actBox = $("#ov-activity-body");
  if (actBox) {
    actBox.innerHTML = "";
    if (!recent.length) {
      actBox.appendChild(ovEl("div", "ov-empty", "暂无记录"));
    } else {
      const list = ovEl("div", "ov-log");
      for (const r of recent) {
        const row = ovEl("div", "ov-log-row");
        row.appendChild(ovEl("span", "ov-log-time", r.time ? fmtTime(r.time) : "—"));
        row.appendChild(ovEl("span", "ov-log-user", r.user || "未登录"));
        row.appendChild(ovEl("span", "ov-log-what", (r.action || "访问") + (r.target ? " · " + r.target : "")));
        list.appendChild(row);
      }
      actBox.appendChild(list);
    }
  }

  // 规划中的功能均已交付,M16 完成后不再展示占位卡。
}

// 总览:存储容量卡片底部的迷你趋势行(sparkline + 较上周)
async function loadOverviewSparkline(seq) {
  let r;
  try { r = await api("/api/storage/trend?days=30"); } catch (e) { return; }
  if (seq !== state.overviewSeq) return; // 总览已重新加载,丢弃旧结果
  const cap = $("#ov-capacity-body");
  if (!cap) return;
  const total = (r && r.total) || {};
  const pts = Array.isArray(total.points) ? total.points.slice(-14) : [];
  if (!pts.length) return;
  const old = $("#ov-spark-row");
  if (old) old.remove();
  const row = ovEl("div", "tr-spark-row");
  row.id = "ov-spark-row";
  const svg = trSvgChart(pts, "tr-spark", 120, 32, true);
  if (svg) row.appendChild(svg);
  let delta = Number(total.weekDeltaBytes);
  if (!isFinite(delta)) delta = trWeekDeltaOf(pts).bytes;
  const txt = ovEl("span", "tr-spark-txt", "较上周 " + trSignedSize(delta));
  txt.classList.add(delta > 0 ? "up" : delta < 0 ? "down" : "flat");
  row.appendChild(txt);
  cap.appendChild(row);
}

$("#btn-overview").onclick = () => showOverview();
$("#btn-overview-refresh").onclick = () => loadOverview();
const sideLibsHead = document.querySelector('.side-head-btn[data-nav="libs"]');
if (sideLibsHead) {
  const goLibs = () => showHome();
  sideLibsHead.addEventListener("click", goLibs);
  sideLibsHead.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goLibs(); }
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

