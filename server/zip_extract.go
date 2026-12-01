package main

// ============================================================
//  归档预览与安全解压(ZIP / TAR / TAR.GZ / TGZ / GZ)
//
//  预览:只读列出归档内的目录 / 文件名 / 大小,支持逐级浏览,不改动磁盘。
//  解压:选择条目解压到用户指定的存储库目录,作为后台任务执行,可查询进度与取消。
//  各种格式的统一遍历见 archive.go。
//
//  安全边界:
//   - 条目路径必须落在目标目录内:拒绝绝对路径、盘符、`..` 段与 Windows 非法字符;
//   - 拒绝符号链接与设备文件,只创建普通文件和目录;
//   - 限制条目数、解压总大小与单条目压缩比(压缩炸弹),实际写入时再次累计校验;
//   - 每个文件先写 `.part`,成功才改名;失败 / 取消时删除 `.part`,不留半成品。
// ============================================================

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	// zipPreviewMaxEntries 单次预览最多返回的条目数(超出时标记 truncated)。
	zipPreviewMaxEntries = 2000
	// zipPreviewMaxScan 预览时最多扫描的中央目录条目数,防止极端归档拖慢响应。
	zipPreviewMaxScan = 200000
	// zipExtractMaxEntries 单次解压最多选择的条目数。
	zipExtractMaxEntries = 20000
	// zipExtractMaxTotal 单次解压允许的最大写入字节数。
	zipExtractMaxTotal = int64(20) << 30 // 20 GiB
	// zipExtractMaxRatio 单条目压缩比上限(仅对超过 zipExtractRatioFloor 的条目检查)。
	zipExtractMaxRatio = 200
	// zipExtractRatioFloor 压缩比检查的起始未压缩大小。
	zipExtractRatioFloor = int64(64) << 20 // 64 MiB
	// zipExtractMaxSkipped 任务结果里最多保留的跳过原因条数。
	zipExtractMaxSkipped = 100
)

// zipEntryPath 把归档条目名规范化为 "/" 分隔的相对路径。
// ok=false 表示条目名不安全(绝对路径、盘符、`..`、非法字符等),调用方应拒绝或跳过。
func zipEntryPath(name string) (string, bool) {
	if name == "" || strings.ContainsRune(name, 0) {
		return "", false
	}
	n := strings.ReplaceAll(name, "\\", "/")
	n = strings.TrimRight(n, "/")
	if n == "" || strings.HasPrefix(n, "/") {
		return "", false
	}
	// 盘符 / UNC 形式(如 C:/ 或 //server/share)
	if len(n) >= 2 && n[1] == ':' {
		return "", false
	}
	clean := path.Clean(n)
	if clean == "." || clean == ".." || strings.HasPrefix(clean, "../") {
		return "", false
	}
	for _, seg := range strings.Split(clean, "/") {
		if seg == "" || seg == "." || seg == ".." || !SafeName(seg) || zipReservedSegment(seg) {
			return "", false
		}
	}
	return clean, true
}

// zipReservedSegment 判断路径段是否是 Windows 设备名(含带扩展名的形式,如 nul.txt)。
func zipReservedSegment(seg string) bool {
	base := strings.ToUpper(seg)
	if i := strings.IndexByte(base, '.'); i >= 0 {
		base = base[:i]
	}
	switch base {
	case "CON", "PRN", "AUX", "NUL":
		return true
	}
	if len(base) == 4 && (strings.HasPrefix(base, "COM") || strings.HasPrefix(base, "LPT")) &&
		base[3] >= '1' && base[3] <= '9' {
		return true
	}
	return false
}

