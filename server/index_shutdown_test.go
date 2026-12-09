package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"
)

// TestIndexCloseCancelsBackgroundTasks 验证 Close 会取消并等待后台任务,
// 且关闭后不再接受新任务 — 关停竞态(CLOSE-RACE)回归测试。
func TestIndexCloseCancelsBackgroundTasks(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	exited := make(chan struct{})
	if !ix.startBG(func() {
		close(started)
		<-ix.ctx.Done() // 模拟被 IO 阻塞的长任务,靠 ctx 取消退出
		close(exited)
	}) {
		t.Fatal("startBG rejected task before Close")
	}
	<-started

	closed := make(chan error, 1)
	go func() { closed <- ix.Close() }()
	select {
	case <-exited:
	case <-time.After(3 * time.Second):
		t.Fatal("background task did not observe cancellation")
	}
	select {
	case err := <-closed:
		if err != nil {
			t.Fatalf("Close: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Close did not return")
	}
	if ix.startBG(func() {}) {
		t.Fatal("startBG accepted task after Close")
	}
}

// TestIndexRefreshAsyncSingleFlight 验证 /api/index/refresh 立即返回 202,
// 重复提交在扫描/对账进行中返回 409,且状态接口暴露 reconciling。
func TestIndexRefreshAsyncSingleFlight(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	s := &Server{cfg: &Config{}, index: ix}

	// 直接置位模拟进行中的对账,验证单飞拒绝(不依赖真实磁盘速度)。
	ix.mu.Lock()
	ix.reconciling = true
	ix.mu.Unlock()
	rec := httptest.NewRecorder()
	s.handleIndexRefresh(rec, httptest.NewRequest("POST", "/api/index/refresh", bytes.NewBufferString(`{}`)))
	if rec.Code != 409 {
		t.Fatalf("busy refresh status = %d, want 409 (%s)", rec.Code, rec.Body.String())
	}
	if got := ix.Status()["reconciling"]; got != true {
		t.Fatalf("status reconciling = %v, want true", got)
	}
	ix.mu.Lock()
	ix.reconciling = false
	ix.mu.Unlock()

	rec = httptest.NewRecorder()
	s.handleIndexRefresh(rec, httptest.NewRequest("POST", "/api/index/refresh", bytes.NewBufferString(`{}`)))
	if rec.Code != 202 {
		t.Fatalf("refresh status = %d, want 202 (%s)", rec.Code, rec.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["started"] != true {
		t.Fatalf("refresh body = %s, err = %v", rec.Body.String(), err)
	}
	// 等后台对账结束(空库,很快),确认状态复位。
	deadline := time.Now().Add(3 * time.Second)
	for ix.Status()["reconciling"] == true && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if ix.Status()["reconciling"] == true {
		t.Fatal("reconciling stuck true after background refresh")
	}
}
