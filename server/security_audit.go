package main

import (
	"bufio"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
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

func newAuditLog(dataDir string) *auditLog {
	l := &auditLog{path: filepath.Join(dataDir, "audit.log")}
	if f, err := os.Open(l.path); err == nil {
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
		for sc.Scan() {
			var e AuditEntry
			if json.Unmarshal(sc.Bytes(), &e) == nil {
				l.entries = append(l.entries, e)
			}
		}
		_ = f.Close()
		if len(l.entries) > auditMax {
			l.entries = l.entries[len(l.entries)-auditMax:]
		}
	}
	return l
}

func (l *auditLog) Add(e AuditEntry) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.entries = append(l.entries, e)
	if len(l.entries) > auditMax {
		l.entries = l.entries[len(l.entries)-auditMax:]
	}
	if raw, err := json.Marshal(e); err == nil {
		if f, err := os.OpenFile(l.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			_, _ = f.Write(raw)
			_, _ = f.Write([]byte("\n"))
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

var auditActions = []struct{ prefix, action string }{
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

func auditAction(p string) string {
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
	if p == "/api/upload/chunk" || p == "/api/upload/status" || p == "/api/auth/status" || p == "/api/auth/login" {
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
			target = r.URL.RawQuery
		}
		s.audit.Add(AuditEntry{
			Time: time.Now().Unix(), User: currentUserName(r), IP: clientIP(r),
			Action: auditAction(r.URL.Path), Method: r.Method, Path: r.URL.Path,
			Target: target, Status: rec.status, RequestID: requestIDFrom(r),
		})
	})
}
