package main

import (
	"context"
	"errors"
	"sync"
	"time"
)

// ============================================================
//  S3 后台任务框架(JobManager)
//  - 单飞:同一 key 同时只跑一个任务,重复 Start 返回 ErrJobBusy。
//  - 取消:Start 返回 context,任务内部用 ctx.Done() 感知取消。
//  - 进度:任务经 Progress() 上报 done/total/current,任何时刻可读快照。
//  - 持久化:结束后把结果摘要写入 JobStore(最近 N 条),重启后可恢复报告。
//  - 无泄漏:所有 goroutine 都在任务结束或取消后退出;-race + 超时测试覆盖。
// ============================================================

// ErrJobBusy 表示同一 key 已有任务在运行。
var ErrJobBusy = errors.New("job already running for key")

// JobKind 任务类别,用于日志与持久化分组。
type JobKind string

// JobStatus 任务当前状态。
type JobStatus string

const (
	JobPending   JobStatus = "pending"
	JobRunning   JobStatus = "running"
	JobDone      JobStatus = "done"
	JobFailed    JobStatus = "failed"
	JobCancelled JobStatus = "cancelled"
)

// JobProgress 是任务的进度快照(任何时刻可安全读取)。
// 字段由任务经 JobHandle.SetProgress 写入,读取方经 Snapshot 加锁拷贝。
type JobProgress struct {
	Done    int    `json:"done"`
	Total   int    `json:"total"`
	Current string `json:"current"`
}

// JobSnapshot 是一次任务的当前状态快照(供 UI 轮询)。
type JobSnapshot struct {
	Key        string      `json:"key"`
	Kind       JobKind     `json:"kind"`
	Status     JobStatus   `json:"status"`
	StartedAt  time.Time   `json:"startedAt"`
	FinishedAt time.Time   `json:"finishedAt"`
	Progress   JobProgress `json:"progress"`
	Error      string      `json:"error,omitempty"`
}

// JobResult 是任务结束后的摘要,用于持久化到 JobStore。
type JobResult struct {
	Key        string    `json:"key"`
	Kind       JobKind   `json:"kind"`
	Status     JobStatus `json:"status"`
	StartedAt  time.Time `json:"startedAt"`
	FinishedAt time.Time `json:"finishedAt"`
	Error      string    `json:"error,omitempty"`
}

// JobHandle 是任务运行时句柄:任务用它感知取消、上报进度。
// 进度更新经锁写入,与 Snapshot 读取无数据竞争。
type JobHandle struct {
	ctx      context.Context
	progress *JobProgress
	mu       *sync.Mutex
}

// Ctx 返回任务上下文,任务应周期性检查 ctx.Done()/ctx.Err()。
func (h *JobHandle) Ctx() context.Context { return h.ctx }

// SetProgress 上报进度(done/total 单位由任务自定,current 为当前处理项)。
// 线程安全,可高频调用。
func (h *JobHandle) SetProgress(done, total int, current string) {
	h.mu.Lock()
	h.progress.Done = done
	h.progress.Total = total
	h.progress.Current = current
	h.mu.Unlock()
}

// JobFunc 是任务主体。ctx 在任务被取消时 Done() 关闭;
// 任务应周期性检查 ctx.Err() 以尽早退出并返回 ctx.Err()。
// h.SetProgress 用于上报进度;返回非空错误会把任务标记为 failed。
type JobFunc func(ctx context.Context, h *JobHandle) error

// JobManager 管理一组按 key 单飞的后台任务。
// 零值即可使用(无需构造);Close 会取消所有运行中任务。
type JobManager struct {
	mu      sync.Mutex
	running map[string]*jobRun
	stores  map[JobKind]*JobStore // 按 kind 分组持久化(可空:该 kind 不持久化)
}

// jobRun 是单次任务的内部运行态。
type jobRun struct {
	cancel context.CancelFunc
	snap   JobSnapshot
	done   chan struct{}
}

// NewJobManager 创建任务管理器。store 可为 nil(不持久化);
// 需要持久化时用 RegisterStore 按 kind 注册,或直接用带 store 的构造。
func NewJobManager(store *JobStore) *JobManager {
	jm := &JobManager{
		running: make(map[string]*jobRun),
		stores:  make(map[JobKind]*JobStore),
	}
	if store != nil {
		// 兼容旧调用:单个 store 注册到它的 kind。
		jm.stores[store.kind] = store
	}
	return jm
}

// RegisterStore 按 kind 注册持久化存储。kind 为 "" 时不注册。
func (jm *JobManager) RegisterStore(store *JobStore) {
	if store == nil || store.kind == "" {
		return
	}
	jm.mu.Lock()
	defer jm.mu.Unlock()
	if jm.stores == nil {
		jm.stores = make(map[JobKind]*JobStore)
	}
	jm.stores[store.kind] = store
}

