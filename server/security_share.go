package main

import (
	"encoding/hex"
	"fmt"
	"html"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ---------------- 分享链接 ----------------

type Share struct {
	ID            string `json:"id"`
	VPath         string `json:"vpath"`
	Name          string `json:"name"`
	IsDir         bool   `json:"isDir"`
	CreatedBy     string `json:"createdBy"`
	CreatedAt     int64  `json:"createdAt"`
	ExpiresAt     int64  `json:"expiresAt"` // 0 = 永久
	PasswordSalt  string `json:"passwordSalt,omitempty"`
	PasswordHash  string `json:"passwordHash,omitempty"`
	AllowDownload bool   `json:"allowDownload"`
	// MaxDownloads 允许的下载次数上限;0 = 不限。达到上限后链接自动失效(Disabled)。
	MaxDownloads int64 `json:"maxDownloads,omitempty"`
	// OneTime 单次链接:第一次下载后立即失效。
	OneTime bool `json:"oneTime,omitempty"`
	// Disabled 链接已失效(单次链接已用 / 达到下载上限 / 手动撤销)。
	Disabled       bool   `json:"disabled,omitempty"`
	DisabledReason string `json:"disabledReason,omitempty"`
	// 访问统计。
	Downloads      int64  `json:"downloads"`
	LastDownloadAt int64  `json:"lastDownloadAt,omitempty"`
	Visits         int64  `json:"visits"`
	LastVisitAt    int64  `json:"lastVisitAt,omitempty"`
	LastVisitIP    string `json:"lastVisitIp,omitempty"`
}

func (sh *Share) checkPw(pw string) bool {
	if sh.PasswordHash == "" {
		return true
	}
	key := pbkdf2Key([]byte(pw), []byte(sh.PasswordSalt), 120000, 32)
	return subtleEqual(hex.EncodeToString(key), sh.PasswordHash)
}

type sharesDoc struct {
	Shares []Share `json:"shares"`
}

type shareStore struct {
	mu    sync.Mutex
	items []Share
	path  string
}

func newShareStore(dataDir string) *shareStore {
	st := &shareStore{path: filepath.Join(dataDir, "shares.json")}
	var doc sharesDoc
	if found, err := readStateJSON(st.path, &doc); err == nil && found {
		st.items = doc.Shares
	}
	return st
}

func (st *shareStore) saveLocked() error {
	return writeStateJSON(st.path, sharesDoc{Shares: st.items})
}

func (st *shareStore) Add(sh Share) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.items = append(st.items, sh)
	return st.saveLocked()
}

// Get 返回未过期且未失效的分享副本;过期或已禁用返回 nil。
func (st *shareStore) Get(id string) *Share {
	sh, state := st.GetState(id)
	if state != "ok" {
		return nil
	}
	return sh
}

// GetState 返回分享与其可用状态:ok / missing / expired / disabled。
func (st *shareStore) GetState(id string) (*Share, string) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for i := range st.items {
		if st.items[i].ID != id {
			continue
		}
		sh := st.items[i]
		if sh.Disabled {
			return &sh, "disabled"
		}
		if sh.ExpiresAt > 0 && time.Now().Unix() > sh.ExpiresAt {
			return &sh, "expired"
		}
		return &sh, "ok"
	}
	return nil, "missing"
}

// RecordVisit 记录一次分享页/内容访问(仅统计有效分享)。
func (st *shareStore) RecordVisit(id, ip string) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for i := range st.items {
		if st.items[i].ID != id || st.items[i].Disabled {
			continue
		}
		st.items[i].Visits++
		st.items[i].LastVisitAt = time.Now().Unix()
		st.items[i].LastVisitIP = ip
		_ = st.saveLocked()
		return
	}
}

