package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func backupTestServer(t *testing.T) *Server {
	t.Helper()
	dataDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dataDir, "config.json"), []byte(`{"port":52780}`), 0o600); err != nil {
		t.Fatal(err)
	}
	nested := filepath.Join(dataDir, "space", "files", "nested")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(nested, "a.bin"), []byte("conversation-attachment"), 0o600); err != nil {
		t.Fatal(err)
	}
	cfg := &Config{DataDir: dataDir, BackupTarget: t.TempDir(), BackupKeep: 2, BackupIntervalHours: 24}
	return &Server{cfg: cfg, backup: newBackupManager(dataDir)}
}

func TestBackupArchiveEncryptRoundTrip(t *testing.T) {
	dir := t.TempDir()
	entries := []backupEntry{
		{Name: "config.json", Data: []byte(`{"port":52780}`)},
		{Name: "space/files/a.bin", Data: []byte("payload")},
	}
	path := filepath.Join(dir, "sample"+backupArchiveExt)
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeBackupStream(f, "secret123", entries); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}

	report, err := verifyBackupArchive(path, "secret123")
	if err != nil {
		t.Fatalf("verify with correct password: %v", err)
	}
	if !report.OK || !report.Encrypted || report.Files != 2 || report.Checked != 2 {
		t.Fatalf("unexpected report: %+v", report)
	}

	if _, err := verifyBackupArchive(path, "wrong"); err == nil {
		t.Fatal("expected wrong password to fail")
	} else if !strings.Contains(err.Error(), "口令") {
		t.Fatalf("unexpected error: %v", err)
	}

	// 未加密归档也应可校验,且不要求口令。
	plain := filepath.Join(dir, "plain"+backupArchiveExt)
	pf, err := os.Create(plain)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeBackupStream(pf, "", entries); err != nil {
		t.Fatal(err)
	}
	_ = pf.Close()
	if r, err := verifyBackupArchive(plain, ""); err != nil || !r.OK || r.Encrypted {
		t.Fatalf("plain verify: report=%+v err=%v", r, err)
	}
}

func TestBackupRunCreatesArchiveAndPrunes(t *testing.T) {
	s := backupTestServer(t)
	for i := 0; i < 3; i++ {
		run := s.backup.runNow(s, "manual")
		if !run.OK {
			t.Fatalf("run %d failed: %s", i, run.Error)
		}
		if run.Files == 0 {
			t.Fatalf("run %d backed up no files", i)
		}
	}
	matches, err := filepath.Glob(filepath.Join(s.cfg.BackupTarget, "linnas-backup-*"+backupArchiveExt))
	if err != nil {
		t.Fatal(err)
	}
	if len(matches) != 2 {
		t.Fatalf("archives = %d, want 2 after prune", len(matches))
	}
	report, err := verifyBackupArchive(matches[0], "")
	if err != nil || !report.OK {
		t.Fatalf("verify newest archive: report=%+v err=%v", report, err)
	}
	// config.json 与 space/files/nested/a.bin 都应进入归档。
	if report.Files < 2 {
		t.Fatalf("manifest files = %d, want >= 2", report.Files)
	}
}

func TestRestoreArchiveExtractsFiles(t *testing.T) {
	s := backupTestServer(t)
	s.cfg.BackupPassword = "secret123"
	run := s.backup.runNow(s, "manual")
	if !run.OK {
		t.Fatalf("backup failed: %s", run.Error)
	}
	archive := filepath.Join(s.cfg.BackupTarget, run.File)
	dest := filepath.Join(t.TempDir(), "restored")

	if _, err := restoreBackupArchive(archive, dest, "wrong"); err == nil {
		t.Fatal("expected wrong password to fail")
	}
	if _, err := os.Stat(dest); !os.IsNotExist(err) {
		t.Fatalf("failed restore should not leave destination: %v", err)
	}

	if _, err := restoreBackupArchive(archive, dest, "secret123"); err != nil {
		t.Fatalf("restore: %v", err)
	}
	cfgRaw, err := os.ReadFile(filepath.Join(dest, "config.json"))
	if err != nil || !strings.Contains(string(cfgRaw), "52780") {
		t.Fatalf("restored config.json = %q, err=%v", cfgRaw, err)
	}
	att, err := os.ReadFile(filepath.Join(dest, "space", "files", "nested", "a.bin"))
	if err != nil || string(att) != "conversation-attachment" {
		t.Fatalf("restored attachment = %q, err=%v", att, err)
	}
}

func TestBackupTargetRejectsDataDir(t *testing.T) {
	dataDir := t.TempDir()
	if _, err := prepareBackupTarget(filepath.Join(dataDir, "backup"), dataDir); err == nil {
		t.Fatal("expected target inside data dir to be rejected")
	}
	target := t.TempDir()
	if abs, err := prepareBackupTarget(target, dataDir); err != nil || abs == "" {
		t.Fatalf("valid target rejected: %v", err)
	}
}

func TestBackupAlerts(t *testing.T) {
	s := backupTestServer(t)
	s.cfg.BackupEnabled = true
	s.cfg.BackupTarget = ""

	alerts := s.backupAlerts()
	if len(alerts) != 1 || alerts[0].ID != "backup:config" {
		t.Fatalf("unexpected alerts: %+v", alerts)
	}

	s.cfg.BackupTarget = t.TempDir()
	s.backup.runs = []backupRun{{OK: false, Error: "共享不可用", FinishedAt: 1}}
	alerts = s.backupAlerts()
	if len(alerts) != 1 || alerts[0].ID != "backup:failed" {
		t.Fatalf("unexpected alerts: %+v", alerts)
	}

	// 刚成功的备份生成一条 info 完成通知。
	s.backup.runs = []backupRun{{OK: true, FinishedAt: time.Now().Unix(), Files: 3}}
	alerts = s.backupAlerts()
	if len(alerts) != 1 || alerts[0].ID != "backup:success" || alerts[0].Level != "info" {
		t.Fatalf("unexpected success notice: %+v", alerts)
	}

	// 超过 2 倍间隔(且不少于 48 小时)没有成功备份时转为 stale 告警。
	s.backup.runs = []backupRun{{OK: true, FinishedAt: time.Now().Add(-72 * time.Hour).Unix()}}
	alerts = s.backupAlerts()
	if len(alerts) != 1 || alerts[0].ID != "backup:stale" || alerts[0].Level != "warn" {
		t.Fatalf("unexpected stale alert: %+v", alerts)
	}
}
