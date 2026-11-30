package main

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// 测试辅助:记录一个慢任务,支持取消感知。
func slowJob(done *int32, cancelOk bool) JobFunc {
	return func(ctx context.Context, h *JobHandle) error {
		for i := 0; i < 50; i++ {
			select {
			case <-ctx.Done():
				atomic.StoreInt32(done, 1)
				return ctx.Err()
			default:
			}
			h.SetProgress(i, 50, "")
			time.Sleep(2 * time.Millisecond)
		}
		atomic.StoreInt32(done, 1)
		return nil
	}
}

func TestJobManagerSingleflight(t *testing.T) {
	jm := NewJobManager(nil)
	var done int32
	key := "key-a"

	ctx, err := jm.Start(context.Background(), JobKind("test"), key, slowJob(&done, true))
	if err != nil {
		t.Fatalf("first Start: %v", err)
	}
	_ = ctx

	// 同 key 再次 Start 应返回 ErrJobBusy。
	if _, err := jm.Start(context.Background(), JobKind("test"), key, slowJob(&done, true)); !errors.Is(err, ErrJobBusy) {
		t.Fatalf("second Start err = %v, want ErrJobBusy", err)
	}

	// 不同 key 可以同时跑。
	ctx2, err := jm.Start(context.Background(), JobKind("test"), "key-b", slowJob(&done, true))
	if err != nil {
		t.Fatalf("key-b Start: %v", err)
	}
	_ = ctx2

	// 快照可读且状态 running。
	snap, ok := jm.Snapshot(key)
	if !ok {
		t.Fatal("Snapshot key-a not found")
	}
	if snap.Status != JobRunning && snap.Status != JobPending {
		t.Fatalf("status = %v, want running/pending", snap.Status)
	}

	// 进度可被任务更新(轮询等待)。
	deadline := time.Now().Add(2 * time.Second)
	for {
		snap, _ = jm.Snapshot(key)
		if snap.Progress.Done > 0 || snap.Status == JobCancelled || snap.Status == JobDone {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("progress was not updated by the task")
		}
		time.Sleep(2 * time.Millisecond)
	}

	// 取消 key-a。
	if !jm.Cancel(key) {
		t.Fatal("Cancel key-a returned false")
	}

	// 等待两个任务都结束。
	if !jm.WaitAll(2 * time.Second) {
		t.Fatal("WaitAll timed out (goroutine leak?)")
	}

	if atomic.LoadInt32(&done) != 1 {
		t.Fatal("task did not observe cancellation (done not set)")
	}

	// 结束后 Snapshot 应消失。
	if _, ok := jm.Snapshot(key); ok {
		t.Fatal("Snapshot key-a still present after completion")
	}
	if jm.Running() {
		t.Fatal("Running() = true after all done")
	}
}

func TestJobManagerCancelAll(t *testing.T) {
	jm := NewJobManager(nil)
	var done1, done2 int32

	ctx1, err := jm.Start(context.Background(), JobKind("t"), "a", slowJob(&done1, true))
	if err != nil {
		t.Fatal(err)
	}
	_, err = jm.Start(context.Background(), JobKind("t"), "b", slowJob(&done2, true))
	if err != nil {
		t.Fatal(err)
	}
	_ = ctx1

	jm.CancelAll()
	if !jm.WaitAll(2 * time.Second) {
		t.Fatal("WaitAll timed out")
	}
	if atomic.LoadInt32(&done1) != 1 || atomic.LoadInt32(&done2) != 1 {
		t.Fatal("not all jobs observed cancellation")
	}
}

func TestJobManagerStartNoDoubleCancel(t *testing.T) {
	jm := NewJobManager(nil)
	var done int32
	ctx, err := jm.Start(context.Background(), JobKind("t"), "c", slowJob(&done, true))
	if err != nil {
		t.Fatal(err)
	}
	// 任务自然完成。
	if !jm.WaitAll(3 * time.Second) {
		t.Fatal("WaitAll timed out")
	}
	_ = ctx
	// 完成后可再次 Start 同 key。
	_, err = jm.Start(context.Background(), JobKind("t"), "c", func(ctx context.Context, h *JobHandle) error {
		return nil
	})
	if err != nil {
		t.Fatalf("Start after completion: %v", err)
	}
	if !jm.WaitAll(time.Second) {
		t.Fatal("WaitAll timed out")
	}
}