// ConsumeDownload 消耗一次下载名额;返回是否允许与剩余次数(-1 = 不限)。
// 单次链接下载一次即失效;达到 MaxDownloads 后链接失效。
func (st *shareStore) ConsumeDownload(id string) (bool, int64) {
	st.mu.Lock()
	defer st.mu.Unlock()
	for i := range st.items {
		sh := &st.items[i]
		if sh.ID != id || sh.Disabled {
			return false, 0
		}
		if sh.ExpiresAt > 0 && time.Now().Unix() > sh.ExpiresAt {
			return false, 0
		}
		if !sh.AllowDownload {
			return false, 0
		}
		if sh.MaxDownloads > 0 && sh.Downloads >= sh.MaxDownloads {
			return false, 0
		}
		sh.Downloads++
		sh.LastDownloadAt = time.Now().Unix()
		var remaining int64 = -1
		if sh.MaxDownloads > 0 {
			remaining = sh.MaxDownloads - sh.Downloads
		}
		if sh.OneTime || (sh.MaxDownloads > 0 && sh.Downloads >= sh.MaxDownloads) {
			sh.Disabled = true
			if sh.OneTime {
				sh.Disabled = true
				sh.DisabledReason = "单次链接已使用"
			} else {
				sh.DisabledReason = "下载次数已达上限"
			}
		}
		_ = st.saveLocked()
		return true, remaining
	}
	return false, 0
}

func (st *shareStore) raw(id string) *Share {
	for i := range st.items {
		if st.items[i].ID == id {
			sh := st.items[i]
			return &sh
		}
	}
	return nil
}

func (st *shareStore) Delete(id string) bool {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := st.items[:0]
	found := false
	for _, sh := range st.items {
		if sh.ID == id {
			found = true
			continue
		}
		out = append(out, sh)
	}
	st.items = out
	if found {
		_ = st.saveLocked()
	}
	return found
}

func (st *shareStore) List() []map[string]any {
	st.mu.Lock()
	defer st.mu.Unlock()
	now := time.Now().Unix()
	out := make([]map[string]any, 0, len(st.items))
	for _, sh := range st.items {
		expired := sh.ExpiresAt > 0 && now > sh.ExpiresAt
		var remaining any = -1
		if sh.MaxDownloads > 0 {
			remaining = sh.MaxDownloads - sh.Downloads
		}
		out = append(out, map[string]any{
			"id": sh.ID, "name": sh.Name, "vpath": sh.VPath, "isDir": sh.IsDir,
			"createdBy": sh.CreatedBy, "createdAt": sh.CreatedAt, "expiresAt": sh.ExpiresAt,
			"hasPassword": sh.PasswordHash != "", "allowDownload": sh.AllowDownload,
			"maxDownloads": sh.MaxDownloads, "oneTime": sh.OneTime, "disabled": sh.Disabled,
			"downloads": sh.Downloads, "remaining": remaining,
			"visits": sh.Visits, "lastVisitAt": sh.LastVisitAt, "lastVisitIp": sh.LastVisitIP,
			"expired": expired, "url": "/s/" + sh.ID,
		})
	}
	return out
}

// ---------------- auth / 用户 / 日志 / 分享 的 HTTP 处理器 ----------------

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{
		"multiUser":       s.auth.MultiUser(),
		"userCount":       s.auth.UserCount(),
		"idleLockMinutes": s.auth.IdleMinutes(),
		"version":         Version,
	})
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	sess, err := s.auth.Login(req.Username, req.Password, clientIP(r))
	if err != nil {
		status := http.StatusUnauthorized
		action := "登录失败"
		if le, ok := err.(*LockoutError); ok {
			status = http.StatusTooManyRequests
			action = "登录锁定"
			w.Header().Set("Retry-After", strconv.Itoa(le.RetryAfter))
		} else if err == errPendingLogin {
			// 凭据正确但未获管理员批准:403 让前端显示「待审批」而非「密码错误」。
			status = http.StatusForbidden
			action = "登录拒绝"
		}
		s.audit.Add(AuditEntry{Time: time.Now().Unix(), User: strings.TrimSpace(req.Username), IP: clientIP(r), Action: action, Method: "POST", Path: "/api/auth/login", Status: status})
		writeErr(w, status, err.Error())
		return
	}
	s.audit.Add(AuditEntry{Time: time.Now().Unix(), User: sess.Username, IP: clientIP(r), Action: "登录", Method: "POST", Path: "/api/auth/login", Status: 200})
	writeJSON(w, 200, map[string]any{
		"token": sess.Token, "username": sess.Username, "role": sess.Role,
		"idleLockMinutes": s.auth.IdleMinutes(), "expiresIn": int(s.auth.idle / time.Second),
	})
}

