package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

// ---- writeFileAtomic ----

func TestWriteFileAtomicCreatesFile(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "state.json")
	if err := writeFileAtomic(p, []byte(`{"a":1}`), 0o600); err != nil {
		t.Fatalf("writeFileAtomic: %v", err)
	}
	got, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if string(got) != `{"a":1}` {
		t.Fatalf("content = %q", got)
	}
	// 不应残留 .tmp
	if _, err := os.Stat(p + ".tmp"); err == nil {
		t.Fatal("原子写后不应残留 .tmp 文件")
	}
}

func TestWriteFileAtomicOverwritesExisting(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "state.json")
	if err := os.WriteFile(p, []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := writeFileAtomic(p, []byte("new"), 0o600); err != nil {
		t.Fatalf("writeFileAtomic: %v", err)
	}
	got, _ := os.ReadFile(p)
	if string(got) != "new" {
		t.Fatalf("content = %q, want new", got)
	}
}

func TestWriteFileAtomicOverwritesWithoutStaleTmp(t *testing.T) {
	// 模拟一次失败留下的 .tmp,原子写仍应成功覆盖目标。
	dir := t.TempDir()
	p := filepath.Join(dir, "state.json")
	os.WriteFile(p+".tmp", []byte("stale"), 0o600)
	if err := writeFileAtomic(p, []byte("fresh"), 0o600); err != nil {
		t.Fatalf("writeFileAtomic: %v", err)
	}
	got, _ := os.ReadFile(p)
	if string(got) != "fresh" {
		t.Fatalf("content = %q", got)
	}
}

func TestSaveConfigFilePermRestricted(t *testing.T) {
	dir := t.TempDir()
	os.Unsetenv("LINNAS_PORT")
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	if err := cfg.SaveConfig(); err != nil {
		t.Fatalf("SaveConfig: %v", err)
	}
	info, err := os.Stat(filepath.Join(dir, configFileName))
	if err != nil {
		t.Fatal(err)
	}
	// 敏感配置应为 0600(Windows 不严格校验权限位,仅在非 Windows 断言)
	if runtime.GOOS != "windows" {
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("config.json perm = %o, want 600", info.Mode().Perm())
		}
	}
}

// ---- redactQuerySecrets ----

func TestRedactQuerySecretsMasksToken(t *testing.T) {
	out := redactQuerySecrets("vpath=%2FlibN%2Fa.mp4&token=supersecret")
	v, _ := url.ParseQuery(out)
	if v.Get("token") != "***" {
		t.Fatalf("token = %q, want ***", v.Get("token"))
	}
	if v.Get("vpath") != "/libN/a.mp4" {
		t.Fatalf("vpath 被误改: %q", v.Get("vpath"))
	}
}

func TestRedactQuerySecretsMasksMultipleKeys(t *testing.T) {
	out := redactQuerySecrets("token=a&access=b&password=c&pwd=d&keep=e")
	v, _ := url.ParseQuery(out)
	for _, k := range []string{"token", "access", "password", "pwd"} {
		if v.Get(k) != "***" {
			t.Fatalf("%s = %q, want ***", k, v.Get(k))
		}
	}
	if v.Get("keep") != "e" {
		t.Fatalf("keep = %q, want e", v.Get("keep"))
	}
}

func TestRedactQuerySecretsNoSecretsUnchanged(t *testing.T) {
	in := "vpath=%2FlibN%2Fa.mp4&id=123"
	if out := redactQuerySecrets(in); out != in {
		t.Fatalf("无敏感参数应原样返回: in=%q out=%q", in, out)
	}
}

func TestRedactQuerySecretsEmptyAndUnparsable(t *testing.T) {
	if out := redactQuerySecrets(""); out != "" {
		t.Fatalf("空串应返回空: %q", out)
	}
	// 含非法转义(如孤立 %)时原样返回,不改动
	in := "token=abc%zz"
	if out := redactQuerySecrets(in); out != in {
		t.Fatalf("不可解析应原样返回: %q", out)
	}
}

// ---- clientIP ----

func loopbackRequest(fwd string, remote string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	r.RemoteAddr = remote
	if fwd != "" {
		r.Header.Set("X-Forwarded-For", fwd)
	}
	return r
}

func TestClientIPIgnoresForwardedFromNonLoopback(t *testing.T) {
	// 局域网客户端伪造 XFF 应被忽略,用真实对端地址。
	r := loopbackRequest("6.6.6.6", "192.168.1.50:5555")
	if got := clientIP(r); got != "192.168.1.50" {
		t.Fatalf("clientIP = %q, want 192.168.1.50 (伪造 XFF 应被忽略)", got)
	}
}

func TestClientIPTrustsForwardedFromLoopback(t *testing.T) {
	// 本机反向代理(127.0.0.1)转发的 XFF 应被采信。
	r := loopbackRequest("203.0.113.9", "127.0.0.1:5000")
	if got := clientIP(r); got != "203.0.113.9" {
		t.Fatalf("clientIP = %q, want 203.0.113.9", got)
	}
}

func TestClientIPNoForwardedUsesRemote(t *testing.T) {
	r := loopbackRequest("", "10.1.2.3:1234")
	if got := clientIP(r); got != "10.1.2.3" {
		t.Fatalf("clientIP = %q, want 10.1.2.3", got)
	}
}

func TestClientIPForwardedFirstHopOnly(t *testing.T) {
	r := loopbackRequest("203.0.113.9, 70.70.70.70", "127.0.0.1:5000")
	if got := clientIP(r); got != "203.0.113.9" {
		t.Fatalf("clientIP = %q, want first hop 203.0.113.9", got)
	}
}
