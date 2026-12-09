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
