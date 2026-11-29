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

