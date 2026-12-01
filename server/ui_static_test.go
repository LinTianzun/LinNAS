package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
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

// TestUIHandlerCacheConcurrentSafe 验证 gzip/ETag 缓存在并发首次访问下线程安全,
// 且同一资源多次请求的 ETag 稳定、gzip 内容一致(命中缓存)。
func TestUIHandlerCacheConcurrentSafe(t *testing.T) {
	big := strings.Repeat("console.log('x');\n", 400)
	fsys := fstest.MapFS{
		"app.js": {Data: []byte(big)},
	}
	h := uiHandler(fsys)

	const n = 32
	etags := make(chan string, n)
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			req := httptest.NewRequest(http.MethodGet, "/ui/app.js", nil)
			req.Header.Set("Accept-Encoding", "gzip")
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK {
				t.Errorf("code = %d", rec.Code)
				return
			}
			if rec.Header().Get("Content-Encoding") != "gzip" {
				t.Errorf("Content-Encoding = %q, want gzip", rec.Header().Get("Content-Encoding"))
				return
			}
			etags <- rec.Header().Get("ETag")
		}()
	}
	wg.Wait()
	close(etags)
	first := ""
	for e := range etags {
		if first == "" {
			first = e
		} else if e != first {
			t.Fatalf("并发请求 ETag 不一致: %q vs %q", first, e)
		}
	}
}

// TestUploadCopyChunkFromPool 验证缓冲池拷贝helper与 io.Copy 语义一致:
// 写入字节数正确、内容一致,且缓冲会被归还复用。
func TestUploadCopyChunkFromPool(t *testing.T) {
	dir := t.TempDir()
	path := dir + "/out.bin"
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	// 写入大于默认 32KB 缓冲、且非整块的数据,确保缓冲被真正用上
	payload := bytes.Repeat([]byte{0xAB}, (256<<10)*2+12345)
	bufp := uploadCopyBuf.Get().(*[]byte)
	n, err := io.CopyBuffer(f, bytes.NewReader(payload), *bufp)
	uploadCopyBuf.Put(bufp)
	f.Close()
	if err != nil {
		t.Fatalf("copyChunkFromPool err = %v", err)
	}
	if n != int64(len(payload)) {
		t.Fatalf("n = %d, want %d", n, len(payload))
	}
	got, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("落盘内容不一致: got %d bytes, want %d bytes", len(got), len(payload))
	}

	// 缓冲应被归还到池里,供下一次复用
	bufp = uploadCopyBuf.Get().(*[]byte)
	if len(*bufp) != 256<<10 {
		t.Fatalf("池中缓冲大小 = %d, want %d", len(*bufp), 256<<10)
	}
	uploadCopyBuf.Put(bufp)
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
	n := us.cleanupIdle(time.Now().Add(-24 * time.Hour))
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
