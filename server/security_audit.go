package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---------------- 操作日志 ----------------

type AuditEntry struct {
	Time   int64  `json:"time"`
	User   string `json:"user"`
	IP     string `json:"ip"`
	Action string `json:"action"`
	Method string `json:"method"`
	Path   string `json:"path"`
	Target string `json:"target"`
	Status int    `json:"status"`
	// RequestID 与访问日志的 req=<id> 对应,便于把「谁删了什么」反查到具体请求。
	RequestID string `json:"requestId,omitempty"`
}

type auditLog struct {
	mu      sync.Mutex
	entries []AuditEntry
	path    string
}

const auditMax = 5000

// 审计日志落盘上限与保留份数。内存里始终只留最新 auditMax 条供分页/概览使用,
// 磁盘上再把旧段落轮转为 audit.log.1/.2/...,避免长期运行把数据盘写满。
// 变量而非 const 是为了让单测用小阈值快速覆盖轮转路径。
var (
	auditFileMaxBytes int64 = 20 << 20 // 20 MiB
	auditFileBackups        = 3
)

func newAuditLog(dataDir string) *auditLog {
	l := &auditLog{path: filepath.Join(dataDir, "audit.log")}
	// 轮转文件按 .N(越老编号越大) → .1 → 当前文件的顺序读入,
	// 保证重启后 Recent/Page 仍能看到最近 auditMax 条,不因轮转丢历史。
	for i := auditFileBackups; i >= 1; i-- {
		l.load(l.path + "." + strconv.Itoa(i))
	}
	l.load(l.path)
	if len(l.entries) > auditMax {
		l.entries = l.entries[len(l.entries)-auditMax:]
	}
	return l
}

func (l *auditLog) load(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for sc.Scan() {
		var e AuditEntry
		if json.Unmarshal(sc.Bytes(), &e) == nil {
			l.entries = append(l.entries, e)
		}
	}
}

// rotateLocked 把当前 audit.log 向后挪一份,最旧的一份被覆盖。
// 调用方必须持有 l.mu;写入失败时保持原文件不动,下一条日志会再试。
func (l *auditLog) rotateLocked() {
	// 若保留份数曾经更大,先清掉更旧的残留。
	_ = os.Remove(l.path + "." + strconv.Itoa(auditFileBackups+1))
	for i := auditFileBackups - 1; i >= 1; i-- {
		src := l.path + "." + strconv.Itoa(i)
		dst := l.path + "." + strconv.Itoa(i+1)
		if _, err := os.Stat(src); err != nil {
			continue
		}
		_ = os.Remove(dst) // Windows 上目标存在时显式删掉,避免 Rename 失败
		_ = os.Rename(src, dst)
	}
	_ = os.Remove(l.path + ".1")
	_ = os.Rename(l.path, l.path+".1")
}

func (l *auditLog) Add(e AuditEntry) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, e)
	if len(l.entries) > auditMax {
		l.entries = l.entries[len(l.entries)-auditMax:]
	}
	if raw, err := json.Marshal(e); err == nil {
		line := append(raw, '\n')
		if st, err := os.Stat(l.path); err == nil && st.Size()+int64(len(line)) > auditFileMaxBytes {
			l.rotateLocked()
		}
		if f, err := os.OpenFile(l.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			_, _ = f.Write(line)
			_ = f.Close()
		}
	}
}

func (l *auditLog) Recent(limit int) []AuditEntry {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := len(l.entries)
	if limit <= 0 || limit > n {
		limit = n
	}
	out := make([]AuditEntry, 0, limit)
	for i := n - 1; i >= n-limit && i >= 0; i-- {
		out = append(out, l.entries[i])
	}
	return out
}

// auditFilter 是 Page/Count 共用的过滤条件:q 对 Action/User/Path/Target 做
// 不区分大小写的包含匹配(给 Web 端一个「搜 anything」的框),action 精确匹配。
func auditMatch(e AuditEntry, q, action string) bool {
	if action != "" && e.Action != action {
		return false
	}
	if q == "" {
		return true
	}
	needle := strings.ToLower(q)
	return strings.Contains(strings.ToLower(e.Action), needle) ||
		strings.Contains(strings.ToLower(e.User), needle) ||
		strings.Contains(strings.ToLower(e.Path), needle) ||
		strings.Contains(strings.ToLower(e.Target), needle)
}

// Page 返回倒序(newest first,与 Recent 一致)的分页切片。
// offset/limit 由调用方钳制;过滤条件见 auditMatch。
func (l *auditLog) Page(offset, limit int, q, action string) []AuditEntry {
	l.mu.Lock()
	defer l.mu.Unlock()
	if limit <= 0 {
		limit = 1
	}
	if offset < 0 {
		offset = 0
	}
	out := make([]AuditEntry, 0, limit)
	// entries 是旧→新追加的,倒着走即是「最新在前」,跳过前 offset 条命中。
	skipped := 0
	for i := len(l.entries) - 1; i >= 0 && len(out) < limit; i-- {
		e := l.entries[i]
		if !auditMatch(e, q, action) {
			continue
		}
		if skipped < offset {
			skipped++
			continue
		}
		out = append(out, e)
	}
	return out
}

