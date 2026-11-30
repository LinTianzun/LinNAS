package main

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// ============================================================
//  保险箱导入 / 导出任务队列(可持久化、可续跑)
//
//  导入/导出不再一次性阻塞请求:创建任务后立即返回 taskId,
//  后台逐个搬运条目并按字节更新进度;任务状态落盘到
//  DataDir/vault_tasks.json,服务重启或 App 断开后仍能继续。
//  任务只在保险箱处于解锁状态(内存里有 VMK)时推进;解锁后会自动唤醒。
// ============================================================

const vaultTaskFile = "vault_tasks.json"

const (
	vaultTaskPending = "pending"
	vaultTaskRunning = "running"
	vaultTaskDone    = "done"
	vaultTaskFailed  = "failed"
)

type vaultTaskItem struct {
	Source string `json:"source"` // import: 存储库虚拟路径;export: 保险箱相对路径
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Done   bool   `json:"done"`
}

type vaultTask struct {
	ID         string          `json:"id"`
	Kind       string          `json:"kind"` // import | export
	Dest       string          `json:"dest"`
	State      string          `json:"state"`
	Items      []vaultTaskItem `json:"items"`
	TotalBytes int64           `json:"totalBytes"`
	DoneBytes  int64           `json:"doneBytes"`
	Errors     []string        `json:"errors,omitempty"`
	CreatedAt  int64           `json:"createdAt"`
	UpdatedAt  int64           `json:"updatedAt"`
}

type vaultTaskManager struct {
	mu       sync.Mutex
	path     string
	tasks    []*vaultTask
	wake     chan struct{}
	once     sync.Once
	lastSave int64
}

func newVaultTaskManager(dataDir string) *vaultTaskManager {
	m := &vaultTaskManager{
		path: filepath.Join(dataDir, vaultTaskFile),
		wake: make(chan struct{}, 1),
	}
	m.load()
	return m
}

func (m *vaultTaskManager) load() {
	raw, err := os.ReadFile(m.path)
	if err != nil {
		return
	}
	var doc struct {
		Tasks []*vaultTask `json:"tasks"`
	}
	if json.Unmarshal(raw, &doc) != nil {
		return
	}
	for _, t := range doc.Tasks {
		if t == nil || t.ID == "" {
			continue
		}
		// 上次进程退出时正在跑的任务:恢复为待处理,由后台重新续跑。
		if t.State == vaultTaskRunning {
			t.State = vaultTaskPending
		}
		m.tasks = append(m.tasks, t)
	}
}

func (m *vaultTaskManager) saveLocked(force bool) {
	now := time.Now().Unix()
	if !force && now-m.lastSave < 2 {
		return
	}
	m.lastSave = now
	raw, err := json.MarshalIndent(map[string]any{"tasks": m.tasks}, "", "  ")
	if err != nil {
		return
	}
	tmp := m.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, m.path)
}

func (m *vaultTaskManager) add(t *vaultTask) {
	m.mu.Lock()
	m.tasks = append(m.tasks, t)
	m.pruneLocked()
	m.saveLocked(true)
	m.mu.Unlock()
	m.notify()
}

// pruneLocked 只保留最近 40 条任务,避免任务文件无限增长。
func (m *vaultTaskManager) pruneLocked() {
	const keep = 40
	finished := 0
	for _, t := range m.tasks {
		if t.State == vaultTaskDone || t.State == vaultTaskFailed {
			finished++
		}
	}
	for finished > keep {
		for i, t := range m.tasks {
			if t.State == vaultTaskDone || t.State == vaultTaskFailed {
				m.tasks = append(m.tasks[:i], m.tasks[i+1:]...)
				finished--
				break
			}
		}
	}
}

func (m *vaultTaskManager) notify() {
	select {
	case m.wake <- struct{}{}:
	default:
	}
}

func (m *vaultTaskManager) snapshot() []*vaultTask {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]*vaultTask, 0, len(m.tasks))
	for _, t := range m.tasks {
		cp := *t
		cp.Items = append([]vaultTaskItem(nil), t.Items...)
		cp.Errors = append([]string(nil), t.Errors...)
		out = append(out, &cp)
	}
	return out
}

func (m *vaultTaskManager) get(id string) *vaultTask {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range m.tasks {
		if t.ID == id {
			cp := *t
			cp.Items = append([]vaultTaskItem(nil), t.Items...)
			cp.Errors = append([]string(nil), t.Errors...)
			return &cp
		}
	}
	return nil
}