// zipEntrySelected 判断归档条目是否命中用户选择。
// selected 为空表示全选;目录选择会覆盖其下所有子条目。
func zipEntrySelected(name string, selected []string) bool {
	if len(selected) == 0 {
		return true
	}
	clean := strings.TrimRight(strings.ReplaceAll(name, "\\", "/"), "/")
	for _, raw := range selected {
		sel := strings.TrimRight(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"), "/")
		if sel == "" {
			continue
		}
		if clean == sel || strings.HasPrefix(clean, sel+"/") {
			return true
		}
	}
	return false
}

// zipUnsupportedMethod 判断压缩算法是否超出 archive/zip 内置支持(Store / Deflate)。
func zipUnsupportedMethod(f *zip.File) bool {
	return f.Method != zip.Store && f.Method != zip.Deflate
}

// ---------------------------- 预览 ----------------------------

type zipPreviewEntry struct {
	Name    string `json:"name"` // 归档内完整路径;目录以 "/" 结尾,用于选择
	Rel     string `json:"rel"`  // 当前目录下的显示名
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size"` // 目录为子项未压缩大小合计
	ModTime int64  `json:"modTime"`
	Unsafe  bool   `json:"unsafe,omitempty"`
	Symlink bool   `json:"symlink,omitempty"`
	Encrypt bool   `json:"encrypted,omitempty"`
	Unsup   bool   `json:"unsupported,omitempty"`
}

type zipPreviewChild struct {
	name    string
	isDir   bool
	size    int64
	modTime int64
	unsafe  bool
	symlink bool
	encrypt bool
	unsup   bool
}

// handleZipList GET /api/zip/list?vpath=/lib1/a.zip&dir=sub
// 只读预览:列出当前目录下的直接子项,目录大小为其下文件未压缩大小合计。
func (s *Server) handleZipList(w http.ResponseWriter, r *http.Request) {
	vp := strings.TrimSpace(r.URL.Query().Get("vpath"))
	lib, abs, err := s.cfg.Resolve(vp)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if s.inVault(abs) {
		writeErr(w, 403, "保险箱内容请通过「隐私保险箱」访问")
		return
	}
	if s.excluded(lib, abs) {
		writeErr(w, 403, "该路径已被排除")
		return
	}
	if s.inTrash(abs) {
		writeErr(w, 403, "回收站内容无法预览")
		return
	}
	info, err := os.Stat(abs)
	if err != nil || info.IsDir() {
		writeErr(w, 404, "压缩包不存在")
		return
	}

	dir := strings.Trim(strings.ReplaceAll(r.URL.Query().Get("dir"), "\\", "/"), "/")
	if dir != "" {
		if clean, ok := zipEntryPath(dir); ok {
			dir = clean
		} else {
			writeErr(w, 400, "目录参数无效")
			return
		}
	}

	kind := archiveKindOf(filepath.Base(abs))
	if kind == archiveNone {
		writeErr(w, 400, "不是支持的压缩格式(支持 ZIP / TAR / TAR.GZ / TGZ / GZ)")
		return
	}
	walker, err := openArchive(abs, kind)
	if err != nil {
		writeErr(w, 400, "无法读取 "+archiveLabel(kind)+" 文件")
		return
	}
	defer walker.Close()

	children := map[string]*zipPreviewChild{}
	filesTotal := 0
	var sizeTotal int64
	scanned := 0
	truncated := false
	walkErr := walker.Walk(context.Background(), func(e archiveEntry, _ io.Reader) error {
		if scanned >= zipPreviewMaxScan {
			truncated = true
			return errStopWalk
		}
		scanned++
		clean, ok := zipEntryPath(e.Name)
		if !e.IsDir {
			filesTotal++
			if e.Size > 0 {
				sizeTotal += e.Size
			}
		}
		if !ok {
			// 不安全条目只在根目录展示,且不可勾选。
			if dir == "" {
				children[e.Name] = &zipPreviewChild{name: e.Name, isDir: e.IsDir, unsafe: true}
			}
			return nil
		}
		rel := clean
		if dir != "" {
			if rel == dir || !strings.HasPrefix(rel, dir+"/") {
				return nil
			}
			rel = strings.TrimPrefix(rel, dir+"/")
		}
		if rel == "" {
			return nil
		}
		parts := strings.SplitN(rel, "/", 2)
		if len(parts) == 2 {
			// 更深层路径:聚合成子目录
			c := children[parts[0]]
			if c == nil {
				c = &zipPreviewChild{name: parts[0], isDir: true}
				children[parts[0]] = c
			}
			c.isDir = true
			if !e.IsDir && e.Size > 0 {
				c.size += e.Size
			}
			c.modTime = maxInt64(c.modTime, e.ModTime)
			return nil
		}
		c := children[parts[0]]
		if c == nil {
			c = &zipPreviewChild{name: parts[0]}
			children[parts[0]] = c
		}
		if e.IsDir {
			c.isDir = true
		} else if !c.isDir {
			c.size = e.Size
		}
		c.modTime = maxInt64(c.modTime, e.ModTime)
		c.encrypt = c.encrypt || e.Encrypt
		c.symlink = c.symlink || e.Symlink
		c.unsup = c.unsup || e.Unsup
		return nil
	})
	if walkErr != nil {
		writeErr(w, 400, "读取归档失败: "+walkErr.Error())
		return
	}

	all := make([]*zipPreviewChild, 0, len(children))
	for _, c := range children {
		all = append(all, c)
	}
	sort.Slice(all, func(i, j int) bool {
		if all[i].isDir != all[j].isDir {
			return all[i].isDir
		}
		return strings.ToLower(all[i].name) < strings.ToLower(all[j].name)
	})

	entries := make([]zipPreviewEntry, 0, min(len(all), zipPreviewMaxEntries))
	for _, c := range all {
		if len(entries) >= zipPreviewMaxEntries {
			truncated = true
			break
		}
		full := c.name
		if dir != "" {
			full = dir + "/" + full
		}
		if c.isDir {
			full += "/"
		}
		entries = append(entries, zipPreviewEntry{
			Name: full, Rel: c.name, IsDir: c.isDir, Size: c.size, ModTime: c.modTime,
			Unsafe: c.unsafe, Symlink: c.symlink, Encrypt: c.encrypt, Unsup: c.unsup,
		})
	}

	writeJSON(w, 200, map[string]any{
		"name":      filepath.Base(abs),
		"size":      info.Size(),
		"dir":       dir,
		"entries":   entries,
		"total":     scanned,
		"files":     filesTotal,
		"totalSize": sizeTotal,
		"truncated": truncated,
	})
}

// ---------------------------- 解压任务 ----------------------------

type zipJobManager struct {
	mu   sync.Mutex
	jobs map[string]*zipExtractJob
	seq  int
}

func newZipJobManager() *zipJobManager {
	return &zipJobManager{jobs: map[string]*zipExtractJob{}}
}

type zipExtractJob struct {
	mu         sync.Mutex
	ID         string
	State      string // running | done | error | canceled
	Total      int
	Done       int
	BytesTotal int64
	BytesDone  int64
	Current    string
	Err        string
	Skipped    []string
	Dest       string
	DestVPath  string
	Entries    []string // 用户勾选的条目;空表示全选
	CreatedDir bool     // 目标子文件夹是否由本次任务创建(失败时尝试清理空目录)
	cancel     context.CancelFunc
	ended      time.Time
}

type zipExtractStatus struct {
	ID         string   `json:"id"`
	State      string   `json:"state"`
	Total      int      `json:"total"`
	Done       int      `json:"done"`
	BytesTotal int64    `json:"bytesTotal"`
	BytesDone  int64    `json:"bytesDone"`
	Current    string   `json:"current"`
	Error      string   `json:"error,omitempty"`
	Skipped    []string `json:"skipped,omitempty"`
	Dest       string   `json:"dest"`
}

func (j *zipExtractJob) snapshot() zipExtractStatus {
	j.mu.Lock()
	defer j.mu.Unlock()
	out := zipExtractStatus{
		ID: j.ID, State: j.State, Total: j.Total, Done: j.Done,
		BytesTotal: j.BytesTotal, BytesDone: j.BytesDone, Current: j.Current,
		Error: j.Err, Dest: j.DestVPath,
	}
	if len(j.Skipped) > 0 {
		out.Skipped = append([]string(nil), j.Skipped...)
	}
	return out
}

// skipLocked 记录一条跳过原因(调用方需持有 j.mu)。
func (j *zipExtractJob) skipLocked(msg string) {
	if len(j.Skipped) < zipExtractMaxSkipped {
		j.Skipped = append(j.Skipped, msg)
	}
}

func (j *zipExtractJob) finish(state, errMsg string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	if j.State == "canceled" && state != "canceled" {
		return // 用户已取消,不再覆盖状态
	}
	j.State = state
	if errMsg != "" {
		j.Err = errMsg
	}
	j.Current = ""
	j.ended = time.Now()
}

func (m *zipJobManager) add(j *zipExtractJob) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.jobs == nil {
		m.jobs = map[string]*zipExtractJob{}
	}
	m.jobs[j.ID] = j
	// 只保留最近 20 个任务,优先清理已结束的最旧任务。
	for len(m.jobs) > 20 {
		var oldest *zipExtractJob
		var oldestAt time.Time
		for _, x := range m.jobs {
			x.mu.Lock()
			finished := x.State != "running"
			at := x.ended
			x.mu.Unlock()
			if !finished {
				continue
			}
			if oldest == nil || at.Before(oldestAt) {
				oldest = x
				oldestAt = at
			}
		}
		if oldest == nil {
			break
		}
		delete(m.jobs, oldest.ID)
	}
}

