package main

import (
	"net/http"
	"strconv"
	"time"
)

// ============================================================
//  通知中心:把上传、索引、磁盘/空间告警聚合到一个入口。
//  数据全部来自既有内存状态与 alerts.json,不新增持久化:
//   - 磁盘/空间告警:alertStore(与 /api/alerts 同源,含已读状态);
//   - 索引:媒体索引扫描状态 + 正文索引队列/错误;
//   - 上传:当前进行中的上传会话数量;
//   - 备份:异地备份健康状态(失败/超时/未配置)。
// ============================================================

// notificationItem 是通知中心里的一条统一通知。
type notificationItem struct {
	ID     string `json:"id"`
	Type   string `json:"type"`  // disk|index|backup|upload|system
	Level  string `json:"level"` // info|warn|error|success
	Title  string `json:"title"`
	Detail string `json:"detail,omitempty"`
	Time   int64  `json:"time"`
	Link   string `json:"link,omitempty"` // 前端路由
	Acked  bool   `json:"acked,omitempty"`
	Active bool   `json:"active"`
}

type notificationsResp struct {
	Items       []notificationItem `json:"items"`
	Unread      int                `json:"unread"`
	GeneratedAt int64              `json:"generatedAt"`
}

// activeCount 返回进行中的上传会话数。
func (us *uploadSessionStore) activeCount() int {
	us.mu.RLock()
	defer us.mu.RUnlock()
	return len(us.sessions)
}

// buildNotifications 汇总各类状态为统一通知列表(纯读取)。
func (s *Server) buildNotifications() notificationsResp {
	now := time.Now()
	resp := notificationsResp{Items: []notificationItem{}, GeneratedAt: now.Unix()}

	if s.alerts != nil {
		for _, a := range s.alerts.List() {
			level := a.Level
			if level == "" {
				level = "info"
			}
			resp.Items = append(resp.Items, notificationItem{
				ID: a.ID, Type: "disk", Level: level, Title: a.Text,
				Time: a.LastAt, Link: "/storage", Acked: a.Acked, Active: a.Active,
			})
		}
		resp.Unread = s.alerts.Unread()
	}

	if s.index != nil {
		st := s.index.Status()
		scanning, _ := st["scanning"].(bool)
		lastScan, _ := st["lastScan"].(int64)
		hasLibs := s.cfg != nil && len(s.cfg.Libraries) > 0
		switch {
		case scanning:
			resp.Items = append(resp.Items, notificationItem{
				ID: "index:scanning", Type: "index", Level: "info",
				Title: "正在建立媒体索引", Detail: "扫描期间搜索与媒体库结果可能不完整", Time: now.Unix(), Link: "/settings", Active: true,
			})
		case lastScan == 0 && hasLibs:
			resp.Items = append(resp.Items, notificationItem{
				ID: "index:firstscan", Type: "index", Level: "info",
				Title: "索引尚未完成首次扫描", Detail: "可在「存储空间」中手动重建索引", Time: now.Unix(), Link: "/storage", Active: true,
			})
		}
	}

	if s.content != nil {
		ci := s.content
		ci.mu.Lock()
		queued, failed, lastErr, lastAt := ci.queued, ci.failed, ci.lastError, ci.lastAt
		ci.mu.Unlock()
		if lastErr != "" {
			resp.Items = append(resp.Items, notificationItem{
				ID: "index:content:error", Type: "index", Level: "error",
				Title: "正文索引出现错误", Detail: lastErr, Time: lastAt, Link: "/search", Active: true,
			})
		}
		if queued > 0 {
			resp.Items = append(resp.Items, notificationItem{
				ID: "index:content:queued", Type: "index", Level: "info",
				Title: "正在建立正文索引", Detail: "已累计失败 " + strconv.FormatInt(failed, 10) + " 个文件", Time: now.Unix(), Link: "/search", Active: true,
			})
		}
	}

	if s.backup != nil && s.cfg != nil {
		health := backupHealth(s)
		var detail string
		if run := s.backup.lastRun(); run != nil && !run.OK {
			detail = run.Error
		}
		switch health {
		case "failed":
			resp.Items = append(resp.Items, notificationItem{
				ID: "backup:failed", Type: "backup", Level: "error",
				Title: "异地备份失败", Detail: detail, Time: now.Unix(), Link: "/storage", Active: true,
			})
		case "stale":
			resp.Items = append(resp.Items, notificationItem{
				ID: "backup:stale", Type: "backup", Level: "warn",
				Title: "异地备份已超过预期时间", Detail: "请检查备份目标是否可用", Time: now.Unix(), Link: "/storage", Active: true,
			})
		case "unconfigured":
			resp.Items = append(resp.Items, notificationItem{
				ID: "backup:unconfigured", Type: "backup", Level: "warn",
				Title: "异地备份已开启但未设置目标", Detail: "在「存储空间 → 备份」中填写备份目录", Time: now.Unix(), Link: "/storage", Active: true,
			})
		}
	}

	if s.uploads != nil {
		if n := s.uploads.activeCount(); n > 0 {
			resp.Items = append(resp.Items, notificationItem{
				ID: "upload:active", Type: "upload", Level: "info",
				Title: "有 " + itoa(n) + " 个上传正在进行", Time: now.Unix(), Link: "/browse", Active: true,
			})
		}
	}

	return resp
}

// handleNotifications GET /api/notifications — 通知中心聚合入口。
func (s *Server) handleNotifications(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.buildNotifications())
}

// backupHealth 复刻 handleBackupStatus 的健康判定(避免为了一个字段去构造完整响应)。
func backupHealth(s *Server) string {
	if !s.cfg.BackupEnabled {
		return "disabled"
	}
	if s.cfg.BackupTarget == "" {
		return "unconfigured"
	}
	last := s.backup.lastRun()
	if last != nil && !last.OK {
		return "failed"
	}
	success := s.backup.lastSuccess()
	if success != nil && time.Since(time.Unix(success.FinishedAt, 0)) >= backupStaleLimit(s.cfg) {
		return "stale"
	}
	if success != nil {
		return "ok"
	}
	return "idle"
}
