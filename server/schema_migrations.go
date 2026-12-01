package main

import (
	"database/sql"
	"fmt"
	"log"
	"path/filepath"
	"strings"
	"time"
)

// ============================================================
//  SQLite 版本化迁移
//  - 每个数据库(index.db / space.db)用 schema_migrations 记录已应用版本;
//  - 迁移按版本号升序执行,每个迁移在独立事务里完成,失败即回滚并记录版本;
//  - 旧库(没有 schema_migrations)的基线迁移只包含幂等 DDL,不会改数据;
//  - 真正升级(fromVersion > 0)前用 VACUUM INTO 生成一致快照,迁移后做一次
//    quick_check。备份失败只记日志,不阻断启动。
// ============================================================

// schemaExecer 同时被 *sql.DB 与 *sql.Tx 满足,迁移函数据此既可用于测试,
// 也可在事务里执行。
type schemaExecer interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
}

// schemaMigration 是一次版本化迁移。version 必须从 1 开始连续递增。
type schemaMigration struct {
	version int
	name    string
	apply   func(ex schemaExecer) error
}

// applySchemaMigrations 按版本顺序执行未应用的迁移。
// component 仅用于日志;dbPath 用于升级前备份(可为空)。
func applySchemaMigrations(db *sql.DB, component, dbPath string, migrations []schemaMigration) error {
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
		version    INTEGER PRIMARY KEY,
		name       TEXT NOT NULL,
		applied_at INTEGER NOT NULL
	)`); err != nil {
		return fmt.Errorf("%s: 创建迁移记录表失败: %w", component, err)
	}
	current, err := currentSchemaVersion(db)
	if err != nil {
		return fmt.Errorf("%s: 读取迁移版本失败: %w", component, err)
	}
	var pending []schemaMigration
	for _, m := range migrations {
		if m.version > current {
			pending = append(pending, m)
		}
	}
	if len(pending) == 0 {
		return nil
	}
	// 仅在「已存在 schema_migrations 的真实升级」前备份;0→1 的基线迁移
	// 只是幂等建表/补列,不需要也会在首次启动时白白复制一份数据库。
	if current > 0 {
		backupBeforeMigration(db, dbPath, current)
	}
	for _, m := range pending {
		applied, err := applyOneMigration(db, component, m)
		if err != nil {
			return err
		}
		if applied {
			current = m.version
		}
	}
	if current > 1 {
		quickCheckAfterMigration(db, component)
	}
	return nil
}

// applyOneMigration 在独立事务里执行一个迁移并写入版本记录。
func applyOneMigration(db *sql.DB, component string, m schemaMigration) (bool, error) {
	start := time.Now()
	tx, err := db.Begin()
	if err != nil {
		return false, fmt.Errorf("%s: 迁移 v%d %s 无法开启事务: %w", component, m.version, m.name, err)
	}
	if err := m.apply(tx); err != nil {
		_ = tx.Rollback()
		log.Printf("%s 数据库迁移失败: v%d %s: %v", component, m.version, m.name, err)
		return false, fmt.Errorf("%s: 迁移 v%d %s 失败: %w", component, m.version, m.name, err)
	}
	if _, err := tx.Exec(
		`INSERT INTO schema_migrations(version, name, applied_at) VALUES (?,?,?)`,
		m.version, m.name, time.Now().Unix(),
	); err != nil {
		_ = tx.Rollback()
		return false, fmt.Errorf("%s: 记录迁移 v%d 失败: %w", component, m.version, err)
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("%s: 提交迁移 v%d 失败: %w", component, m.version, err)
	}
	log.Printf("%s 数据库迁移完成: v%d %s (用时 %s)", component, m.version, m.name,
		time.Since(start).Round(time.Millisecond))
	return true, nil
}

// currentSchemaVersion 返回已应用的最高版本(没有记录时返回 0)。
func currentSchemaVersion(db *sql.DB) (int, error) {
	var v int
	if err := db.QueryRow(`SELECT COALESCE(MAX(version), 0) FROM schema_migrations`).Scan(&v); err != nil {
		return 0, err
	}
	return v, nil
}

// backupBeforeMigration 用 VACUUM INTO 生成一致快照(WAL 下直接复制文件不安全)。
// 备份失败只记日志:迁移本身是幂等/可回滚的,不应该因此阻断服务启动。
func backupBeforeMigration(db *sql.DB, dbPath string, fromVersion int) {
	if dbPath == "" || fromVersion <= 0 {
		return
	}
	base := strings.TrimSuffix(dbPath, filepath.Ext(dbPath))
	target := fmt.Sprintf("%s.v%d.%s.bak", base, fromVersion, time.Now().Format("20060102-150405"))
	quoted := "'" + strings.ReplaceAll(target, "'", "''") + "'"
	if _, err := db.Exec(`VACUUM INTO ` + quoted); err != nil {
		log.Printf("数据库迁移前备份失败(继续执行): %v", err)
		return
	}
	log.Printf("数据库迁移前已备份到 %s", target)
}

// quickCheckAfterMigration 在真实升级后做一次轻量完整性检查,结果只记日志。
func quickCheckAfterMigration(db *sql.DB, component string) {
	var got string
	if err := db.QueryRow(`PRAGMA quick_check(1)`).Scan(&got); err != nil {
		log.Printf("%s 数据库迁移后完整性检查失败: %v", component, err)
		return
	}
	if got != "ok" {
		log.Printf("%s 数据库迁移后完整性检查发现问题: %s", component, got)
	}
}
