package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type zipSeed struct {
	name string
	body string
	mode fs.FileMode
}

func writeSeedZip(t *testing.T, abs string, seeds []zipSeed) {
	t.Helper()
	f, err := os.Create(abs)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for _, e := range seeds {
		hdr := &zip.FileHeader{Name: e.name, Method: zip.Deflate}
		mode := e.mode
		if mode == 0 {
			mode = 0o644
		}
		hdr.SetMode(mode)
		dst, err := zw.CreateHeader(hdr)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := io.WriteString(dst, e.body); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func zipListReq(t *testing.T, s *Server, vpath, dir string) map[string]any {
	t.Helper()
	q := "/api/zip/list?vpath=" + urlQueryEscape(vpath)
	if dir != "" {
		q += "&dir=" + urlQueryEscape(dir)
	}
	rec := httptest.NewRecorder()
	s.handleZipList(rec, httptest.NewRequest(http.MethodGet, q, nil))
	if rec.Code != 200 {
		t.Fatalf("预览失败 %d: %s", rec.Code, rec.Body.String())
	}
	var out map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func urlQueryEscape(s string) string {
	// 仅用于测试里拼查询串,避免引入额外 import。
	r := strings.NewReplacer("/", "%2F", " ", "%20")
	return r.Replace(s)
}

func startZipExtract(t *testing.T, s *Server, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	raw, _ := json.Marshal(body)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/zip/extract", bytes.NewReader(raw))
	s.handleZipExtract(rec, req)
	return rec
}

func waitZipJob(t *testing.T, s *Server, id string) zipExtractStatus {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		job := s.zipJobsMgr().get(id)
		if job == nil {
			t.Fatalf("任务 %s 不存在", id)
		}
		st := job.snapshot()
		if st.State != "running" {
			return st
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("任务 %s 超时未结束", id)
	return zipExtractStatus{}
}

func TestZipEntryPathRejectsUnsafeNames(t *testing.T) {
	bad := []string{
		"../evil.txt", "a/../../evil.txt", "/abs.txt", "C:/win.txt", `..\evil.txt`,
		"con", "a/nul.txt", "a:b.txt", "",
	}
	for _, name := range bad {
		if got, ok := zipEntryPath(name); ok {
			t.Errorf("%q 应被拒绝,得到 %q", name, got)
		}
	}
	good := map[string]string{
		"a.txt":      "a.txt",
		"sub/b.txt":  "sub/b.txt",
		"sub\\b.txt": "sub/b.txt",
		"dir/":       "dir",
		"./a.txt":    "a.txt",
		"中文/文件.txt":  "中文/文件.txt",
	}
	for in, want := range good {
		got, ok := zipEntryPath(in)
		if !ok || got != want {
			t.Errorf("zipEntryPath(%q) = %q, %v;期望 %q", in, got, ok, want)
		}
	}
}

func TestZipEntrySelectedDirectoryPrefix(t *testing.T) {
	if !zipEntrySelected("sub/a.txt", []string{"sub/"}) {
		t.Error("选择目录应覆盖其下文件")
	}
	if zipEntrySelected("subway/a.txt", []string{"sub/"}) {
		t.Error("前缀匹配不应命中相似目录名")
	}
	if !zipEntrySelected("anything", nil) {
		t.Error("未选择时应视为全选")
	}
}

func TestZipListPreviewBrowsesDirectories(t *testing.T) {
	s, libDir := newZipTestServer(t)
	writeSeedZip(t, filepath.Join(libDir, "arc.zip"), []zipSeed{
		{name: "a.txt", body: "aaa"},
		{name: "sub/b.txt", body: "bbbb"},
		{name: "sub/deep/c.txt", body: "ccccc"},
		{name: "../evil.txt", body: "evil"},
	})

	root := zipListReq(t, s, "/lib1/arc.zip", "")
	entries, _ := root["entries"].([]any)
	if len(entries) != 3 {
		t.Fatalf("根目录应有 3 项(sub / a.txt / 不安全条目),得到 %v", entries)
	}
	foundSub, foundUnsafe := false, false
	for _, raw := range entries {
		e := raw.(map[string]any)
		switch e["name"] {
		case "sub/":
			foundSub = true
			if got, _ := e["size"].(float64); int64(got) != 9 {
				t.Errorf("目录大小应为 9,得到 %v", e["size"])
			}
		case "../evil.txt":
			foundUnsafe = true
			if e["unsafe"] != true {
				t.Errorf("越权条目应标记 unsafe")
			}
		}
	}
	if !foundSub || !foundUnsafe {
		t.Errorf("预览缺少目录或越权条目标记: %v", entries)
	}
	if got, _ := root["files"].(float64); int(got) != 4 {
		t.Errorf("文件数应为 4(含越权条目),得到 %v", root["files"])
	}

	sub := zipListReq(t, s, "/lib1/arc.zip", "sub")
	subEntries, _ := sub["entries"].([]any)
	if len(subEntries) != 2 {
		t.Fatalf("sub 下应有 2 项,得到 %v", subEntries)
	}
}

func TestZipExtractSkipsUnsafeAndSymlink(t *testing.T) {
	s, libDir := newZipTestServer(t)
	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeSeedZip(t, filepath.Join(libDir, "arc.zip"), []zipSeed{
		{name: "a.txt", body: "aaa"},
		{name: "sub/b.txt", body: "bbbb"},
		{name: "../evil.txt", body: "evil"},
		{name: "link", body: "target", mode: os.ModeSymlink | 0o777},
	})

	rec := startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.zip", "dest": "/lib1/out", "mode": "rename",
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

func TestZipExtractSelectionAndSameNameModes(t *testing.T) {
	s, libDir := newZipTestServer(t)
	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	writeSeedZip(t, filepath.Join(libDir, "arc.zip"), []zipSeed{
		{name: "a.txt", body: "new-a"},
		{name: "sub/b.txt", body: "new-b"},
	})

	// 只选择 sub 目录
	rec := startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.zip", "dest": "/lib1/out", "entries": []string{"sub/"}, "mode": "rename",
	})
	if rec.Code != 200 {
		t.Fatalf("启动失败 %d: %s", rec.Code, rec.Body.String())
	}
	var start map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &start)
	if st := waitZipJob(t, s, start["id"].(string)); st.State != "done" {
		t.Fatalf("任务状态 = %s", st.State)
	}
	if _, err := os.Stat(filepath.Join(outDir, "a.txt")); !os.IsNotExist(err) {
		t.Error("未选中的 a.txt 不应被解压")
	}

	// 同名自动改名
	if err := os.WriteFile(filepath.Join(outDir, "a.txt"), []byte("old-a"), 0o644); err != nil {
		t.Fatal(err)
	}
	rec = startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.zip", "dest": "/lib1/out", "entries": []string{"a.txt"}, "mode": "rename",
	})
	var start2 map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &start2)
	if st := waitZipJob(t, s, start2["id"].(string)); st.State != "done" {
		t.Fatalf("任务状态 = %s", st.State)
	}
	if got, err := os.ReadFile(filepath.Join(outDir, "a.txt")); err != nil || string(got) != "old-a" {
		t.Errorf("原文件不应被覆盖: %q, %v", got, err)
	}
	if got, err := os.ReadFile(filepath.Join(outDir, "a (1).txt")); err != nil || string(got) != "new-a" {
		t.Errorf("同名文件应自动改名: %q, %v", got, err)
	}

	// 跳过
	rec = startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.zip", "dest": "/lib1/out", "entries": []string{"a.txt"}, "mode": "skip",
	})
	var start3 map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &start3)
	st := waitZipJob(t, s, start3["id"].(string))
	if st.State != "done" {
		t.Fatalf("任务状态 = %s", st.State)
	}
	if got, _ := os.ReadFile(filepath.Join(outDir, "a.txt")); string(got) != "old-a" {
		t.Errorf("skip 模式不应覆盖原文件,得到 %q", got)
	}
}