// claimNext 原子地把第一个待办任务标记为 running(避免多个协程/请求重复执行同一任务)。
func (m *vaultTaskManager) claimNext() *vaultTask {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, t := range m.tasks {
		if t.State == vaultTaskPending {
			t.State = vaultTaskRunning
			t.UpdatedAt = time.Now().Unix()
			m.saveLocked(true)
			return t
		}
	}
	return nil
}

func (m *vaultTaskManager) addBytes(t *vaultTask, n int64) {
	m.mu.Lock()
	t.DoneBytes += n
	t.UpdatedAt = time.Now().Unix()
	m.saveLocked(false)
	m.mu.Unlock()
}

func (m *vaultTaskManager) itemDone(t *vaultTask, idx int) {
	m.mu.Lock()
	t.Items[idx].Done = true
	t.UpdatedAt = time.Now().Unix()
	m.saveLocked(true)
	m.mu.Unlock()
}

func (m *vaultTaskManager) addError(t *vaultTask, msg string) {
	m.mu.Lock()
	t.Errors = append(t.Errors, msg)
	t.UpdatedAt = time.Now().Unix()
	m.saveLocked(true)
	m.mu.Unlock()
}

func (m *vaultTaskManager) finish(t *vaultTask, failed bool) {
	m.mu.Lock()
	t.State = vaultTaskDone
	if failed {
		t.State = vaultTaskFailed
	}
	if t.DoneBytes > t.TotalBytes {
		t.DoneBytes = t.TotalBytes
	}
	t.UpdatedAt = time.Now().Unix()
	m.saveLocked(true)
	m.mu.Unlock()
}

// start 启动后台任务协程(每个 Server 只启动一次)。
func (m *vaultTaskManager) start(s *Server) {
	m.once.Do(func() {
		go func() {
			for {
				worked := false
				for s.processVaultTask() {
					worked = true
				}
				if worked {
					continue
				}
				select {
				case <-m.wake:
				case <-time.After(30 * time.Second):
				}
			}
		}()
	})
}

// processVaultTask 处理一个待办任务;返回 false 表示当前没有可推进的任务
// (没任务,或保险箱未解锁)。调用方负责循环。
func (s *Server) processVaultTask() bool {
	m := s.vaultTasks
	if m == nil {
		return false
	}
	t := m.claimNext()
	if t == nil {
		return false
	}
	mk, ok := vaultAnyKey()
	if !ok {
		// 未解锁:任务退回待处理,等解锁时再唤醒。
		m.release(t)
		return false
	}
	defer zeroKeyBytes(mk)
	s.runVaultTask(t, mk)
	return true
}

// release 把任务放回待处理(例如当前没有解锁会话时)。
func (m *vaultTaskManager) release(t *vaultTask) {
	m.mu.Lock()
	if t.State == vaultTaskRunning {
		t.State = vaultTaskPending
	}
	t.UpdatedAt = time.Now().Unix()
	m.saveLocked(true)
	m.mu.Unlock()
}

func (s *Server) runVaultTask(t *vaultTask, mk []byte) {
	switch t.Kind {
	case "import":
		s.runVaultImportTask(t, mk)
	case "export":
		s.runVaultExportTask(t, mk)
	default:
		s.vaultTasks.finish(t, true)
	}
}

