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
//  音乐自定义歌单
//
//  每个账号一份歌单(只存路径引用,不复制文件),落盘 DataDir/playlists.json。
//  写入用「临时文件 + rename」原子替换,避免断电/崩溃留下半截 JSON。
//  管理接口在 server/routes.go 注册,权限在 server/api.go 的 authorize 放行
//  所有登录角色(各人只动自己的歌单)。
// ============================================================

// playlistItem 是歌单里的一首曲目:只记路径与展示信息。
// size/modTime 由前端补,服务端不依赖它们做判断。
type playlistItem struct {
	Path    string `json:"path"`
	Name    string `json:"name"`
	Size    int64  `json:"size,omitempty"`
	ModTime int64  `json:"modTime,omitempty"`
}

// playlist 是一个歌单:名字 + 曲目列表。
type playlist struct {
	ID        string         `json:"id"`
	Name      string         `json:"name"`
	Items     []playlistItem `json:"items"`
	CreatedAt int64          `json:"createdAt"`
	UpdatedAt int64          `json:"updatedAt"`
}

// playlistsDoc 是 playlists.json 的落盘结构:按用户名分组。
type playlistsDoc struct {
	Playlists map[string][]playlist `json:"playlists"`
}

// playlistStore 按账号保存歌单,落盘 DataDir/playlists.json。
type playlistStore struct {
	mu     sync.Mutex
	byUser map[string][]playlist
	path   string
}

func newPlaylistStore(dataDir string) *playlistStore {
	st := &playlistStore{
		byUser: map[string][]playlist{},
		path:   filepath.Join(dataDir, "playlists.json"),
	}
	if raw, err := os.ReadFile(st.path); err == nil {
		var doc playlistsDoc
		if json.Unmarshal(raw, &doc) == nil && doc.Playlists != nil {
			st.byUser = doc.Playlists
		}
	}
	return st
}

// saveLocked 先写临时文件再原子替换(调用方需持有 mu)。
func (st *playlistStore) saveLocked() error {
	raw, err := json.MarshalIndent(playlistsDoc{Playlists: st.byUser}, "", "  ")
	if err != nil {
		return err
	}
	tmp := st.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, st.path)
}

// List 返回某账号的歌单副本(调用方拿到的可以随意改,不会影响存储)。
func (st *playlistStore) List(user string) []playlist {
	st.mu.Lock()
	defer st.mu.Unlock()
	src := st.byUser[user]
	out := make([]playlist, 0, len(src))
	for _, pl := range src {
		items := make([]playlistItem, len(pl.Items))
		copy(items, pl.Items)
		out = append(out, playlist{ID: pl.ID, Name: pl.Name, Items: items, CreatedAt: pl.CreatedAt, UpdatedAt: pl.UpdatedAt})
	}
	return out
}

// Create 新建一个歌单,返回落盘后的副本。
func (st *playlistStore) Create(user, name string, items []playlistItem) (playlist, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	now := time.Now().Unix()
	pl := playlist{
		ID:        "pl_" + randHex(6),
		Name:      name,
		Items:     append([]playlistItem{}, items...),
		CreatedAt: now,
		UpdatedAt: now,
	}
	st.byUser[user] = append(st.byUser[user], pl)
	if err := st.saveLocked(); err != nil {
		return playlist{}, err
	}
	return pl, nil
}

// Update 修改歌单的名字/曲目;歌单不存在或不属于该账号时返回 ok=false。
func (st *playlistStore) Update(user, id, name string, items []playlistItem, setName, setItems bool) (playlist, bool, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	list := st.byUser[user]
	for i := range list {
		if list[i].ID != id {
			continue
		}
		if setName {
			list[i].Name = name
		}
		if setItems {
			list[i].Items = append([]playlistItem{}, items...)
		}
		list[i].UpdatedAt = time.Now().Unix()
		if err := st.saveLocked(); err != nil {
			return playlist{}, false, err
		}
		return list[i], true, nil
	}
	return playlist{}, false, nil
}

// Delete 删除歌单(只删引用,不删文件)。
func (st *playlistStore) Delete(user, id string) bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	list := st.byUser[user]
	out := make([]playlist, 0, len(list))
	found := false
	for _, pl := range list {
		if pl.ID == id {
			found = true
			continue
		}
		out = append(out, pl)
	}
	if !found {
		return false
	}
	st.byUser[user] = out
	_ = st.saveLocked()
	return true
}

// playlistUserKey 返回歌单的隔离键;与播放进度一致:优先 UserID,退回用户名,
// 局域网开放模式(未登录)归入 guest。
func playlistUserKey(r *http.Request) string {
	return playbackUserKey(r)
}

// cleanPlaylistItems 去掉空路径的条目,并补上缺失的名字(用路径末段)。
func cleanPlaylistItems(items []playlistItem) []playlistItem {
	out := make([]playlistItem, 0, len(items))
	for _, it := range items {
		p := strings.TrimSpace(it.Path)
		if p == "" {
			continue
		}
		it.Path = p
		if strings.TrimSpace(it.Name) == "" {
			it.Name = BaseVirtual(p)
		}
		out = append(out, it)
	}
	return out
}

// handleMusicPlaylists GET /api/music/playlists — 列出当前账号的歌单。
func (s *Server) handleMusicPlaylistsList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"playlists": s.playlists.List(playlistUserKey(r))})
}

// handleMusicPlaylistsCreate POST /api/music/playlists {name, items?}
func (s *Server) handleMusicPlaylistsCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name  string         `json:"name"`
		Items []playlistItem `json:"items"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" {
		writeErr(w, 400, "歌单名不能为空")
		return
	}
	pl, err := s.playlists.Create(playlistUserKey(r), name, cleanPlaylistItems(req.Items))
	if err != nil {
		writeErr(w, 500, "保存歌单失败: "+err.Error())
		return
	}
	writeJSON(w, 200, pl)
}

// handleMusicPlaylistsUpdate PUT /api/music/playlists {id, name?, items?}
// 只更新传了的字段:name/items 缺省表示不动。
func (s *Server) handleMusicPlaylistsUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID    string         `json:"id"`
		Name  string         `json:"name"`
		Items []playlistItem `json:"items"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	id := strings.TrimSpace(req.ID)
	if id == "" {
		writeErr(w, 400, "缺少 id")
		return
	}
	// 用指针区分「没传这个字段」与「传了空值」。
	var namePtr *string
	if req.Name != "" {
		name := strings.TrimSpace(req.Name)
		namePtr = &name
	}
	var itemsPtr []playlistItem
	setItems := req.Items != nil
	if setItems {
		itemsPtr = cleanPlaylistItems(req.Items)
	}
	pl, ok, err := s.playlists.Update(playlistUserKey(r), id, derefString(namePtr), itemsPtr, namePtr != nil, setItems)
	if err != nil {
		writeErr(w, 500, "保存歌单失败: "+err.Error())
		return
	}
	if !ok {
		writeErr(w, 404, "歌单不存在")
		return
	}
	writeJSON(w, 200, pl)
}

// derefString 取指针指向的字符串(指针为 nil 时返回空串)。
func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// handleMusicPlaylistsDelete DELETE /api/music/playlists?id=pl_xxx
func (s *Server) handleMusicPlaylistsDelete(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		writeErr(w, 400, "缺少 id")
		return
	}
	if !s.playlists.Delete(playlistUserKey(r), id) {
		writeErr(w, 404, "歌单不存在")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": id})
}
