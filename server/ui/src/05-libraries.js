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

