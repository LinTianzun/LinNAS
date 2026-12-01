package main

import (
	"encoding/json"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ============================================================
//  合集(Collection):按账号保存的「媒体收藏集」——用户挑选一批文件 / 文件夹加入,
//  便于在合集页整集连续观看。数据落盘 DataDir/collections.json,按用户名隔离,
//  多设备通过同一账号同步。合集条目的 vpath 解析为可观看媒体时绕过 MediaHide
//  (合集是显式选择,优先级高于「不在媒体库展示」)。
// ============================================================

// storeErr 携带 HTTP 状态码的业务错误,供 writeStoreErr 统一映射响应。
type storeErr struct {
	status int
	msg    string
}

func (e *storeErr) Error() string { return e.msg }

func errBadReq(msg string) error  { return &storeErr{status: 400, msg: msg} }
func errNotFound(msg string) error { return &storeErr{status: 404, msg: msg} }

func writeStoreErr(w http.ResponseWriter, err error) {
	if se, ok := err.(*storeErr); ok {
		writeErr(w, se.status, se.msg)
		return
	}
	writeErr(w, 500, err.Error())
}

const (
	collectionMaxPerUser = 200
	collectionMaxEntries = 5000
	collectionMaxName    = 100
	collectionMaxVPath   = 4096
)

// collectionEntry 是合集里的一条:可以是文件或目录(vpath)。
type collectionEntry struct {
	VPath   string `json:"vpath"`
	Name    string `json:"name"`
	IsDir   bool   `json:"isDir"`
	AddedAt int64  `json:"addedAt"`
}

// collection 是一个合集。
type collection struct {
	ID        string            `json:"id"`
	Name      string            `json:"name"`
	CreatedAt int64             `json:"createdAt"`
	UpdatedAt int64             `json:"updatedAt"`
	Entries   []collectionEntry `json:"entries"`
}

// collectionDoc 是 collections.json 的落盘结构。
type collectionDoc struct {
	Users map[string][]collection `json:"users"`
}

// collectionStore 按账号保存合集,落盘 DataDir/collections.json。
type collectionStore struct {
	mu    sync.Mutex
	users map[string][]collection
	path  string
}

func newCollectionStore(dataDir string) *collectionStore {
	st := &collectionStore{
		users: map[string][]collection{},
		path:  filepath.Join(dataDir, "collections.json"),
	}
	if raw, err := os.ReadFile(st.path); err == nil {
		var doc collectionDoc
		if json.Unmarshal(raw, &doc) == nil && doc.Users != nil {
			st.users = doc.Users
		}
	}
	return st
}

// saveLocked 先写临时文件再原子替换(调用方需持有 mu)。
func (cs *collectionStore) saveLocked() error {
	raw, err := json.MarshalIndent(collectionDoc{Users: cs.users}, "", "  ")
	if err != nil {
		return err
	}
	tmp := cs.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, cs.path)
}

// cloneCollection 返回一份深拷贝,避免调用方修改内部状态。
// Entries 始终返回非 nil 切片:否则空合集会被 JSON 序列化成 null,
// 前端读取 entries.length 时直接抛错导致整页空白。
func cloneCollection(c collection) collection {
	out := c
	out.Entries = make([]collectionEntry, len(c.Entries))
	copy(out.Entries, c.Entries)
	return out
}

func (cs *collectionStore) existsLocked(user, id string) bool {
	for _, c := range cs.users[user] {
		if c.ID == id {
			return true
		}
	}
	return false
}

func (cs *collectionStore) genID(user string) string {
	for i := 0; i < 20; i++ {
		id := "c" + strconv.FormatInt(time.Now().UnixNano()+int64(i), 36)
		if !cs.existsLocked(user, id) {
			return id
		}
	}
	return "c" + strconv.FormatInt(time.Now().UnixNano(), 36) + strconv.Itoa(rand.Intn(10000))
}

func (cs *collectionStore) idxLocked(user, id string) int {
	for i := range cs.users[user] {
		if cs.users[user][i].ID == id {
			return i
		}
	}
	return -1
}