func (m *zipJobManager) get(id string) *zipExtractJob {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.jobs[id]
}

// zipJobsMgr 懒初始化任务管理器(测试里手工构造的 Server 没有走 NewServer)。
func (s *Server) zipJobsMgr() *zipJobManager {
	if s.zipJobs == nil {
		s.zipJobs = newZipJobManager()
	}
	return s.zipJobs
}

type zipExtractReq struct {
	VPath   string   `json:"vpath"`
	Dest    string   `json:"dest"`
	Subdir  string   `json:"subdir"`
	Entries []string `json:"entries"`
	Mode    string   `json:"mode"` // rename(默认) | skip | overwrite
}

// handleZipExtract POST /api/zip/extract
// 同步做参数与归档安全校验,通过后启动后台任务并返回任务 ID。
func (s *Server) handleZipExtract(w http.ResponseWriter, r *http.Request) {
	var req zipExtractReq
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	srcLib, srcAbs, err := s.cfg.Resolve(req.VPath)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if s.inVault(srcAbs) {
		writeErr(w, 403, "保险箱内容请通过「隐私保险箱」访问")
		return
	}
	if s.excluded(srcLib, srcAbs) {
		writeErr(w, 403, "该路径已被排除")
		return
	}
	if s.inTrash(srcAbs) {
		writeErr(w, 403, "回收站内容无法解压")
		return
	}
	info, err := os.Stat(srcAbs)
	if err != nil || info.IsDir() {
		writeErr(w, 404, "压缩包不存在")
		return
	}

	destLib, destAbs, err := s.cfg.Resolve(req.Dest)
	if err != nil {
		writeErr(w, 400, "目标目录无效: "+err.Error())
		return
	}
	if s.inVault(destAbs) {
		writeErr(w, 403, "不能直接解压到保险箱目录")
		return
	}
	if s.excluded(destLib, destAbs) {
		writeErr(w, 403, "目标目录已被排除")
		return
	}
	if s.inTrash(destAbs) {
		writeErr(w, 403, "不能解压到回收站")
		return
	}
	if destLib.ReadOnly {
		writeErr(w, 403, "目标存储库为只读")
		return
	}
	if di, err := os.Stat(destAbs); err != nil || !di.IsDir() {
		writeErr(w, 404, "目标目录不存在")
		return
	}

	destVPath := VirtualPath(destLib, destAbs)
	createdDir := false
	subAbs := ""
	if sub := strings.TrimSpace(req.Subdir); sub != "" {
		if !SafeName(sub) {
			writeErr(w, 400, "子文件夹名称无效")
			return
		}
		subAbs = filepath.Join(destAbs, sub)
		if !withinRoot(destAbs, subAbs) {
			writeErr(w, 400, "子文件夹路径无效")
			return
		}
		si, statErr := os.Stat(subAbs)
		if statErr == nil && !si.IsDir() {
			writeErr(w, 409, "同名文件已存在,无法创建子文件夹")
			return
		}
		createdDir = os.IsNotExist(statErr)
		destAbs = subAbs
		destVPath = VirtualPath(destLib, destAbs)
	}

	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode != "skip" && mode != "overwrite" {
		mode = "rename"
	}

	kind := archiveKindOf(filepath.Base(srcAbs))
	if kind == archiveNone {
		writeErr(w, 400, "不是支持的压缩格式(支持 ZIP / TAR / TAR.GZ / TGZ / GZ)")
		return
	}
	if err := validateArchive(srcAbs, kind); err != nil {
		writeErr(w, 400, "无法读取 "+archiveLabel(kind)+" 文件: "+err.Error())
		return
	}

	// ZIP 中央目录读取成本低,同步预扫描以立即返回选择 / 限额错误;
	// TAR / GZ 需要顺序解压才能统计,放到后台任务里做,避免阻塞请求。
	var skipped []string
	fileTotal := 0
	var bytesTotal int64
	if kind == archiveZip {
		walker, err := openArchive(srcAbs, kind)
		if err != nil {
			writeErr(w, 400, "无法读取 ZIP 文件: "+err.Error())
			return
		}
		res, scanErr := archivePreScan(walker, req.Entries)
		_ = walker.Close()
		if scanErr != nil {
			writeErr(w, 400, "读取 ZIP 失败: "+scanErr.Error())
			return
		}
		if res.TooMany {
			writeErr(w, 400, "选中的条目过多,单次最多解压 20000 项")
			return
		}
		if res.Bytes > zipExtractMaxTotal {
			writeErr(w, 400, "解压后总大小超过 20 GiB 限制,请减少选择")
			return
		}
		if res.Picked == 0 {
			writeErr(w, 400, "没有可解压的条目")
			return
		}
		skipped, fileTotal, bytesTotal = res.Skipped, res.Files, res.Bytes
	}
	// 校验通过后再创建目标子文件夹,避免失败时留下空目录。
	if subAbs != "" {
		if err := os.MkdirAll(subAbs, 0o755); err != nil {
			writeErr(w, 500, "创建子文件夹失败: "+err.Error())
			return
		}
	}

	mgr := s.zipJobsMgr()
	ctx, cancel := context.WithCancel(context.Background())
	mgr.mu.Lock()
	mgr.seq++
	id := "zj" + itoa(mgr.seq)
	mgr.mu.Unlock()
	job := &zipExtractJob{
		ID: id, State: "running", Total: fileTotal, BytesTotal: bytesTotal,
		Skipped: skipped, Dest: destAbs, DestVPath: destVPath, CreatedDir: createdDir,
		Entries: req.Entries, cancel: cancel,
	}
	mgr.add(job)
	go s.runZipExtractJob(ctx, job, kind, srcAbs, destAbs, mode)
	writeJSON(w, 200, map[string]any{"id": id, "dest": destVPath, "total": fileTotal, "bytesTotal": bytesTotal, "skipped": skipped})
}

