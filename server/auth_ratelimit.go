package main

import (
	"sync"
	"time"
)

// authRateLimiter 对公开认证接口做按 IP 的固定窗口限速,挡住用户名 spray
// (登录防爆破本身按「用户名+IP」计数,换用户名可绕过)。
// 窗口内最多 authRateMax 次;窗口过期后计数清零。
const (
	authRateMax    = 120
	authRateWindow = time.Minute
)

type authRateBucket struct {
	count   int
	resetAt time.Time
}

type authRateLimiter struct {
	mu      sync.Mutex
	buckets map[string]*authRateBucket
	now     func() time.Time // 测试注入时间用
}

func newAuthRateLimiter() *authRateLimiter {
	return &authRateLimiter{buckets: map[string]*authRateBucket{}, now: time.Now}
}

func (l *authRateLimiter) allow(ip string) bool {
	return l.allowAt(ip, l.now())
}

func (l *authRateLimiter) allowAt(ip string, now time.Time) bool {
	if ip == "" {
		ip = "-"
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.buckets[ip]
	if b == nil || !now.Before(b.resetAt) {
		b = &authRateBucket{resetAt: now.Add(authRateWindow)}
		l.buckets[ip] = b
	}
	if b.count >= authRateMax {
		return false
	}
	b.count++
	return true
}

// retryAfter 返回当前窗口剩余秒数(至少 1),供响应头使用。
func (l *authRateLimiter) retryAfter(ip string) int {
	if ip == "" {
		ip = "-"
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if b := l.buckets[ip]; b != nil {
		if d := time.Until(b.resetAt); d > 0 {
			return int(d.Seconds()) + 1
		}
	}
	return 1
}