func (s *Server) runVaultImportTask(t *vaultTask, mk []byte) {
	// 导入搬运期间不让自动加密扫描:跨盘复制中的明文文件还不是完整状态。
	atomic.AddInt32(&vaultImportActive, 1)
	defer atomic.AddInt32(&vaultImportActive, -1)
	destAbs, derr := s.vaultAbs(t.Dest)
	if derr != nil {
		s.vaultTasks.addError(t, "目标文件夹无效")
		s.vaultTasks.finish(t, true)
		return
	}
	if err := os.MkdirAll(destAbs, 0o755); err != nil {
		s.vaultTasks.addError(t, "创建目录失败: "+err.Error())
		s.vaultTasks.finish(t, true)
		return
	}
	var changes []IndexChange
	for i := range t.Items {
		if t.Items[i].Done {
			continue
		}
		it := &t.Items[i]
		lib, abs, rerr := s.cfg.Resolve(it.Source)
		if rerr != nil {
			s.vaultTasks.addError(t, it.Name+": "+rerr.Error())
			s.vaultTasks.itemDone(t, i)
			continue
		}
		if lib.ReadOnly {
			s.vaultTasks.addError(t, it.Name+": 源存储库为只读: "+lib.Name)
			s.vaultTasks.itemDone(t, i)
			continue
		}
		if _, serr := os.Stat(abs); serr != nil {
			// 源已不在(上次已搬完或用户已删除):按完成处理,避免任务卡死。
			s.vaultTasks.addBytes(t, it.Size)
			s.vaultTasks.itemDone(t, i)
			continue
		}
		before := t.DoneBytes
		_, merr := s.vaultMovePlainIntoVault(abs, destAbs, mk, func(n int64) {
			s.vaultTasks.addBytes(t, n)
		})
		if merr != nil {
			// 失败时把本次已计的部分还回去,保持进度可信。
			s.vaultTasks.addBytes(t, before-t.DoneBytes)
			s.vaultTasks.addError(t, it.Name+": "+merr.Error())
			s.vaultTasks.itemDone(t, i)
			continue
		}
		changes = append(changes, IndexChange{Remove: it.Source})
		s.vaultTasks.itemDone(t, i)
	}
	if len(changes) > 0 {
		s.indexUpdate(changes...)
	}
	s.hideVaultTree(destAbs)
	s.vaultTasks.finish(t, len(t.Errors) > 0)
	// 搬入的是明文,立刻唤醒后台加密把它改写成 .lvault。
	s.kickVaultAutoEncrypt()
}

func (s *Server) runVaultExportTask(t *vaultTask, mk []byte) {
	lib, destAbs, derr := s.cfg.Resolve(t.Dest)
	if derr != nil {
		s.vaultTasks.addError(t, "目标目录无效")
		s.vaultTasks.finish(t, true)
		return
	}
	var changes []IndexChange
	for i := range t.Items {
		if t.Items[i].Done {
			continue
		}
		it := &t.Items[i]
		src, _, _, lerr := s.vaultLookup(it.Source, mk)
		if lerr != nil {
			// 已不在保险箱:可能上次已导出完成。
			s.vaultTasks.addBytes(t, it.Size)
			s.vaultTasks.itemDone(t, i)
			continue
		}
		before := t.DoneBytes
		dst, xerr := s.vaultExportOneProgress(mk, src, destAbs, func(n int64) {
			s.vaultTasks.addBytes(t, n)
		})
		if xerr != nil {
			s.vaultTasks.addBytes(t, before-t.DoneBytes)
			s.vaultTasks.addError(t, it.Name+": "+xerr.Error())
			s.vaultTasks.itemDone(t, i)
			continue
		}
		changes = append(changes, IndexChange{Add: VirtualPath(lib, dst)})
		s.vaultTasks.itemDone(t, i)
	}
	if len(changes) > 0 {
		s.indexUpdate(changes...)
	}
	s.vaultTasks.finish(t, len(t.Errors) > 0)
}

// enqueueVaultImport 把存储库里的文件/文件夹加入导入队列(不带父目录链)。
func (s *Server) enqueueVaultImport(vpaths []string, dest string) *vaultTask {
	t := &vaultTask{
		ID:        "vt" + randHex(8),
		Kind:      "import",
		Dest:      dest,
		State:     vaultTaskPending,
		CreatedAt: time.Now().Unix(),
		UpdatedAt: time.Now().Unix(),
	}
	for _, vp := range vpaths {
		name := vaultVPathBase(vp)
		item := vaultTaskItem{Source: vp, Name: name}
		if _, abs, err := s.cfg.Resolve(vp); err == nil {
			if info, serr := os.Stat(abs); serr == nil {
				if info.IsDir() {
					item.Size = dirPlainBytes(abs)
				} else {
					item.Size = info.Size()
				}
			}
		}
		t.Items = append(t.Items, item)
		t.TotalBytes += item.Size
	}
	return t
}

// enqueueVaultExport 把保险箱里的条目加入导出队列。
func (s *Server) enqueueVaultExport(rels []string, dest string, mk []byte) *vaultTask {
	t := &vaultTask{
		ID:        "vt" + randHex(8),
		Kind:      "export",
		Dest:      dest,
		State:     vaultTaskPending,
		CreatedAt: time.Now().Unix(),
		UpdatedAt: time.Now().Unix(),
	}
	for _, rel := range rels {
		item := vaultTaskItem{Source: rel, Name: vaultRelBase(rel)}
		if abs, _, _, err := s.vaultLookup(rel, mk); err == nil {
			if info, serr := os.Stat(abs); serr == nil {
				if info.IsDir() {
					item.Size = vaultTreePlainBytes(mk, abs)
				} else if isEncryptedContainer(abs) {
					if h, herr := vaultContainerHeader(abs); herr == nil {
						item.Size = h.PlainSize
					}
				} else {
					item.Size = info.Size()
				}
			}
		}
		t.Items = append(t.Items, item)
		t.TotalBytes += item.Size
	}
	return t
}

