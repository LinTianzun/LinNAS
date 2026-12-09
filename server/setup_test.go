package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
)

// postSetup 直接调 handleSetupComplete(绕过 mux/authorize:该端点 NoAuth)。
func postSetup(t *testing.T, s *Server, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("POST", "/api/setup/complete", bytes.NewBufferString(body))
	rec := httptest.NewRecorder()
	s.handleSetupComplete(rec, req)
	var resp map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	return rec.Code, resp
}

func newSetupServer(t *testing.T) *Server {
	t.Helper()
	dir := t.TempDir()
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	return &Server{cfg: cfg, auth: newAuthStore(dir, 0)}
}

// TestSetupCompleteCustomUsername 覆盖向导自定义用户名:
// 用户名非空时按所选名字创建管理员并原样回显;空/缺省回落 "admin"。
func TestSetupCompleteCustomUsername(t *testing.T) {
	t.Run("自定义用户名", func(t *testing.T) {
		s := newSetupServer(t)
		code, resp := postSetup(t, s, `{"username":"secret123","adminPassword":"secret123","setPassword":true}`)
		if code != 200 {
			t.Fatalf("status = %d, want 200; resp=%v", code, resp)
		}
		if got := resp["username"]; got != "secret123" {
			t.Fatalf("resp.username = %v, want secret123", got)
		}
		if resp["generated"] != false {
			t.Fatalf("generated = %v, want false(用户已自带密码)", resp["generated"])
		}
		found := false
		for _, u := range s.auth.List() {
			if u["username"] == "secret123" {
				found = true
				if u["role"] != "admin" {
					t.Fatalf("role = %v, want admin", u["role"])
				}
			}
		}
		if !found {
			t.Fatalf("所选用户名未落库, List=%v", s.auth.List())
		}
		if s.needsSetup() {
			t.Fatal("setup marker 未写入, needsSetup 仍为 true")
		}
	})

	t.Run("空用户名回落admin", func(t *testing.T) {
		s := newSetupServer(t)
		code, resp := postSetup(t, s, `{"username":"","adminPassword":"secret123","setPassword":true}`)
		if code != 200 {
			t.Fatalf("status = %d, want 200; resp=%v", code, resp)
		}
		if got := resp["username"]; got != "admin" {
			t.Fatalf("resp.username = %v, want admin", got)
		}
	})

	t.Run("完成后重复调用返回409", func(t *testing.T) {
		s := newSetupServer(t)
		if code, _ := postSetup(t, s, `{"username":"a1","adminPassword":"secret123"}`); code != 200 {
			t.Fatalf("first status = %d, want 200", code)
		}
		if code, _ := postSetup(t, s, `{"username":"a2","adminPassword":"secret123"}`); code != 409 {
			t.Fatalf("second status = %d, want 409", code)
		}
	})
}
