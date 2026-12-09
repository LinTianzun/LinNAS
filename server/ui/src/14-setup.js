/* ============================================================ v1.9.6 首次启动初始化向导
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
