package main

import (
	"path/filepath"
	"sync"
	"testing"
	"time"
)

// 占住唯一的 IO 槽,让后台对账停在 Acquire 处,从而确定性地暴露并发窗口。
func blockReconcileIO(ix *Index) func() {
	ix.io = newIOLimiter(1)
	return ix.io.Acquire(nil)
}

func waitIOWaiting(t *testing.T, ix *Index) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if n, ok := ix.io.Stats()["waiting"].(int); ok && n > 0 {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("后台对账未在 5s 内阻塞在 IO 获取处")
}

func waitReconcileIdle(t *testing.T, ix *Index) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		ix.mu.Lock()
		busy := ix.reconciling
		ix.mu.Unlock()
		if !busy {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("对账状态未在 5s 内复位")
}

// BL-020: StartReconcileAll 并发单飞 — N 个调用只有一个获准,其余直接返回 false。
func TestStartReconcileAllConcurrentSingleFlight(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()

	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "a.txt"))
	cfg := &Config{Libraries: []Library{{ID: "lib1", Name: "lib", Path: root, Enabled: true}}}

	release := blockReconcileIO(ix)
	var once sync.Once
	unblock := func() { once.Do(release) }
	defer func() {
		unblock()
		waitReconcileIdle(t, ix)
	}()

	const n = 8
	accepted := make([]bool, n)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			<-start
			accepted[i] = ix.StartReconcileAll(cfg)
		}(i)
	}
	close(start)
	wg.Wait()
	waitIOWaiting(t, ix)

	count := 0
	for i, ok := range accepted {
		if ok {
			count++
			t.Logf("accepted caller %d", i)
		}
	}
	if count != 1 {
		t.Fatalf("并发 %d 次 StartReconcileAll,获准 %d 次, want 1", n, count)
	}

	ix.mu.Lock()
	busy := ix.reconciling
	ix.mu.Unlock()
	if !busy {
		t.Error("对账进行中 reconciling 应为 true")
	}
	if ix.StartReconcileAll(cfg) {
		t.Error("对账进行中再次 StartReconcileAll 应返回 false")
	}

	unblock()
	waitReconcileIdle(t, ix)
	if !indexPathExists(t, ix, "/lib1/a.txt") {
		t.Error("对账结束后 /lib1/a.txt 应被索引")
	}
}

// BL-020: 对账使用启动时传入的配置快照,运行中改 cfg 不影响本次结果。
func TestReconcileAllUsesConfigSnapshot(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()

	oldRoot := t.TempDir()
	writeTestFile(t, filepath.Join(oldRoot, "a.txt"))
	newRoot := t.TempDir()
	writeTestFile(t, filepath.Join(newRoot, "b.txt"))
	cfg := &Config{Libraries: []Library{{ID: "lib1", Name: "lib", Path: oldRoot, Enabled: true}}}

	release := blockReconcileIO(ix)
	var once sync.Once
	unblock := func() { once.Do(release) }
	defer func() {
		unblock()
		waitReconcileIdle(t, ix)
	}()

	if !ix.StartReconcileAll(cfg) {
		t.Fatal("首次 StartReconcileAll 应获准")
	}
	waitIOWaiting(t, ix)

	// 后台对账已拿到配置快照并阻塞在 IO 获取处,此时改配置。
	cfg.Libraries[0].Path = newRoot
	cfg.Libraries[0].Exclude = []string{"a.txt"}
	unblock()
	waitReconcileIdle(t, ix)

	if !indexPathExists(t, ix, "/lib1/a.txt") {
		t.Error("对账应使用配置快照,仍索引原路径的 a.txt")
	}
	if indexPathExists(t, ix, "/lib1/b.txt") {
		t.Error("对账中修改的配置不应影响本次结果,b.txt 不应被索引")
	}
}
