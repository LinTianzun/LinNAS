package main

import (
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ============================================================
//  上传收集箱:只上传、不浏览的收集入口
//  - 创建者指定目标存储库目录与限制(有效期 / 文件数 / 单文件大小 / 扩展名),
//    可选密码;外人通过 /c/{id} 免登录上传。
//  - 上传先落在 DataDir/inbox/<id>/ 待审核,创建者审核后再归档到目标目录。
//  - 复用现有审计与索引更新;上传内容不进入普通浏览、不暴露下载。
// ============================================================

const (
	// inboxDefaultExpireHours 默认有效期(小时)。
	inboxDefaultExpireHours = 72
	// inboxMaxExpireHours 有效期上限(一年)。
	inboxMaxExpireHours = 24 * 365
	// inboxDefaultMaxFiles 默认最多接收文件数。
	inboxDefaultMaxFiles = 50
	// inboxMaxFilesLimit 文件数上限。
	inboxMaxFilesLimit = 200
	// inboxDefaultMaxFileMB 默认单文件上限(MB)。
	inboxDefaultMaxFileMB = 512
	// inboxMaxFileMBLimit 单文件上限(MB)。
	inboxMaxFileMBLimit = 10240
	// inboxMaxPendingBytes 单个收集箱待审核目录大小上限(32 GiB),防御匿名刷盘。
	inboxMaxPendingBytes int64 = 32 << 30
)

// Inbox 是一个上传收集箱。
type Inbox struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	TargetVPath string `json:"targetVpath"`
	CreatedBy   string `json:"createdBy"`
	CreatedAt   int64  `json:"createdAt"`
	ExpiresAt   int64  `json:"expiresAt"` // 0 = 永久
	MaxFiles    int    `json:"maxFiles"`  // 0 = 不限
	MaxFileMB   int64  `json:"maxFileMb"` // 0 = 不限
	// AllowedExts 允许的扩展名(小写、不含点);空 = 允许任意类型。
	AllowedExts  []string `json:"allowedExts"`
	PasswordSalt string   `json:"passwordSalt,omitempty"`
	PasswordHash string   `json:"passwordHash,omitempty"`
	Disabled     bool     `json:"disabled,omitempty"`
	// Received 是累计接收的文件数;LastUploadAt 是最近一次上传时间。
	Received     int   `json:"received"`
	LastUploadAt int64 `json:"lastUploadAt,omitempty"`
}

// checkPw 校验收集箱密码(未设置密码时恒为真)。
func (ib *Inbox) checkPw(pw string) bool {
	if ib.PasswordHash == "" {
		return true
	}
	key := pbkdf2Key([]byte(pw), []byte(ib.PasswordSalt), 120000, 32)
	return subtleEqual(hex.EncodeToString(key), ib.PasswordHash)
}

func (ib *Inbox) expired(now time.Time) bool {
	return ib.ExpiresAt > 0 && now.Unix() > ib.ExpiresAt
}

type inboxDoc struct {
	Inboxes []Inbox `json:"inboxes"`
}

// inboxStore 保存收集箱元数据(DataDir/inbox.json)与待审核文件目录(DataDir/inbox/<id>)。
type inboxStore struct {
	mu    sync.Mutex
	items []Inbox
	path  string
	root  string
}

func newInboxStore(dataDir string) *inboxStore {
	st := &inboxStore{
		path: filepath.Join(dataDir, "inbox.json"),
		root: filepath.Join(dataDir, "inbox"),
	}
	if raw, err := os.ReadFile(st.path); err == nil {
		var doc inboxDoc
		if json.Unmarshal(raw, &doc) == nil {
			st.items = doc.Inboxes
		}
	}
	return st
}

