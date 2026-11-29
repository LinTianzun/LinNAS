package main

import (
	"context"
	"log"
	"math"
	"sync"
	"time"
)

// ============================================================
//  后台重任务 IO 限流
//
//  机械盘上,索引全量扫描、校验巡检、内容抽取、重复文件扫描如果同时跑,
//  磁头来回寻道会把交互请求(目录列表、缩略图、播放)挤到几百毫秒级。
//  这里给重任务的「每个文件」粒度套一个进程级令牌桶:任意时刻最多
//  ioSlots 个重任务在碰盘,其余等待,把 IO 队列长度压住。
//
//  交互路径(HTTP handler 里的单文件读)不走这里 —— 给它们让路才是目的。
// ============================================================

const (
	// ioSlots 是同时允许的重任务数量。机械盘上 2 已足以跑满顺序吞吐,
	// 又给交互请求留下寻道窗口;SSD 上多一两个也无所谓。
	ioSlots = 2
	// ioWaitWarn 是单次等待超过多久需要记一条日志(说明后台任务过于密集)。
	ioWaitWarn = 2 * time.Second
)

// ioLimiter 是带统计的计数信号量,便于 /api/health 观察排队情况。
type ioLimiter struct {
	mu      sync.Mutex
	cond    *sync.Cond
	slots   int
	inUse   int
	waiting int
	// acquired / waitedNanos 用于粗略度量后台任务争抢程度。
	acquired    int64
	waitedNanos int64
	// disabled 为真时 Acquire 直接返回(nil),便于单测跳过限流。
	disabled bool
}

func newIOLimiter(slots int) *ioLimiter {
	if slots <= 0 {
		slots = 1
	}
	l := &ioLimiter{slots: slots}
	l.cond = sync.NewCond(&l.mu)
	return l
}

// Acquire 占用一个槽位,阻塞直到有空闲或 ctx 结束。
// 返回的 release 必须调用(通常是 defer),重复调用安全。
func (l *ioLimiter) Acquire(ctx context.Context) (release func()) {
	if l == nil || l.disabled {
		return func() {}
	}
	start := time.Now()
	l.mu.Lock()
	l.waiting++
	for l.inUse >= l.slots {
		if ctx != nil && ctx.Err() != nil {
			l.waiting--
			l.mu.Unlock()
			return func() {}
		}
		l.cond.Wait()
	}
	l.waiting--
	if ctx != nil && ctx.Err() != nil {
		l.mu.Unlock()
		return func() {}
	}
	l.inUse++
	l.acquired++
	waited := time.Since(start)
	l.waitedNanos += int64(waited)
	l.mu.Unlock()

	if waited > ioWaitWarn {
		log.Printf("后台任务等待 IO 槽位 %s(当前占用 %d/%d)", waited.Round(time.Millisecond), l.used(), l.slots)
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			l.inUse--
			l.cond.Signal()
			l.mu.Unlock()
		})
	}
}

func (l *ioLimiter) used() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.inUse
}

// Stats 返回当前占用/排队/累计计数,供健康检查与排障使用。
func (l *ioLimiter) Stats() map[string]any {
	if l == nil {
		return map[string]any{"enabled": false}
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	avgWaitMs := float64(0)
	if l.acquired > 0 {
		avgWaitMs = float64(l.waitedNanos) / float64(l.acquired) / float64(time.Millisecond)
	}
	return map[string]any{
		"enabled":   !l.disabled,
		"slots":     l.slots,
		"inUse":     l.inUse,
		"waiting":   l.waiting,
		"acquired":  l.acquired,
		"avgWaitMs": math.Round(avgWaitMs*10) / 10,
	}
}
