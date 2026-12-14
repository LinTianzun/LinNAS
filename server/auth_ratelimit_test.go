package main

import (
	"testing"
	"time"
)

func TestAuthRateLimiterWindow(t *testing.T) {
	l := newAuthRateLimiter()
	start := time.Unix(1_700_000_000, 0)
	for i := 0; i < authRateMax; i++ {
		if !l.allowAt("192.168.1.10", start) {
			t.Fatalf("第 %d 次请求被误拒", i+1)
		}
	}
	if l.allowAt("192.168.1.10", start) {
		t.Error("窗口内超过上限应拒绝")
	}
	if !l.allowAt("192.168.1.11", start) {
		t.Error("不同 IP 互不影响")
	}
	if !l.allowAt("192.168.1.10", start.Add(authRateWindow)) {
		t.Error("窗口过期后应恢复")
	}
}