func vaultVPathBase(vp string) string {
	vp = strings.TrimRight(strings.ReplaceAll(vp, "\\", "/"), "/")
	if i := strings.LastIndex(vp, "/"); i >= 0 {
		return vp[i+1:]
	}
	return vp
}

func vaultRelBase(rel string) string {
	rel = strings.TrimRight(strings.ReplaceAll(rel, "\\", "/"), "/")
	if i := strings.LastIndex(rel, "/"); i >= 0 {
		return rel[i+1:]
	}
	return rel
}

// vaultTreePlainBytes 统计保险箱目录里的明文总字节数。
func vaultTreePlainBytes(mk []byte, root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if isEncryptedContainer(p) {
			if h, herr := vaultContainerHeader(p); herr == nil {
				total += h.PlainSize
			}
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}

// ---- HTTP 接口 ----

// handleVaultTaskList GET /api/vault/tasks
func (s *Server) handleVaultTaskList(w http.ResponseWriter, r *http.Request) {
	if !vaultAuthed(r) {
		writeErr(w, 401, "保险箱未解锁")
		return
	}
	if s.vaultTasks == nil {
		writeJSON(w, 200, map[string]any{"tasks": []any{}})
		return
	}
	writeJSON(w, 200, map[string]any{"tasks": s.vaultTasks.snapshot()})
}

// handleVaultTaskGet GET /api/vault/task?id=
func (s *Server) handleVaultTaskGet(w http.ResponseWriter, r *http.Request) {
	if !vaultAuthed(r) {
		writeErr(w, 401, "保险箱未解锁")
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if s.vaultTasks == nil {
		writeErr(w, 404, "任务不存在")
		return
	}
	t := s.vaultTasks.get(id)
	if t == nil {
		writeErr(w, 404, "任务不存在")
		return
	}
	writeJSON(w, 200, t)
}

// ---- 后台自动加密 ----

var vaultEncryptMu sync.Mutex

// vaultImportActive 大于 0 表示有导入任务正在把明文搬进保险箱;
// 自动加密会暂缓,避免把跨盘复制中的半成品当完整文件加密。
var vaultImportActive int32

// kickVaultAutoEncrypt 启动后台自动加密协程并立即触发一轮(非阻塞)。
func (s *Server) kickVaultAutoEncrypt() {
	if s.vaultEncryptCh == nil {
		return
	}
	s.vaultEncryptOnce.Do(func() {
		go func() {
			ticker := time.NewTicker(10 * time.Minute)
			defer ticker.Stop()
			for {
				s.vaultAutoEncryptPass()
				select {
				case <-s.vaultEncryptCh:
				case <-ticker.C:
				}
			}
		}()
	})
	select {
	case s.vaultEncryptCh <- struct{}{}:
	default:
	}
}

// vaultAutoEncryptPass 把保险箱里的明文文件(导入快速路径 / 旧版本遗留)改写为 .lvault 容器。
// 没有解锁会话时直接跳过——VMK 只在内存里,未解锁无法加密。
func (s *Server) vaultAutoEncryptPass() {
	if atomic.LoadInt32(&vaultImportActive) > 0 {
		return
	}
	if !vaultEncryptMu.TryLock() {
		return
	}
	defer vaultEncryptMu.Unlock()
	mk, ok := vaultAnyKey()
	if !ok {
		return
	}
	defer zeroKeyBytes(mk)
	m, err := s.scanVaultMigration(mk)
	if err != nil || len(m.files) == 0 {
		return
	}
	done := 0
	for _, f := range m.files {
		if err := s.migrateVaultFile(mk, f); err != nil {
			log.Printf("保险箱自动加密失败 %s: %v", f.display, err)
			continue
		}
		done++
	}
	if done > 0 {
		s.hideVaultTree(s.vaultDir())
		log.Printf("保险箱自动加密: %d 个文件已转为加密容器", done)
	}
}
