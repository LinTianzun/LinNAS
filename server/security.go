package main

// ============================================================
//  D 安全:多用户 / 会话与自动锁定 / 操作日志 / 分享链接
//  设计要点:
//   - 未配置任何用户时,保持原有「全局访问口令」单用户行为不变。
//   - 一旦创建用户(users.json 非空),进入多用户模式:需登录拿会话 token,
//     会话闲置超时即视为「自动锁定」,再次访问需重新登录。
//   - 角色:admin(全部)/ user(可读写文件,不能改系统设置与用户)/ viewer(只读)。
//   - 全局访问口令(若设置)始终视为 admin,便于主人在忘记账号时兜底。
// ============================================================

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net/http"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ---------------- 用户 ----------------

type User struct {
	ID        string `json:"id"`
	Username  string `json:"username"`
	Salt      string `json:"salt"`
	Hash      string `json:"hash"`
	Role      string `json:"role"` // admin | user | viewer
	CreatedAt int64  `json:"createdAt"`
	Disabled  bool   `json:"disabled"`
	// Status 是注册审批状态:"" = 已批准(历史用户无此字段,读出为空,兼容);
	// "pending" = 自助注册后等待管理员批准,批准前禁止登录。
	Status string `json:"status,omitempty"`
}

type usersDoc struct {
	Users []User `json:"users"`
}

// Session 是一个已登录会话(闲置超时后失效 = 自动锁定)。
// 会话会持久化到 DataDir/sessions.json,服务重启后仍然有效(不必重新登录)。
type Session struct {
	// Token 是客户端持有的明文令牌,只在内存中短暂保留用于登录响应;绝不落盘。
	Token string `json:"-"`
	// Hash 是 Token 的 SHA-256(hex),作为内存与 sessions.json 的键,落盘不含明文令牌。
	Hash     string `json:"hash"`
	UserID   string `json:"userId"`
	Username string `json:"username"`
	Role     string `json:"role"`
	IP       string `json:"ip"`
	Created  int64  `json:"created"`
	LastSeen int64  `json:"lastSeen"`
}

// sessionRecord 是 sessions.json 的落盘结构:只存令牌哈希,不存明文令牌。
// Token 字段仅为兼容旧版文件读取(旧文件里是明文 token),写入时永远为空。
type sessionRecord struct {
	Hash     string `json:"hash,omitempty"`
	Token    string `json:"token,omitempty"`
	UserID   string `json:"userId"`
	Username string `json:"username"`
	Role     string `json:"role"`
	IP       string `json:"ip"`
	Created  int64  `json:"created"`
	LastSeen int64  `json:"lastSeen"`
}

// sessionsDoc 是 sessions.json 的落盘结构。
type sessionsDoc struct {
	Sessions []sessionRecord `json:"sessions"`
}

// sessionHash 返回令牌的 SHA-256(hex),用作会话键;内存与落盘都以它索引。
func sessionHash(tok string) string {
	sum := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(sum[:])
}

// 登录防爆破:按「用户名 + 来源 IP」统计连续失败次数,超过阈值后指数退避锁定。
const (
	bruteMaxFails = 5                // 连续失败多少次后开始锁定
	bruteBaseLock = 30 * time.Second // 首次锁定时长,之后每次翻倍
	bruteMaxLock  = 15 * time.Minute // 单次锁定上限
	bruteIdleGC   = time.Hour        // 超过这么久没有新失败的记录可以清理
)

// bruteState 记录一个「用户名 + IP」的连续登录失败情况。
type bruteState struct {
	fails     int
	lockUntil time.Time
	last      time.Time
}

// LockoutError 表示登录被临时锁定。
type LockoutError struct {
	RetryAfter int // 剩余秒数
}

func (e *LockoutError) Error() string {
	return fmt.Sprintf("尝试次数过多,请在 %d 秒后重试", e.RetryAfter)
}

// errPendingLogin 表示凭据正确但账号处于待审批状态(自助注册未获批准)。
// 单独的哨兵错误让 HTTP 层能回 403 而不是 401,前端据此显示明确文案。
var errPendingLogin = fmt.Errorf("账号待管理员审批")

type authStore struct {
	mu          sync.Mutex
	users       []User
	sessions    map[string]*Session
	fails       map[string]*bruteState
	path        string
	sessPath    string
	failsPath   string
	sessSavedAt int64 // 上次把会话落盘的时间(Unix 秒),用于限流写盘
	idle        time.Duration
}