// handleAuthSessions GET /api/auth/sessions  当前活跃会话列表
func (s *Server) handleAuthSessions(w http.ResponseWriter, r *http.Request) {
	tok := r.Header.Get("X-Token")
	if tok == "" {
		tok = r.URL.Query().Get("token")
	}
	writeJSON(w, 200, map[string]any{"sessions": s.auth.Sessions(tok)})
}

// handleAuthRevoke POST /api/auth/revoke {id}  吊销某个会话(非管理员仅限本人)
func (s *Server) handleAuthRevoke(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	caller := userFrom(r)
	n, err := s.auth.Revoke(req.ID, caller)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "count": n})
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	if u == nil {
		writeJSON(w, 200, map[string]any{"username": "", "role": "", "multiUser": s.auth.MultiUser()})
		return
	}
	writeJSON(w, 200, map[string]any{"username": u.Username, "role": u.Role, "multiUser": s.auth.MultiUser(), "idleLockMinutes": s.auth.IdleMinutes()})
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	tok := r.Header.Get("X-Token")
	if tok == "" {
		tok = r.URL.Query().Get("token")
	}
	s.auth.Logout(tok)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Server) handleUsersList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.auth.List())
}

// handleRegister POST /api/register 自助注册(多用户模式,NoAuth)。
// 创建 role=user、status=pending 的账号;管理员在用户管理里批准后才能登录。
// 口令访问模式(0 个用户)不开放注册,防止陌生人在局域网里给自己开账号。
func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !s.auth.MultiUser() {
		writeErr(w, 403, "当前为口令访问模式,未开放注册")
		return
	}
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	name := strings.TrimSpace(req.Username)
	if n := len([]rune(name)); n < 2 || n > 32 {
		writeErr(w, 400, "用户名长度需为 2-32 个字符")
		return
	}
	if strings.ContainsAny(name, " \t\n\r") {
		writeErr(w, 400, "用户名不能包含空白字符")
		return
	}
	if len(req.Password) < 4 {
		writeErr(w, 400, "密码至少 4 位")
		return
	}
	// 防刷:待审批账号堆积说明管理员没在处理,先关闸,批准/删除后自动恢复。
	pending := 0
	for _, u := range s.auth.List() {
		if st, _ := u["status"].(string); st == "pending" {
			pending++
		}
	}
	if pending >= 5 {
		writeErr(w, 429, "待审批账号已满,请先联系管理员处理")
		return
	}
	u, err := s.auth.CreateUser(name, req.Password, "user")
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if err := s.auth.SetStatus(u.ID, "pending"); err != nil {
		writeErr(w, 500, err.Error())
		return
	}
	s.audit.Add(AuditEntry{Time: time.Now().Unix(), User: name, IP: clientIP(r), Action: "注册", Method: "POST", Path: "/api/register", Status: 200})
	writeJSON(w, 200, map[string]any{
		"ok":      true,
		"pending": true,
		"message": "注册成功,请等待管理员审批后再登录",
	})
}

func (s *Server) handleUsersCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
		Role     string `json:"role"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	u, err := s.auth.CreateUser(req.Username, req.Password, req.Role)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "id": u.ID, "username": u.Username, "role": u.Role})
}

func (s *Server) handleUsersDelete(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	if err := s.auth.DeleteUser(id); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

func (s *Server) handleUsersUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID       string  `json:"id"`
		Password string  `json:"password"`
		Role     string  `json:"role"`
		Status   *string `json:"status"` // nil=不改;""=批准;pending=退回待审批
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if req.Password != "" {
		if err := s.auth.SetPassword(req.ID, req.Password); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
	}
	if req.Role != "" {
		if err := s.auth.SetRole(req.ID, req.Role); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
	}
	if req.Status != nil {
		if err := s.auth.SetStatus(req.ID, *req.Status); err != nil {
			writeErr(w, 400, err.Error())
			return
		}
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// handleUsersPassword 修改当前登录用户自己的密码(任何已登录用户)。
func (s *Server) handleUsersPassword(w http.ResponseWriter, r *http.Request) {
	u := userFrom(r)
	if u == nil || u.UserID == "" {
		writeErr(w, 400, "当前为全局口令登录,没有可修改的用户账号")
		return
	}
	var req struct {
		OldPassword string `json:"oldPassword"`
		NewPassword string `json:"newPassword"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	// 校验旧密码
	var uname string
	for _, mu := range s.auth.List() {
		if mu["id"] == u.UserID {
			uname, _ = mu["username"].(string)
		}
	}
	if !s.auth.CheckUserPassword(uname, req.OldPassword) {
		writeErr(w, 400, "原密码不正确")
		return
	}
	if err := s.auth.SetPassword(u.UserID, req.NewPassword); err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// CheckUserPassword 校验某用户名+密码(用于改密前验证旧密码)。
