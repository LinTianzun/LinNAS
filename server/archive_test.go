package main

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func writeSeedTar(t *testing.T, abs string, seeds []zipSeed, gzipIt bool) {
	t.Helper()
	f, err := os.Create(abs)
	if err != nil {
		t.Fatal(err)
	}
	var out io.Writer = f
	var gz *gzip.Writer
	if gzipIt {
		gz = gzip.NewWriter(f)
		out = gz
	}
	tw := tar.NewWriter(out)
	for _, e := range seeds {
		hdr := &tar.Header{Name: e.name, ModTime: time.Now()}
		switch {
		case e.mode&os.ModeSymlink != 0:
			hdr.Typeflag = tar.TypeSymlink
			hdr.Linkname = e.body
		case strings.HasSuffix(e.name, "/"):
			hdr.Typeflag = tar.TypeDir
			hdr.Mode = 0o755
		default:
			hdr.Typeflag = tar.TypeReg
			hdr.Mode = 0o644
			hdr.Size = int64(len(e.body))
		}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if hdr.Typeflag == tar.TypeReg {
			if _, err := io.WriteString(tw, e.body); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if gz != nil {
		if err := gz.Close(); err != nil {
			t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func writeSeedGz(t *testing.T, abs, body string) {
	t.Helper()
	f, err := os.Create(abs)
	if err != nil {
		t.Fatal(err)
	}
	gz := gzip.NewWriter(f)
	if _, err := io.WriteString(gz, body); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func TestArchiveKindOf(t *testing.T) {
	cases := map[string]archiveKind{
		"a.zip":     archiveZip,
		"A.ZIP":     archiveZip,
		"a.tar":     archiveTar,
		"a.tar.gz":  archiveTarGz,
		"a.TGZ":     archiveTarGz,
		"a.gz":      archiveGz,
		"a.txt":     archiveNone,
		"a.rar":     archiveNone,
		"a.7z":      archiveNone,
		"a.zipx":    archiveNone,
		"noext":     archiveNone,
		"目录.tar.gz": archiveTarGz,
	}
	for name, want := range cases {
		if got := archiveKindOf(name); got != want {
			t.Errorf("archiveKindOf(%q) = %v;期望 %v", name, got, want)
		}
	}
}

func TestArchiveTarPreviewAndExtract(t *testing.T) {
	s, libDir := newZipTestServer(t)
	writeSeedTar(t, filepath.Join(libDir, "arc.tar"), []zipSeed{
		{name: "a.txt", body: "aaa"},
		{name: "sub/b.txt", body: "bbbb"},
		{name: "../evil.txt", body: "evil"},
		{name: "link", body: "a.txt", mode: os.ModeSymlink | 0o777},
	}, false)

	root := zipListReq(t, s, "/lib1/arc.tar", "")
	entries, _ := root["entries"].([]any)
	if len(entries) != 4 {
		t.Fatalf("根目录应有 4 项(sub / a.txt / link / 不安全条目),得到 %v", entries)
	}
	foundSub, foundUnsafe, foundLink := false, false, false
	for _, raw := range entries {
		e := raw.(map[string]any)
		switch e["name"] {
		case "sub/":
			foundSub = true
			if got, _ := e["size"].(float64); int64(got) != 4 {
				t.Errorf("目录大小应为 4,得到 %v", e["size"])
			}
		case "../evil.txt":
			foundUnsafe = true
			if e["unsafe"] != true {
				t.Errorf("越权条目应标记 unsafe")
			}
		case "link":
			foundLink = true
			if e["symlink"] != true {
				t.Errorf("符号链接条目应标记 symlink")
			}
		}
	}
	if !foundSub || !foundUnsafe || !foundLink {
		t.Errorf("预览缺少目录 / 越权 / 符号链接标记: %v", entries)
	}

	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	rec := startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.tar", "dest": "/lib1/out", "mode": "rename",
	})
	if rec.Code != 200 {
		t.Fatalf("解压启动失败 %d: %s", rec.Code, rec.Body.String())
	}
	var start map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &start); err != nil {
		t.Fatal(err)
	}
	st := waitZipJob(t, s, start["id"].(string))
	if st.State != "done" {
		t.Fatalf("任务状态 = %s, error=%s", st.State, st.Error)
	}
	if got, err := os.ReadFile(filepath.Join(outDir, "a.txt")); err != nil || string(got) != "aaa" {
		t.Errorf("a.txt 解压结果 = %q, %v", got, err)
	}
	if got, err := os.ReadFile(filepath.Join(outDir, "sub", "b.txt")); err != nil || string(got) != "bbbb" {
		t.Errorf("sub/b.txt 解压结果 = %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(libDir, "evil.txt")); !os.IsNotExist(err) {
		t.Error("越权条目不得写到目标目录之外")
	}
	if _, err := os.Stat(filepath.Join(outDir, "link")); !os.IsNotExist(err) {
		t.Error("符号链接不应被创建")
	}
	if len(st.Skipped) == 0 {
		t.Error("应记录跳过的危险条目")
	}
}

func TestArchiveTarGzExtract(t *testing.T) {
	s, libDir := newZipTestServer(t)
	writeSeedTar(t, filepath.Join(libDir, "arc.tar.gz"), []zipSeed{
		{name: "a.txt", body: "tar.gz-a"},
		{name: "sub/b.txt", body: "tar.gz-b"},
	}, true)

	// 预览应按目录聚合。
	root := zipListReq(t, s, "/lib1/arc.tar.gz", "")
	if got, _ := root["files"].(float64); int(got) != 2 {
		t.Errorf("文件数应为 2,得到 %v", root["files"])
	}
	sub := zipListReq(t, s, "/lib1/arc.tar.gz", "sub")
	if entries, _ := sub["entries"].([]any); len(entries) != 1 {
		t.Errorf("sub 下应有 1 项,得到 %v", entries)
	}

	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	rec := startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.tar.gz", "dest": "/lib1/out", "mode": "rename",
	})
	if rec.Code != 200 {
		t.Fatalf("解压启动失败 %d: %s", rec.Code, rec.Body.String())
	}
	var start map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &start)
	st := waitZipJob(t, s, start["id"].(string))
	if st.State != "done" {
		t.Fatalf("任务状态 = %s, error=%s", st.State, st.Error)
	}
	if got, err := os.ReadFile(filepath.Join(outDir, "sub", "b.txt")); err != nil || string(got) != "tar.gz-b" {
		t.Errorf("sub/b.txt 解压结果 = %q, %v", got, err)
	}
}

func TestArchiveGzPreviewAndExtract(t *testing.T) {
	s, libDir := newZipTestServer(t)
	writeSeedGz(t, filepath.Join(libDir, "single.txt.gz"), "hello gz")

	root := zipListReq(t, s, "/lib1/single.txt.gz", "")
	entries, _ := root["entries"].([]any)
	if len(entries) != 1 {
		t.Fatalf("GZ 预览应有 1 项,得到 %v", entries)
	}
	e := entries[0].(map[string]any)
	if e["name"] != "single.txt" || e["isDir"] == true {
		t.Errorf("GZ 条目名应为 single.txt,得到 %v", e)
	}
	if got, _ := e["size"].(float64); int64(got) != int64(len("hello gz")) {
		t.Errorf("GZ 大小提示应为 8,得到 %v", e["size"])
	}

	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	rec := startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/single.txt.gz", "dest": "/lib1/out", "mode": "rename",
	})
	if rec.Code != 200 {
		t.Fatalf("解压启动失败 %d: %s", rec.Code, rec.Body.String())
	}
	var start map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &start)
	st := waitZipJob(t, s, start["id"].(string))
	if st.State != "done" {
		t.Fatalf("任务状态 = %s, error=%s", st.State, st.Error)
	}
	if got, err := os.ReadFile(filepath.Join(outDir, "single.txt")); err != nil || string(got) != "hello gz" {
		t.Errorf("GZ 解压结果 = %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(outDir, "single.txt.gz")); !os.IsNotExist(err) {
		t.Error("解压结果不应保留 .gz 扩展名")
	}
}

func TestArchiveExtractRejectsUnknownFormat(t *testing.T) {
	s, libDir := newZipTestServer(t)
	if err := os.WriteFile(filepath.Join(libDir, "arc.rar"), []byte("Rar!"), 0o644); err != nil {
		t.Fatal(err)
	}
	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if rec := startZipExtract(t, s, map[string]any{"vpath": "/lib1/arc.rar", "dest": "/lib1/out"}); rec.Code != 400 {
		t.Errorf("不支持的格式应返回 400,得到 %d", rec.Code)
	}
	rec := httptest.NewRecorder()
	s.handleZipList(rec, httptest.NewRequest(http.MethodGet, "/api/zip/list?vpath=/lib1/arc.rar", nil))
	if rec.Code != 400 {
		t.Errorf("不支持的格式预览应返回 400,得到 %d", rec.Code)
	}
}
