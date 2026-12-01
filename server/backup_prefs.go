package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// ============================================================
//  相册备份偏好(按账号保存):备份目录 + 已备份文件指纹。
//  以前这两项只存在 Android 本机 SharedPreferences,重装/换机后
//  目录会退回默认值、指纹清空导致整库重传;改由服务端按账号持久化,
//  手机端启动备份时先从服务端恢复。
// ============================================================

const (
	backupMaxKeys   = 20000
	backupMaxDirLen = 1024
	backupMaxKeyLen = 512
)

type backupUserPrefs struct {
	Dir     string   `json:"dir,omitempty"`
	Keys    []string `json:"keys,omitempty"`
	LastTs  int64    `json:"lastTs,omitempty"`
	Updated int64    `json:"updated"`
}

type backupPrefsDoc struct {
	Users map[string]backupUserPrefs `json:"users"`
}

type backupPrefsStore struct {
	mu    sync.Mutex
	users map[string]backupUserPrefs
	path  string
}

func newBackupPrefsStore(dataDir string) *backupPrefsStore {
	st := &backupPrefsStore{
		users: map[string]backupUserPrefs{},
		path:  filepath.Join(dataDir, "backup_prefs.json"),
	}
	if raw, err := os.ReadFile(st.path); err == nil {
		var doc backupPrefsDoc
		if json.Unmarshal(raw, &doc) == nil && doc.Users != nil {
			st.users = doc.Users
		}
	}
	return st
}

func (b *backupPrefsStore) saveLocked() {
	raw, err := json.MarshalIndent(backupPrefsDoc{Users: b.users}, "", "  ")
	if err != nil {
		return
	}
	tmp := b.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, b.path)
}

func (b *backupPrefsStore) get(user string) backupUserPrefs {
	b.mu.Lock()
	defer b.mu.Unlock()
	p := b.users[user]
	p.Keys = append([]string(nil), p.Keys...)
	return p
}

// set 更新目录与指纹;dir 为 nil 表示不改目录,addKeys 追加,clearKeys 清空。
func (b *backupPrefsStore) set(user string, dir *string, addKeys []string, clearKeys bool, lastTs *int64) backupUserPrefs {
	b.mu.Lock()
	defer b.mu.Unlock()
	p := b.users[user]
	if clearKeys {
		p.Keys = nil
	}
	if dir != nil {
		p.Dir = *dir
	}
	if lastTs != nil && *lastTs > p.LastTs {
		p.LastTs = *lastTs
	}
	seen := make(map[string]bool, len(p.Keys)+len(addKeys))
	keys := make([]string, 0, len(p.Keys)+len(addKeys))
	for _, k := range p.Keys {
		if k == "" || seen[k] {
			continue
		}
		seen[k] = true
		keys = append(keys, k)
	}
	for _, k := range addKeys {
		k = strings.TrimSpace(k)
		if k == "" || len(k) > backupMaxKeyLen || seen[k] {
			continue
		}
		seen[k] = true
		keys = append(keys, k)
	}
	if len(keys) > backupMaxKeys {
		keys = keys[len(keys)-backupMaxKeys:]
	}
	p.Keys = keys
	p.Updated = time.Now().Unix()
	b.users[user] = p
	b.saveLocked()
	out := p
	out.Keys = append([]string(nil), p.Keys...)
	return out
}

func validBackupDir(dir string) bool {
	if dir == "" {
		return true
	}
	return len(dir) <= backupMaxDirLen && strings.HasPrefix(dir, "/") && !strings.Contains(dir, "..")
}

// GET /api/backup/prefs — 当前账号的备份目录与已备份指纹。
func (s *Server) handleBackupPrefsGet(w http.ResponseWriter, r *http.Request) {
	p := s.backupPrefs.get(playbackUserKey(r))
	writeJSON(w, http.StatusOK, map[string]any{
		"dir": p.Dir, "keys": p.Keys, "lastTs": p.LastTs, "updated": p.Updated,
	})
}

// POST /api/backup/prefs {dir?, addKeys?, clearKeys?} — 更新备份偏好。
func (s *Server) handleBackupPrefsSet(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Dir       *string  `json:"dir"`
		AddKeys   []string `json:"addKeys"`
		ClearKeys bool     `json:"clearKeys"`
		LastTs    *int64   `json:"lastTs"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	if req.Dir != nil && !validBackupDir(*req.Dir) {
		writeErr(w, http.StatusBadRequest, "备份目录不合法")
		return
	}
	p := s.backupPrefs.set(playbackUserKey(r), req.Dir, req.AddKeys, req.ClearKeys, req.LastTs)
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "dir": p.Dir, "count": len(p.Keys), "lastTs": p.LastTs, "updated": p.Updated,
	})
}