// list 返回当前账号的合集(按更新时间倒序)的深拷贝。
func (cs *collectionStore) list(user string) []collection {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	out := make([]collection, 0, len(cs.users[user]))
	for _, c := range cs.users[user] {
		out = append(out, cloneCollection(c))
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out
}

func (cs *collectionStore) get(user, id string) (collection, bool) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if i := cs.idxLocked(user, id); i >= 0 {
		return cloneCollection(cs.users[user][i]), true
	}
	return collection{}, false
}

func (cs *collectionStore) create(user, name string) (collection, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return collection{}, errBadReq("合集名称不能为空")
	}
	if len([]rune(name)) > collectionMaxName {
		return collection{}, errBadReq("合集名称过长")
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	if len(cs.users[user]) >= collectionMaxPerUser {
		return collection{}, errBadReq("合集数量已达上限")
	}
	now := time.Now().UnixMilli()
	c := collection{
		ID:        cs.genID(user),
		Name:      name,
		CreatedAt: now,
		UpdatedAt: now,
		Entries:   []collectionEntry{},
	}
	cs.users[user] = append(cs.users[user], c)
	if err := cs.saveLocked(); err != nil {
		return collection{}, err
	}
	return cloneCollection(c), nil
}

func (cs *collectionStore) rename(user, id, name string) (collection, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return collection{}, errBadReq("合集名称不能为空")
	}
	if len([]rune(name)) > collectionMaxName {
		return collection{}, errBadReq("合集名称过长")
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	i := cs.idxLocked(user, id)
	if i < 0 {
		return collection{}, errNotFound("合集不存在")
	}
	cs.users[user][i].Name = name
	cs.users[user][i].UpdatedAt = time.Now().UnixMilli()
	if err := cs.saveLocked(); err != nil {
		return collection{}, err
	}
	return cloneCollection(cs.users[user][i]), nil
}

func (cs *collectionStore) remove(user, id string) error {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	i := cs.idxLocked(user, id)
	if i < 0 {
		return errNotFound("合集不存在")
	}
	cs.users[user] = append(cs.users[user][:i], cs.users[user][i+1:]...)
	return cs.saveLocked()
}

// addEntries 追加条目(按 vpath 去重),超过上限返回错误且不写入。
func (cs *collectionStore) addEntries(user, id string, entries []collectionEntry) (collection, error) {
	if len(entries) == 0 {
		c, ok := cs.get(user, id)
		if !ok {
			return collection{}, errNotFound("合集不存在")
		}
		return c, nil
	}
	cs.mu.Lock()
	defer cs.mu.Unlock()
	i := cs.idxLocked(user, id)
	if i < 0 {
		return collection{}, errNotFound("合集不存在")
	}
	col := &cs.users[user][i]
	seen := make(map[string]bool, len(col.Entries))
	for _, e := range col.Entries {
		seen[e.VPath] = true
	}
	for _, e := range entries {
		if e.VPath == "" || seen[e.VPath] {
			continue
		}
		if len(col.Entries) >= collectionMaxEntries {
			return collection{}, errBadReq("合集条目已达上限")
		}
		col.Entries = append(col.Entries, collectionEntry{
			VPath:   e.VPath,
			Name:    e.Name,
			IsDir:   e.IsDir,
			AddedAt: time.Now().UnixMilli(),
		})
		seen[e.VPath] = true
	}
	col.UpdatedAt = time.Now().UnixMilli()
	if err := cs.saveLocked(); err != nil {
		return collection{}, err
	}
	return cloneCollection(*col), nil
}

func (cs *collectionStore) removeEntries(user, id string, vpaths []string) (collection, error) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	i := cs.idxLocked(user, id)
	if i < 0 {
		return collection{}, errNotFound("合集不存在")
	}
	col := &cs.users[user][i]
	rm := make(map[string]bool, len(vpaths))
	for _, p := range vpaths {
		rm[strings.TrimSpace(p)] = true
	}
	kept := col.Entries[:0]
	for _, e := range col.Entries {
		if !rm[e.VPath] {
			kept = append(kept, e)
		}
	}
	col.Entries = kept
	col.UpdatedAt = time.Now().UnixMilli()
	if err := cs.saveLocked(); err != nil {
		return collection{}, err
	}
	return cloneCollection(*col), nil
}