func TestZipExtractRejectsBadTargets(t *testing.T) {
	s, libDir := newZipTestServer(t)
	writeSeedZip(t, filepath.Join(libDir, "arc.zip"), []zipSeed{{name: "a.txt", body: "a"}})
	outDir := filepath.Join(libDir, "out")
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}

	if rec := startZipExtract(t, s, map[string]any{"vpath": "/lib1/arc.zip", "dest": "/lib1/secret"}); rec.Code != 403 {
		t.Errorf("排除目录应返回 403,得到 %d", rec.Code)
	}
	// 子文件夹名非法
	if rec := startZipExtract(t, s, map[string]any{"vpath": "/lib1/arc.zip", "dest": "/lib1/out", "subdir": "../x"}); rec.Code != 400 {
		t.Errorf("非法子文件夹名应返回 400,得到 %d", rec.Code)
	}
	// 只读存储库
	s.cfg.Libraries[0].ReadOnly = true
	if rec := startZipExtract(t, s, map[string]any{"vpath": "/lib1/arc.zip", "dest": "/lib1/out"}); rec.Code != 403 {
		t.Errorf("只读存储库应返回 403,得到 %d", rec.Code)
	}
	s.cfg.Libraries[0].ReadOnly = false
	// 非 zip 文件
	if err := os.WriteFile(filepath.Join(libDir, "fake.zip"), []byte("not a zip"), 0o644); err != nil {
		t.Fatal(err)
	}
	if rec := startZipExtract(t, s, map[string]any{"vpath": "/lib1/fake.zip", "dest": "/lib1/out"}); rec.Code != 400 {
		t.Errorf("无效 zip 应返回 400,得到 %d", rec.Code)
	}
}

func TestZipExtractSubdirAndCancel(t *testing.T) {
	s, libDir := newZipTestServer(t)
	writeSeedZip(t, filepath.Join(libDir, "arc.zip"), []zipSeed{{name: "a.txt", body: "a"}})
	rec := startZipExtract(t, s, map[string]any{
		"vpath": "/lib1/arc.zip", "dest": "/lib1", "subdir": "解压结果",
	})
	if rec.Code != 200 {
		t.Fatalf("启动失败 %d: %s", rec.Code, rec.Body.String())
	}
	var start map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &start)
	st := waitZipJob(t, s, start["id"].(string))
	if st.State != "done" {
		t.Fatalf("任务状态 = %s (%s)", st.State, st.Error)
	}
	if _, err := os.Stat(filepath.Join(libDir, "解压结果", "a.txt")); err != nil {
		t.Errorf("子文件夹解压失败: %v", err)
	}

	// 取消接口对已结束任务也应成功返回。
	raw, _ := json.Marshal(map[string]string{"id": start["id"].(string)})
	crec := httptest.NewRecorder()
	s.handleZipExtractCancel(crec, httptest.NewRequest(http.MethodPost, "/api/zip/extract/cancel", bytes.NewReader(raw)))
	if crec.Code != 200 {
		t.Errorf("取消接口返回 %d", crec.Code)
	}
}
