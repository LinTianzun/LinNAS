package main

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestIOLimiterCapsConcurrency 验证任意时刻占用槽位不超过配额。
func TestIOLimiterCapsConcurrency(t *testing.T) {
	l := newIOLimiter(2)
	var cur, peak int64
	var wg sync.WaitGroup
	for i := 0; i < 12; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			release := l.Acquire(context.Background())
			n := atomic.AddInt64(&cur, 1)
			for {
				p := atomic.LoadInt64(&peak)
				if n <= p || atomic.CompareAndSwapInt64(&peak, p, n) {
					break
				}
			}
			time.Sleep(5 * time.Millisecond)
			atomic.AddInt64(&cur, -1)
			release()
		}()
	}
	wg.Wait()
	if peak > 2 {
		t.Fatalf("峰值并发 %d 超过槽位上限 2", peak)
	}
	if peak < 2 {
		t.Fatalf("峰值并发只有 %d,限流器没有并行度", peak)
	}
}

// TestIOLimiterReleaseIdempotent 确认重复 release 不会把计数减成负数。
func TestIOLimiterReleaseIdempotent(t *testing.T) {
	l := newIOLimiter(1)
	release := l.Acquire(context.Background())
	release()
	release()
	st := l.Stats()
	if st["inUse"].(int) != 0 {
		t.Fatalf("inUse = %v, 期望 0", st["inUse"])
	}
	// 释放两次后仍应能重新获取。
	done := make(chan struct{})
	go func() { r := l.Acquire(context.Background()); r(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("重复释放后无法再获取槽位")
	}
}

// TestIOLimiterNilAndDisabled 保证 nil / disabled 时是空操作,便于单测与关闭开关。
func TestIOLimiterNilAndDisabled(t *testing.T) {
	var nilLimiter *ioLimiter
	nilLimiter.Acquire(context.Background())() // 不应 panic

	l := newIOLimiter(1)
	l.disabled = true
	for i := 0; i < 5; i++ {
		l.Acquire(context.Background())()
	}
	if st := l.Stats(); st["enabled"].(bool) {
		t.Fatalf("disabled 状态未反映到 Stats: %v", st)
	}
}

// TestIOLimiterAcquireRespectsCancelledContext 取消后不应永久阻塞(也不会占用槽位)。
func TestIOLimiterAcquireRespectsCancelledContext(t *testing.T) {
	l := newIOLimiter(1)
	release := l.Acquire(context.Background())
	defer release()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan struct{})
	go func() { r := l.Acquire(ctx); r(); close(done) }()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("已取消的 ctx 仍阻塞在 Acquire")
	}
}

func TestIOLimiterStatsShape(t *testing.T) {
	l := newIOLimiter(3)
	r := l.Acquire(context.Background())
	st := l.Stats()
	if st["slots"].(int) != 3 || st["inUse"].(int) != 1 {
		t.Fatalf("Stats 字段不符: %v", st)
	}
	for _, k := range []string{"enabled", "slots", "inUse", "waiting", "acquired", "avgWaitMs"} {
		if _, ok := st[k]; !ok {
			t.Errorf("Stats 缺少字段 %s", k)
		}
	}
	r()
}

func TestIOLimiterZeroSlotsFallsBackToOne(t *testing.T) {
	l := newIOLimiter(0)
	if l.slots != 1 {
		t.Fatalf("slots = %d, 期望回退为 1", l.slots)
	}
}
