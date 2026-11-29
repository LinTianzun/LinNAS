package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestUIHandlerGzipAndETag(t *testing.T) {
	big := strings.Repeat("console.log('x');\n", 400)
	fsys := fstest.MapFS{
		"index.html": {Data: []byte("<html>hi</html>")},
		"app.js":     {Data: []byte(big)},
	}
	h := uiHandler(fsys)

	// 目录路径应回落到 index.html
	req := httptest.NewRequest(http.MethodGet, "/ui/", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("index code = %d", rec.Code)
	}
	if rec.Header().Get("ETag") == "" {
		t.Fatalf("缺少 ETag")
	}

	// app.js 应被 gzip 压缩且可解压还原
	req = httptest.NewRequest(http.MethodGet, "/ui/app.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("app.js code = %d", rec.Code)
	}
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("未压缩: %q", rec.Header().Get("Content-Encoding"))
	}
	gz, err := gzip.NewReader(bytes.NewReader(rec.Body.Bytes()))
	if err != nil {
		t.Fatalf("gzip reader: %v", err)
	}
	plain, _ := io.ReadAll(gz)
	if string(plain) != big {
		t.Fatalf("解压内容不一致")
	}

	// 带 If-None-Match 应返回 304
	req = httptest.NewRequest(http.MethodGet, "/ui/app.js", nil)
	req.Header.Set("If-None-Match", rec.Header().Get("ETag"))
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req)
	if rec2.Code != http.StatusNotModified {
		t.Fatalf("ETag 命中应 304, got %d", rec2.Code)
	}
}

func TestUploadSessionPrune(t *testing.T) {
	dir := t.TempDir()
	us := newUploadSessionStore()
	part := dir + "/file.bin.part"
	us.sessions["old"] = &uploadSession{ID: "old", DestAbs: dir + "/file.bin", StartedAt: 1}
	us.sessions["new"] = &uploadSession{ID: "new", DestAbs: dir + "/new.bin", StartedAt: 1 << 60}
	if err := os.WriteFile(part, []byte("partial"), 0o644); err != nil {
		t.Fatal(err)
	}
	n := us.prune(24 * time.Hour)
	if n != 1 {
		t.Fatalf("prune = %d, want 1", n)
	}
	if _, ok := us.sessions["old"]; ok {
		t.Errorf("过期会话未删除")
	}
	if _, ok := us.sessions["new"]; !ok {
		t.Errorf("新会话被误删")
	}
	if _, err := os.Stat(part); !os.IsNotExist(err) {
		t.Errorf(".part 未清理")
	}
}