func TestJobManagerTaskError(t *testing.T) {
	jm := NewJobManager(nil)
	_, err := jm.Start(context.Background(), JobKind("t"), "err", func(ctx context.Context, h *JobHandle) error {
		return errors.New("boom")
	})
	if err != nil {
		t.Fatal(err)
	}
	if !jm.WaitAll(2 * time.Second) {
		t.Fatal("WaitAll timed out")
	}
	// 任务失败后运行态清除。
	if jm.Running() {
		t.Fatal("Running() = true after failed task")
	}
}

func TestJobStorePersistAndRecent(t *testing.T) {
	dir := t.TempDir()
	st := NewJobStore(dir, JobKind("test"), 3)
	if got := len(st.Recent(10)); got != 0 {
		t.Fatalf("initial Recent len = %d, want 0", got)
	}
	for i := 0; i < 5; i++ {
		res := JobResult{
			Key:        "k" + string(rune('0'+i)),
			Kind:       JobKind("test"),
			Status:     JobDone,
			StartedAt:  time.Now(),
			FinishedAt: time.Now(),
		}
		if err := st.Append(res); err != nil {
			t.Fatalf("Append %d: %v", i, err)
		}
	}
	recent := st.Recent(10)
	if len(recent) != 3 {
		t.Fatalf("Recent len = %d, want 3 (limit)", len(recent))
	}
	// 最新在前。
	if recent[0].Key != "k4" || recent[2].Key != "k2" {
		t.Fatalf("Recent order wrong: %+v", recent)
	}

	// 重新打开应恢复最近 3 条(持久化)。
	st2 := NewJobStore(dir, JobKind("test"), 3)
	recent2 := st2.Recent(10)
	if len(recent2) != 3 || recent2[0].Key != "k4" {
		t.Fatalf("reloaded Recent = %+v, want [k4 k3 k2]", recent2)
	}
}

func TestJobStoreRecover(t *testing.T) {
	dir := t.TempDir()
	kind := JobKind("test")

	// 模拟一个正在运行的任务:标记 active 但未写最终结果。
	st := NewJobStore(dir, kind, 10)
	if err := st.MarkActive("stuck-job", time.Now().Add(-time.Hour)); err != nil {
		t.Fatalf("MarkActive: %v", err)
	}

	// 模拟重启:重新打开存储并 Recover。
	st2 := NewJobStore(dir, kind, 10)
	interrupted := st2.Recover(kind)
	if len(interrupted) != 1 || interrupted[0] != "stuck-job" {
		t.Fatalf("Recover interrupted = %v, want [stuck-job]", interrupted)
	}
	recent := st2.Recent(10)
	if len(recent) != 1 {
		t.Fatalf("Recent after recover = %+v, want 1 item", recent)
	}
	if recent[0].Status != JobCancelled || recent[0].Error != "interrupted by restart" {
		t.Fatalf("recovered item = %+v, want cancelled/interrupted", recent[0])
	}

	// 二次 Recover 不应重复标记。
	st3 := NewJobStore(dir, kind, 10)
	if got := st3.Recover(kind); len(got) != 0 {
		t.Fatalf("second Recover = %v, want empty", got)
	}
	if got := len(st3.Recent(10)); got != 1 {
		t.Fatalf("Recent after second recover = %d, want 1 (no duplicate)", got)
	}
}

func TestJobManagerRace(t *testing.T) {
	// 高并发 Start/Cancel/Snapshot 以暴露数据竞争(-race)。
	jm := NewJobManager(nil)
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func(n int) {
			defer wg.Done()
			key := "race-" + string(rune('a'+n%5))
			ctx, err := jm.Start(context.Background(), JobKind("t"), key, func(ctx context.Context, h *JobHandle) error {
				for i := 0; i < 20; i++ {
					h.SetProgress(i, 20, "")
					time.Sleep(100 * time.Microsecond)
				}
				return nil
			})
			if err != nil {
				return // ErrJobBusy 正常
			}
			_ = ctx
			jm.Snapshot(key)
			jm.Cancel(key)
		}(i)
	}
	wg.Wait()
	if !jm.WaitAll(3 * time.Second) {
		t.Fatal("WaitAll timed out")
	}
}
