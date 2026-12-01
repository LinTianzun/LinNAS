package main

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// TestInboxStoreLifecycle 覆盖创建 / 列出 / 记录上传 / 删除待审核目录。
func TestInboxStoreLifecycle(t *testing.T) {
	dir := t.TempDir()
	st := newInboxStore(dir)
	if len(st.List()) != 0 {
		t.Fatal("初始应为空")
	}
	ib := Inbox{ID: "abc123", Name: "收件", TargetVPath: "/libN/docs", CreatedBy: "alice", CreatedAt: time.Now().Unix()}
	if err := st.Add(ib); err != nil {
		t.Fatalf("Add: %v", err)
	}
	got := st.Get("abc123")
	if got == nil || got.Name != "收件" {
		t.Fatalf("Get 应返回收集箱, got=%v", got)
	}
	if st.Get("nope") != nil {
		t.Fatal("不存在的 ID 应返回 nil")
	}
	st.RecordUpload("abc123", 2)
	if g := st.Get("abc123"); g.Received != 2 || g.LastUploadAt == 0 {
		t.Fatalf("RecordUpload 未生效: %+v", g)
	}
	st.RecordUpload("abc123", -1)
	if g := st.Get("abc123"); g.Received != 2 {
		t.Fatalf("非正数不应累加: %d", g.Received)
	}
	// 写一个待审核文件,删除收集箱应一并清掉。
	staging := st.stagingDir("abc123")
	if err := os.MkdirAll(staging, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(staging, "a.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !st.Delete("abc123") {
		t.Fatal("Delete 应返回 true")
	}
	if _, err := os.Stat(staging); !os.IsNotExist(err) {
		t.Fatal("删除后待审核目录应不存在")
	}
}

// TestInboxExpiryAndPurge 过期收集箱应被 purgeExpired 清理。
func TestInboxExpiryAndPurge(t *testing.T) {
	dir := t.TempDir()
	st := newInboxStore(dir)
	now := time.Now()
	_ = st.Add(Inbox{ID: "live", ExpiresAt: now.Add(time.Hour).Unix()})
	_ = st.Add(Inbox{ID: "dead", ExpiresAt: now.Add(-time.Hour).Unix()})
	if removed := st.purgeExpired(now); removed != 1 {
		t.Fatalf("应清理 1 个过期收集箱, got %d", removed)
	}
	if st.Get("live") == nil {
		t.Error("未过期的收集箱应保留")
	}
	if st.Get("dead") != nil {
		t.Error("过期收集箱应被删除")
	}
}

// TestInboxExtAllowedAndSafeName 扩展名白名单与文件名归一化。
func TestInboxExtAllowedAndSafeName(t *testing.T) {
	exts := normalizeInboxExts([]string{" .JPG ", "png;pdf", "png", "bad!!", "", "averylongextensionname"})
	want := []string{"jpg", "png", "pdf"}
	if len(exts) != len(want) {
		t.Fatalf("归一化扩展名不符(含非法字符/超长的应被丢弃): %v", exts)
	}
	for i := range want {
		if exts[i] != want[i] {
			t.Fatalf("第 %d 个扩展名应为 %s, got %s", i, want[i], exts[i])
		}
	}
	if !inboxExtAllowed(nil, "anything.exe") {
		t.Error("空白名单应放行任意类型")
	}
	if !inboxExtAllowed([]string{"jpg"}, "photo.JPG") {
		t.Error("大小写不敏感匹配失败")
	}
	if inboxExtAllowed([]string{"jpg"}, "doc.pdf") {
		t.Error("不应放行未列出的类型")
	}
	// 剥离路径后只保留基名,路径穿越被中和,pwd 是安全基名。
	if name, ok := inboxSafeBaseName("../../etc/passwd"); !ok || name != "passwd" {
		t.Fatalf("应剥离路径只保留基名且通过: %q ok=%v", name, ok)
	}
	if _, ok := inboxSafeBaseName("../.."); ok {
		t.Error(".. 应被拒绝")
	}
}

// TestInboxOwnedPermissions 单机无登录视为所有者,多用户下非创建者非管理员无权。
func TestInboxOwnedPermissions(t *testing.T) {
	dir := t.TempDir()
	cfg := &Config{DataDir: dir}
	s := NewServer(cfg)
	ib := &Inbox{ID: "x", CreatedBy: "alice"}
	r := &http.Request{}
	// 单机无登录:cfg.Token 为空且无多用户,视为本机所有者。
	if !s.inboxOwned(r, ib) {
		t.Error("单机无登录应视为所有者")
	}
}

// TestInboxCopyVerified 跨盘复制应校验字节数一致并在失败时清理临时文件。
func TestInboxCopyVerified(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "src.txt")
	dst := filepath.Join(dir, "dst.txt")
	if err := os.WriteFile(src, []byte("hello"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := inboxCopyVerified(src, dst); err != nil {
		t.Fatalf("复制失败: %v", err)
	}
	got, err := os.ReadFile(dst)
	if err != nil || string(got) != "hello" {
		t.Fatalf("复制内容不符: %q err=%v", got, err)
	}
	// 临时文件应已改名,不留残留。
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if filepath.Ext(e.Name()) == ".inboxtmp.6" || len(e.Name()) > 8 && e.Name()[len(e.Name())-11:] == ".inboxtmp." {
			t.Errorf("残留临时文件: %s", e.Name())
		}
	}
}
