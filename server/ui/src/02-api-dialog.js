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