func appendSkip(list []string, msg string) []string {
	if len(list) < zipExtractMaxSkipped {
		return append(list, msg)
	}
	return list
}

// runZipExtractJob 在后台执行解压:先统计选中条目,再逐条目写 `.part` → 校验 → 改名。
func (s *Server) runZipExtractJob(ctx context.Context, job *zipExtractJob, kind archiveKind, srcAbs, destAbs, mode string) {
	if err := os.MkdirAll(destAbs, 0o755); err != nil {
		job.finish("error", "创建目标目录失败: "+err.Error())
		return
	}
	defer func() {
		job.mu.Lock()
		state, created := job.State, job.CreatedDir
		job.mu.Unlock()
		if created && state != "done" {
			_ = os.Remove(destAbs) // 失败 / 取消:仅当子文件夹为空时移除
		}
	}()

	// 第一遍:统计选中条目与总大小。ZIP 已在接口里同步扫描过,这里跳过。
	job.mu.Lock()
	needScan := job.Total == 0 && job.BytesTotal == 0
	entries := append([]string(nil), job.Entries...)
	job.mu.Unlock()
	if needScan {
		w, err := openArchive(srcAbs, kind)
		if err != nil {
			job.finish("error", "无法读取归档: "+err.Error())
			return
		}
		res, scanErr := archivePreScan(w, entries)
		_ = w.Close()
		if scanErr != nil {
			job.finish("error", "读取归档失败: "+scanErr.Error())
			return
		}
		if res.TooMany {
			job.finish("error", "选中的条目过多,单次最多解压 20000 项")
			return
		}
		if res.Bytes > zipExtractMaxTotal {
			job.finish("error", "解压后总大小超过 20 GiB 限制,请减少选择")
			return
		}
		if res.Picked == 0 {
			job.finish("error", "没有可解压的条目")
			return
		}
		job.mu.Lock()
		job.Total = res.Files
		job.BytesTotal = res.Bytes
		job.mu.Unlock()
	}

	w, err := openArchive(srcAbs, kind)
	if err != nil {
		job.finish("error", "无法读取归档: "+err.Error())
		return
	}
	defer w.Close()
	buf := make([]byte, 256*1024)
	walkErr := w.Walk(ctx, func(e archiveEntry, r io.Reader) error {
		clean, ok := zipEntryPath(e.Name)
		if !ok {
			return nil // 入口已过滤,防御性跳过
		}
		if !zipEntrySelected(clean, entries) {
			return nil
		}
		if e.Encrypt || e.Symlink || e.Unsup || (!e.IsDir && !e.Regular) {
			job.mu.Lock()
			job.skipLocked(clean + "(不安全的条目类型)")
			job.mu.Unlock()
			return nil
		}
		target := filepath.Join(destAbs, filepath.FromSlash(clean))
		if !withinRoot(destAbs, target) {
			job.mu.Lock()
			job.skipLocked(clean + "(越权路径)")
			job.mu.Unlock()
			return nil
		}
		if e.IsDir {
			if err := os.MkdirAll(target, 0o755); err != nil {
				job.mu.Lock()
				job.skipLocked(clean + "(创建目录失败)")
				job.mu.Unlock()
			}
			return nil
		}
		if err := s.extractOne(ctx, job, r, target, mode, buf); err != nil {
			if errors.Is(err, context.Canceled) {
				return context.Canceled
			}
			job.mu.Lock()
			job.skipLocked(clean + "(" + err.Error() + ")")
			job.mu.Unlock()
		}
		return nil
	})
	if ctx.Err() != nil || errors.Is(walkErr, context.Canceled) {
		job.finish("canceled", "")
		return
	}
	if walkErr != nil {
		job.finish("error", walkErr.Error())
		return
	}
	job.finish("done", "")
	s.indexUpdate(IndexChange{Add: job.DestVPath})
}

