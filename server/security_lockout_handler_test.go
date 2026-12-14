package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func loginRequest(username, pw, ip string) *http.Request {
	body, _ := json.Marshal(map[string]string{"username": username, "password": pw})
	r := httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewReader(body))
	r.Header.Set("Content-Type", "application/json")
	r.RemoteAddr = ip + ":1234"
	return r
}

// BL-023: 锁定经 HTTP 暴露为 429 + Retry-After,且日志留下「登录锁定」。
func TestLoginLockoutHandlerReturns429(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	if _, err := a.CreateUser("alice", "rightpw", "admin"); err != nil {
		t.Fatal(err)
	}
	s := &Server{auth: a, audit: newAuditLog(dir)}
	for i := 0; i < bruteMaxFails; i++ {
		rec := httptest.NewRecorder()
		s.handleAuthLogin(rec, loginRequest("alice", "wrongpw", "10.0.0.1"))
		if i < bruteMaxFails-1 && rec.Code != http.StatusUnauthorized {
			t.Fatalf("第 %d 次 code=%d", i+1, rec.Code)
		}
		if i == bruteMaxFails-1 && rec.Code != http.StatusTooManyRequests {
			t.Fatalf("第 %d 次应 429,得到 %d", i+1, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	s.handleAuthLogin(rec, loginRequest("alice", "rightpw", "10.0.0.1"))
	if rec.Code != http.StatusTooManyRequests || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("锁定期内正确密码也应 429+Retry-After: code=%d header=%q", rec.Code, rec.Header().Get("Retry-After"))
	}
	found := false
	for _, e := range s.audit.Recent(20) {
		if e.Action == "登录锁定" && e.Path == "/api/auth/login" {
			found = true
		}
	}
	if !found {
		t.Error("未在审计日志中找到「登录锁定」")
	}
	if strings.Contains(rec.Body.String(), "rightpw") {
		t.Error("响应不应包含密码")
	}
}

// BL-023: 锁定状态写入 lockouts.json,重启后仍生效,到期后自动放开。
func TestLoginLockoutSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	if _, err := a.CreateUser("bob", "rightpw", "admin"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < bruteMaxFails; i++ {
		_, _ = a.Login("bob", "wrongpw", "10.0.0.2")
	}
	// 新建 store 模拟进程重启,应加载 lockouts.json 并继续拒绝。
	restarted := newAuthStore(dir, 30)
	if _, err := restarted.Login("bob", "rightpw", "10.0.0.2"); err == nil {
		t.Fatal("重启后锁定失效")
	} else if _, ok := err.(*LockoutError); !ok {
		t.Fatalf("重启后应返回 LockoutError,得到 %v", err)
	}
	// 不同 IP 不受影响
	if _, err := restarted.Login("bob", "rightpw", "10.0.0.3"); err != nil {
		t.Fatalf("不同 IP 被误锁: %v", err)
	}
}
