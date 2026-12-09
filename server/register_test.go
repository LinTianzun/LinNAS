package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
)

// newRegisterServer 构造带 cfg/auth/audit 的最小服务端(注册链路会写审计)。
func newRegisterServer(t *testing.T) *Server {
	t.Helper()
	dir := t.TempDir()
	cfg, err := LoadConfig(dir)
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	return &Server{cfg: cfg, auth: newAuthStore(dir, 0), audit: newAuditLog(dir)}
}

// postRegister 直接调 handleRegister(NoAuth 端点,绕过 mux)。
func postRegister(t *testing.T, s *Server, body string) (int, map[string]any) {
	t.Helper()
	req := httptest.NewRequest("POST", "/api/register", bytes.NewBufferString(body))
	rec := httptest.NewRecorder()
	s.handleRegister(rec, req)
	var resp map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	return rec.Code, resp
}

// loginAs 直接调 handleAuthLogin,返回状态码。
func loginAs(t *testing.T, s *Server, user, pw string) (int, map[string]any) {
	t.Helper()
	body, _ := json.Marshal(map[string]string{"username": user, "password": pw})
	req := httptest.NewRequest("POST", "/api/auth/login", bytes.NewBuffer(body))
	rec := httptest.NewRecorder()
	s.handleAuthLogin(rec, req)
	var resp map[string]any
	_ = json.Unmarshal(rec.Body.Bytes(), &resp)
	return rec.Code, resp
}

// TestRegisterPendingApproval 覆盖自助注册 → 待审批 → 管理员批准 → 可登录 的主链路。
func TestRegisterPendingApproval(t *testing.T) {
	s := newRegisterServer(t)
	// 先有管理员(多用户模式),否则注册关闭。
	if _, err := s.auth.CreateUser("{{SECRET_yzv4o4s4}}", "{{SECRET_4u7q2n2h}}", "admin"); err != nil {
		t.Fatalf("create admin: %v", err)
	}

	t.Run("注册成功且为待审批", func(t *testing.T) {
		code, resp := postRegister(t, s, `{"username":"{{SECRET_58r8x1qo}}","password":"{{SECRET_16wv4w04}}"}`)
		if code != 200 {
			t.Fatalf("status = %d, want 200; resp=%v", code, resp)
		}
		if resp["pending"] != true {
			t.Fatalf("pending = %v, want true", resp["pending"])
		}
		var found bool
		for _, u := range s.auth.List() {
			if u["username"] == "{{SECRET_58r8x1qo}}" {
				found = true
				if u["status"] != "pending" {
					t.Fatalf("status = %v, want pending", u["status"])
				}
				if u["role"] != "user" {
					t.Fatalf("role = %v, want user(注册不能自选角色)", u["role"])
				}
			}
		}
		if !found {
			t.Fatalf("注册用户未落库, List=%v", s.auth.List())
		}
	})

	t.Run("待审批登录被拒403", func(t *testing.T) {
		code, resp := loginAs(t, s, "{{SECRET_58r8x1qo}}", "{{SECRET_16wv4w04}}")
		if code != 403 {
			t.Fatalf("status = %d, want 403; resp=%v", code, resp)
		}
		if msg, _ := resp["error"].(string); msg != "账号待管理员审批" {
			t.Fatalf("error = %q, want 账号待管理员审批", msg)
		}
	})

	t.Run("管理员批准后可登录", func(t *testing.T) {
		var id string
		for _, u := range s.auth.List() {
			if u["username"] == "{{SECRET_58r8x1qo}}" {
				id, _ = u["id"].(string)
			}
		}
		if id == "" {
			t.Fatal("找不到待审批用户")
		}
		// 模拟 handleUsersUpdate 的批准载荷(status 空串指针)。
		body, _ := json.Marshal(map[string]any{"id": id, "status": ""})
		req := httptest.NewRequest("POST", "/api/users/update", bytes.NewBuffer(body))
		rec := httptest.NewRecorder()
		s.handleUsersUpdate(rec, req)
		if rec.Code != 200 {
			t.Fatalf("approve status = %d, want 200; body=%s", rec.Code, rec.Body.String())
		}
		code, resp := loginAs(t, s, "{{SECRET_58r8x1qo}}", "{{SECRET_16wv4w04}}")
		if code != 200 {
			t.Fatalf("批准后登录 status = %d, want 200; resp=%v", code, resp)
		}
		if resp["token"] == nil || resp["token"] == "" {
			t.Fatalf("批准后登录应发 token, resp=%v", resp)
		}
	})
}

// TestRegisterValidation 覆盖参数校验与口令模式关闭注册。
func TestRegisterValidation(t *testing.T) {
	t.Run("口令模式无用户时关闭注册", func(t *testing.T) {
		s := newRegisterServer(t)
		code, resp := postRegister(t, s, `{"username":"{{SECRET_58r8x1qo}}","password":"{{SECRET_16wv4w04}}"}`)
		if code != 403 {
			t.Fatalf("status = %d, want 403(口令访问模式不开放注册); resp=%v", code, resp)
		}
	})

	s := newRegisterServer(t)
	if _, err := s.auth.CreateUser("{{SECRET_yzv4o4s4}}", "{{SECRET_4u7q2n2h}}", "admin"); err != nil {
		t.Fatalf("create admin: %v", err)
	}

	cases := []struct {
		name string
		body string
		want int
	}{
		{"密码过短", `{"username":"{{SECRET_58r8x1qo}}","password":"123"}`, 400},
		{"用户名过短", `{"username":"a","password":"{{SECRET_16wv4w04}}"}`, 400},
		{"用户名含空白", `{"username":"ab cd","password":"{{SECRET_16wv4w04}}"}`, 400},
		{"格式错误", `not-json`, 400},
		{"合法注册", `{"username":"{{SECRET_58r8x1qo}}","password":"{{SECRET_16wv4w04}}"}`, 200},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			code, resp := postRegister(t, s, c.body)
			if code != c.want {
				t.Fatalf("status = %d, want %d; resp=%v", code, c.want, resp)
			}
		})
	}

	t.Run("重复用户名400", func(t *testing.T) {
		code, _ := postRegister(t, s, `{"username":"{{SECRET_58r8x1qo}}","password":"{{SECRET_16wv4w04}}"}`)
		if code != 400 {
			t.Fatalf("status = %d, want 400(用户名已存在)", code)
		}
	})

	t.Run("待审批堆积到5个后429", func(t *testing.T) {
		// 已有 1 个(合法注册),再造 4 个到顶,第 6 个应被拒。
		for i := 0; i < 4; i++ {
			body := `{"username":"pending` + string(rune('a'+i)) + `x","password":"{{SECRET_16wv4w04}}"}`
			if code, _ := postRegister(t, s, body); code != 200 {
				t.Fatalf("第%d个注册 status = %d, want 200", i+2, code)
			}
		}
		code, _ := postRegister(t, s, `{"username":"overflow1","password":"{{SECRET_16wv4w04}}"}`)
		if code != 429 {
			t.Fatalf("overflow status = %d, want 429", code)
		}
	})
}
