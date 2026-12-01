package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

type breakdownSeedRow struct {
	path string
	size int64
	kind string
}

func seedBreakdownRows(t *testing.T, ix *Index, libID string, rows []breakdownSeedRow) {
	t.Helper()
	for _, r := range rows {
		name := r.path[strings.LastIndex(r.path, "/")+1:]
		if _, err := ix.db.Exec(`INSERT INTO files
			(lib_id,path,parent,name,is_dir,size,mod_time,kind) VALUES (?,?,?,?,?,?,?,?)`,
			libID, r.path, "/"+libID, name, 0, r.size, 1, r.kind); err != nil {
			t.Fatal(err)
		}
	}
}

func queryBreakdown(t *testing.T, s *Server, query string) breakdownResp {
	t.Helper()
	rec := httptest.NewRecorder()
	s.handleStorageBreakdown(rec, httptest.NewRequest(http.MethodGet, "/api/storage/breakdown?"+query, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, 期望 200, body=%s", rec.Code, rec.Body.String())
	}
	var resp breakdownResp
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("解析响应失败: %v, body=%s", err, rec.Body.String())
	}
	return resp
}

func TestStorageBreakdownByDir(t *testing.T) {
	s, ix := newOverviewTestServer(t)
	seedBreakdownRows(t, ix, "lib1", []breakdownSeedRow{
		{"/lib1/照片/a.jpg", 1000, "image"},
		{"/lib1/照片/b.jpg", 500, "image"},
		{"/lib1/视频/c.mp4", 3000, "video"},
		{"/lib1/视频/子目录/d.mkv", 700, "video"},
		{"/lib1/root.txt", 100, "other"},
	})

	resp := queryBreakdown(t, s, "group=dir")
	if resp.Group != "dir" || resp.Lib != "" {
		t.Fatalf("响应头不符: %#v", resp)
	}
	if resp.TotalBytes != 5300 || resp.TotalFiles != 5 {
		t.Fatalf("合计 = %d 字节 / %d 文件, 期望 5300 / 5", resp.TotalBytes, resp.TotalFiles)
	}
	// 顶层目录 2 个 + 库根散文件 1 组。
	if resp.Count != 3 || len(resp.Items) != 3 {
		t.Fatalf("分组数 = %d / 返回 %d, 期望 3", resp.Count, len(resp.Items))
	}
	if resp.Items[0].Key != "/lib1/视频" || resp.Items[0].Bytes != 3700 || resp.Items[0].Name != "视频" {
		t.Errorf("第一项不符: %#v", resp.Items[0])
	}
	if resp.Items[0].LibID != "lib1" || resp.Items[0].Files != 2 {
		t.Errorf("第一项文件数 / 库 ID 不符: %#v", resp.Items[0])
	}
	if resp.Items[1].Key != "/lib1/照片" || resp.Items[1].Bytes != 1500 {
		t.Errorf("第二项不符: %#v", resp.Items[1])
	}
	if resp.Items[2].Key != "/lib1" || resp.Items[2].Bytes != 100 || resp.Items[2].Name != "根目录文件" {
		t.Errorf("根目录分组不符: %#v", resp.Items[2])
	}
}

func TestStorageBreakdownByKind(t *testing.T) {
	s, ix := newOverviewTestServer(t)
	seedBreakdownRows(t, ix, "lib1", []breakdownSeedRow{
		{"/lib1/a.mp4", 3000, "video"},
		{"/lib1/b.jpg", 1200, "image"},
		{"/lib1/c.mp3", 400, "audio"},
		{"/lib1/d.txt", 300, "other"},
		// 未知 kind 归入「其他文件」。
		{"/lib1/e.bin", 100, "mystery"},
	})

	resp := queryBreakdown(t, s, "group=kind")
	if resp.TotalBytes != 5000 || resp.TotalFiles != 5 {
		t.Fatalf("合计 = %d / %d, 期望 5000 / 5", resp.TotalBytes, resp.TotalFiles)
	}
	if resp.Count != 4 {
		t.Fatalf("分组数 = %d, 期望 4", resp.Count)
	}
	got := map[string]int64{}
	for _, it := range resp.Items {
		got[it.Key] = it.Bytes
	}
	want := map[string]int64{"video": 3000, "image": 1200, "audio": 400, "other": 400}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %d, 期望 %d", k, got[k], v)
		}
	}
	if resp.Items[0].Key != "video" || resp.Items[0].Name != "视频" {
		t.Errorf("第一项应为视频: %#v", resp.Items[0])
	}
}

