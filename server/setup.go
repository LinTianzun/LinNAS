package main

import (
	"crypto/rand"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// setupState is the persisted onboarding marker.
type setupState struct {
	Onboarded bool   `json:"onboarded"`
	At        int64  `json:"at,omitempty"`
	By        string `json:"by,omitempty"`
}

// setupStateFileName is the marker file that records whether the initial
// setup wizard has been completed. Its absence (plus no config.json) means
// the server is running for the first time and should show the wizard.
const setupStateFileName = "setup.json"

// needsSetup reports whether the first-run setup wizard should be shown.
// Returns true when the onboarding marker setup.json does not exist, or when
// it exists but Onboarded is false. Returns false only when setup.json exists
// with Onboarded==true, meaning the user has already completed the wizard.
func (s *Server) needsSetup() bool {
	// Check the onboarding marker first.
	// If setup.json doesn't exist → first run → show wizard.
	// If setup.json exists with Onboarded==false → user explicitly reset/re-do → show wizard.
	// If setup.json exists with Onboarded==true → already completed → hide wizard.
	if st := s.loadSetupState(); st != nil {
		return !st.Onboarded
	}
	// No marker at all → definitely first run.
	return true
}

// loadSetupState reads the setup marker file; nil means it doesn't exist.
func (s *Server) loadSetupState() *setupState {
	var st setupState
	found, err := readStateJSON(filepath.Join(s.cfg.DataDir, setupStateFileName), &st)
	if !found || err != nil {
		return nil
	}
	return &st
}

// saveSetupState persists the setup marker atomically.
func (s *Server) saveSetupState(st setupState) error {
	return writeStateJSON(filepath.Join(s.cfg.DataDir, setupStateFileName), st)
}

// setupMarkerOnboarded reports whether the setup marker exists and is true.
// Used by main.go to decide whether to auto-register H:\\ I:\\ on first run.
func setupMarkerOnboarded(dataDir string) bool {
	var st setupState
	found, err := readStateJSON(filepath.Join(dataDir, setupStateFileName), &st)
	if !found || err != nil {
		return false
	}
	return st.Onboarded
}

// handleSetupStatus GET /api/setup/status
// NoAuth: the first-run wizard must be reachable before any account exists.
func (s *Server) handleSetupStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{
		"needsSetup": s.needsSetup(),
		"multiUser":  s.auth.MultiUser(),
		"userCount":  s.auth.UserCount(),
	})
}

// setupCompleteReq is the body of POST /api/setup/complete.
type setupCompleteReq struct {
	// Libraries to register on first run (path + optional name).
	Libraries []struct {
		Path string `json:"path"`
		Name string `json:"name"`
	} `json:"libraries"`
	// AdminPassword is the password for the default admin user.
	// Optional: if empty, a strong random one is generated and returned once
	// so the UI can show it and prompt the user to change it.
	AdminPassword string `json:"adminPassword"`
	// SetPassword indicates the user explicitly chose a password in the wizard.
	SetPassword bool `json:"setPassword"`
	// Username is the admin account name chosen in the wizard.
	// Optional: empty falls back to the historical default "admin".
	Username string `json:"username"`
}

// handleSetupComplete POST /api/setup/complete
// NoAuth: runs exactly once on first install. Creates the default admin
// account, registers any chosen libraries, and writes the setup marker.
func (s *Server) handleSetupComplete(w http.ResponseWriter, r *http.Request) {
	if !s.needsSetup() {
		writeErr(w, 409, "初始化已完成,无需重复执行")
		return
	}
	var req setupCompleteReq
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}

	// 1. Register chosen libraries (same validation as handleAddLib).
	added := 0
	for _, lib := range req.Libraries {
		path := strings.TrimSpace(lib.Path)
		if path == "" {
			continue
		}
		if !filepath.IsAbs(path) {
			writeErr(w, 400, "存储库路径必须是绝对路径: "+path)
			return
		}
		if _, err := os.Stat(path); err != nil {
			writeErr(w, 400, "存储库路径不存在: "+path)
			return
		}
		abs, err := filepath.Abs(path)
		if err != nil {
			writeErr(w, 400, "存储库路径无效: "+path)
			return
		}
		name := strings.TrimSpace(lib.Name)
		if name == "" {
			name = filepath.Base(abs)
		}
		s.cfg.Libraries = append(s.cfg.Libraries, Library{
			ID:      nextLibID(s.cfg),
			Name:    name,
			Path:    abs,
			Enabled: true,
		})
		added++
	}

	// 2. Create the default admin account.
	// The wizard lets the user pick both the username and the password.
	// If no password was chosen, generate a strong one and return it once so
	// the UI can show it and prompt a change.
	adminUser := strings.TrimSpace(req.Username)
	if adminUser == "" {
		adminUser = "admin"
	}
	pw := req.AdminPassword
	generated := false
	if strings.TrimSpace(pw) == "" {
		pw = randomPassword(12)
		generated = true
	}
	u, err := s.auth.CreateUser(adminUser, pw, "admin")
	if err != nil {
		writeErr(w, 400, "创建管理员账号失败: "+err.Error())
		return
	}

	// 3. Persist config + setup marker.
	if err := s.cfg.SaveConfig(); err != nil {
		writeErr(w, 500, "保存配置失败: "+err.Error())
		return
	}
	if err := s.saveSetupState(setupState{Onboarded: true, At: time.Now().Unix(), By: "setup"}); err != nil {
		writeErr(w, 500, "保存初始化状态失败: "+err.Error())
		return
	}

	// 4. Trigger index scan for newly added libraries.
	if s.index != nil && added > 0 {
		for _, lib := range s.cfg.Libraries {
			s.index.RescanLib(s.cfg, lib.ID)
		}
	}

	writeJSON(w, 200, map[string]any{
		"ok":        true,
		"username":  u.Username,
		"generated": generated,
		"password":  pw, // only meaningful when generated==true; empty otherwise
		"libraries": added,
	})
}

// randomPassword generates a cryptographically random alphanumeric password
// of the requested length. Used when the wizard doesn't get a user-supplied
// admin password, so the returned value can be shown to the user once.
func randomPassword(n int) string {
	const chars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	b := make([]byte, n)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = chars[int(b[i])%len(chars)]
	}
	return string(b)
}
