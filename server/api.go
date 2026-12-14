package main

import (
	"context"
	"encoding/json"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/webdav"
)

// Server ties config and handlers together.
type Server struct {
	cfg      *Config
	mux      *http.ServeMux
	index    *Index
	uploads  *uploadSessionStore
	davLocks webdav.LockSystem
	devices  *deviceRegistry
	auth     *authStore
	audit    *auditLog
	inbox    *inboxStore
	// backup 保存异地备份历史与单飞状态(DataDir/backup_history.json)。
	backup *backupManager
	shares *shareStore
	dup    *dupScanState
	// alerts 保存空间/健康告警的首次出现时间与已读状态(DataDir/alerts.json)。
	alerts *alertStore
	// diskHealth 缓存物理磁盘健康采集结果(5 分钟)。
	diskHealth *diskHealthCache
	// patrol 保存校验巡检的单飞状态与历史(DataDir/patrol.json)。
	patrol *patrolManager
	// content 保存正文索引的后台抽取队列与统计。
	content *contentIndexer
	// organize 保存自动整理的规则、单飞作业状态与作业历史(DataDir/organize.json)。
	organize *organizeManager
	// playback 按账号保存跨设备播放进度(DataDir/playback.json)。
	playback *playbackStore
	// playlists 按账号保存音乐自定义歌单(DataDir/playlists.json)。
	playlists *playlistStore
	// collections 按账号保存的媒体合集(DataDir/collections.json)。
	collections *collectionStore
	// backupPrefs 按账号保存相册备份目录与已备份指纹(DataDir/backup_prefs.json),
	// 重装/换机后手机端可从服务端恢复,不会退回默认目录或整库重传。
	backupPrefs *backupPrefsStore
	// vaultTransfers 保存保险箱专属传输记录(DataDir/vault-transfers.json),
	// 与普通操作日志分开,避免大文件搬运把日志刷屏。
	vaultTransfers *vaultTransferStore
	// io 给后台重任务(索引扫描/巡检/内容抽取/重复扫描)限流,避免拖慢交互请求。
	io *ioLimiter
	// thumbs 调度缩略图生成(并发上限 + 同文件去重 + 失败短期缓存)。
	thumbs *thumbGen
	// jobs 统一后台任务框架(S3):单飞键 + context 取消 + 进度快照 + 最近结果持久化。
	jobs *JobManager
	// vaultTasks 保险箱异步任务队列(导入/导出/批量),持久化到 DataDir/vault-tasks.json。
	vaultTasks *vaultTaskManager
	// vaultEncryptCh 自动加密后台 worker 的信号通道(cap 1 有缓冲)。
	vaultEncryptCh chan struct{}
	// vaultEncryptOnce 保证自动加密后台 worker 只启动一次。
	vaultEncryptOnce sync.Once
	// vaultRoot 启动时解析出的保险箱实际目录。
	vaultRoot string
	// space 保存对话空间的消息与附件索引(DataDir/space.db)。
	// 首次访问时才打开,避免只用文件功能的测试也创建/占用数据库文件。
	space     *spaceStore
	spaceMu   sync.Mutex
	spaceFail bool
	// spaceEvents 向已连接的 Web / Android 推送对话空间变更(SSE)。
	spaceEvents *spaceBroker
	// zipJobs 保存 ZIP 解压后台任务(进度 / 取消 / 结果)。
	zipJobs *zipJobManager
	// authRate 对公开认证接口按 IP 限速,挡住Username spray。
	authRate *authRateLimiter
}