func TestStorageBreakdownUnknownLib(t *testing.T) {
	s, ix := newOverviewTestServer(t)
	seedBreakdownRows(t, ix, "lib1", []breakdownSeedRow{{"/lib1/a.mp4", 1, "video"}})

	rec := httptest.NewRecorder()
	s.handleStorageBreakdown(rec, httptest.NewRequest(http.MethodGet, "/api/storage/breakdown?lib=nope", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("状态码 = %d, 期望 404", rec.Code)
	}
}

func TestStorageBreakdownChildLevel(t *testing.T) {
	s, ix := newOverviewTestServer(t)
	seedBreakdownRows(t, ix, "lib1", []breakdownSeedRow{
		{"/lib1/照片/2024/a.jpg", 1000, "image"},
		{"/lib1/照片/2024/b.jpg", 500, "image"},
		{"/lib1/照片/原图/raw.dng", 2000, "image"},
		{"/lib1/照片/封面.jpg", 300, "image"},
		{"/lib1/视频/c.mp4", 5000, "video"},
	})

	resp := queryBreakdown(t, s, "group=dir&path="+url.QueryEscape("/lib1/照片"))
	if resp.Path != "/lib1/照片" || resp.Lib != "lib1" {
		t.Fatalf("响应头不符: %#v", resp)
	}
	if resp.TotalBytes != 3800 || resp.TotalFiles != 4 {
		t.Fatalf("合计 = %d / %d, 期望 3800 / 4", resp.TotalBytes, resp.TotalFiles)
	}
	if resp.Count != 3 || len(resp.Items) != 3 {
		t.Fatalf("子级分组数 = %d, 期望 3", resp.Count)
	}
	if resp.Items[0].Key != "/lib1/照片/原图" || resp.Items[0].Bytes != 2000 {
		t.Errorf("第一项不符: %#v", resp.Items[0])
	}
	if resp.Items[1].Key != "/lib1/照片/2024" || resp.Items[1].Bytes != 1500 {
		t.Errorf("第二项不符: %#v", resp.Items[1])
	}
	if resp.Items[2].Key != "/lib1/照片" || resp.Items[2].Bytes != 300 || resp.Items[2].Name != "本目录文件" {
		t.Errorf("本目录文件分组不符: %#v", resp.Items[2])
	}
}

func TestStorageBreakdownChildLevelRejectsUnknownLib(t *testing.T) {
	s, ix := newOverviewTestServer(t)
	seedBreakdownRows(t, ix, "lib1", []breakdownSeedRow{{"/lib1/a.mp4", 1, "video"}})

	rec := httptest.NewRecorder()
	s.handleStorageBreakdown(rec, httptest.NewRequest(http.MethodGet, "/api/storage/breakdown?path="+
		url.QueryEscape("/nosuch/dir"), nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("状态码 = %d, 期望 404", rec.Code)
	}
}

func TestStorageBreakdownLimit(t *testing.T) {
	s, ix := newOverviewTestServer(t)
	seedBreakdownRows(t, ix, "lib1", []breakdownSeedRow{
		{"/lib1/a/1.bin", 10, "other"},
		{"/lib1/b/1.bin", 20, "other"},
		{"/lib1/c/1.bin", 30, "other"},
	})

	resp := queryBreakdown(t, s, "group=dir&limit=2")
	if resp.Count != 3 {
		t.Fatalf("count = %d, 期望 3(不受 limit 影响)", resp.Count)
	}
	if len(resp.Items) != 2 || resp.Items[0].Bytes != 30 {
		t.Fatalf("limit 未生效: %#v", resp.Items)
	}
}
