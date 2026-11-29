package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// TestLogRequestsPropagatesRequestID 验证合法 X-Request-ID 透传、非法/超长被替换,
// 且 id 进入了 context,审计条目能反查到同一请求。
func TestLogRequestsPropagatesRequestID(t *testing.T) {
	s := &Server{}

	// 1) 合法 id 透传并写入 context
	var seen string
	h := s.logRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = requestIDFrom(r)
		w.WriteHeader(200)
	}))
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/ls", nil)
	req.Header.Set("X-Request-ID", "client-abc-123")
	h.ServeHTTP(rec, req)
	if seen != "client-abc-123" {
		t.Fatalf("context 里的 request id = %q", seen)
	}
	if got := rec.Header().Get("X-Request-ID"); got != "client-abc-123" {
		t.Fatalf("响应头 X-Request-ID = %q", got)
	}

	// 2) 没有 id 时自动生成
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/ls", nil))
	if got := rec.Header().Get("X-Request-ID"); got == "" {
		t.Fatal("未生成 X-Request-ID")
	}

	// 3) 超长 id 不被直接采用(避免日志被塞爆)
	var ctxID string
	h2 := s.logRequests(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctxID = requestIDFrom(r)
	}))
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/ls", nil)
	req.Header.Set("X-Request-ID", strings.Repeat("x", 200))
	h2.ServeHTTP(rec, req)
	if len(ctxID) >= 200 {
		t.Fatalf("超长 request id 被直接采用: %d 字符", len(ctxID))
	}
	if ctxID == "" {
		t.Fatal("超长 id 应被替换为新 id")
	}
}

// TestAuditEntryCarriesRequestID 审计记录带 request id,便于与访问日志对照。
func TestAuditEntryCarriesRequestID(t *testing.T) {
	s := &Server{audit: newAuditLog(t.TempDir())}
	h := s.logRequests(s.auditLog(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
	})))
	req := httptest.NewRequest(http.MethodPost, "/api/delete?vpath=/lib1/a.txt", nil)
	req.Header.Set("X-Request-ID", "rid-42")
	h.ServeHTTP(httptest.NewRecorder(), req)

	entries := s.audit.Recent(10)
	if len(entries) != 1 {
		t.Fatalf("审计条目 %d 条,期望 1", len(entries))
	}
	if entries[0].RequestID != "rid-42" {
		t.Fatalf("审计 requestId = %q, 期望 rid-42", entries[0].RequestID)
	}
	if entries[0].Action != "删除" || entries[0].Status != 200 {
		t.Fatalf("审计字段不符: %+v", entries[0])
	}
}

// TestRequestIDFromNil 边界:未经过中间件时返回空串而不是 panic。
func TestRequestIDFromNil(t *testing.T) {
	if got := requestIDFrom(nil); got != "" {
		t.Fatalf("nil request 返回 %q", got)
	}
}