// storeFor 返回 kind 对应的持久化存储(可为 nil)。
func (jm *JobManager) storeFor(kind JobKind) *JobStore {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	if jm.stores == nil {
		return nil
	}
	return jm.stores[kind]
}

// Start 启动一个按 key 单飞的后台任务。
// 若同 key 已有任务在运行,返回 ErrJobBusy(不阻塞、不排队)。
// 成功时返回 context(任务取消信号);任务在后台 goroutine 运行。
func (jm *JobManager) Start(ctx context.Context, kind JobKind, key string, fn JobFunc) (context.Context, error) {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	if _, busy := jm.running[key]; busy {
		return nil, ErrJobBusy
	}
	jobCtx, cancel := context.WithCancel(ctx)
	run := &jobRun{
		cancel: cancel,
		snap: JobSnapshot{
			Key:       key,
			Kind:      kind,
			Status:    JobPending,
			StartedAt: time.Now(),
			Progress:  JobProgress{},
		},
		done: make(chan struct{}),
	}
	jm.running[key] = run
	// 持久化运行中标记(崩溃恢复用)。
	if store := jm.stores[kind]; store != nil {
		_ = store.MarkActive(key, run.snap.StartedAt)
	}
	go jm.run(jobCtx, run, key, fn)
	return jobCtx, nil
}

// run 执行任务并清理运行态(内部 goroutine)。
func (jm *JobManager) run(ctx context.Context, run *jobRun, key string, fn JobFunc) {
	defer close(run.done)
	jm.setStatus(key, JobRunning, run)

	// 任务共享同一进度对象;写入经 JobHandle 锁同步,Snapshot 加锁拷贝。
	progress := &run.snap.Progress
	handle := &JobHandle{ctx: ctx, progress: progress, mu: &jm.mu}
	err := fn(ctx, handle)

	jm.mu.Lock()
	fin := time.Now()
	run.snap.FinishedAt = fin
	run.snap.Error = ""
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(ctx.Err(), context.Canceled) {
			run.snap.Status = JobCancelled
			run.snap.Error = ""
		} else {
			run.snap.Status = JobFailed
			run.snap.Error = err.Error()
		}
	} else {
		run.snap.Status = JobDone
	}
	kind := run.snap.Kind
	delete(jm.running, key)
	jm.mu.Unlock()

	// 持久化摘要(尽力而为)。
	if store := jm.storeFor(kind); store != nil {
		_ = store.Append(JobResult{
			Key:        key,
			Kind:       kind,
			Status:     run.snap.Status,
			StartedAt:  run.snap.StartedAt,
			FinishedAt: fin,
			Error:      run.snap.Error,
		})
	}
}

// Close 取消所有运行中任务并等待它们退出。
// 用于进程优雅退出与测试清理。
func (jm *JobManager) Close(timeout time.Duration) {
	jm.CancelAll()
	_ = jm.WaitAll(timeout)
}

// setStatus 更新状态字段(仅内部)。
func (jm *JobManager) setStatus(key string, st JobStatus, run *jobRun) {
	jm.mu.Lock()
	if r, ok := jm.running[key]; ok && r == run {
		r.snap.Status = st
	}
	jm.mu.Unlock()
}

// Snapshot 返回指定 key 的当前快照。找不到返回 ok=false。
func (jm *JobManager) Snapshot(key string) (JobSnapshot, bool) {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	run, ok := jm.running[key]
	if !ok {
		return JobSnapshot{}, false
	}
	return run.snap, true
}

// Snapshots 返回所有运行中任务的快照。
func (jm *JobManager) Snapshots() []JobSnapshot {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	out := make([]JobSnapshot, 0, len(jm.running))
	for _, run := range jm.running {
		out = append(out, run.snap)
	}
	return out
}

// Cancel 取消指定 key 的运行中任务;返回 false 表示无任务或已结束。
func (jm *JobManager) Cancel(key string) bool {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	run, ok := jm.running[key]
	if !ok {
		return false
	}
	run.cancel()
	return true
}

// CancelAll 取消所有运行中任务(用于进程退出)。
func (jm *JobManager) CancelAll() {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	for _, run := range jm.running {
		run.cancel()
	}
}

// Running 返回是否有任何任务在运行。
func (jm *JobManager) Running() bool {
	jm.mu.Lock()
	defer jm.mu.Unlock()
	return len(jm.running) > 0
}

// WaitAll 阻塞直到所有任务结束(用于测试与优雅退出)。带超时。
func (jm *JobManager) WaitAll(timeout time.Duration) bool {
	deadline := time.Now().Add(timeout)
	for {
		jm.mu.Lock()
		all := make([]chan struct{}, 0, len(jm.running))
		for _, run := range jm.running {
			all = append(all, run.done)
		}
		jm.mu.Unlock()
		if len(all) == 0 {
			return true
		}
		for _, d := range all {
			select {
			case <-d:
			case <-time.After(time.Until(deadline)):
				return false
			}
		}
	}
}