// NewServer creates the HTTP mux with all routes registered.
func NewServer(cfg *Config) *Server {
	s := &Server{
		cfg:            cfg,
		mux:            http.NewServeMux(),
		uploads:        newUploadSessionStore(),
		davLocks:       webdav.NewMemLS(),
		devices:        newDeviceRegistry(cfg.DataDir),
		auth:           newAuthStore(cfg.DataDir, cfg.IdleLockMinutes),
		inbox:          newInboxStore(cfg.DataDir),
		backup:         newBackupManager(cfg.DataDir),
		audit:          newAuditLog(cfg.DataDir),
		shares:         newShareStore(cfg.DataDir),
		dup:            newDupScanState(),
		alerts:         newAlertStore(cfg.DataDir),
		diskHealth:     &diskHealthCache{},
		patrol:         newPatrolManager(cfg.DataDir),
		content:        &contentIndexer{},
		organize:       newOrganizeManager(cfg.DataDir),
		playback:       newPlaybackStore(cfg.DataDir),
		playlists:      newPlaylistStore(cfg.DataDir),
		collections:    newCollectionStore(cfg.DataDir),
		backupPrefs:    newBackupPrefsStore(cfg.DataDir),
		vaultTransfers: newVaultTransferStore(cfg.DataDir),
		io:             newIOLimiter(cfg.IOConcurrency),
		thumbs:         newThumbGen(ffmpegThumbConcurrency, thumbFailTTL),
		vaultTasks:     newVaultTaskManager(cfg.DataDir),
		vaultEncryptCh: make(chan struct{}, 1),
		vaultRoot:      resolveVaultDir(cfg),
		spaceEvents:    newSpaceBroker(),
		zipJobs:        newZipJobManager(),
		authRate:       newAuthRateLimiter(),
	}
	// 统一后台任务框架(S3):每个 kind 独立持久化,保留最近 20 条结果。
	s.jobs = NewJobManager(nil)
	s.jobs.RegisterStore(NewJobStore(cfg.DataDir, JobKind("patrol"), 20))
	s.jobs.RegisterStore(NewJobStore(cfg.DataDir, JobKind("organize"), 20))
	s.jobs.RegisterStore(NewJobStore(cfg.DataDir, JobKind("content"), 20))
	s.recoverJobs()

	api := http.NewServeMux()
	for _, rt := range s.apiRoutes() {
		api.HandleFunc(rt.Method+" "+rt.Pattern, rt.Handler)
	}

	s.mux.Handle("/api/", s.recoverPanic(s.withToken(s.auditLog(s.recordDevice(s.logRequests(api))))))
	s.mux.Handle("/dav/", s.withWebDAVAuth(s.auditWebDAV(s.recordDevice(s.logRequests(http.HandlerFunc(s.handleWebDAV))))))
	// 分享链接公开访问(免登录),更具体的路径优先于 /api/
	s.mux.HandleFunc("GET /api/share/{id}", s.handleShareInfo)
	s.mux.HandleFunc("GET /api/share/{id}/raw", s.handleShareRaw)
	s.mux.HandleFunc("GET /s/{id}", s.handleSharePage)
	s.mux.HandleFunc("GET /api/inbox/{id}", s.handleInboxPublicInfo)
	s.mux.HandleFunc("POST /api/inbox/{id}/upload", s.handleInboxUpload)
	s.mux.HandleFunc("GET /c/{id}", s.handleInboxPage)
	// 配对相关接口必须免 token(新设备还没有令牌),注册在更具体的路径上即可优先于 /api/
	s.mux.HandleFunc("GET /api/pair", s.handlePairInfo)
	s.mux.HandleFunc("GET /api/pair/qr", s.handlePairQR)
	s.mux.HandleFunc("GET /pair", s.handlePairPage)
	s.mux.Handle("/ui/", uiHandler(uiFS))
	// 浏览器在站点根路径请求 /favicon.ico(不带 /ui/ 前缀),直接从 UI 目录供给
	s.mux.HandleFunc("GET /favicon.ico", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, uiFS, "favicon.ico")
	})
	s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		http.Redirect(w, r, "/ui/", http.StatusFound)
	})
	return s
}

// Handler returns the root handler.
func (s *Server) Handler() http.Handler { return s.securityHeaders(s.mux) }

// recoverJobs 在服务启动时调用:把上次进程中断的未完成作业报告到历史,
// 实现「服务重启后恢复/报告未完成作业」的验收点。
func (s *Server) recoverJobs() {
	if s.jobs == nil {
		return
	}
	for _, kind := range []JobKind{JobKind("patrol"), JobKind("organize"), JobKind("content")} {
		store := s.jobs.storeFor(kind)
		if store == nil {
			continue
		}
		for _, key := range store.Recover(kind) {
			log.Printf("S3 后台任务: 上次启动前未完成的作业已标记为中断 kind=%s key=%s", kind, key)
		}
	}
}

// securityHeaders 为所有响应补充基础安全响应头。
func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		// CSP:UI 全部资源同源;index.html 有少量内联 style 属性,故 style-src 放开 unsafe-inline。
		// 视频/缩略图用 blob/data URL,EventSource 走同源;不放行 eval 与任意外链。
		h.Set("Content-Security-Policy", "default-src 'self'; "+
			"script-src 'self'; style-src 'self' 'unsafe-inline'; "+
			"img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; "+
			"connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
		next.ServeHTTP(w, r)
	})
}

