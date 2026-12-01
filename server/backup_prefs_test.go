package main

import (
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestBackupPrefsRoundTrip(t *testing.T) {
	dir := t.TempDir()
	s := &Server{backupPrefs: newBackupPrefsStore(dir)}

	body := `{"dir":"/lib2/相册备份","addKeys":["a.jpg|10|1","a.jpg|10|1","b.jpg|20|2"],"lastTs":1700000000}`
	rec := httptest.NewRecorder()
	s.handleBackupPrefsSet(rec, httptest.NewRequest("POST", "/api/backup/prefs", strings.NewReader(body)))
	if rec.Code != 200 {
		t.Fatalf("写入失败: %d %s", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	s.handleBackupPrefsGet(rec, httptest.NewRequest("GET", "/api/backup/prefs", nil))
	var got struct {
		Dir    string   `json:"dir"`
		Keys   []string `json:"keys"`
		LastTs int64    `json:"lastTs"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("解析响应失败: %v", err)
	}
	if got.Dir != "/lib2/相册备份" || len(got.Keys) != 2 || got.LastTs != 1700000000 {
		t.Fatalf("恢复结果不正确: %+v", got)
	}

	// 重新加载文件:模拟服务端重启 / App 重装后仍能恢复。
	s2 := &Server{backupPrefs: newBackupPrefsStore(dir)}
	p := s2.backupPrefs.get("guest")
	if p.Dir != "/lib2/相册备份" || len(p.Keys) != 2 {
		t.Fatalf("持久化未生效: %+v", p)
	}
}

func TestBackupPrefsRejectsBadDir(t *testing.T) {
	s := &Server{backupPrefs: newBackupPrefsStore(t.TempDir())}
	rec := httptest.NewRecorder()
	s.handleBackupPrefsSet(rec, httptest.NewRequest(
		"POST", "/api/backup/prefs", strings.NewReader(`{"dir":"../../etc"}`)))
	if rec.Code != 400 {
		t.Fatalf("非法目录应被拒绝,实际 %d", rec.Code)
	}
}