// lockoutRecord 是 lockouts.json 的落盘结构(登录失败计数/锁定持久化)。
type lockoutRecord struct {
	Fails     int   `json:"fails"`
	LockUntil int64 `json:"lockUntil"`
	Last      int64 `json:"last"`
}

func newAuthStore(dataDir string, idleMinutes int) *authStore {
	a := &authStore{
		sessions:  map[string]*Session{},
		fails:     map[string]*bruteState{},
		path:      filepath.Join(dataDir, "users.json"),
		sessPath:  filepath.Join(dataDir, "sessions.json"),
		failsPath: filepath.Join(dataDir, "lockouts.json"),
	}
	if idleMinutes <= 0 {
		idleMinutes = defaultIdleLockMinutes
	}
	a.idle = time.Duration(idleMinutes) * time.Minute
	a.load()
	a.loadSessions()
	a.loadFails()
	return a
}

func (a *authStore) load() {
	var doc usersDoc
	if found, err := readStateJSON(a.path, &doc); err == nil && found {
		a.users = doc.Users
	}
}

func (a *authStore) saveLocked() error {
	return writeStateJSON(a.path, usersDoc{Users: a.users})
}

// loadSessions 把上次运行时的会话读回内存,让服务重启后客户端不必重新登录。
// 只有仍存在且未被禁用的用户会话会被恢复;停机时长不计入闲置超时(恢复时把 LastSeen 置为当前时间)。
func (a *authStore) loadSessions() {
	var doc sessionsDoc
	if found, err := readStateJSON(a.sessPath, &doc); !found || err != nil {
		return
	}
	now := time.Now().Unix()
	for _, rec := range doc.Sessions {
		// 新格式用 hash;旧格式兼容:若只有明文 token 则现场哈希(升级后不再落盘明文)。
		h := rec.Hash
		if h == "" && rec.Token != "" {
			h = sessionHash(rec.Token)
		}
		if h == "" || rec.UserID == "" {
			continue
		}
		u := a.findByID(rec.UserID)
		if u == nil || u.Disabled {
			continue
		}
		sess := &Session{
			Hash: h, UserID: rec.UserID, Username: u.Username, Role: u.Role,
			IP: rec.IP, Created: rec.Created, LastSeen: now,
		}
		a.sessions[h] = sess
	}
	a.sessSavedAt = now
}

// saveSessionsLocked 把当前会话写盘(调用方需持有 a.mu)。忽略写盘错误,不影响登录。
func (a *authStore) saveSessionsLocked() {
	if a.sessPath == "" {
		return
	}
	list := make([]sessionRecord, 0, len(a.sessions))
	for h, s := range a.sessions {
		list = append(list, sessionRecord{
			Hash: h, UserID: s.UserID, Username: s.Username, Role: s.Role,
			IP: s.IP, Created: s.Created, LastSeen: s.LastSeen,
		})
	}
	if writeStateJSON(a.sessPath, sessionsDoc{Sessions: list}) == nil {
		a.sessSavedAt = time.Now().Unix()
	}
}

func (a *authStore) MultiUser() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.users) > 0
}

func (a *authStore) UserCount() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.users)
}