// jobStorePath 是 JobStore 持久化文件名(每个 kind 一个文件)。
func jobStorePath(dataDir string, kind JobKind) string {
	return dataDir + "/jobs-" + string(kind) + ".json"
}

// activeStorePath 是运行中任务标记文件名(崩溃恢复用)。
func activeStorePath(dataDir string, kind JobKind) string {
	return dataDir + "/jobs-" + string(kind) + "-active.json"
}

// jobActiveDoc 是运行中任务标记文件内容。
type jobActiveDoc struct {
	Active map[string]time.Time `json:"active"` // key → 启动时间
}

// JobStore 持久化最近 N 条任务摘要 + 运行中标记(按 kind 分文件)。
// 用统一的 statestore 读写入口。
type JobStore struct {
	mu         sync.Mutex
	kind       JobKind
	path       string
	activePath string
	limit      int
	items      []JobResult
	active     map[string]time.Time // key → 启动时间(运行中的任务)
}

// NewJobStore 打开或创建 kind 对应的持久化存储。
func NewJobStore(dataDir string, kind JobKind, limit int) *JobStore {
	st := &JobStore{
		kind:       kind,
		path:       jobStorePath(dataDir, kind),
		activePath: activeStorePath(dataDir, kind),
		limit:      limit,
		active:     make(map[string]time.Time),
	}
	var doc struct {
		Items []JobResult `json:"items"`
	}
	if found, err := readStateJSON(st.path, &doc); err == nil && found && doc.Items != nil {
		st.items = doc.Items
	}
	return st
}

// MarkActive 记录一个任务开始运行(崩溃恢复用)。
func (s *JobStore) MarkActive(key string, startedAt time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.active[key] = startedAt
	return s.writeActiveLocked()
}

// MarkDone 清除一个任务的运行中标记。
func (s *JobStore) MarkDone(key string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.active, key)
	return s.writeActiveLocked()
}

// writeActiveLocked 写入运行中标记(调用方持锁)。
func (s *JobStore) writeActiveLocked() error {
	return writeStateJSON(s.activePath, jobActiveDoc{Active: s.active})
}

// Recover 在服务启动时调用:读取运行中标记,把那些没有最终结果的
// 任务标记为「中断」并写入历史,避免重启后丢失未完成作业的记录。
// 返回被标记为中断的任务 key 列表。
func (s *JobStore) Recover(kind JobKind) []string {
	s.mu.Lock()
	defer s.mu.Unlock()

	var doc jobActiveDoc
	if found, err := readStateJSON(s.activePath, &doc); err != nil || !found {
		return nil
	}

	// 已完成任务的 key 集合(有最终结果的不再视为中断)。
	done := make(map[string]bool)
	for _, item := range s.items {
		done[item.Key] = true
	}

	interrupted := make([]string, 0, len(doc.Active))
	for key, startedAt := range doc.Active {
		if done[key] {
			continue
		}
		interrupted = append(interrupted, key)
		s.items = append(s.items, JobResult{
			Key:        key,
			Kind:       kind,
			Status:     JobCancelled,
			StartedAt:  startedAt,
			FinishedAt: time.Now(),
			Error:      "interrupted by restart",
		})
	}
	if len(interrupted) > 0 {
		if s.limit > 0 && len(s.items) > s.limit {
			s.items = s.items[len(s.items)-s.limit:]
		}
		doc2 := struct {
			Items []JobResult `json:"items"`
		}{Items: s.items}
		_ = writeStateJSON(s.path, doc2)
	}
	// 清空运行中标记。
	_ = writeStateJSON(s.activePath, jobActiveDoc{Active: map[string]time.Time{}})
	return interrupted
}

// Append 追加一条结果,保留最近 limit 条。
func (s *JobStore) Append(res JobResult) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items = append(s.items, res)
	delete(s.active, res.Key) // 任务结束,清除运行中标记
	if s.limit > 0 && len(s.items) > s.limit {
		s.items = s.items[len(s.items)-s.limit:]
	}
	doc := struct {
		Items []JobResult `json:"items"`
	}{Items: s.items}
	if err := writeStateJSON(s.path, doc); err != nil {
		return err
	}
	return s.writeActiveLocked()
}

// Recent 返回最近 limit 条结果(最新在前)。
func (s *JobStore) Recent(limit int) []JobResult {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := len(s.items)
	if limit <= 0 || limit > n {
		limit = n
	}
	out := make([]JobResult, 0, limit)
	for i := n - 1; i >= n-limit && i >= 0; i-- {
		out = append(out, s.items[i])
	}
	return out
}

// String 便于日志显示 JobKind。
func (k JobKind) String() string { return string(k) }