// entryVPaths 返回某合集所有条目的 vpath(用于媒体解析)。
func (cs *collectionStore) entryVPaths(user, id string) ([]string, bool) {
	cs.mu.Lock()
	defer cs.mu.Unlock()
	i := cs.idxLocked(user, id)
	if i < 0 {
		return nil, false
	}
	out := make([]string, 0, len(cs.users[user][i].Entries))
	for _, e := range cs.users[user][i].Entries {
		out = append(out, e.VPath)
	}
	return out, true
}

// validCollectionVPath 校验虚拟路径(同播放进度的规则)。
func validCollectionVPath(vpath string) bool {
	return vpath != "" && len(vpath) <= collectionMaxVPath &&
		strings.HasPrefix(vpath, "/") && !strings.Contains(vpath, "..")
}

// ---- HTTP handlers ----

// collectionUserKey 复用播放进度的按账号隔离键(id:userId / name:username / guest)。
func collectionUserKey(r *http.Request) string { return playbackUserKey(r) }

// GET /api/collections 返回当前账号的合集列表。
func (s *Server) handleCollectionsList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"items": s.collections.list(collectionUserKey(r))})
}

// POST /api/collections {name} 新建合集。
func (s *Server) handleCollectionsCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	c, err := s.collections.create(collectionUserKey(r), req.Name)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, 200, c)
}

// POST /api/collections/update {id,name} 重命名合集。
func (s *Server) handleCollectionsUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	c, err := s.collections.rename(collectionUserKey(r), req.ID, req.Name)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, 200, c)
}

// POST /api/collections/delete {id} 删除合集。
func (s *Server) handleCollectionsDelete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if err := s.collections.remove(collectionUserKey(r), req.ID); err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// POST /api/collections/entries {id, entries:[{vpath}]} 向合集追加条目。
// 服务端会解析 vpath 是否属于存储库、且不在保险箱 / 排除 / 回收站中。
func (s *Server) handleCollectionsEntriesAdd(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID      string `json:"id"`
		Entries []struct {
			VPath string `json:"vpath"`
		} `json:"entries"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	user := collectionUserKey(r)
	if _, ok := s.collections.get(user, req.ID); !ok {
		writeErr(w, 404, "合集不存在")
		return
	}
	var valid []collectionEntry
	for _, e := range req.Entries {
		vp := strings.TrimSpace(e.VPath)
		if !validCollectionVPath(vp) {
			continue
		}
		lib, abs, err := s.cfg.Resolve(vp)
		if err != nil {
			continue
		}
		if s.inVault(abs) || s.excluded(lib, abs) || s.inTrash(abs) {
			continue
		}
		isDir := false
		if st, serr := os.Stat(abs); serr == nil {
			isDir = st.IsDir()
		}
		valid = append(valid, collectionEntry{VPath: vp, Name: BaseVirtual(vp), IsDir: isDir})
	}
	c, err := s.collections.addEntries(user, req.ID, valid)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, 200, c)
}

// POST /api/collections/entries/remove {id, vpaths:[]} 从合集移除条目。
func (s *Server) handleCollectionsEntriesRemove(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID     string   `json:"id"`
		VPaths []string `json:"vpaths"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	c, err := s.collections.removeEntries(collectionUserKey(r), req.ID, req.VPaths)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, 200, c)
}

// GET /api/collections/media?id=...&type=video&sort=&offset=&limit=
// 解析合集条目为可观看媒体列表(绕过 MediaHide)。
func (s *Server) handleCollectionsMedia(w http.ResponseWriter, r *http.Request) {
	if s.index == nil {
		writeErr(w, 503, "索引未启用")
		return
	}
	id := r.URL.Query().Get("id")
	if id == "" {
		writeErr(w, 400, "缺少 id")
		return
	}
	kind := r.URL.Query().Get("type")
	if kind == "" {
		kind = "video"
	}
	sortBy := r.URL.Query().Get("sort")
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	vpaths, ok := s.collections.entryVPaths(collectionUserKey(r), id)
	if !ok {
		writeErr(w, 404, "合集不存在")
		return
	}
	hits, err := s.index.MediaUnderPaths(kind, vpaths, sortBy, offset, limit)
	if err != nil {
		writeErr(w, 500, "查询失败: "+err.Error())
		return
	}
	writeJSON(w, 200, s.filterHits(hits))
}