func subtleEqual(a, b string) bool {
	if len(a) != len(b) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

func hashPassword(pw string) (salt, hash string) {
	salt = randHex(16)
	key := pbkdf2Key([]byte(pw), []byte(salt), 120000, 32)
	return salt, hex.EncodeToString(key)
}

func checkPassword(u *User, pw string) bool {
	key := pbkdf2Key([]byte(pw), []byte(u.Salt), 120000, 32)
	return subtleEqual(hex.EncodeToString(key), u.Hash)
}

func (a *authStore) findByName(name string) *User {
	for i := range a.users {
		if strings.EqualFold(a.users[i].Username, name) {
			return &a.users[i]
		}
	}
	return nil
}

func (a *authStore) findByID(id string) *User {
	for i := range a.users {
		if a.users[i].ID == id {
			return &a.users[i]
		}
	}
	return nil
}

func (a *authStore) nextUserIDLocked() string {
	used := map[string]bool{}
	for _, u := range a.users {
		used[u.ID] = true
	}
	for i := 1; ; i++ {
		id := "u" + itoa(i)
		if !used[id] {
			return id
		}
	}
}

func (a *authStore) CreateUser(username, pw, role string) (*User, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	username = strings.TrimSpace(username)
	if username == "" {
		return nil, fmt.Errorf("用户名不能为空")
	}
	if len(pw) < 4 {
		return nil, fmt.Errorf("密码至少 4 位")
	}
	if a.findByName(username) != nil {
		return nil, fmt.Errorf("用户名已存在")
	}
	if role != "admin" && role != "user" && role != "viewer" {
		role = "user"
	}
	salt, hash := hashPassword(pw)
	u := User{ID: a.nextUserIDLocked(), Username: username, Salt: salt, Hash: hash, Role: role, CreatedAt: time.Now().Unix()}
	a.users = append(a.users, u)
	if err := a.saveLocked(); err != nil {
		return nil, err
	}
	return &u, nil
}

func (a *authStore) SetPassword(id, pw string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(pw) < 4 {
		return fmt.Errorf("密码至少 4 位")
	}
	u := a.findByID(id)
	if u == nil {
		return fmt.Errorf("用户不存在")
	}
	u.Salt, u.Hash = hashPassword(pw)
	return a.saveLocked()
}

func (a *authStore) SetRole(id, role string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	u := a.findByID(id)
	if u == nil {
		return fmt.Errorf("用户不存在")
	}
	if role != "admin" && role != "user" && role != "viewer" {
		return fmt.Errorf("角色无效")
	}
	u.Role = role
	return a.saveLocked()
}

// SetStatus 设置注册审批状态(""=批准 | "pending"=待审批)。
// 管理员在用户管理里「批准」时把 pending 置回 ""。
func (a *authStore) SetStatus(id, status string) error {
	if status != "" && status != "pending" {
		return fmt.Errorf("状态无效")
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	u := a.findByID(id)
	if u == nil {
		return fmt.Errorf("用户不存在")
	}
	u.Status = status
	return a.saveLocked()
}

func (a *authStore) DeleteUser(id string) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	u := a.findByID(id)
	if u == nil {
		return fmt.Errorf("用户不存在")
	}
	// 不允许删除最后一个管理员
	if u.Role == "admin" {
		admins := 0
		for _, x := range a.users {
			if x.Role == "admin" {
				admins++
			}
		}
		if admins <= 1 {
			return fmt.Errorf("至少需要保留一个管理员")
		}
	}
	out := a.users[:0]
	for _, x := range a.users {
		if x.ID != id {
			out = append(out, x)
		}
	}
	a.users = out
	// 让该用户的会话失效
	for tok, s := range a.sessions {
		if s.UserID == id {
			delete(a.sessions, tok)
		}
	}
	a.saveSessionsLocked()
	return a.saveLocked()
}

// List 返回脱敏的用户列表。
func (a *authStore) List() []map[string]any {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]map[string]any, 0, len(a.users))
	for _, u := range a.users {
		out = append(out, map[string]any{
			"id": u.ID, "username": u.Username, "role": u.Role,
			"createdAt": u.CreatedAt, "disabled": u.Disabled,
			"status": u.Status,
		})
	}
	return out
}

// Login 校验用户名密码并创建会话。ip 用于登录防爆破计数。
func (a *authStore) Login(username, pw, ip string) (*Session, error) {
	key := bruteKey(username, ip)
	a.mu.Lock()
	defer a.mu.Unlock()
	if st := a.fails[key]; st != nil && time.Now().Before(st.lockUntil) {
		return nil, &LockoutError{RetryAfter: int(time.Until(st.lockUntil).Seconds()) + 1}
	}
	s, ok := a.authenticateLocked(username, pw)
	if !ok {
		a.noteFailLocked(key)
		if st := a.fails[key]; st != nil && time.Now().Before(st.lockUntil) {
			return nil, &LockoutError{RetryAfter: int(time.Until(st.lockUntil).Seconds()) + 1}
		}
		return nil, fmt.Errorf("用户名或密码错误")
	}
	// 凭据正确但账号待审批:拒绝建会话,且不计入登录失败(密码是对的)。
	if u := a.findByID(s.UserID); u != nil && u.Status == "pending" {
		return nil, errPendingLogin
	}
	delete(a.fails, key)
	s.Token = randHex(24)
	s.Hash = sessionHash(s.Token)
	s.IP = ip
	s.Created = time.Now().Unix()
	s.LastSeen = s.Created
	a.sessions[s.Hash] = s
	a.saveSessionsLocked()
	a.saveFailsLocked()
	return s, nil
}