func (st *inboxStore) saveLocked() error {
	raw, err := json.MarshalIndent(inboxDoc{Inboxes: st.items}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(st.path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(st.path, raw, 0o600)
}

// stagingDir 返回某个收集箱的待审核文件目录。
func (st *inboxStore) stagingDir(id string) string {
	return filepath.Join(st.root, id)
}

func (st *inboxStore) Add(ib Inbox) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.items = append(st.items, ib)
	return st.saveLocked()
}

// Get 返回收集箱副本(不存在返回 nil)。
func (st *inboxStore) Get(id string) *Inbox {
	st.mu.Lock()
	defer st.mu.Unlock()
	for i := range st.items {
		if st.items[i].ID == id {
			cp := st.items[i]
			return &cp
		}
	}
	return nil
}

// List 返回全部收集箱副本。
func (st *inboxStore) List() []Inbox {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := make([]Inbox, len(st.items))
	copy(out, st.items)
	return out
}

// RecordUpload 累加接收文件数与最近上传时间。
func (st *inboxStore) RecordUpload(id string, n int) {
	if n <= 0 {
		return
	}
	st.mu.Lock()
	defer st.mu.Unlock()
	for i := range st.items {
		if st.items[i].ID != id {
			continue
		}
		st.items[i].Received += n
		st.items[i].LastUploadAt = time.Now().Unix()
		_ = st.saveLocked()
		return
	}
}

// Delete 删除收集箱及其待审核文件(返回是否找到)。
func (st *inboxStore) Delete(id string) bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := st.items[:0]
	found := false
	for _, ib := range st.items {
		if ib.ID == id {
			found = true
			continue
		}
		out = append(out, ib)
	}
	st.items = out
	if found {
		_ = st.saveLocked()
		_ = os.RemoveAll(st.stagingDir(id))
	}
	return found
}

// purgeExpired 删除已过期的收集箱及其待审核文件,返回清理数量。
func (st *inboxStore) purgeExpired(now time.Time) int {
	st.mu.Lock()
	defer st.mu.Unlock()
	kept := st.items[:0]
	removed := 0
	for _, ib := range st.items {
		if ib.expired(now) {
			_ = os.RemoveAll(st.stagingDir(ib.ID))
			removed++
			continue
		}
		kept = append(kept, ib)
	}
	st.items = kept
	if removed > 0 {
		_ = st.saveLocked()
	}
	return removed
}

