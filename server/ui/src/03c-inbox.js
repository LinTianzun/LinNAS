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