// Authenticate 只校验凭据、不创建会话(WebDAV Basic 认证用)。
func (a *authStore) Authenticate(username, pw, ip string) (*Session, bool) {
	key := bruteKey(username, ip)
	a.mu.Lock()
	defer a.mu.Unlock()
	if st := a.fails[key]; st != nil && time.Now().Before(st.lockUntil) {
		return nil, false
	}
	s, ok := a.authenticateLocked(username, pw)
	if !ok {
		a.noteFailLocked(key)
		return nil, false
	}
	// 待审批账号连 WebDAV 也一并拒绝(凭据正确但未获批准)。
	if u := a.findByID(s.UserID); u != nil && u.Status == "pending" {
		return nil, false
	}
	delete(a.fails, key)
	a.saveFailsLocked()
	return s, true
}

// bruteKey 拼出「用户名 + IP」计数键(用户名不区分大小写,避免绕过)。
func bruteKey(username, ip string) string {
	return strings.ToLower(strings.TrimSpace(username)) + "\x00" + strings.TrimSpace(ip)
}

// noteFailLocked 记录一次失败并按需锁定(调用方需持有 a.mu)。
func (a *authStore) noteFailLocked(key string) {
	now := time.Now()
	// 顺带清理长时间无活动的记录,避免 map 无限增长
	for k, st := range a.fails {
		if now.Sub(st.last) > bruteIdleGC && now.After(st.lockUntil) {
			delete(a.fails, k)
		}
	}
	st := a.fails[key]
	if st == nil {
		st = &bruteState{}
		a.fails[key] = st
	}
	st.fails++
	st.last = now
	if st.fails >= bruteMaxFails {
		over := st.fails - bruteMaxFails
		lock := bruteBaseLock << uint(over) // 30s, 60s, 120s ... 指数退避
		if lock > bruteMaxLock || lock <= 0 {
			lock = bruteMaxLock
		}
		st.lockUntil = now.Add(lock)
	}
	a.saveFailsLocked()
}

// loadFails 从 lockouts.json 恢复登录失败计数与锁定(重启后防爆破仍生效)。
func (a *authStore) loadFails() {
	var doc map[string]lockoutRecord
	if found, err := readStateJSON(a.failsPath, &doc); !found || err != nil {
		return
	}
	now := time.Now()
	for k, r := range doc {
		lu := time.Unix(r.LockUntil, 0)
		last := time.Unix(r.Last, 0)
		if now.Sub(last) > bruteIdleGC && now.After(lu) {
			continue
		}
		a.fails[k] = &bruteState{fails: r.Fails, lockUntil: lu, last: last}
	}
}

// saveFailsLocked 把失败计数与锁定状态落盘(调用方需持有 a.mu)。
func (a *authStore) saveFailsLocked() {
	if a.failsPath == "" {
		return
	}
	doc := make(map[string]lockoutRecord, len(a.fails))
	for k, st := range a.fails {
		doc[k] = lockoutRecord{Fails: st.fails, LockUntil: st.lockUntil.Unix(), Last: st.last.Unix()}
	}
	_ = writeStateJSON(a.failsPath, doc)
}

// LockRemaining 返回某「用户名 + IP」还要等多少秒才能再试(0 = 未锁定)。
func (a *authStore) LockRemaining(username, ip string) int {
	a.mu.Lock()
	defer a.mu.Unlock()
	st := a.fails[bruteKey(username, ip)]
	if st == nil || time.Now().After(st.lockUntil) {
		return 0
	}
	return int(time.Until(st.lockUntil).Seconds()) + 1
}

func (a *authStore) authenticateLocked(username, pw string) (*Session, bool) {
	u := a.findByName(username)
	if u == nil || u.Disabled || !checkPassword(u, pw) {
		return nil, false
	}
	return &Session{UserID: u.ID, Username: u.Username, Role: u.Role}, true
}