// inboxFile 是待审核文件的一条摘要。
type inboxFile struct {
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"modTime"`
}

// listInboxFiles 列出待审核目录中的文件(忽略子目录)。
func listInboxFiles(dir string) []inboxFile {
	out := []inboxFile{}
	des, err := os.ReadDir(dir)
	if err != nil {
		return out
	}
	for _, de := range des {
		if de.IsDir() {
			continue
		}
		info, ierr := de.Info()
		if ierr != nil {
			continue
		}
		out = append(out, inboxFile{Name: de.Name(), Size: info.Size(), ModTime: info.ModTime().Unix()})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// inboxPendingBytes 汇总待审核目录总字节。
func inboxPendingBytes(files []inboxFile) int64 {
	var n int64
	for _, f := range files {
		n += f.Size
	}
	return n
}

// normalizeInboxExts 归一化扩展名:去空格、去前导点、转小写、去非法字符。
func normalizeInboxExts(in []string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, raw := range in {
		for _, part := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || r == ';' || r == ' ' }) {
			ext := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(part), "."))
			if ext == "" || len(ext) > 12 {
				continue
			}
			ok := true
			for _, c := range ext {
				if !(c >= 'a' && c <= 'z') && !(c >= '0' && c <= '9') {
					ok = false
					break
				}
			}
			if !ok || seen[ext] {
				continue
			}
			seen[ext] = true
			out = append(out, ext)
		}
	}
	return out
}

func inboxExtAllowed(exts []string, name string) bool {
	if len(exts) == 0 {
		return true
	}
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
	for _, e := range exts {
		if e == ext {
			return true
		}
	}
	return false
}

// inboxSafeBaseName 归一化上传文件名:去掉路径部分并校验。
func inboxSafeBaseName(raw string) (string, bool) {
	name := filepath.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	if name == "" || name == "." || name == ".." || !SafeName(name) {
		return "", false
	}
	for _, r := range name {
		if r < 0x20 {
			return "", false
		}
	}
	return name, true
}

// ============================================================
//  管理端接口(需登录)
// ============================================================

// handleInboxCreate POST /api/inbox — 创建收集箱。
func (s *Server) handleInboxCreate(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil || s.cfg == nil {
		writeErr(w, 503, "收集箱未启用")
		return
	}
	var req struct {
		Name         string   `json:"name"`
		TargetVPath  string   `json:"targetVpath"`
		ExpiresHours int      `json:"expiresHours"`
		MaxFiles     int      `json:"maxFiles"`
		MaxFileMB    int64    `json:"maxFileMb"`
		AllowedExts  []string `json:"allowedExts"`
		Password     string   `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	target := strings.TrimSpace(req.TargetVPath)
	if target == "" {
		writeErr(w, 400, "请选择归档目标目录")
		return
	}
	lib, abs, err := s.cfg.Resolve(target)
	if err != nil {
		writeErr(w, 400, "目标目录无效: " + err.Error())
		return
	}
	if s.inVault(abs) {
		writeErr(w, 403, "不能收集到保险箱目录")
		return
	}
	if s.excluded(lib, abs) {
		writeErr(w, 403, "该目录已被排除")
		return
	}
	if lib.ReadOnly {
		writeErr(w, 403, "目标存储库为只读")
		return
	}
	if info, serr := os.Stat(abs); serr != nil || !info.IsDir() {
		writeErr(w, 404, "目标目录不存在")
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" {
		name = "上传收集箱"
	}
	if len([]rune(name)) > 60 {
		name = string([]rune(name)[:60])
	}
	expireHours := req.ExpiresHours
	if expireHours <= 0 {
		expireHours = inboxDefaultExpireHours
	}
	if expireHours > inboxMaxExpireHours {
		expireHours = inboxMaxExpireHours
	}
	maxFiles := req.MaxFiles
	if maxFiles <= 0 {
		maxFiles = inboxDefaultMaxFiles
	}
	if maxFiles > inboxMaxFilesLimit {
		maxFiles = inboxMaxFilesLimit
	}
	maxFileMB := req.MaxFileMB
	if maxFileMB <= 0 {
		maxFileMB = inboxDefaultMaxFileMB
	}
	if maxFileMB > inboxMaxFileMBLimit {
		maxFileMB = inboxMaxFileMBLimit
	}

	id := randHex(6)
	for s.inbox.Get(id) != nil {
		id = randHex(6)
	}
	ib := Inbox{
		ID: id, Name: name, TargetVPath: target, CreatedBy: currentUserName(r),
		CreatedAt: time.Now().Unix(), ExpiresAt: time.Now().Unix() + int64(expireHours)*3600,
		MaxFiles: maxFiles, MaxFileMB: maxFileMB,
		AllowedExts: normalizeInboxExts(req.AllowedExts),
	}
	if strings.TrimSpace(req.Password) != "" {
		ib.PasswordSalt, ib.PasswordHash = hashPassword(req.Password)
	}
	if err := os.MkdirAll(s.inbox.stagingDir(id), 0o755); err != nil {
		writeErr(w, 500, "创建收集箱目录失败: " + err.Error())
		return
	}
	if err := s.inbox.Add(ib); err != nil {
		_ = os.RemoveAll(s.inbox.stagingDir(id))
		writeErr(w, 500, "保存收集箱失败: " + err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{
		"id": ib.ID, "name": ib.Name, "url": "/c/" + ib.ID, "targetVpath": ib.TargetVPath,
		"expiresAt": ib.ExpiresAt, "maxFiles": ib.MaxFiles, "maxFileMb": ib.MaxFileMB,
		"allowedExts": ib.AllowedExts, "hasPassword": ib.PasswordHash != "",
	})
}

// inboxView 是管理端列表里的一项(带待审核文件,不含密码哈希)。
type inboxView struct {
	ID           string      `json:"id"`
	Name         string      `json:"name"`
	TargetVPath  string      `json:"targetVpath"`
	TargetName   string      `json:"targetName,omitempty"`
	CreatedBy    string      `json:"createdBy"`
	CreatedAt    int64       `json:"createdAt"`
	ExpiresAt    int64       `json:"expiresAt"`
	MaxFiles     int         `json:"maxFiles"`
	MaxFileMB    int64       `json:"maxFileMb"`
	AllowedExts  []string    `json:"allowedExts"`
	HasPassword  bool        `json:"hasPassword"`
	Received     int         `json:"received"`
	LastUploadAt int64       `json:"lastUploadAt,omitempty"`
	Pending      []inboxFile `json:"pending"`
	PendingBytes int64       `json:"pendingBytes"`
}

// handleInboxList GET /api/inbox — 列出收集箱(非管理员只看自己创建的)。
func (s *Server) handleInboxList(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil {
		writeJSON(w, 200, map[string]any{"items": []inboxView{}})
		return
	}
	s.inbox.purgeExpired(time.Now())
	u := userFrom(r)
	admin := u != nil && u.Role == "admin"
	user := currentUserName(r)
	items := []inboxView{}
	for _, ib := range s.inbox.List() {
		if !admin && ib.CreatedBy != user {
			continue
		}
		files := listInboxFiles(s.inbox.stagingDir(ib.ID))
		items = append(items, inboxView{
			ID: ib.ID, Name: ib.Name, TargetVPath: ib.TargetVPath, TargetName: BaseVirtual(ib.TargetVPath),
			CreatedBy: ib.CreatedBy, CreatedAt: ib.CreatedAt, ExpiresAt: ib.ExpiresAt,
			MaxFiles: ib.MaxFiles, MaxFileMB: ib.MaxFileMB, AllowedExts: ib.AllowedExts,
			HasPassword: ib.PasswordHash != "", Received: ib.Received, LastUploadAt: ib.LastUploadAt,
			Pending: files, PendingBytes: inboxPendingBytes(files),
		})
	}
	writeJSON(w, 200, map[string]any{"items": items})
}

// inboxOwned 检查当前用户是否有权管理该收集箱(管理员或创建者)。
// 单机无登录模式(未设口令且没有多用户)没有请求身份,视为本机所有者。
func (s *Server) inboxOwned(r *http.Request, ib *Inbox) bool {
	if s.cfg != nil && s.cfg.Token == "" && (s.auth == nil || !s.auth.MultiUser()) {
		return true
	}
	u := userFrom(r)
	if u != nil && u.Role == "admin" {
		return true
	}
	return ib != nil && u != nil && ib.CreatedBy == u.Username
}

// handleInboxDelete DELETE /api/inbox?id= — 删除收集箱与待审核文件。
func (s *Server) handleInboxDelete(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil {
		writeErr(w, 503, "收集箱未启用")
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	ib := s.inbox.Get(id)
	if ib == nil {
		writeErr(w, 404, "收集箱不存在")
		return
	}
	if !s.inboxOwned(r, ib) {
		writeErr(w, 403, "只能管理自己创建的收集箱")
		return
	}
	s.inbox.Delete(id)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// handleInboxDiscard POST /api/inbox/discard — 丢弃待审核文件。
func (s *Server) handleInboxDiscard(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil {
		writeErr(w, 503, "收集箱未启用")
		return
	}
	var req struct {
		ID    string   `json:"id"`
		Names []string `json:"names"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	ib := s.inbox.Get(req.ID)
	if ib == nil {
		writeErr(w, 404, "收集箱不存在")
		return
	}
	if !s.inboxOwned(r, ib) {
		writeErr(w, 403, "只能管理自己创建的收集箱")
		return
	}
	safe := 0
	for _, raw := range req.Names {
		name, ok := inboxSafeBaseName(raw)
		if !ok {
			continue
		}
		if err := os.Remove(filepath.Join(s.inbox.stagingDir(ib.ID), name)); err == nil {
			safe++
		}
	}
	writeJSON(w, 200, map[string]any{"ok": true, "removed": safe})
}

// inboxCopyVerified 把单个文件复制到 dst(临时文件 + 字节数校验 + 改名),用于跨盘归档。
func inboxCopyVerified(src, dst string) error {
	want, err := os.Stat(src)
	if err != nil {
		return err
	}
	tmp := dst + ".inboxtmp." + randHex(6)
	if cerr := copyFile(src, tmp, want.Mode()); cerr != nil {
		_ = os.Remove(tmp)
		return cerr
	}
	got, gerr := os.Stat(tmp)
	if gerr != nil || got.Size() != want.Size() {
		_ = os.Remove(tmp)
		return fmt.Errorf("复制校验失败: 源 %d 字节, 目标 %d 字节", want.Size(), got.Size())
	}
	if rerr := os.Rename(tmp, dst); rerr != nil {
		_ = os.Remove(tmp)
		return rerr
	}
	return nil
}

// handleInboxArchive POST /api/inbox/archive — 审核后归档到目标目录。
func (s *Server) handleInboxArchive(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil || s.cfg == nil {
		writeErr(w, 503, "收集箱未启用")
		return
	}
	var req struct {
		ID    string   `json:"id"`
		Names []string `json:"names"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if len(req.Names) == 0 {
		writeErr(w, 400, "请选择要归档的文件")
		return
	}
	ib := s.inbox.Get(req.ID)
	if ib == nil {
		writeErr(w, 404, "收集箱不存在")
		return
	}
	if !s.inboxOwned(r, ib) {
		writeErr(w, 403, "只能管理自己创建的收集箱")
		return
	}
	lib, destAbs, err := s.cfg.Resolve(ib.TargetVPath)
	if err != nil {
		writeErr(w, 400, "目标目录无效: " + err.Error())
		return
	}
	if s.inVault(destAbs) || s.excluded(lib, destAbs) || lib.ReadOnly {
		writeErr(w, 403, "目标目录不可写入")
		return
	}
	if info, serr := os.Stat(destAbs); serr != nil || !info.IsDir() {
		writeErr(w, 404, "目标目录不存在")
		return
	}

	staging := s.inbox.stagingDir(ib.ID)
	moved := 0
	errs := []string{}
	var changes []IndexChange
	for _, raw := range req.Names {
		name, ok := inboxSafeBaseName(raw)
		if !ok {
			errs = append(errs, raw+": 名称不合法")
			continue
		}
		src := filepath.Join(staging, name)
		info, serr := os.Stat(src)
		if serr != nil || info.IsDir() {
			errs = append(errs, name+": 文件不存在")
			continue
		}
		dst := filepath.Join(destAbs, name)
		if _, serr := os.Stat(dst); serr == nil {
			dst = filepath.Join(destAbs, uniqueName(destAbs, name))
		}
		if rerr := os.Rename(src, dst); rerr != nil {
			// 跨盘:先复制校验,再删除源文件。
			if cerr := inboxCopyVerified(src, dst); cerr != nil {
				errs = append(errs, name+": 归档失败 " + cerr.Error())
				continue
			}
			if rerr := os.Remove(src); rerr != nil {
				errs = append(errs, name+": 已复制但源文件删除失败")
				changes = append(changes, IndexChange{Add: VirtualPath(lib, dst)})
				moved++
				continue
			}
		}
		changes = append(changes, IndexChange{Add: VirtualPath(lib, dst)})
		moved++
	}
	if len(changes) > 0 {
		s.indexUpdate(changes...)
	}
	writeJSON(w, 200, map[string]any{"ok": moved > 0, "moved": moved, "errors": errs})
}

// ============================================================
//  公开接口(免登录,注册在更具体的路径上)
// ============================================================

// handleInboxPublicInfo GET /api/inbox/{id} — 收集箱公开信息(不含待审核文件)。
func (s *Server) handleInboxPublicInfo(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil {
		writeErr(w, 503, "收集箱未启用")
		return
	}
	ib := s.inbox.Get(r.PathValue("id"))
	if ib == nil {
		writeErr(w, 404, "收集箱不存在或已过期")
		return
	}
	if ib.Disabled {
		writeErr(w, 403, "收集箱已关闭")
		return
	}
	if ib.expired(time.Now()) {
		writeErr(w, 410, "收集箱已过期")
		return
	}
	if !ib.checkPw(r.URL.Query().Get("pw")) {
		writeJSON(w, 200, map[string]any{"needPassword": true, "name": ib.Name})
		return
	}
	writeJSON(w, 200, map[string]any{
		"name": ib.Name, "maxFiles": ib.MaxFiles, "maxFileMb": ib.MaxFileMB,
		"allowedExts": ib.AllowedExts, "expiresAt": ib.ExpiresAt, "received": ib.Received,
		"password": ib.PasswordHash != "",
	})
}

// handleInboxUpload POST /api/inbox/{id}/upload — 匿名上传(multipart/form-data)。
func (s *Server) handleInboxUpload(w http.ResponseWriter, r *http.Request) {
	if s.inbox == nil {
		writeErr(w, 503, "收集箱未启用")
		return
	}
	ib := s.inbox.Get(r.PathValue("id"))
	if ib == nil {
		writeErr(w, 404, "收集箱不存在或已过期")
		return
	}
	if ib.Disabled {
		writeErr(w, 403, "收集箱已关闭")
		return
	}
	if ib.expired(time.Now()) {
		writeErr(w, 410, "收集箱已过期")
		return
	}
	if !ib.checkPw(r.URL.Query().Get("pw")) {
		writeErr(w, 403, "需要密码")
		return
	}
	if ib.MaxFiles > 0 && ib.Received >= ib.MaxFiles {
		writeErr(w, 403, "已达到文件数上限")
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, 400, "请使用 multipart/form-data 上传")
		return
	}
	staging := s.inbox.stagingDir(ib.ID)
	if err := os.MkdirAll(staging, 0o755); err != nil {
		writeErr(w, 500, "创建收集目录失败")
		return
	}
	maxBytes := ib.MaxFileMB * 1024 * 1024
	remaining := 0
	if ib.MaxFiles > 0 {
		remaining = ib.MaxFiles - ib.Received
	}
	// 目录大小预算:超过上限后拒绝新文件,避免匿名上传把收集盘写满。
	budget := inboxMaxPendingBytes - inboxPendingBytes(listInboxFiles(staging))
	accepted := []string{}
	errs := []string{}
	for ib.MaxFiles == 0 || len(accepted) < remaining {
		part, perr := mr.NextPart()
		if perr == io.EOF {
			break
		}
		if perr != nil {
			errs = append(errs, "读取上传内容失败")
			break
		}
		name, ok := inboxSafeBaseName(part.FileName())
		if !ok {
			if strings.TrimSpace(part.FileName()) != "" {
				errs = append(errs, part.FileName()+": 名称不合法")
			}
			continue
		}
		if !inboxExtAllowed(ib.AllowedExts, name) {
			errs = append(errs, name+": 类型不允许")
			continue
		}
		finalName := name
		if _, serr := os.Stat(filepath.Join(staging, finalName)); serr == nil {
			finalName = uniqueName(staging, name)
		}
		f, ferr := os.OpenFile(filepath.Join(staging, finalName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if ferr != nil {
			errs = append(errs, name+": 写入失败")
			continue
		}
		// 单文件上限 + 剩余目录预算取较小值,至少保留 1 字节以便探测超限。
		limit := maxBytes
		if budget < limit {
			limit = budget
		}
		if limit < 1 {
			limit = 1
		}
		n, cerr := io.Copy(f, io.LimitReader(part, limit+1))
		closeErr := f.Close()
		if cerr != nil || closeErr != nil || n > maxBytes || n > budget {
			_ = os.Remove(filepath.Join(staging, finalName))
			if n > budget {
				errs = append(errs, name+": 收集目录空间已满")
			} else {
				errs = append(errs, name+": 超过单文件上限")
			}
			break
		}
		budget -= n
		accepted = append(accepted, finalName)
	}
	if len(accepted) > 0 {
		s.inbox.RecordUpload(ib.ID, len(accepted))
		if s.audit != nil {
			s.audit.Add(AuditEntry{
				Time: time.Now().Unix(), User: "collector", IP: clientIP(r),
				Action: "上传到收集箱", Method: r.Method, Path: r.URL.Path,
				Target: fmt.Sprintf("%s: %s", ib.ID, strings.Join(accepted, ", ")), Status: 200,
			})
		}
	}
	status := 200
	if len(accepted) == 0 && len(errs) > 0 {
		status = 400
	}
	writeJSON(w, status, map[string]any{"ok": len(accepted) > 0, "accepted": accepted, "errors": errs})
}

// handleInboxPage GET /c/{id} — 免登录上传页(静态壳,数据由公开接口拉取)。
func (s *Server) handleInboxPage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	page := strings.ReplaceAll(inboxPageHTML, "__ID__", htmlEscape(r.PathValue("id")))
	_, _ = w.Write([]byte(page))
}

// htmlEscape 转义 HTML 文本(仅用于公开页里的 ID 插槽)。
func htmlEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;").Replace(s)
}

const inboxPageHTML = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>LinNAS 上传收集箱</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,"Segoe UI",Roboto,sans-serif;background:#0b0d0c;color:#e9ece8;min-height:100vh}
.wrap{max-width:620px;margin:0 auto;padding:24px 16px 60px}
.head{display:flex;align-items:center;gap:10px;margin-bottom:18px}
.logo{width:30px;height:30px;border-radius:8px;background:#e8a33d;color:#0b0d0c;display:flex;align-items:center;justify-content:center;font-weight:700}
.card{background:#141816;border:1px solid #232823;border-radius:14px;padding:18px}
.name{font-size:18px;font-weight:600;margin-bottom:10px}
.muted{color:#9aa39c;font-size:13px}
.btn{display:inline-flex;align-items:center;gap:6px;background:#e8a33d;color:#0b0d0c;border:0;border-radius:9px;padding:9px 14px;font:inherit;font-weight:600;cursor:pointer}
.btn:disabled{opacity:.5;cursor:default}
input[type=file],input[type=password]{background:#0f1311;border:1px solid #2c332d;color:#e9ece8;border-radius:9px;padding:10px 12px;font:inherit;width:100%}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
.list{margin-top:12px;font-size:13px;line-height:1.7}
.ok{color:#65c97a}.bad{color:#e06c75}
</style></head><body><div class="wrap">
<div class="head"><div class="logo">L</div><div style="font-weight:700">LinNAS 上传收集箱</div></div>
<div id="app" class="card"><div class="muted">加载中…</div></div>
</div>
<script>
const ID="__ID__";
const app=document.getElementById("app");
let pw=new URLSearchParams(location.search).get("pw")||"";
function esc(s){return String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
async function load(){
  const r=await fetch("/api/inbox/"+ID+"?pw="+encodeURIComponent(pw)); const d=await r.json();
  if(d.needPassword){ askPw(); return; }
  if(d.error){ app.innerHTML='<div class="name">无法上传</div><div class="muted">'+esc(d.error)+'</div>'; return; }
  render(d);
}
function askPw(){
  app.innerHTML='<div class="name">需要密码</div><input id="pw" type="password" placeholder="请输入收集箱密码" autofocus><div class="row"><button class="btn" id="go">进入</button></div>';
  document.getElementById("go").onclick=()=>{pw=document.getElementById("pw").value;load();};
  document.getElementById("pw").addEventListener("keydown",e=>{if(e.key==="Enter"){pw=e.target.value;load();}});
}
function render(d){
  const exts=(d.allowedExts||[]).length?("允许类型:"+d.allowedExts.join(", ")):"类型不限";
  const exp=d.expiresAt?("有效期至 "+new Date(d.expiresAt*1000).toLocaleString()):"长期有效";
  const lim="最多 "+d.maxFiles+" 个文件 · 单文件 ≤ "+d.maxFileMb+" MB · "+exts;
  app.innerHTML='<div class="name">'+esc(d.name)+'</div><div class="muted">'+esc(lim)+'</div><div class="muted">'+esc(exp)+'</div>'
    +'<div class="row"><input id="files" type="file" multiple></div>'
    +'<div class="row"><button class="btn" id="up">开始上传</button></div>'
    +'<div id="msg" class="list"></div>';
  document.getElementById("up").onclick=upload;
}
async function upload(){
  const input=document.getElementById("files");
  const msg=document.getElementById("msg");
  if(!input.files||!input.files.length){ msg.innerHTML='<div class="bad">请选择文件</div>'; return; }
  const fd=new FormData();
  for(const f of input.files) fd.append("files",f,f.name);
  const btn=document.getElementById("up"); btn.disabled=true; msg.textContent="上传中…";
  try{
    const r=await fetch("/api/inbox/"+ID+"/upload?pw="+encodeURIComponent(pw),{method:"POST",body:fd});
    const d=await r.json();
    let h="";
    if((d.accepted||[]).length) h+='<div class="ok">已上传 '+d.accepted.length+' 个文件:</div><div>'+d.accepted.map(esc).join("<br>")+'</div>';
    if((d.errors||[]).length) h+='<div class="bad">'+d.errors.map(esc).join("<br>")+'</div>';
    if(!h) h='<div class="bad">'+esc(d.error||"上传失败")+'</div>';
    msg.innerHTML=h;
  }catch(e){ msg.innerHTML='<div class="bad">上传失败:'+esc(e&&e.message||e)+'</div>'; }
  finally{ btn.disabled=false; }
}
load();
</script></body></html>`
