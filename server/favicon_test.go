package main

import (
	"encoding/binary"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"unicode/utf16"
)

// utf16LE 把字符串编码为 UTF-16LE 字节(Windows 版本资源用此编码)。
func utf16LE(s string) []byte {
	u := utf16.Encode([]rune(s))
	b := make([]byte, len(u)*2)
	for i, r := range u {
		binary.LittleEndian.PutUint16(b[i*2:], r)
	}
	return b
}

// TestWinresVersionMatchesConfig 校验 rsrc_windows_amd64.syso 嵌入的
// FileVersion 与 config.go 的 const Version 同步。syso 由 go-winres 生成后
// 随仓库提交,go build 自动链接进 exe;若只改 Version 不重新生成 syso,
// exe 属性里的版本会是旧值。此测试在版本漂移时失败,提醒重新生成。
func TestWinresVersionMatchesConfig(t *testing.T) {
	data, err := os.ReadFile("rsrc_windows_amd64.syso")
	if err != nil {
		t.Fatalf("读取 rsrc_windows_amd64.syso: %v(用 go-winres simply 重新生成)", err)
	}
	// syso 里的 FileVersion 形如 "1.9.8.0"(Version+".0")。
	want := utf16LE(Version + ".0")
	if !strings.Contains(string(data), string(want)) {
		t.Fatalf("syso 的 FileVersion 与 config.go Version=%q 不同步:\n"+
			"syso 未找到 %q(UTF-16LE)。改了 Version 后请重新生成 syso:\n"+
			"  cd server && go-winres simply --icon assets/linnas.ico --manifest none "+
			"--file-version %s.0 --product-version %s.0", Version, Version+".0", Version, Version)
	}
}

// readICODir 解析 .ICO 目录,返回所有图标的边长列表(升序不保证)。
func readICODir(t *testing.T, path string) []int {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("读取 %s: %v", path, err)
	}
	if len(data) < 6 {
		t.Fatalf("%s 太短,不是 ICO", path)
	}
	if binary.LittleEndian.Uint16(data[0:2]) != 0 || binary.LittleEndian.Uint16(data[2:4]) != 1 {
		t.Fatalf("%s 不是 ICO(保留位/类型不符)", path)
	}
	n := int(binary.LittleEndian.Uint16(data[4:6]))
	if n < 1 {
		t.Fatalf("%s 图标数为 0", path)
	}
	sizes := make([]int, 0, n)
	for i := 0; i < n; i++ {
		off := 6 + i*16
		if off+16 > len(data) {
			t.Fatalf("%s 目录越界", path)
		}
		w := int(data[off])
		if w == 0 {
			w = 256 // 宽/高字节 0 表示 256
		}
		sizes = append(sizes, w)
	}
	return sizes
}

func hasSize(sizes []int, want int) bool {
	for _, s := range sizes {
		if s == want {
			return true
		}
	}
	return false
}

// TestIconAssetsMultiSize 校验托盘 favicon两枚 .ico 都是多尺寸成品,
// 覆盖小尺寸(16,托盘/标签页)与大尺寸(256,资源管理器)。
func TestIconAssetsMultiSize(t *testing.T) {
	cases := []struct {
		path string
		want []int
	}{
		{"assets/linnas.ico", []int{16, 32, 64, 256}},
		{"ui/dist/favicon.ico", []int{16, 32, 48}},
	}
	for _, c := range cases {
		sizes := readICODir(t, c.path)
		for _, w := range c.want {
			if !hasSize(sizes, w) {
				t.Errorf("%s 缺少 %dpx 图标(实际 %v)", c.path, w, sizes)
			}
		}
	}
}

// TestFaviconRoutes 根路径 /favicon.ico(浏览器自动请求,不带 /ui/ 前缀)
// 与 /ui/favicon.ico(page 内相对引用)都必须返回图标字节。
func TestFaviconRoutes(t *testing.T) {
	// NewServer 注册路由时捕获的是包级 uiFS,测试里先指向内嵌 UI。
	fsys, err := embeddedUIFS()
	if err != nil {
		t.Fatalf("embeddedUIFS: %v", err)
	}
	old := uiFS
	uiFS = fsys
	t.Cleanup(func() { uiFS = old })

	s := NewServer(&Config{DataDir: t.TempDir()})
	for _, p := range []string{"/favicon.ico", "/ui/favicon.ico"} {
		req := httptest.NewRequest(http.MethodGet, p, nil)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Errorf("%s: code = %d", p, rec.Code)
			continue
		}
		// .ico 的合法 MIME 随平台注册表不同(Windows=image/x-icon,
		// Linux mime DB=image/vnd.microsoft.icon),两者都是 IANA 登记值。
		if ct := rec.Header().Get("Content-Type"); ct != "image/x-icon" && ct != "image/vnd.microsoft.icon" {
			t.Errorf("%s: Content-Type = %q, want image/x-icon 或 image/vnd.microsoft.icon", p, ct)
		}
		if rec.Body.Len() < 6 || rec.Body.Bytes()[0] != 0 || rec.Body.Bytes()[2] != 1 {
			t.Errorf("%s: 响应不是 ICO 字节", p)
		}
	}
}
