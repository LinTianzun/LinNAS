package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

// uiCacheEntry 缓存单个静态资源的只读派生数据(ETag / gzip 字节)。
// 内嵌 UI 在运行期不会变化(//go:embed),即使是 -ui-dir 从磁盘读取,
// 一次运行内同一文件内容也视作不变;ETag 本身就承担了内容变更的协商,
// 因此这里按「首次访问计算、之后复用」处理,避免每个请求都重复
// ReadFile + sha256 + gzip(内嵌 app.js 有数百 KB,重复压缩是纯浪费)。
type uiCacheEntry struct {
	etag  string
	raw   []byte
	gz    []byte // 该资源 gzip 后的字节;非可压缩类型为 nil
	ctype string
}

// uiHandler 提供 Web UI 静态资源:gzip 压缩 + ETag 协商缓存 + nosniff。
// 相比裸 http.FileServer,首次传输可降 60%+,二次访问走 304。
// gzip 与 ETag 按文件缓存(见 uiCacheEntry),每个文件只在首次请求时计算一次。
func uiHandler(fsys fs.FS) http.Handler {
	var (
		mu    sync.Mutex
		cache = map[string]*uiCacheEntry{}
	)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/ui/")
		if name == "" || strings.HasSuffix(name, "/") {
			name += "index.html"
		}
		name = strings.TrimPrefix(path.Clean("/"+name), "/")
		if name == "" || strings.HasPrefix(name, "..") {
			http.NotFound(w, r)
			return
		}
		entry, ok := uiCached(fsys, &mu, cache, name)
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("ETag", entry.etag)
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if inm := r.Header.Get("If-None-Match"); inm != "" && inm == entry.etag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Type", entry.ctype)
		if entry.gz != nil && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			w.Header().Set("Content-Encoding", "gzip")
			w.Header().Set("Vary", "Accept-Encoding")
			w.Header().Set("Content-Length", strconv.Itoa(len(entry.gz)))
			if r.Method != http.MethodHead {
				_, _ = w.Write(entry.gz)
			}
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(entry.raw)))
		if r.Method != http.MethodHead {
			_, _ = w.Write(entry.raw)
		}
	})
}

// uiCached 返回某资源的缓存条目,首次访问时读取文件并计算 ETag / gzip。
func uiCached(fsys fs.FS, mu *sync.Mutex, cache map[string]*uiCacheEntry, name string) (*uiCacheEntry, bool) {
	mu.Lock()
	defer mu.Unlock()
	if e, ok := cache[name]; ok {
		return e, true
	}
	data, err := fs.ReadFile(fsys, name)
	if err != nil {
		return nil, false
	}
	ctype := mime.TypeByExtension(filepath.Ext(name))
	if ctype == "" {
		ctype = "application/octet-stream"
	}
	sum := sha256.Sum256(data)
	e := &uiCacheEntry{
		etag:  `"` + hex.EncodeToString(sum[:8]) + `"`,
		raw:   data,
		ctype: ctype,
	}
	if isCompressibleType(ctype) {
		var buf bytes.Buffer
		gz := gzip.NewWriter(&buf)
		_, _ = gz.Write(data)
		_ = gz.Close()
		e.gz = buf.Bytes()
	}
	cache[name] = e
	return e, true
}

func isCompressibleType(ctype string) bool {
	ctype = strings.ToLower(ctype)
	if strings.HasPrefix(ctype, "text/") {
		return true
	}
	switch {
	case strings.Contains(ctype, "javascript"),
		strings.Contains(ctype, "json"),
		strings.Contains(ctype, "xml"),
		strings.Contains(ctype, "svg"):
		return true
	}
	return false
}
