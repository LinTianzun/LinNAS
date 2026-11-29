package main

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// TestThumbGenDedupesConcurrentCalls 验证同一 key 的并发请求只真正执行一次。
func TestThumbGenDedupesConcurrentCalls(t *testing.T) {
	g := newThumbGen(2, time.Minute)
	var calls int32
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_ = g.Generate("same-key", func() error {
				atomic.AddInt32(&calls, 1)
				time.Sleep(10 * time.Millisecond)
				return nil
			})
		}()
	}
	wg.Wait()
	if calls != 1 {
		t.Fatalf("同一 key 执行了 %d 次,期望 1 次(应去重)", calls)
	}
}

// TestThumbGenCapsConcurrency 验证不同 key 的生成受全局并发上限约束。
func TestThumbGenCapsConcurrency(t *testing.T) {
	g := newThumbGen(2, time.Minute)
	var cur, peak int32
	var wg sync.WaitGroup
	for i := 0; i < 10; i++ {
		wg.Add(1)
		key := "k" + string(rune('a'+i))
		go func(k string) {
			defer wg.Done()
			_ = g.Generate(k, func() error {
				n := atomic.AddInt32(&cur, 1)
				for {
					p := atomic.LoadInt32(&peak)
					if n <= p || atomic.CompareAndSwapInt32(&peak, p, n) {
						break
					}
				}
				time.Sleep(8 * time.Millisecond)
				atomic.AddInt32(&cur, -1)
				return nil
			})
		}(key)
	}
	wg.Wait()
	if peak > 2 {
		t.Fatalf("ffmpeg 峰值并发 %d 超过上限 2", peak)
	}
}

// TestThumbGenCachesFailures 验证失败在 TTL 内被缓存,TTL 后可重试。
func TestThumbGenCachesFailures(t *testing.T) {
	g := newThumbGen(1, 50*time.Millisecond)
	boom := errors.New("bad file")
	var calls int32
	err := g.Generate("bad", func() error { atomic.AddInt32(&calls, 1); return boom })
	if !errors.Is(err, boom) {
		t.Fatalf("首次错误应原样返回,得到 %v", err)
	}
	err = g.Generate("bad", func() error { atomic.AddInt32(&calls, 1); return nil })
	if !errors.Is(err, errThumbRecentlyFailed) {
		t.Fatalf("TTL 内应返回失败缓存,得到 %v", err)
	}
	if calls != 1 {
		t.Fatalf("失败缓存期内又执行了生成, calls=%d", calls)
	}
	time.Sleep(60 * time.Millisecond)
	if err := g.Generate("bad", func() error { atomic.AddInt32(&calls, 1); return nil }); err != nil {
		t.Fatalf("TTL 过后应允许重试,得到 %v", err)
	}
	if calls != 2 {
		t.Fatalf("TTL 过后未重试, calls=%d", calls)
	}
}

// TestThumbGenMarkOKClearsFailure 成功一次后不应再有失败标记。
func TestThumbGenMarkOKClearsFailure(t *testing.T) {
	g := newThumbGen(1, time.Hour)
	_ = g.Generate("k", func() error { return errors.New("x") })
	g.markOK("k")
	if err := g.Generate("k", func() error { return nil }); err != nil {
		t.Fatalf("markOK 后应可重新生成,得到 %v", err)
	}
}

// TestBuildThumbWritesFile 验证 buildThumb 会写出缓存文件并跳过重复生成。
func TestBuildThumbWritesFile(t *testing.T) {
	dir := t.TempDir()
	s := &Server{cfg: &Config{DataDir: dir}, thumbs: newThumbGen(1, time.Minute)}
	var runs int32
	s.thumbs.run = func(ff, abs, ext, tmp string, width int) error {
		atomic.AddInt32(&runs, 1)
		return os.WriteFile(tmp, []byte("jpeg-bytes"), 0o644)
	}
	out := filepath.Join(dir, "sub", "320_1.jpg")
	if err := os.MkdirAll(filepath.Dir(out), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := s.buildThumb("ffmpeg", "a.jpg", "jpg", out, 320); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(out); err != nil {
		t.Fatalf("缩略图未落盘: %v", err)
	}
	// 已有缓存时不再调用 ffmpeg。
	if err := s.buildThumb("ffmpeg", "a.jpg", "jpg", out, 320); err != nil {
		t.Fatal(err)
	}
	if runs != 1 {
		t.Fatalf("重复请求触发了 %d 次生成,期望 1 次", runs)
	}
}

// TestBuildThumbRejectsEmptyOutput 输出为 0 字节时视为失败,不能留下坏缓存。
func TestBuildThumbRejectsEmptyOutput(t *testing.T) {
	dir := t.TempDir()
	s := &Server{cfg: &Config{DataDir: dir}, thumbs: newThumbGen(1, time.Minute)}
	s.thumbs.run = func(ff, abs, ext, tmp string, width int) error {
		return os.WriteFile(tmp, nil, 0o644)
	}
	out := filepath.Join(dir, "t.jpg")
	if err := s.buildThumb("ffmpeg", "a.jpg", "jpg", out, 320); err == nil {
		t.Fatal("空输出应报错")
	}
	if _, err := os.Stat(out); err == nil {
		t.Fatal("空输出不应留下缓存文件")
	}
}

func TestThumbGenStats(t *testing.T) {
	var nilGen *thumbGen
	if st := nilGen.Stats(); st["enabled"].(bool) {
		t.Fatalf("nil 调度器应报告未启用: %v", st)
	}
	g := newThumbGen(2, time.Minute)
	_ = g.Generate("bad", func() error { return errors.New("x") })
	st := g.Stats()
	if st["limit"].(int) != 2 || st["recentFailed"].(int) != 1 {
		t.Fatalf("Stats 不符: %v", st)
	}
}