// Count 返回过滤后的总条数,分页器据此算总页数。
func (l *auditLog) Count(q, action string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	n := 0
	for _, e := range l.entries {
		if auditMatch(e, q, action) {
			n++
		}
	}
	return n
}

var auditActions = []struct{ prefix, action string }{
	{"/api/register", "用户注册"},
	{"/api/users", "用户管理"},
	{"/api/auth/revoke", "吊销会话"},
	{"/api/maintenance/cleanup", "维护清理"},
	{"/api/wol", "网络唤醒"},
	{"/api/shares", "分享"},
	{"/api/libs/update", "编辑存储库"},
	{"/api/libs", "存储库"},
	{"/api/settings", "修改设置"},
	{"/api/mkdir", "新建文件夹"},
	{"/api/rename", "改名"},
	{"/api/delete", "删除"},
	{"/api/move", "移动"},
	{"/api/copy", "复制"},
	{"/api/upload/complete", "上传"},
	{"/api/upload/abort", "取消上传"},
	{"/api/reindex", "重建索引"},
	{"/api/trash", "回收站"},
	{"/api/vault", "保险箱"},
	{"/api/devices/clear", "清空设备"},
}

// vaultTransferPaths 是保险箱的「传输类」子路径:上传/导入/导出/下载。
// 它们有专属的 vault-transfers.json 记录(见 vault_transfers.go),不进普通
// 操作日志,否则保险箱页与日志页会出现同一动作的两份记录,还把大文件名刷屏。
// 非传输动作(setup/unlock/lock/delete/mkdir/改密)仍留在普通日志。
var vaultTransferPaths = map[string]bool{
	"/api/vault/upload": true,
	"/api/vault/import": true,
	"/api/vault/export": true,
	"/api/vault/raw":    true,
}

func auditAction(p string) string {
	// 保险箱传输类路径不进普通日志,也不给动作名(与 shouldAudit 的排除保持一致)。
	if vaultTransferPaths[p] {
		return ""
	}
	for _, m := range auditActions {
		if strings.HasPrefix(p, m.prefix) {
			return m.action
		}
	}
	return ""
}

func shouldAudit(r *http.Request) bool {
	if r.Method != "POST" && r.Method != "DELETE" {
		return false
	}
	p := r.URL.Path
	// /api/register 由 handler 自己记一条带用户名的「注册」,避免双条目。
	if p == "/api/upload/chunk" || p == "/api/upload/status" || p == "/api/auth/status" ||
		p == "/api/auth/login" || p == "/api/register" {
		return false
	}
	// 保险箱传输类路径走专属记录,不进普通日志(预览也不算,见 vault.go)。
	if vaultTransferPaths[p] {
		return false
	}
	return auditAction(p) != ""
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(c int) {
	s.status = c
	s.ResponseWriter.WriteHeader(c)
}
func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = 200
	}
	return s.ResponseWriter.Write(b)
}
func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *Server) auditLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !shouldAudit(r) {
			next.ServeHTTP(w, r)
			return
		}
		rec := &statusRecorder{ResponseWriter: w, status: 200}
		next.ServeHTTP(rec, r)
		target := r.URL.Query().Get("vpath")
		if target == "" {
			target = r.URL.Query().Get("id")
		}
		if target == "" && r.URL.RawQuery != "" {
			target = redactQuerySecrets(r.URL.RawQuery)
		}
		s.audit.Add(AuditEntry{
			Time: time.Now().Unix(), User: currentUserName(r), IP: clientIP(r),
			Action: auditAction(r.URL.Path), Method: r.Method, Path: r.URL.Path,
			Target: target, Status: rec.status, RequestID: requestIDFrom(r),
		})
	})
}

// redactedQueryKeys 是审计日志里需要脱敏的查询参数名(值会被替换成 ***),
// 避免分享/下载直链里的 token 等明文凭据落进 audit.log。
var redactedQueryKeys = map[string]bool{
	"token":    true,
	"access":   true, // 保险箱访问口令
	"password": true,
	"pwd":      true,
}

// redactQuerySecrets 把查询串里敏感参数的值替换为 ***,保留参数名与顺序。
// 无法解析的查询串原样返回(宁可不脱敏也不改动日志结构)。
func redactQuerySecrets(rawQuery string) string {
	if rawQuery == "" {
		return ""
	}
	u, err := url.ParseQuery(rawQuery)
	if err != nil {
		return rawQuery
	}
	changed := false
	for k, vals := range u {
		if !redactedQueryKeys[strings.ToLower(k)] {
			continue
		}
		for i := range vals {
			if vals[i] != "" {
				vals[i] = "***"
				changed = true
			}
		}
		u[k] = vals
	}
	if !changed {
		return rawQuery
	}
	return u.Encode()
}