func (a *authStore) Get(tok string) *Session {
	if tok == "" {
		return nil
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	key := sessionHash(tok)
	s, ok := a.sessions[key]
	if !ok {
		return nil
	}
	now := time.Now()
	if now.Sub(time.Unix(s.LastSeen, 0)) > a.idle {
		delete(a.sessions, key)
		a.saveSessionsLocked()
		return nil
	}
	s.LastSeen = now.Unix()
	if u := a.findByID(s.UserID); u != nil {
		s.Role = u.Role
		s.Username = u.Username
	}
	// 限流:最多每 60 秒把 LastSeen 落盘一次,避免每个请求都写文件。
	if now.Unix()-a.sessSavedAt >= 60 {
		a.saveSessionsLocked()
	}
	return s
}

func (a *authStore) Logout(tok string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	delete(a.sessions, sessionHash(tok))
	a.saveSessionsLocked()
}

// SessionInfo 是「活跃会话」列表里的一行(不暴露完整 token)。
type SessionInfo struct {
	ID       string `json:"id"` // token 前 6 位,用于吊销
	UserID   string `json:"userId"`
	Username string `json:"username"`
	Role     string `json:"role"`
	IP       string `json:"ip"`
	Created  int64  `json:"created"`
	LastSeen int64  `json:"lastSeen"`
	Current  bool   `json:"current"`
}

// Sessions 列出当前活跃会话(闲置超时的会顺带清掉)。callerToken 用于标记「当前会话」。
func (a *authStore) Sessions(callerToken string) []SessionInfo {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := time.Now()
	out := make([]SessionInfo, 0, len(a.sessions))
	for tok, s := range a.sessions {
		if now.Sub(time.Unix(s.LastSeen, 0)) > a.idle {
			delete(a.sessions, tok)
			continue
		}
		info := SessionInfo{
			ID: tok[:6], UserID: s.UserID, Username: s.Username, Role: s.Role,
			IP: s.IP, Created: s.Created, LastSeen: s.LastSeen, Current: tok == sessionHash(callerToken),
		}
		if u := a.findByID(s.UserID); u != nil {
			info.Username = u.Username
			info.Role = u.Role
		}
		out = append(out, info)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LastSeen > out[j].LastSeen })
	return out
}

// Revoke 按 token 前缀吊销会话。非管理员只能吊销自己名下的会话。
// 返回被吊销的会话数量。
func (a *authStore) Revoke(idPrefix string, caller *Session) (int, error) {
	idPrefix = strings.TrimSpace(idPrefix)
	if len(idPrefix) < 6 {
		return 0, fmt.Errorf("会话标识无效")
	}
	isAdmin := caller != nil && caller.Role == "admin"
	a.mu.Lock()
	defer a.mu.Unlock()
	removed := 0
	denied := false
	for tok, s := range a.sessions {
		if !strings.HasPrefix(tok, idPrefix) {
			continue
		}
		if !isAdmin && (caller == nil || s.UserID != caller.UserID) {
			denied = true
			continue
		}
		delete(a.sessions, tok)
		removed++
	}
	if removed == 0 {
		if denied {
			return 0, fmt.Errorf("只能吊销自己的会话")
		}
		return 0, fmt.Errorf("未找到该会话")
	}
	a.saveSessionsLocked()
	return removed, nil
}

// RevokeByIP 吊销某个 IP 的全部会话(踢设备用);exceptHash 是调用方自己的会话 key,
// 避免把自己也踢下线。返回被吊销的会话数。
func (a *authStore) RevokeByIP(ip, exceptHash string) int {
	if ip == "" {
		return 0
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	n := 0
	for key, s := range a.sessions {
		if s.IP != ip || key == exceptHash {
			continue
		}
		delete(a.sessions, key)
		n++
	}
	if n > 0 {
		a.saveSessionsLocked()
	}
	return n
}

func (a *authStore) IdleMinutes() int {
	return int(a.idle / time.Minute)
}

// ---------------- 请求上下文里的当前用户 ----------------

type ctxKeyUser struct{}

func withUser(ctx context.Context, s *Session) context.Context {
	return context.WithValue(ctx, ctxKeyUser{}, s)
}

func userFrom(r *http.Request) *Session {
	v, _ := r.Context().Value(ctxKeyUser{}).(*Session)
	return v
}

func currentUserName(r *http.Request) string {
	if u := userFrom(r); u != nil {
		return u.Username
	}
	return ""
}
