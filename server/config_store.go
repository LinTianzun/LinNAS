package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// configFileName is the JSON config file inside DataDir.
const configFileName = "config.json"

// LoadConfig reads config from dataDir/config.json, creating defaults if absent.
func LoadConfig(dataDir string) (*Config, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	cfg := &Config{
		Port:                 DefaultPort,
		Host:                 "",
		DataDir:              dataDir,
		IdleLockMinutes:      defaultIdleLockMinutes,
		TrashRetentionDays:   defaultTrashRetentionDays,
		TranscodeCacheMB:     defaultTranscodeCacheMB,
		IndexRefreshSeconds:  120,
		SpaceWarnPercent:     defaultSpaceWarnPercent,
		SpaceCriticalPercent: defaultSpaceCriticalPercent,
		SpaceQuotaMB:         defaultSpaceQuotaMB,
		SpaceMaxFileMB:       defaultSpaceMaxFileMB,
		BackupIntervalHours:  defaultBackupIntervalHours,
		BackupKeep:           defaultBackupKeep,
		IOConcurrency:        defaultIOConcurrency,
	}
	raw, err := os.ReadFile(filepath.Join(dataDir, configFileName))
	if errors.Is(err, os.ErrNotExist) {
		applyPortEnv(cfg)
		return cfg, nil // first run: defaults, no libraries yet
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, cfg); err != nil {
		return nil, err
	}
	cfg.DataDir = dataDir // never trust persisted DataDir
	applyPortEnv(cfg)
	migrated := false
	if cfg.IdleLockMinutes <= 0 {
		cfg.IdleLockMinutes = defaultIdleLockMinutes
		migrated = true
	} else if cfg.IdleLockMinutes == legacyIdleLockMinutes {
		// 旧版默认 30 分钟:用户从未改过时自动放宽到 7 天,免得过一夜就掉登录。
		cfg.IdleLockMinutes = defaultIdleLockMinutes
		migrated = true
	}
	if migrated {
		_ = cfg.SaveConfig()
	}
	if cfg.SpaceWarnPercent <= 0 {
		cfg.SpaceWarnPercent = defaultSpaceWarnPercent
	}
	if cfg.SpaceCriticalPercent <= 0 {
		cfg.SpaceCriticalPercent = defaultSpaceCriticalPercent
	}
	if cfg.SpaceQuotaMB <= 0 {
		cfg.SpaceQuotaMB = defaultSpaceQuotaMB
	}
	if cfg.SpaceMaxFileMB <= 0 {
		cfg.SpaceMaxFileMB = defaultSpaceMaxFileMB
	}
	if cfg.BackupIntervalHours <= 0 {
		cfg.BackupIntervalHours = defaultBackupIntervalHours
	}
	if cfg.BackupKeep <= 0 {
		cfg.BackupKeep = defaultBackupKeep
	}
	if cfg.IOConcurrency <= 0 {
		cfg.IOConcurrency = defaultIOConcurrency
	}
	return cfg, nil
}

// applyPortEnv 用 LINNAS_PORT 环境变量覆盖端口(优先于 config.json),
// 便于在同一台机器上跑多个实例(各自换端口 + 换 LINNAS_DATA)。
// 无效值(非数字 / 越界)打一条警告到 stderr 并忽略,不改动端口。
func applyPortEnv(cfg *Config) {
	p := strings.TrimSpace(os.Getenv("LINNAS_PORT"))
	if p == "" {
		return
	}
	n, err := strconv.Atoi(p)
	if err != nil || n <= 0 || n > 65535 {
		os.Stderr.WriteString("LINNAS_PORT 无效(需 1-65535 的数字),忽略: " + p + "\n")
		return
	}
	cfg.Port = n
}

// SaveConfig persists config to dataDir/config.json.
// 用「临时文件 → rename」原子替换,避免断电 / 并发写留半截;
// 敏感配置落盘权限收紧为 0600(仅当前用户可读)。
func (c *Config) SaveConfig() error {
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return writeFileAtomic(filepath.Join(c.DataDir, configFileName), raw, stateFilePerm)
}