// recoverPanic 兜底处理器中的 panic:记录堆栈并返回 500,避免直接断开连接且无留痕。
func (s *Server) recoverPanic(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("panic %s %s: %v\n%s", r.Method, r.URL.Path, rec, debug.Stack())
				writeErr(w, http.StatusInternalServerError, "服务器内部错误")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

// ListenAddr formats host:port for net.Listen.
func (s *Server) ListenAddr() string {
	return net.JoinHostPort(s.cfg.Host, strconv.Itoa(s.cfg.Port))
}

// slowRequestThreshold 超过这个耗时的请求单独打一条 WARN,便于事后找慢接口。
const slowRequestThreshold = time.Second

// requestIDKey 是 request id 在 context 中的键。
type requestIDKey struct{}

// requestIDFrom 取出当前请求的 id(未经过 logRequests 时返回空串)。
func requestIDFrom(r *http.Request) string {
	if r == nil {
		return ""
	}
	if v, ok := r.Context().Value(requestIDKey{}).(string); ok {
		return v
	}
	return r.Header.Get("X-Request-ID")
}

// logRequests 为每个请求分配/透传 X-Request-ID,记录访问日志并在慢请求时告警。
// request id 会写入 context,后续审计条目可反查同一请求。
func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rid := strings.TrimSpace(r.Header.Get("X-Request-ID"))
		if rid == "" || len(rid) > 64 {
			// 不信任超长的外部 id,避免日志被塞爆;合法 id 直接透传以便跨端串联。
			rid = newUploadID()[:12]
		}
		w.Header().Set("X-Request-ID", rid)
		r = r.WithContext(context.WithValue(r.Context(), requestIDKey{}, rid))
		lrw := &loggingResponseWriter{ResponseWriter: w, status: 200}
		next.ServeHTTP(lrw, r)
		dur := time.Since(start)
		user := currentUserName(r)
		log.Printf("req=%s %s %s status=%d dur=%s bytes=%d user=%s ip=%s", rid, r.Method, r.URL.Path,
			lrw.status, dur.Round(time.Millisecond), lrw.bytes, user, clientIP(r))
		if dur >= slowRequestThreshold {
			log.Printf("WARN 慢请求 req=%s %s %s status=%d dur=%s bytes=%d user=%s ip=%s",
				rid, r.Method, r.URL.Path, lrw.status, dur.Round(time.Millisecond), lrw.bytes, user, clientIP(r))
		}
	})
}

type loggingResponseWriter struct {
	http.ResponseWriter
	status int
	wrote  bool
	bytes  int64
}

func (w *loggingResponseWriter) WriteHeader(code int) {
	if !w.wrote {
		w.status = code
		w.wrote = true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *loggingResponseWriter) Write(p []byte) (int, error) {
	n, err := w.ResponseWriter.Write(p)
	w.bytes += int64(n)
	if !w.wrote {
		w.status = 200
		w.wrote = true
	}
	return n, err
}

// Flush 透传,保证流式响应(如视频/下载)不被日志包装阻断。
func (w *loggingResponseWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// withToken enforces authentication and role-based authorization.
// 未配置任何用户且未设口令时开放访问(局域网单机默认行为)。
// 否则接受两种凭据:全局访问口令(视为 admin 兜底)或用户登录会话 token。
func (s *Server) withToken(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if s.authRate != nil && (p == "/api/auth/login" || p == "/api/register" ||
			p == "/api/setup/complete") && !s.authRate.allow(clientIP(r)) {
			w.Header().Set("Retry-After", strconv.Itoa(s.authRate.retryAfter(clientIP(r))))
			writeErr(w, http.StatusTooManyRequests, "请求过于频繁,请稍后再试")
			return
		}
		if p == "/api/health" || p == "/api/auth/status" || p == "/api/auth/login" ||
			p == "/api/register" ||
			p == "/api/setup/status" || p == "/api/setup/complete" {
			next.ServeHTTP(w, r)
			return
		}
		if s.cfg.Token == "" && !s.auth.MultiUser() {
			next.ServeHTTP(w, r)
			return
		}
		got := r.Header.Get("X-Token")
		if got == "" {
			got = r.URL.Query().Get("token")
		}
		var sess *Session
		// 配置令牌用恒定时间比较,避免经响应耗时逐字节探测;会话令牌仍走哈希查表。
		if s.cfg.Token != "" && subtleEqual(got, s.cfg.Token) {
			sess = &Session{Username: "admin", Role: "admin", Token: got}
		} else if ss := s.auth.Get(got); ss != nil {
			sess = ss
		}
		if sess == nil {
			writeErr(w, http.StatusUnauthorized, "未登录或登录已过期")
			return
		}
		if !s.authorize(sess, r) {
			writeErr(w, http.StatusForbidden, "无权限执行此操作")
			return
		}
		next.ServeHTTP(w, r.WithContext(withUser(r.Context(), sess)))
	})
}

