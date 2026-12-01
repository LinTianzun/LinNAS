package main

import (
	"net/http"
	"runtime"
	"strings"
	"time"
)

// handleSettingsInfo GET /api/settings — 系统信息(只读)
func (s *Server) handleSettingsInfo(w http.ResponseWriter, r *http.Request) {
	info := map[string]any{
		"version":              Version,
		"serverName":           s.cfg.ServerName,
		"port":                 s.cfg.Port,
		"host":                 s.cfg.Host,
		"dataDir":              s.cfg.DataDir,
		"tokenSet":             s.cfg.Token != "",
		"libCount":             len(s.cfg.Libraries),
		"goos":                 runtime.GOOS,
		"goarch":               runtime.GOARCH,
		"ffmpeg":               findFFmpeg() != "",
		"vaultDir":             s.vaultDir(),
		"serverNow":            time.Now().Unix(),
		"idleLockMinutes":      s.auth.IdleMinutes(),
		"multiUser":            s.auth.MultiUser(),
		"userCount":            s.auth.UserCount(),
		"trashRetentionDays":   s.cfg.TrashRetentionDays,
		"transcodeCacheMB":     s.cfg.TranscodeCacheMB,
		"indexRefreshSeconds":  s.cfg.IndexRefreshSeconds,
		"spaceWarnPercent":     s.cfg.SpaceWarnPercent,
		"spaceCriticalPercent": s.cfg.SpaceCriticalPercent,
		"backupEnabled":        s.cfg.BackupEnabled,
		"backupTarget":         s.cfg.BackupTarget,
		"backupIntervalHours":  s.cfg.BackupIntervalHours,
		"backupKeep":           s.cfg.BackupKeep,
		"backupPasswordSet":    s.cfg.BackupPassword != "",
	}
	if s.index != nil {
		st := s.index.Status()
		st["stats"] = s.index.Stats()
		info["index"] = st
	} else {
		info["index"] = nil
	}
	if vc, err := s.readVaultCfg(); err == nil {
		info["vaultExists"] = vc != nil
	}
	writeJSON(w, 200, info)
}

