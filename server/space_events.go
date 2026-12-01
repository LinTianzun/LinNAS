package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"sync"
	"time"
)

// ============================================================
//  对话空间实时推送(SSE)
//  - GET /api/space/events?after=<seq> 建立 text/event-stream;
//  - 只向同一账号的连接广播 message / delete 事件,客户端收到后按 seq 增量拉取;
//  - 订阅建立时先回落一条 catchup(若落后),客户端可立即补齐;
//  - 客户端断开或服务端关闭时通过请求 context 退出,不遗留 goroutine。
// ============================================================

type spaceEvent struct {
	Type string `json:"type"` // message | delete | catchup
	Seq  int64  `json:"seq"`
}

type spaceSubscriber struct {
	owner string
	ch    chan spaceEvent
}

type spaceBroker struct {
	mu   sync.Mutex
	subs map[*spaceSubscriber]struct{}
}

func newSpaceBroker() *spaceBroker {
	return &spaceBroker{subs: map[*spaceSubscriber]struct{}{}}
}

func (b *spaceBroker) subscribe(owner string) *spaceSubscriber {
	sub := &spaceSubscriber{owner: owner, ch: make(chan spaceEvent, 32)}
	b.mu.Lock()
	b.subs[sub] = struct{}{}
	b.mu.Unlock()
	return sub
}

func (b *spaceBroker) unsubscribe(sub *spaceSubscriber) {
	b.mu.Lock()
	delete(b.subs, sub)
	b.mu.Unlock()
}

// publish 非阻塞广播:单个连接积压时丢弃事件,客户端重连后会用 after 补齐。
func (b *spaceBroker) publish(owner, typ string, seq int64) {
	if b == nil {
		return
	}
	ev := spaceEvent{Type: typ, Seq: seq}
	b.mu.Lock()
	targets := make([]*spaceSubscriber, 0, len(b.subs))
	for sub := range b.subs {
		if sub.owner == owner {
			targets = append(targets, sub)
		}
	}
	b.mu.Unlock()
	for _, sub := range targets {
		select {
		case sub.ch <- ev:
		default:
		}
	}
}

func (s *Server) publishSpaceEvent(owner, typ string, seq int64) {
	if s.spaceEvents != nil {
		s.spaceEvents.publish(owner, typ, seq)
	}
}

// handleSpaceEvents GET /api/space/events?after=<seq>
func (s *Server) handleSpaceEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "服务器不支持流式响应")
		return
	}
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	owner := spaceOwner(r)
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	if s.spaceEvents == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	// 先订阅、再读最新序号:两步之间发布的事件要么被 catchup 覆盖,
	// 要么已经进入 sub.ch,不会出现「catchup 未包含、推送也错过」的缺口。
	sub := s.spaceEvents.subscribe(owner)
	defer s.spaceEvents.unsubscribe(sub)
	latest, _ := sp.latest(owner)

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, "retry: 3000\n\n")

	if latest > after {
		payload, _ := json.Marshal(spaceEvent{Type: "catchup", Seq: latest})
		fmt.Fprintf(w, "event: catchup\ndata: %s\n\n", payload)
		flusher.Flush()
	}

	heartbeat := time.NewTicker(20 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case ev := <-sub.ch:
			if ev.Seq <= latest {
				continue // 已包含在 catchup 中,避免重复推送
			}
			payload, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, payload)
			flusher.Flush()
		case <-heartbeat.C:
			fmt.Fprint(w, ": ping\n\n")
			flusher.Flush()
		}
	}
}