// authorize 根据角色限制访问,决策完全来自路由表(routes.go 的 apiRoute.Role)。
// 路由表是唯一决策来源:新增 /api/ 接口必须显式声明 Role,否则 routeRoleFor
// 返回「未知路由」并被 fail-closed 拒绝(403),不再像旧实现那样默认放行。
//
// 角色决策规则(与 route_test.go 授权矩阵一一对应):
//   - admin 始终放行(管理台不会被自己的策略锁死)。
//   - user 允许 Role != roleAdmin 的路由(即 roleAny / roleUser)。
//   - viewer 仅允许 Role == roleAny 的路由(只读 + 账号私有写例外,如
//     playback / alerts/ack / auth / vault unlock|lock / users/password)。
//   - 未知路由(不在表中)一律拒绝。
func (s *Server) authorize(sess *Session, r *http.Request) bool {
	if sess == nil {
		return false
	}
	if sess.Role == "admin" {
		return true
	}
	role, ok := routeRoleFor(r.Method, r.URL.Path)
	if !ok {
		// 未知路由:fail-closed,不泄露路由是否存在,也不默认放行。
		return false
	}
	switch sess.Role {
	case "user":
		// user 被拒绝的只有 roleAdmin(管理员专属)路由。
		return role != roleAdmin
	case "viewer":
		// viewer 只能访问 roleAny 路由(只读端点与账号私有数据写例外)。
		return role == roleAny
	default:
		return false
	}
}

// clientIP 返回请求来源 IP。
// 只有当 TCP 对端是本机(回环)反向代理时,才采信 X-Forwarded-For 的第一个 IP;
// 否则一律用真实套接字对端地址(RemoteAddr)。这样局域网 / 远程客户端无法通过
// 伪造 X-Forwarded-For 头来污染审计日志或绕过基于 IP 的限制。
func clientIP(r *http.Request) string {
	peer := remoteHost(r)
	if isLoopbackIP(peer) {
		if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
			if ip := strings.TrimSpace(strings.Split(fwd, ",")[0]); ip != "" {
				return ip
			}
		}
	}
	return peer
}

// remoteHost 提取 RemoteAddr 的主机部分(去掉端口);解析失败时原样返回。
func remoteHost(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// isLoopbackIP 判断是否为本机回环地址(IPv4 127.x.x.x 或 IPv6 ::1)。
func isLoopbackIP(ip string) bool {
	if net.ParseIP(ip).IsLoopback() {
		return true
	}
	return strings.EqualFold(ip, "localhost")
}

// ---- JSON helpers ----

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func readJSON(r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(nil, r.Body, 1<<20) // 1MB
	return json.NewDecoder(r.Body).Decode(dst)
}

// ---- handlers ----

// excluded reports whether abs sits inside an excluded sub-path of its library.
func (s *Server) excluded(lib *Library, abs string) bool {
	return s.cfg.ExcludedAbs(lib, abs)
}

// handleHealth returns basic service info plus a health breakdown (index/ffmpeg).
func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	resp := map[string]any{
		"ok":      true,
		"version": Version,
		"name":    s.cfg.DisplayName(),
	}
	if s.index != nil {
		resp["index"] = s.index.Status()
	} else {
		resp["index"] = map[string]any{"enabled": false}
	}
	resp["ffmpeg"] = map[string]any{"ok": findFFmpeg() != ""}
	resp["content"] = map[string]any{"enabled": s.index != nil && s.content != nil}
	// 后台重任务的 IO 限流状态:排队数持续偏高说明后台任务过密,可据此降频。
	resp["io"] = s.io.Stats()
	writeJSON(w, 200, resp)
}

func (s *Server) handleListLibs(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.cfg.Libraries)
}

