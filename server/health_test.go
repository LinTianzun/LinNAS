package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHandleHealthDetail(t *testing.T) {
	s := &Server{cfg: &Config{}, content: &contentIndexer{}}
	rec := httptest.NewRecorder()
	s.handleHealth(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("code=%d", rec.Code)
	}
	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if resp["ok"] != true || resp["version"] == "" {
		t.Fatalf("基础字段缺失: %v", resp)
	}
	idx, _ := resp["index"].(map[string]any)
	if idx == nil || idx["enabled"] != false {
		t.Fatalf("index.enabled 应为 false: %v", resp["index"])
	}
	if _, ok := resp["ffmpeg"]; !ok {
		t.Fatalf("缺少 ffmpeg 字段")
	}
}

func TestSecurityHeaders(t *testing.T) {
	s := &Server{}
	h := s.securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(200)
	}))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/ui/", nil))
	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("缺 X-Content-Type-Options")
	}
	if rec.Header().Get("X-Frame-Options") != "DENY" {
		t.Errorf("缺 X-Frame-Options")
	}
	if rec.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("缺 Referrer-Policy")
	}
	csp := rec.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "default-src 'self'") || !strings.Contains(csp, "script-src 'self'") {
		t.Errorf("CSP 缺少同源默认/script 限制: %q", csp)
	}
	if strings.Contains(csp, "script-src 'self' 'unsafe-inline'") {
		t.Errorf("CSP 不应放行内联脚本: %q", csp)
	}
	if !strings.Contains(csp, "object-src 'none'") || !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Errorf("CSP 缺少 object/frame 限制: %q", csp)
	}
}

func TestIndexMaintain(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	ix.Maintain() // 不应 panic/报错
	if _, err := ix.db.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind) VALUES('lib1','/a.txt','/lib1','a.txt',0,10,1,'other')`); err != nil {
		t.Fatal(err)
	}
	ix.Maintain()
}
