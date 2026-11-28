package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// 缩略图缓存必须按「源文件路径哈希」分目录,便于整体清除。
func TestThumbCacheLayoutAndPurge(t *testing.T) {
	dataDir := t.TempDir()
	s := &Server{cfg: &Config{DataDir: dataDir}}
	abs := filepath.Join(t.TempDir(), "photo.jpg")

	f320 := thumbFileFor(dataDir, abs, 111, 320)
	f640 := thumbFileFor(dataDir, abs, 111, 640)
	if filepath.Dir(f320) != filepath.Dir(f640) {
		t.Fatalf("不同宽度应落在同一文件目录: %q vs %q", filepath.Dir(f320), filepath.Dir(f640))
	}
	if !strings.HasPrefix(filepath.Dir(f320), thumbsDir(dataDir)) {
		t.Fatalf("缩略图目录不在 thumbs 下: %q", f320)
	}
	for _, f := range []string{f320, f640} {
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	s.purgeThumbFor(abs)
	if _, err := os.Stat(filepath.Dir(f320)); !os.IsNotExist(err) {
		t.Fatalf("purgeThumbFor 后目录仍存在: %v", err)
	}
}

// purgeThumbForTree 应清掉目录下每个文件(各自身份)的缩略图。
func TestPurgeThumbForTree(t *testing.T) {
	s := &Server{cfg: &Config{DataDir: t.TempDir()}}
	root := t.TempDir()
	files := []string{filepath.Join(root, "a.jpg"), filepath.Join(root, "sub", "b.jpg")}
	var dirs []string
	for _, f := range files {
		if err := os.MkdirAll(filepath.Dir(f), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, []byte("img"), 0o644); err != nil {
			t.Fatal(err)
		}
		tf := thumbFileFor(s.cfg.DataDir, f, 1, 320)
		if err := os.MkdirAll(filepath.Dir(tf), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(tf, []byte("thumb"), 0o644); err != nil {
			t.Fatal(err)
		}
		dirs = append(dirs, filepath.Dir(tf))
	}
	s.purgeThumbForTree(root)
	for _, d := range dirs {
		if _, err := os.Stat(d); !os.IsNotExist(err) {
			t.Fatalf("目录 %q 未被清除: %v", d, err)
		}
	}
}

// 旧布局的扁平缩略图与过龄子目录应被清理,新鲜子目录保留。
func TestPurgeStaleThumbs(t *testing.T) {
	dataDir := t.TempDir()
	s := &Server{cfg: &Config{DataDir: dataDir}}
	root := thumbsDir(dataDir)
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	old := filepath.Join(root, "olddir")
	fresh := filepath.Join(root, "freshdir")
	for _, d := range []string{old, fresh} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	longAgo := time.Now().Add(-40 * 24 * time.Hour)
	if err := os.Chtimes(old, longAgo, longAgo); err != nil {
		t.Fatal(err)
	}
	flat := filepath.Join(root, "legacy.jpg")
	if err := os.WriteFile(flat, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	s.purgeStaleThumbs(30 * 24 * time.Hour)
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Errorf("过龄目录未被清理")
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Errorf("新鲜目录被误删: %v", err)
	}
	if _, err := os.Stat(flat); !os.IsNotExist(err) {
		t.Errorf("旧版扁平缓存未被清理")
	}
}

// /api/thumb 对保险箱内路径必须 403(不允许通过正常缩略图接口读取)。
func TestHandleThumbBlocksVault(t *testing.T) {
	s := newVaultTestServer(t)
	vdir := s.vaultDir()
	if err := os.MkdirAll(vdir, 0o755); err != nil {
		t.Fatal(err)
	}
	rec := callVaultHandler(t, s.handleThumb, http.MethodGet,
		"/api/thumb?vpath=/lib1/.linNasVault/secret.jpg", nil)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("code = %d, want 403", rec.Code)
	}
}

// 导入保险箱后,源文件的明文缩略图缓存必须被清除(核心安全要求)。
func TestVaultImportPurgesNormalThumbs(t *testing.T) {
	s := newVaultTestServer(t)
	root := s.cfg.Libraries[0].Path
	src := filepath.Join(root, "secret.jpg")
	if err := os.WriteFile(src, []byte("plain-image-bytes"), 0o644); err != nil {
		t.Fatal(err)
	}
	// 模拟该文件此前已在正常路径下生成过缩略图。
	tf := thumbFileFor(s.cfg.DataDir, src, 12345, 320)
	if err := os.MkdirAll(filepath.Dir(tf), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(tf, []byte("plaintext-thumb"), 0o644); err != nil {
		t.Fatal(err)
	}

	mustSetupVault(t, s, "pw1234")
	token := mustUnlockVault(t, s, "pw1234")

	body := map[string]any{"vpaths": []string{"/lib1/secret.jpg"}, "dest": ""}
	rec := callVaultHandler(t, s.handleVaultImport, http.MethodPost,
		"/api/vault/import?vt="+token, body)
	if rec.Code != http.StatusOK {
		t.Fatalf("import code = %d, body: %s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Count  int      `json:"count"`
		Errors []string `json:"errors"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	if resp.Count != 1 {
		t.Fatalf("count = %d, errors = %v", resp.Count, resp.Errors)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("源文件应已移入保险箱,但仍在: %v", err)
	}
	if _, err := os.Stat(filepath.Dir(tf)); !os.IsNotExist(err) {
		t.Fatalf("保险箱导入后明文缩略图目录仍在: %v", err)
	}
}