func (a *authStore) CheckUserPassword(username, pw string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	u := a.findByName(username)
	return u != nil && !u.Disabled && checkPassword(u, pw)
}

func atoiSafe(s string) int {
	n := 0
	if s == "" {
		return -1
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return -1
		}
		n = n*10 + int(c-'0')
	}
	return n
}

func (s *Server) handleAuditList(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if v := r.URL.Query().Get("limit"); v != "" {
		if n := atoiSafe(v); n > 0 {
			limit = n
		}
	}
	writeJSON(w, 200, s.audit.Recent(limit))
}

// handleAuditPaged 操作日志分页查询(带过滤),Web 端分页器专用。
// GET /api/audit/paged?offset=0&limit=50&q=&action=
// 与既有 /api/audit 并存:Android AuditActivity 依赖旧接口返回裸数组,不能动。
func (s *Server) handleAuditPaged(w http.ResponseWriter, r *http.Request) {
	const auditPagedMaxLimit = 500 // 一次最多拉 500 条,防止前端把整个日志拖走
	offset := 0
	if v := r.URL.Query().Get("offset"); v != "" {
		if n := atoiSafe(v); n > 0 {
			offset = n
		}
	}
	limit := 50
	if v := r.URL.Query().Get("limit"); v != "" {
		if n := atoiSafe(v); n > 0 {
			limit = n
		}
	}
	if limit > auditPagedMaxLimit {
		limit = auditPagedMaxLimit
	}
	q := r.URL.Query().Get("q")
	action := r.URL.Query().Get("action")
	items := s.audit.Page(offset, limit, q, action)
	total := s.audit.Count(q, action)
	writeJSON(w, 200, map[string]any{
		"items": items, "total": total, "offset": offset, "limit": limit,
	})
}

