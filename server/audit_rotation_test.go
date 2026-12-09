package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// 审计日志按大小轮转:磁盘文件不无限增长,重启后仍能按旧→新顺序读回,
// 内存 Recent/Page 仍返回最近条目。
func TestAuditLogFileRotation(t *testing.T) {
	oldMax, oldBackups := auditFileMaxBytes, auditFileBackups
	auditFileMaxBytes, auditFileBackups = 250, 2
	defer func() { auditFileMaxBytes, auditFileBackups = oldMax, oldBackups }()

	dir := t.TempDir()
	l := newAuditLog(dir)
	for i := 0; i < 12; i++ {
		l.Add(AuditEntry{Time: int64(i), Action: "删除", Path: "/api/delete",
			Target: fmt.Sprintf("/lib1/%s.txt", string(rune('a'+i)))})
	}
	recent := l.Recent(3)
	if len(recent) != 3 || recent[0].Target != "/lib1/l.txt" {
		t.Fatalf("轮转后 Recent 前三条 = %+v,期望最新三条从 l.txt 开始", recent)
	}

	for _, name := range []string{"audit.log", "audit.log.1", "audit.log.2"} {
		st, err := os.Stat(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("轮转文件 %s 不存在: %v", name, err)
		}
		if st.Size() > auditFileMaxBytes {
			t.Fatalf("%s 大小 %d 超过上限 %d", name, st.Size(), auditFileMaxBytes)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "audit.log.3")); !os.IsNotExist(err) {
		t.Fatalf("超过保留份数的 audit.log.3 应不存在,实际 err=%v", err)
	}

	reloaded := newAuditLog(dir)
	all := reloaded.Recent(100)
	// 每行约 70–80 字节,250B / 2 份 => 每份约 2 条,共保留最近 6 条。
	if len(all) < 3 || len(all) > 12 {
		t.Fatalf("重启后读回 %d 条,期望保留最近若干条(3–12)", len(all))
	}
	if all[0].Target != "/lib1/l.txt" {
		t.Fatalf("重启后最新记录 = %s,期望 /lib1/l.txt", all[0].Target)
	}
	for i := 1; i < len(all); i++ {
		if all[i-1].Time <= all[i].Time {
			t.Fatalf("重启后顺序错误: [%d]=%d 不新于 [%d]=%d", i-1, all[i-1].Time, i, all[i].Time)
		}
	}
}
