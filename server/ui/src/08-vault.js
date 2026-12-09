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