func (s *Server) handleSharesCreate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VPath         string `json:"vpath"`
		ExpiresHours  int    `json:"expiresHours"`
		Password      string `json:"password"`
		AllowDownload bool   `json:"allowDownload"`
		MaxDownloads  int64  `json:"maxDownloads"`
		OneTime       bool   `json:"oneTime"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	lib, abs, err := s.cfg.Resolve(req.VPath)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if s.inVault(abs) {
		writeErr(w, 403, "保险箱内容不支持生成分享链接")
		return
	}
	if s.excluded(lib, abs) || s.inTrash(abs) {
		writeErr(w, 403, "该路径不可分享")
		return
	}
	info, err := os.Stat(abs)
	if err != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	sh := Share{
		ID: randHex(6), VPath: req.VPath, Name: BaseVirtual(req.VPath), IsDir: info.IsDir(),
		CreatedBy: currentUserName(r), CreatedAt: time.Now().Unix(), AllowDownload: req.AllowDownload,
	}
	if req.ExpiresHours > 0 {
		sh.ExpiresAt = time.Now().Unix() + int64(req.ExpiresHours)*3600
	}
	if strings.TrimSpace(req.Password) != "" {
		sh.PasswordSalt, sh.PasswordHash = hashPassword(req.Password)
	}
	if req.MaxDownloads > 0 {
		sh.MaxDownloads = req.MaxDownloads
	}
	sh.OneTime = req.OneTime
	if err := s.shares.Add(sh); err != nil {
		writeErr(w, 500, "保存分享失败: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{"id": sh.ID, "url": "/s/" + sh.ID, "name": sh.Name, "isDir": sh.IsDir, "expiresAt": sh.ExpiresAt, "hasPassword": sh.PasswordHash != ""})
}

func (s *Server) handleSharesList(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.shares.List())
}

func (s *Server) handleSharesDelete(w http.ResponseWriter, r *http.Request) {
	ids := splitIDs(r.URL.Query().Get("ids"))
	if id := r.URL.Query().Get("id"); id != "" && len(ids) == 0 {
		ids = []string{id}
	}
	if len(ids) == 0 {
		writeErr(w, 400, "缺少 id 或 ids 参数")
		return
	}
	u := userFrom(r)
	admin := u != nil && u.Role == "admin"
	deleted := 0
	denied := 0
	for _, id := range ids {
		sh := s.shares.raw(id)
		if sh == nil {
			continue
		}
		if !admin && (u == nil || sh.CreatedBy != u.Username) {
			denied++
			continue
		}
		if s.shares.Delete(id) {
			deleted++
		}
	}
	if deleted == 0 {
		if denied > 0 {
			writeErr(w, 403, "只能撤销自己创建的分享")
			return
		}
		writeErr(w, 404, "分享不存在")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "deleted": deleted, "denied": denied})
}

// splitIDs 把 "a,b,c" 拆成去重后的 ID 列表。
func splitIDs(s string) []string {
	seen := map[string]bool{}
	var out []string
	for _, p := range strings.Split(s, ",") {
		p = strings.TrimSpace(p)
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return out
}

// ---------------- 分享的公开访问(免登录) ----------------

func (s *Server) shareAbs(sh *Share, rel string) (string, error) {
	_, abs, err := s.cfg.Resolve(sh.VPath)
	if err != nil {
		return "", err
	}
	if !sh.IsDir {
		return abs, nil
	}
	rel = strings.ReplaceAll(rel, "\\", "/")
	clean := path.Clean("/" + rel)
	full := filepath.Join(abs, filepath.FromSlash(clean))
	if !withinRoot(abs, full) {
		return "", fmt.Errorf("越权路径")
	}
	return full, nil
}

func (s *Server) handleShareInfo(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sh, state := s.shares.GetState(id)
	if sh == nil || state == "expired" {
		writeErr(w, 404, "分享不存在或已过期")
		return
	}
	if state == "disabled" {
		msg := "分享链接已失效"
		if sh.DisabledReason != "" {
			msg = "分享链接已失效：" + sh.DisabledReason
		}
		writeErr(w, 403, msg)
		return
	}
	pw := r.URL.Query().Get("pw")
	if !sh.checkPw(pw) {
		writeJSON(w, 200, map[string]any{"needPassword": true, "name": sh.Name, "isDir": sh.IsDir})
		return
	}
	// 访问统计:密码校验通过后记一次(含 IP)。
	s.shares.RecordVisit(id, clientIP(r))
	resp := map[string]any{
		"name": sh.Name, "isDir": sh.IsDir, "allowDownload": sh.AllowDownload,
		"expiresAt": sh.ExpiresAt, "password": sh.PasswordHash != "",
	}
	if sh.MaxDownloads > 0 {
		resp["maxDownloads"] = sh.MaxDownloads
		resp["downloads"] = sh.Downloads
		resp["remaining"] = sh.MaxDownloads - sh.Downloads
	}
	if sh.OneTime {
		resp["oneTime"] = true
	}
	if sh.IsDir {
		full, err := s.shareAbs(sh, "")
		if err != nil {
			writeErr(w, 500, err.Error())
			return
		}
		des, err := os.ReadDir(full)
		if err != nil {
			writeErr(w, 500, "读取目录失败")
			return
		}
		type ent struct {
			Name    string `json:"name"`
			IsDir   bool   `json:"isDir"`
			Size    int64  `json:"size"`
			ModTime int64  `json:"modTime"`
			Rel     string `json:"rel"`
		}
		ents := make([]ent, 0, len(des))
		for _, de := range des {
			if strings.HasPrefix(de.Name(), ".") {
				continue
			}
			fi, err := de.Info()
			if err != nil {
				continue
			}
			ents = append(ents, ent{Name: de.Name(), IsDir: de.IsDir(), Size: fi.Size(), ModTime: fi.ModTime().Unix(), Rel: de.Name()})
		}
		sort.Slice(ents, func(i, j int) bool {
			if ents[i].IsDir != ents[j].IsDir {
				return ents[i].IsDir
			}
			return strings.ToLower(ents[i].Name) < strings.ToLower(ents[j].Name)
		})
		resp["entries"] = ents
	}
	writeJSON(w, 200, resp)
}

func (s *Server) handleShareRaw(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	sh, state := s.shares.GetState(id)
	if sh == nil {
		writeErr(w, 404, "分享不存在或已过期")
		return
	}
	if state == "expired" {
		writeErr(w, 404, "分享不存在或已过期")
		return
	}
	if state == "disabled" {
		msg := "分享链接已失效"
		if sh.DisabledReason != "" {
			msg = "分享链接已失效：" + sh.DisabledReason
		}
		writeErr(w, 403, msg)
		return
	}
	if !sh.checkPw(r.URL.Query().Get("pw")) {
		writeErr(w, 403, "需要密码")
		return
	}
	full, err := s.shareAbs(sh, r.URL.Query().Get("p"))
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	info, err := os.Stat(full)
	if err != nil || info.IsDir() {
		writeErr(w, 404, "文件不存在")
		return
	}
	f, err := os.Open(full)
	if err != nil {
		writeErr(w, 500, "打开失败")
		return
	}
	defer f.Close()
	if sh.AllowDownload && r.URL.Query().Get("dl") != "" {
		ok, remaining := s.shares.ConsumeDownload(id)
		if !ok {
			writeErr(w, 403, "下载次数已用完，链接已失效")
			return
		}
		if remaining >= 0 {
			w.Header().Set("X-Downloads-Remaining", strconv.FormatInt(remaining, 10))
		}
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+urlPathEscape(info.Name()))
	}
	w.Header().Set("Accept-Ranges", "bytes")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func (s *Server) handleSharePage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// 页面本身只作为静态壳,数据由同源 /api/share/{id} 拉取(便于密码/目录处理)。
	page := strings.ReplaceAll(sharePageHTML, "__ID__", html.EscapeString(id))
	_, _ = w.Write([]byte(page))
}

const sharePageHTML = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>linNas 分享</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;font-family:system-ui,"Segoe UI",Roboto,sans-serif;background:#0b0d0c;color:#e9ece8;min-height:100vh}
a{color:#e8a33d}
.wrap{max-width:920px;margin:0 auto;padding:24px 16px 60px}
.head{display:flex;align-items:center;gap:10px;margin-bottom:18px}
.logo{width:30px;height:30px;border-radius:8px;background:#e8a33d;color:#0b0d0c;display:flex;align-items:center;justify-content:center;font-weight:700}
.card{background:#141816;border:1px solid #232823;border-radius:14px;padding:18px}
.name{font-size:18px;font-weight:600;word-break:break-all;margin-bottom:10px}
.muted{color:#9aa39c;font-size:13px}
video,img{max-width:100%;border-radius:10px;background:#000}
audio{width:100%}
.btn{display:inline-flex;align-items:center;gap:6px;background:#e8a33d;color:#0b0d0c;border:0;border-radius:9px;padding:9px 14px;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.btn.ghost{background:#1d221f;color:#e9ece8;border:1px solid #2c332d}
input{background:#0f1311;border:1px solid #2c332d;color:#e9ece8;border-radius:9px;padding:10px 12px;font:inherit;width:100%}
.list{display:flex;flex-direction:column;gap:6px;margin-top:12px}
.item{display:flex;align-items:center;gap:10px;padding:10px 12px;border-radius:10px;background:#101412;border:1px solid #1d221f;text-decoration:none;color:inherit}
.item:hover{background:#161b18}
.ic{width:22px;text-align:center;opacity:.8}
.grow{flex:1;min-width:0;word-break:break-all}
.sz{color:#9aa39c;font-size:12px}
.row{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
</style></head><body><div class="wrap">
<div class="head"><div class="logo">L</div><div style="font-weight:700">linNas 分享</div></div>
<div id="app" class="card"><div class="muted">加载中…</div></div>
</div>
<script>
const ID="__ID__";
const app=document.getElementById("app");
let pw=new URLSearchParams(location.search).get("pw")||"";
function fmt(n){if(n==null)return"";const u=["B","KB","MB","GB","TB"];let i=0;while(n>=1024&&i<u.length-1){n/=1024;i++}return (n>=100||i===0?Math.round(n):n.toFixed(1))+" "+u[i]}
function esc(s){return s.replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]))}
function ext(n){const i=n.lastIndexOf(".");return i<0?"":n.slice(i+1).toLowerCase()}
const VIDEO=["mp4","webm","mkv","mov","m4v","avi","flv","wmv","ts"];
const AUDIO=["mp3","aac","m4a","flac","wav","ogg","opus"];
const IMAGE=["jpg","jpeg","png","gif","webp","bmp","avif"];
async function load(p){
  const u="/api/share/"+ID+"?pw="+encodeURIComponent(pw)+(p?("&p="+encodeURIComponent(p)):"");
  const r=await fetch(u); const d=await r.json();
  if(d.needPassword){ askPw(); return; }
  if(d.error){ app.innerHTML='<div class="muted">'+esc(d.error)+'</div>'; return; }
  if(d.isDir){ renderDir(d,p||""); } else { renderFile(d,p||""); }
}
function askPw(){ app.innerHTML='<div class="name">需要密码</div><input id="pw" type="password" placeholder="请输入分享密码" autofocus><div class="row"><button class="btn" id="go">进入</button></div>'; document.getElementById("go").onclick=()=>{pw=document.getElementById("pw").value;load("");}; document.getElementById("pw").addEventListener("keydown",e=>{if(e.key==="Enter"){pw=e.target.value;load("")}}); }
function q(pw0){return "pw="+encodeURIComponent(pw)+(pw0?"&p="+encodeURIComponent(pw0):"")}
function renderFile(d,p){
  const e=ext(d.name); let media="";
  const src="/api/share/"+ID+"/raw?"+q(p);
  if(VIDEO.includes(e)) media='<video controls autoplay src="'+src+'"></video>';
  else if(AUDIO.includes(e)) media='<audio controls src="'+src+'"></audio>';
  else if(IMAGE.includes(e)) media='<img src="'+src+'">';
  let dl = d.allowDownload ? '<a class="btn ghost" href="'+src+'&dl=1">下载</a>' : '';
  let limit='';
  if(d.oneTime) limit='<div class="muted" style="margin-top:8px">单次链接：下载 1 次后失效</div>';
  else if(d.maxDownloads>0) limit='<div class="muted" style="margin-top:8px">下载剩余 '+Math.max(0,d.remaining)+' / '+d.maxDownloads+' 次</div>';
  app.innerHTML='<div class="name">'+esc(d.name)+'</div>'+media+'<div class="row"><a class="btn ghost" href="'+src+'" target="_blank">直接打开</a>'+dl+'</div>'+limit+ (d.expiresAt? '<div class="muted" style="margin-top:10px">链接有效期至 '+new Date(d.expiresAt*1000).toLocaleString()+'</div>':'<div class="muted" style="margin-top:10px">长期有效</div>');
}
function renderDir(d,p){
  let h='<div class="name">'+esc(d.name||"分享目录")+'</div><div class="muted">'+ (d.entries?d.entries.length:0)+' 项</div><div class="list">';
  if(p){ const up=p.split("/").slice(0,-1).join("/"); h+='<a class="item" href="#" onclick="load(\''+up+'\');return false"><span class="ic">↩</span><span class="grow">上一级</span></a>'; }
  for(const it of (d.entries||[])){
    const np=p?p+"/"+it.name:it.name;
    if(it.isDir){ h+='<a class="item" href="#" onclick="load(\''+esc(np)+'\');return false"><span class="ic">📁</span><span class="grow">'+esc(it.name)+'</span></a>'; }
    else { const src="/api/share/"+ID+"/raw?"+q(np); h+='<a class="item" href="'+src+'" target="_blank"><span class="ic">📄</span><span class="grow">'+esc(it.name)+'</span><span class="sz">'+fmt(it.size)+'</span></a>'; }
  }
  h+='</div>'; app.innerHTML=h;
}
load("");
</script></body></html>`
