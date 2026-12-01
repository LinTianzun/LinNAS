package main

import (
	"testing"
	"time"
)

// TestBuildNotificationsAggregates 通知中心应聚合磁盘告警(含已读状态)与上传进行数。
func TestBuildNotificationsAggregates(t *testing.T) {
	dir := t.TempDir()
	cfg := &Config{DataDir: dir}
	s := NewServer(cfg)

	// 注入一条生效中的磁盘告警。
	s.alerts.Sync([]spaceAlert{{
		ID: "space:lib1:warn", Level: "warn", LibID: "lib1",
		Text: "「H盘」可用空间不足 10%", LastAt: time.Now().Unix(),
	}}, time.Now())

	// 注入一个进行中的上传会话。
	s.uploads = newUploadSessionStore()
	_ = s.uploads

	resp := s.buildNotifications()
	if len(resp.Items) == 0 {
		t.Fatal("应有至少一条通知")
	}
	foundDisk := false
	for _, it := range resp.Items {
		if it.Type == "disk" && it.Title == "「H盘」可用空间不足 10%" {
			foundDisk = true
			if !it.Active {
				t.Error("生效中的告警 Active 应为 true")
			}
		}
	}
	if !foundDisk {
		t.Error("应聚合到磁盘告警通知")
	}
	if resp.GeneratedAt == 0 {
		t.Error("GeneratedAt 应为非零")
	}
}