type addLibReq struct {
	Name     string   `json:"name"`
	Path     string   `json:"path"`
	ReadOnly bool     `json:"readOnly"`
	Exclude  []string `json:"exclude"`
}

func (s *Server) handleAddLib(w http.ResponseWriter, r *http.Request) {
	var req addLibReq
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	req.Path = strings.TrimSpace(req.Path)
	req.Name = strings.TrimSpace(req.Name)
	if req.Path == "" {
		writeErr(w, 400, "路径不能为空")
		return
	}
	if !filepath.IsAbs(req.Path) {
		writeErr(w, 400, "请填写绝对路径,例如 D:\\媒体")
		return
	}
	info, err := os.Stat(req.Path)
	if err != nil {
		// 手输的路径不存在:按输入直接创建(MkdirAll 会一并补建缺失的父目录)
		if mkErr := os.MkdirAll(req.Path, 0o755); mkErr != nil {
			writeErr(w, 400, "路径不存在且创建失败: "+mkErr.Error())
			return
		}
		info, err = os.Stat(req.Path)
		if err != nil || !info.IsDir() {
			writeErr(w, 400, "路径不存在或不是目录")
			return
		}
	} else if !info.IsDir() {
		writeErr(w, 400, "该路径是文件,不是目录")
		return
	}
	abs, err := filepath.Abs(req.Path)
	if err != nil {
		writeErr(w, 400, "路径无效")
		return
	}
	for _, l := range s.cfg.Libraries {
		if strings.EqualFold(filepath.Clean(l.Path), filepath.Clean(abs)) {
			writeErr(w, 409, "该路径已注册")
			return
		}
	}
	if req.Name == "" {
		req.Name = filepath.Base(abs)
	}
	lib := Library{
		ID:       nextLibID(s.cfg),
		Name:     req.Name,
		Path:     abs,
		ReadOnly: req.ReadOnly,
		Enabled:  true,
		Exclude:  cleanExcludes(req.Exclude),
	}
	s.cfg.Libraries = append(s.cfg.Libraries, lib)
	if err := s.cfg.SaveConfig(); err != nil {
		writeErr(w, 500, "保存配置失败: "+err.Error())
		return
	}
	if s.index != nil {
		s.index.RescanLib(s.cfg, lib.ID)
	}
	writeJSON(w, 200, lib)
}

func nextLibID(cfg *Config) string {
	used := map[string]bool{}
	for _, l := range cfg.Libraries {
		used[l.ID] = true
	}
	for i := 1; ; i++ {
		id := "lib" + strconv.Itoa(i)
		if !used[id] {
			return id
		}
	}
}