// extractOne 解压单个文件:同名策略处理 → 写临时 .part → 原子改名。
func (s *Server) extractOne(ctx context.Context, job *zipExtractJob, src io.Reader, target, mode string, buf []byte) error {
	parent := filepath.Dir(target)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return err
	}
	name := filepath.Base(target)
	if _, err := os.Stat(target); err == nil {
		switch mode {
		case "skip":
			return errors.New("同名文件已存在,已跳过")
		case "rename":
			target = filepath.Join(parent, uniqueName(parent, name))
		}
	}

	part := target + ".part"
	_ = os.Remove(part) // 清理上次遗留
	dst, err := os.OpenFile(part, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	success := false
	defer func() {
		_ = dst.Close()
		if !success {
			_ = os.Remove(part)
		}
	}()

	job.mu.Lock()
	job.Current = filepath.Base(target)
	job.mu.Unlock()

	for {
		if ctx.Err() != nil {
			return context.Canceled
		}
		n, rerr := src.Read(buf)
		if n > 0 {
			job.mu.Lock()
			if job.BytesDone+int64(n) > zipExtractMaxTotal {
				job.mu.Unlock()
				return errors.New("解压总大小超过 20 GiB 限制")
			}
			job.BytesDone += int64(n)
			job.mu.Unlock()
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return werr
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return rerr
		}
	}
	if err := dst.Close(); err != nil {
		return err
	}
	if err := os.Rename(part, target); err != nil {
		return err
	}
	success = true
	job.mu.Lock()
	job.Done++
	job.mu.Unlock()
	return nil
}

