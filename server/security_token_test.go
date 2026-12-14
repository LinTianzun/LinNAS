package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// BL-023:配置令牌从 header/query 传入都可用,错误令牌被拒绝;
// 比较走 subtleEqual,这里仅验证行为不回归。
func TestWithTokenConfigToken(t *testing.T) {
	const tok = "s3cr3t-static-token"
	s := &Server{cfg: &Config{Token: tok}, auth: newAuthStore(t.TempDir(), 0)}
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	h := s.withToken(next)

	cases := []struct {
		name   string
		url    string
		header string
		want   int
	}{
		{"header 正确", "/api/health-detail", tok, http.StatusNoContent},
		{"query 正确", "/api/files?token=" + tok, "", http.StatusNoContent},
		{"header 错误", "/api/files", "wrong-token", http.StatusUnauthorized},
		{"两者皆无", "/api/files", "", http.StatusUnauthorized},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, tc.url, nil)
			if tc.header != "" {
				req.Header.Set("X-Token", tc.header)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != tc.want {
				t.Fatalf("code=%d, want %d", rec.Code, tc.want)
			}
		})
	}
}

func TestWithTokenAuthRateLimit(t *testing.T) {
	s := &Server{cfg: &Config{}, auth: newAuthStore(t.TempDir(), 0), authRate: newAuthRateLimiter()}
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	h := s.withToken(next)
	req := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	req.RemoteAddr = "192.168.1.50:1234"
	for i := 0; i < authRateMax; i++ {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req.Clone(req.Context()))
		if rec.Code != http.StatusNoContent {
			t.Fatalf("第 %d 次 code=%d", i+1, rec.Code)
		}
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req.Clone(req.Context()))
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("超限 code=%d, want 429", rec.Code)
	}
	if rec.Header().Get("Retry-After") == "" {
		t.Error("429 应带 Retry-After")
	}
}