func (s *Server) handleRemoveLib(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	var keep []Library
	found := false
	for _, l := range s.cfg.Libraries {
		if l.ID == id {
			found = true
			continue
		}
		keep = append(keep, l)
	}
	if !found {
		writeErr(w, 404, "存储库不存在")
		return
	}
	s.cfg.Libraries = keep
	if err := s.cfg.SaveConfig(); err != nil {
		writeErr(w, 500, "保存配置失败: "+err.Error())
		return
	}
	if s.index != nil {
		s.index.RemoveLibRows(id)
	}
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// lsResp is the directory listing response.
type lsResp struct {
	Lib     Library       `json:"lib"`
	Path    string        `json:"path"`
	Entries []ListEntries `json:"entries"`
	Exists  bool          `json:"exists"`
}

func (s *Server) handleList(w http.ResponseWriter, r *http.Request) {
	vp := r.URL.Query().Get("vpath")
	lib, abs, err := s.cfg.Resolve(vp)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	resp := lsResp{Lib: *lib, Path: vp}
	if s.inVault(abs) {
		writeErr(w, 403, "请通过「隐私保险箱」访问")
		return
	}
	if s.excluded(lib, abs) {
		writeErr(w, 403, "该目录已被排除")
		return
	}
	info, statErr := os.Stat(abs)
	if statErr != nil || !info.IsDir() {
		resp.Exists = false
		writeJSON(w, 200, resp)
		return
	}
	resp.Exists = true
	ents, err := s.dirEntriesFiltered(lib, abs)
	if err != nil {
		writeErr(w, 500, "读取目录失败: "+err.Error())
		return
	}
	resp.Entries = ents
	writeJSON(w, 200, resp)
}

// handleRaw streams a file with full Range support (206) — the core of
// in-browser video playback with seeking.
func (s *Server) handleRaw(w http.ResponseWriter, r *http.Request) {
	vp := r.URL.Query().Get("vpath")
	lib, abs, err := s.cfg.Resolve(vp)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if s.inVault(abs) {
		writeErr(w, 403, "请通过「隐私保险箱」访问")
		return
	}
	if s.excluded(lib, abs) {
		writeErr(w, 403, "该路径已被排除")
		return
	}
	if s.inTrash(abs) {
		writeErr(w, 403, "回收站中的文件请通过「回收站」访问")
		return
	}
	info, err := os.Stat(abs)
	if err != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	if info.IsDir() {
		writeErr(w, 400, "这是目录")
		return
	}
	f, err := os.Open(abs)
	if err != nil {
		writeErr(w, 500, "打开文件失败: "+err.Error())
		return
	}
	defer f.Close()

	if r.URL.Query().Get("dl") != "" {
		w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+urlPathEscape(BaseVirtual(vp)))
	}
	w.Header().Set("Accept-Ranges", "bytes")
	// ServeContent handles Range/If-Range/206 automatically.
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func urlPathEscape(s string) string {
	// minimal RFC 5987 filename* escaping; browsers handle encoded UTF-8
	var b strings.Builder
	for _, c := range []byte(s) {
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
			c == '-' || c == '.' || c == '_' || c == '~' {
			b.WriteByte(c)
		} else {
			const hexd = "0123456789ABCDEF"
			b.WriteByte('%')
			b.WriteByte(hexd[c>>4])
			b.WriteByte(hexd[c&0xf])
		}
	}
	return b.String()
}

func (s *Server) handleMkdir(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VPath string `json:"vpath"`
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
		writeErr(w, 403, "请通过「隐私保险箱」操作")
		return
	}
	if lib.ReadOnly {
		writeErr(w, 403, errReadOnly.Error())
		return
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		writeErr(w, 500, "创建目录失败: "+err.Error())
		return
	}
	s.indexUpdate(IndexChange{Add: req.VPath})
	writeJSON(w, 200, map[string]string{"vpath": req.VPath})
}

func (s *Server) handleRename(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VPath   string `json:"vpath"`
		NewName string `json:"newName"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if !SafeName(req.NewName) {
		writeErr(w, 400, "名称不合法")
		return
	}
	lib, abs, err := s.cfg.Resolve(req.VPath)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if s.inVault(abs) {
		writeErr(w, 403, "请通过「隐私保险箱」操作")
		return
	}
	if lib.ReadOnly {
		writeErr(w, 403, errReadOnly.Error())
		return
	}
	dst := filepath.Join(filepath.Dir(abs), req.NewName)
	if _, err := os.Stat(dst); err == nil {
		writeErr(w, 409, "同名文件已存在")
		return
	}
	if err := os.Rename(abs, dst); err != nil {
		writeErr(w, 500, "重命名失败: "+err.Error())
		return
	}
	newVPath := JoinVirtual(DirVirtual(req.VPath), req.NewName)
	s.indexUpdate(IndexChange{Remove: req.VPath}, IndexChange{Add: newVPath})
	writeJSON(w, 200, map[string]string{"vpath": newVPath})
}

func (s *Server) handleDelete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VPath     string `json:"vpath"`
		Recursive bool   `json:"recursive"`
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
		writeErr(w, 403, "请通过「隐私保险箱」操作")
		return
	}
	if lib.ReadOnly {
		writeErr(w, 403, errReadOnly.Error())
		return
	}
	if filepath.Clean(abs) == filepath.Clean(lib.Path) {
		writeErr(w, 400, "不能删除存储库根目录")
		return
	}
	info, err := os.Stat(abs)
	if err != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	if s.inTrash(abs) {
		writeErr(w, 403, "回收站中的文件请通过「回收站」访问")
		return
	}
	var derr error
	if info.IsDir() {
		// 移入回收站(同一存储库内),失败再彻底删除
		if _, terr := s.moveToTrash(lib, abs); terr != nil {
			derr = os.RemoveAll(abs)
		}
	} else {
		if _, terr := s.moveToTrash(lib, abs); terr != nil {
			derr = os.Remove(abs)
		}
	}
	if derr != nil {
		writeErr(w, 500, "删除失败: "+derr.Error())
		return
	}
	s.indexUpdate(IndexChange{Remove: req.VPath})
	writeJSON(w, 200, map[string]bool{"ok": true})
}