// handleSettingsUpdate POST /api/settings {token} — 修改访问口令(立即生效)
func (s *Server) handleSettingsUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token                *string `json:"token"`
		ServerName           *string `json:"serverName"`
		IdleLockMinutes      *int    `json:"idleLockMinutes"`
		TrashRetentionDays   *int    `json:"trashRetentionDays"`
		TranscodeCacheMB     *int    `json:"transcodeCacheMB"`
		IndexRefreshSeconds  *int    `json:"indexRefreshSeconds"`
		SpaceWarnPercent     *int    `json:"spaceWarnPercent"`
		SpaceCriticalPercent *int    `json:"spaceCriticalPercent"`
		BackupEnabled        *bool   `json:"backupEnabled"`
		BackupTarget         *string `json:"backupTarget"`
		BackupIntervalHours  *int    `json:"backupIntervalHours"`
		BackupKeep           *int    `json:"backupKeep"`
		BackupPassword       *string `json:"backupPassword"`
		ClearBackupPassword  bool    `json:"clearBackupPassword"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if req.Token != nil {
		s.cfg.Token = *req.Token
	}
	if req.ServerName != nil {
		n := strings.TrimSpace(*req.ServerName)
		if r := []rune(n); len(r) > 40 {
			n = string(r[:40])
		}
		s.cfg.ServerName = n
	}
	if req.IdleLockMinutes != nil {
		m := *req.IdleLockMinutes
		if m < 1 {
			m = 1
		}
		if m > 10080 {
			m = 10080
		}
		s.cfg.IdleLockMinutes = m
		s.auth.idle = time.Duration(m) * time.Minute
	}
	if req.TrashRetentionDays != nil {
		d := *req.TrashRetentionDays
		if d < 0 {
			d = 0
		}
		if d > 3650 {
			d = 3650
		}
		s.cfg.TrashRetentionDays = d
	}
	if req.TranscodeCacheMB != nil {
		mb := *req.TranscodeCacheMB
		if mb < 0 {
			mb = 0
		}
		if mb > 1024*1024 {
			mb = 1024 * 1024
		}
		s.cfg.TranscodeCacheMB = mb
	}
	if req.IndexRefreshSeconds != nil {
		secs := *req.IndexRefreshSeconds
		if secs < 0 {
			secs = 0
		}
		if secs > 86400 {
			secs = 86400
		}
		s.cfg.IndexRefreshSeconds = secs
	}
	if req.SpaceWarnPercent != nil {
		p := *req.SpaceWarnPercent
		if p < 1 {
			p = 1
		}
		if p > 50 {
			p = 50
		}
		s.cfg.SpaceWarnPercent = p
	}
	if req.SpaceCriticalPercent != nil {
		p := *req.SpaceCriticalPercent
		if p < 1 {
			p = 1
		}
		if p > 20 {
			p = 20
		}
		s.cfg.SpaceCriticalPercent = p
	}
	if req.BackupEnabled != nil {
		s.cfg.BackupEnabled = *req.BackupEnabled
	}
	if req.BackupTarget != nil {
		target := strings.TrimSpace(*req.BackupTarget)
		if target != "" {
			// 提前创建并验证可写，避免保存后定时任务反复失败。
			abs, err := prepareBackupTarget(target, s.cfg.DataDir)
			if err != nil {
				writeErr(w, 400, err.Error())
				return
			}
			target = abs
		}
		s.cfg.BackupTarget = target
	}
	if req.BackupIntervalHours != nil {
		h := *req.BackupIntervalHours
		if h < 1 {
			h = 1
		}
		if h > 168 {
			h = 168
		}
		s.cfg.BackupIntervalHours = h
	}
	if req.BackupKeep != nil {
		k := *req.BackupKeep
		if k < 1 {
			k = 1
		}
		if k > 60 {
			k = 60
		}
		s.cfg.BackupKeep = k
	}
	if req.ClearBackupPassword {
		s.cfg.BackupPassword = ""
	} else if req.BackupPassword != nil {
		pw := strings.TrimSpace(*req.BackupPassword)
		if r := []rune(pw); len(r) > 128 {
			pw = string(r[:128])
		}
		if pw != "" {
			s.cfg.BackupPassword = pw
		}
	}
	if err := s.cfg.SaveConfig(); err != nil {
		writeErr(w, 500, "保存配置失败: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{
		"ok":                   true,
		"serverName":           s.cfg.DisplayName(),
		"tokenSet":             s.cfg.Token != "",
		"idleLockMinutes":      s.auth.IdleMinutes(),
		"trashRetentionDays":   s.cfg.TrashRetentionDays,
		"transcodeCacheMB":     s.cfg.TranscodeCacheMB,
		"indexRefreshSeconds":  s.cfg.IndexRefreshSeconds,
		"spaceWarnPercent":     s.cfg.SpaceWarnPercent,
		"spaceCriticalPercent": s.cfg.SpaceCriticalPercent,
		"backupEnabled":        s.cfg.BackupEnabled,
		"backupTarget":         s.cfg.BackupTarget,
		"backupIntervalHours":  s.cfg.BackupIntervalHours,
		"backupKeep":           s.cfg.BackupKeep,
		"backupPasswordSet":    s.cfg.BackupPassword != "",
	})
}

// handleMaintenanceCleanup POST /api/maintenance/cleanup — 立即执行回收站与转码缓存清理
func (s *Server) handleMaintenanceCleanup(w http.ResponseWriter, r *http.Request) {
	trashRemoved := s.cleanTrashByAge(s.cfg.TrashRetentionDays)
	transRemoved, freed := s.trimTranscodeCache(s.cfg.TranscodeCacheMB)
	writeJSON(w, 200, map[string]any{
		"ok":               true,
		"trashRemoved":     trashRemoved,
		"transcodeRemoved": transRemoved,
		"freedMB":          float64(freed) / (1024 * 1024),
	})
}
