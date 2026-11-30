package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestReadStateJSON_NotExist(t *testing.T) {
	p := filepath.Join(t.TempDir(), "nope.json")
	var v map[string]int
	found, err := readStateJSON(p, &v)
	if err != nil {
		t.Fatalf("missing file: got err=%v, want nil", err)
	}
	if found {
		t.Fatalf("missing file: got found=true, want false")
	}
	if v != nil {
		t.Fatalf("missing file: got v=%v, want nil", v)
	}
}

func TestReadStateJSON_Valid(t *testing.T) {
	p := filepath.Join(t.TempDir(), "ok.json")
	if err := os.WriteFile(p, []byte(`{"a":1}`), 0o600); err != nil {
		t.Fatal(err)
	}
	var v map[string]int
	found, err := readStateJSON(p, &v)
	if err != nil {
		t.Fatalf("valid file: got err=%v, want nil", err)
	}
	if !found {
		t.Fatalf("valid file: got found=false, want true")
	}
	if v["a"] != 1 {
		t.Fatalf("valid file: got v=%v, want a=1", v)
	}
}

func TestReadStateJSON_Corrupt(t *testing.T) {
	p := filepath.Join(t.TempDir(), "bad.json")
	if err := os.WriteFile(p, []byte(`{not json`), 0o600); err != nil {
		t.Fatal(err)
	}
	// 预先放个非零值,验证损坏时契约要求丢弃、不得返回半成品。
	var v = map[string]int{"stale": 99}
	found, err := readStateJSON(p, &v)
	if err != errStateCorrupt {
		t.Fatalf("corrupt file: got err=%v, want errStateCorrupt", err)
	}
	if found {
		t.Fatalf("corrupt file: got found=true, want false")
	}
	if v["stale"] != 99 {
		t.Fatalf("corrupt file: v was mutated to %v, want untouched {stale:99}", v)
	}
}

func TestReadStateJSON_EmptyFile(t *testing.T) {
	p := filepath.Join(t.TempDir(), "empty.json")
	if err := os.WriteFile(p, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	var v map[string]int
	found, err := readStateJSON(p, &v)
	if err != errStateCorrupt {
		t.Fatalf("empty file: got err=%v, want errStateCorrupt", err)
	}
	if found {
		t.Fatalf("empty file: got found=true, want false")
	}
}

func TestWriteStateJSON_RoundTrip(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "sub", "doc.json") // 测试自动建父目录
	doc := map[string]any{"name": "linNas", "n": 3}
	if err := writeStateJSON(p, doc); err != nil {
		t.Fatalf("write: %v", err)
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatalf("read back: %v", err)
	}
	if got["name"] != "linNas" || got["n"] != float64(3) {
		t.Fatalf("round trip: got %v, want {name:linNas n:3}", got)
	}
	// 权限固定 stateFilePerm(0600)。Windows 上 Go 的 mode 位只映射到
	// FILE_ATTRIBUTE_READONLY(见 syscall.Open),0600 含 owner-write → 文件不会
	// 标只读,stat 合成 0666,真正的访问控制在 ACL 而非 POSIX 位;所以只在
	// 非 Windows 平台断言 0600(与 security_hardening_test.go 的约定一致)。
	info, err := os.Stat(p)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != stateFilePerm {
		t.Fatalf("perm = %o, want %o", info.Mode().Perm(), stateFilePerm)
	}
	// 目录里不应残留临时文件。
	if _, err := os.Stat(p + ".tmp"); !os.IsNotExist(err) {
		t.Fatalf("temp file left behind: %v", err)
	}
}

func TestWriteStateJSON_Overwrite(t *testing.T) {
	p := filepath.Join(t.TempDir(), "doc.json")
	if err := writeStateJSON(p, map[string]int{"v": 1}); err != nil {
		t.Fatal(err)
	}
	if err := writeStateJSON(p, map[string]int{"v": 2}); err != nil {
		t.Fatal(err)
	}
	var got map[string]int
	if found, err := readStateJSON(p, &got); err != nil || !found {
		t.Fatalf("read back: found=%v err=%v", found, err)
	}
	if got["v"] != 2 {
		t.Fatalf("overwrite: got v=%d, want 2", got["v"])
	}
}
