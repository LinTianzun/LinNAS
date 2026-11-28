package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// TestSessionPersistsAcrossRestart 验证会话落盘:服务重启后带上原来的 token 仍然有效(无需重新登录)。
func TestSessionPersistsAcrossRestart(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	if _, err := a.CreateUser("admin", "pw-123456", "admin"); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	sess, err := a.Login("admin", "pw-123456", "127.0.0.1")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	tok := sess.Token
	if tok == "" {
		t.Fatal("token 为空")
	}
	if _, err := os.Stat(filepath.Join(dir, "sessions.json")); err != nil {
		t.Fatalf("sessions.json 未落盘: %v", err)
	}

	// 模拟服务重启:同一数据目录新建 authStore
	b := newAuthStore(dir, 30)
	got := b.Get(tok)
	if got == nil {
		t.Fatal("重启后会话应仍然有效")
	}
	if got.Username != "admin" || got.Role != "admin" {
		t.Fatalf("恢复的会话信息不对: %+v", got)
	}

	// 退出登录后重启不应再恢复
	b.Logout(tok)
	c := newAuthStore(dir, 30)
	if c.Get(tok) != nil {
		t.Fatal("退出登录后会话不应被恢复")
	}
}

// TestSessionsFileHasNoPlaintextToken 验证 sessions.json 不再落盘明文令牌,
// 只保存 SHA-256 哈希(文件泄露不等于会话可被直接接管)。
func TestSessionsFileHasNoPlaintextToken(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	if _, err := a.CreateUser("admin", "pw-123456", "admin"); err != nil {
		t.Fatal(err)
	}
	sess, err := a.Login("admin", "pw-123456", "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "sessions.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), sess.Token) {
		t.Fatalf("sessions.json 含明文令牌: %s", raw)
	}
	if !strings.Contains(string(raw), sessionHash(sess.Token)) {
		t.Fatalf("sessions.json 应包含令牌哈希: %s", raw)
	}
	// 重启后仍能用原令牌登录(哈希查找)。
	b := newAuthStore(dir, 30)
	if b.Get(sess.Token) == nil {
		t.Fatal("重启后按明文令牌应仍能命中会话")
	}
}
func TestSessionNotRestoredForDeletedUser(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	u, err := a.CreateUser("bob", "pw-123456", "user")
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	sess, err := a.Login("bob", "pw-123456", "127.0.0.1")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	tok := sess.Token
	if err := a.DeleteUser(u.ID); err != nil {
		t.Fatalf("DeleteUser: %v", err)
	}
	b := newAuthStore(dir, 30)
	if b.Get(tok) != nil {
		t.Fatal("已删除用户的会话不应被恢复")
	}
}

// TestSessionIdleExpiryStillApplies 验证持久化不会绕过闲置超时:超时后会话失效。
func TestSessionIdleExpiryStillApplies(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	if _, err := a.CreateUser("carol", "pw-123456", "user"); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	sess, err := a.Login("carol", "pw-123456", "127.0.0.1")
	if err != nil {
		t.Fatalf("Login: %v", err)
	}
	a.mu.Lock()
	a.sessions[sessionHash(sess.Token)].LastSeen = time.Now().Add(-31 * time.Minute).Unix()
	a.mu.Unlock()
	if a.Get(sess.Token) != nil {
		t.Fatal("超过闲置时长的会话应失效")
	}
}

// 登录锁定状态应跨重启保留(重启不能绕过防爆破)。
func TestLockoutPersistsAcrossRestart(t *testing.T) {
	dir := t.TempDir()
	a := newAuthStore(dir, 30)
	if _, err := a.CreateUser("admin", "rightpw", "admin"); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 6; i++ {
		_, _ = a.Login("admin", "wrongpw", "1.2.3.4")
	}
	if a.LockRemaining("admin", "1.2.3.4") == 0 {
		t.Fatal("连续失败后应已锁定")
	}
	b := newAuthStore(dir, 30)
	if b.LockRemaining("admin", "1.2.3.4") == 0 {
		t.Fatal("重启后锁定状态应保留")
	}
	if _, err := b.Login("admin", "rightpw", "1.2.3.4"); err == nil {
		t.Fatal("锁定期间即使密码正确也应被拒")
	}
}