// handleZipExtractStatus GET /api/zip/extract/status?id=zj1
func (s *Server) handleZipExtractStatus(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	job := s.zipJobsMgr().get(id)
	if job == nil {
		writeErr(w, 404, "任务不存在")
		return
	}
	writeJSON(w, 200, job.snapshot())
}

// handleZipExtractCancel POST /api/zip/extract/cancel {id}
func (s *Server) handleZipExtractCancel(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	job := s.zipJobsMgr().get(strings.TrimSpace(req.ID))
	if job == nil {
		writeErr(w, 404, "任务不存在")
		return
	}
	job.mu.Lock()
	if job.cancel != nil {
		job.cancel()
	}
	if job.State == "running" {
		job.State = "canceled"
	}
	job.mu.Unlock()
	writeJSON(w, 200, map[string]any{"ok": true})
}

// zipEntrySize 把未压缩大小安全转换为 int64(损坏的头部不会变成负数)。
func zipEntrySize(f *zip.File) int64 {
	if f.UncompressedSize64 > uint64(1<<62) {
		return 1 << 62
	}
	return int64(f.UncompressedSize64)
}

// zipEntryCompressed 把压缩后大小安全转换为 int64;异常时为 -1。
func zipEntryCompressed(f *zip.File) int64 {
	if f.CompressedSize64 > uint64(1<<62) {
		return -1
	}
	return int64(f.CompressedSize64)
}

func maxInt64(a, b int64) int64 {
	if a > b {
		return a
	}
	return b
}
