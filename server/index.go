package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"
)

// Index is the SQLite-backed media/file index (speeds up search & media views
// for huge libraries; directory listings still read the disk for correctness).
type Index struct {
	db *sql.DB

	// bg 跟踪所有会写索引库的后台协程。Close 会先取消再等待它们退出,
	// 避免测试/关停时临时目录先被清理、或 sqlite 连接被提前关闭
	// (症状: t.TempDir RemoveAll "directory not empty" / "sql: database is closed")。
	bg      sync.WaitGroup
	ctx     context.Context
	cancel  context.CancelFunc
	closing bool // 受 mu 保护:Close 后不再接受新后台任务

	mu          sync.Mutex
	scanning    bool
	reconciling bool
	lastScan    time.Time
	scanNote    string
	fileCount   int

	// afterIndexMu / afterIndex 是「扫描或对账完成后」的后台回调(用于触发内容索引增量入队)。
	afterIndexMu sync.Mutex
	afterIndex   func()

	// io 是进程级后台 IO 限流器(见 iolimiter.go);为 nil 表示不限流。
	io *ioLimiter
}

// startBG 在索引未关闭时启动一个被 bg 跟踪的后台任务。
// 返回 false 表示已经在关停,任务被丢弃。
func (ix *Index) startBG(fn func()) bool {
	ix.mu.Lock()
	if ix.closing || ix.ctx.Err() != nil {
		ix.mu.Unlock()
		return false
	}
	ix.bg.Add(1)
	ix.mu.Unlock()
	go func() {
		defer ix.bg.Done()
		fn()
	}()
	return true
}

// stopping 报告索引是否正在/已经关闭;长 WalkDir 循环用它 cooperative 退出。
func (ix *Index) stopping() bool {
	return ix.ctx.Err() != nil
}

// sleepOrStop 等待 d,若索引被关闭提前返回 false。
func (ix *Index) sleepOrStop(d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return !ix.stopping()
	case <-ix.ctx.Done():
		return false
	}
}

// SetAfterIndex 注册扫描/对账完成后调用的回调(在后台 goroutine 中执行,不阻塞索引)。
func (ix *Index) SetAfterIndex(fn func()) {
	ix.afterIndexMu.Lock()
	ix.afterIndex = fn
	ix.afterIndexMu.Unlock()
}

// fireAfterIndex 异步触发已注册的完成回调(若存在)。
func (ix *Index) fireAfterIndex() {
	ix.afterIndexMu.Lock()
	fn := ix.afterIndex
	ix.afterIndexMu.Unlock()
	if fn != nil {
		ix.startBG(fn)
	}
}

// IndexHit is one search/media result row.
type IndexHit struct {
	LibID   string `json:"libId"`
	Path    string `json:"path"` // virtual path, e.g. /lib1/movies/a.mp4
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"modTime"`
	Kind    string `json:"kind"` // video|image|audio|other
	// IsDir 标记该条目是文件夹(目录的 kind 固定为 "dir",size 固定为 0)。
	IsDir bool `json:"isDir"`
}

// OpenIndex opens/creates index.db in dataDir.
func OpenIndex(dataDir string) (*Index, error) {
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return nil, err
	}
	dsn := "file:" + filepath.ToSlash(filepath.Join(dataDir, "index.db")) +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	ix := &Index{db: db, ctx: ctx, cancel: cancel}
	db.SetMaxOpenConns(4)
	if _, err := db.Exec(`CREATE TABLE IF NOT EXISTS files (
		lib_id   TEXT NOT NULL,
		path     TEXT NOT NULL,
		parent   TEXT NOT NULL,
		name     TEXT NOT NULL,
		is_dir   INTEGER NOT NULL,
		size     INTEGER NOT NULL,
		mod_time INTEGER NOT NULL,
		kind     TEXT NOT NULL,
		PRIMARY KEY (lib_id, path)
	)`); err != nil {
		return nil, err
	}
	for _, stmt := range []string{
		`CREATE INDEX IF NOT EXISTS idx_files_parent ON files(lib_id, parent)`,
		`CREATE INDEX IF NOT EXISTS idx_files_kind ON files(lib_id, kind, name)`,
		`CREATE INDEX IF NOT EXISTS idx_files_name ON files(name)`,
		`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
		`CREATE TABLE IF NOT EXISTS storage_snapshots (
			lib_id TEXT NOT NULL,
			ts     INTEGER NOT NULL,
			bytes  INTEGER NOT NULL,
			files  INTEGER NOT NULL,
			PRIMARY KEY (lib_id, ts)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_snap_ts ON storage_snapshots(ts)`,
		`CREATE TABLE IF NOT EXISTS file_sig (
			lib_id   TEXT NOT NULL,
			path     TEXT NOT NULL,
			size     INTEGER NOT NULL,
			mod_time INTEGER NOT NULL,
			sig      TEXT NOT NULL,
			sig_at   INTEGER NOT NULL,
			PRIMARY KEY (lib_id, path)
		)`,
		`CREATE TABLE IF NOT EXISTS content (
			lib_id     TEXT NOT NULL,
			path       TEXT NOT NULL,
			mtime      INTEGER NOT NULL,
			size       INTEGER NOT NULL,
			text       TEXT NOT NULL,
			indexed_at INTEGER NOT NULL,
			PRIMARY KEY (lib_id, path)
		)`,
		`CREATE TABLE IF NOT EXISTS content_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
		`CREATE INDEX IF NOT EXISTS idx_content_lib ON content(lib_id)`,
		// 正文全文索引:FTS5 trigram 分词器,支持中英文子串检索;外部内容表,
		// 索引不复制正文(text 仍只在 content 表)。trigram 需要查询 ≥3 字符,
		// 更短的查询由 SearchContent 回退 LIKE。
		`CREATE VIRTUAL TABLE IF NOT EXISTS content_fts USING fts5(
			text, content='content', content_rowid='rowid', tokenize='trigram'
		)`,
		`CREATE TRIGGER IF NOT EXISTS content_fts_ai AFTER INSERT ON content BEGIN
			INSERT INTO content_fts(rowid, text) VALUES (new.rowid, new.text);
		END`,
		`CREATE TRIGGER IF NOT EXISTS content_fts_ad AFTER DELETE ON content BEGIN
			INSERT INTO content_fts(content_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
		END`,
		`CREATE TRIGGER IF NOT EXISTS content_fts_au AFTER UPDATE ON content BEGIN
			INSERT INTO content_fts(content_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
			INSERT INTO content_fts(rowid, text) VALUES (new.rowid, new.text);
		END`,
		// 文件名全文索引:24 万行时 name LIKE '%q%' 要全表扫,trigram 索引把
		// ≥3 字符的查询降为索引查找;<3 字符(中文两字词很常见)仍回退 LIKE。
		// 外部内容表,不复制文件名。
		`CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
			name, content='files', content_rowid='rowid', tokenize='trigram'
		)`,
		`CREATE TRIGGER IF NOT EXISTS files_fts_ai AFTER INSERT ON files BEGIN
			INSERT INTO files_fts(rowid, name) VALUES (new.rowid, new.name);
		END`,
		`CREATE TRIGGER IF NOT EXISTS files_fts_ad AFTER DELETE ON files BEGIN
			INSERT INTO files_fts(files_fts, rowid, name) VALUES ('delete', old.rowid, old.name);
		END`,
		`CREATE TRIGGER IF NOT EXISTS files_fts_au AFTER UPDATE OF name ON files BEGIN
			INSERT INTO files_fts(files_fts, rowid, name) VALUES ('delete', old.rowid, old.name);
			INSERT INTO files_fts(rowid, name) VALUES (new.rowid, new.name);
		END`,
	} {
		if _, err := db.Exec(stmt); err != nil {
			return nil, err
		}
	}
	// 老库切到 auto_vacuum=INCREMENTAL(只发生一次,需要一次 VACUUM)。
	// 失败只记日志:维护仍然可用,只是无法归还空闲页。
	if err := ix.enableIncrementalVacuum(); err != nil {
		log.Printf("启用 incremental_vacuum 失败(索引仍可正常使用): %v", err)
	}
	if err := ix.refreshCount(); err != nil {
		_ = db.Close()
		return nil, err
	}
	// 恢复上次扫描时间(用于判断启动时是否需要重扫)
	var last string
	if err := db.QueryRow(`SELECT v FROM meta WHERE k = 'last_scan'`).Scan(&last); err == nil {
		if sec, perr := strconv.ParseInt(last, 10, 64); perr == nil && sec > 0 {
			ix.lastScan = time.Unix(sec, 0)
		}
	}
	return ix, nil
}

// 全文索引的建库版本标记。存在 meta 表里,用于判断「这个库是否已经为当前
// 版本建过 FTS 索引」。
//
// 不能用 count(*) 探测:两个 FTS 表都是 external content 表,全表扫描会回落到
// 内容表,索引为空时 count 依然等于内容行数,判断永远为「非空」。
const (
	ftsContentSchema = "fts:content:v1"
	ftsFilesSchema   = "fts:files:v1"
)

// ensureSearchIndexes 为老库一次性回填全文索引(升级路径),在后台执行避免
// 拖慢启动。已是当前版本时直接返回。
func (ix *Index) ensureSearchIndexes() {
	for _, job := range []struct {
		marker string
		ddl    string
		table  string
		rows   string
	}{
		{ftsContentSchema, `INSERT INTO content_fts(content_fts) VALUES('rebuild')`, "content_fts", "content"},
		{ftsFilesSchema, `INSERT INTO files_fts(files_fts) VALUES('rebuild')`, "files_fts", "files"},
	} {
		if ix.stopping() {
			return
		}
		var v string
		err := ix.db.QueryRow(`SELECT v FROM meta WHERE k = ?`, job.marker).Scan(&v)
		if err == nil && v == "1" {
			continue
		}
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			log.Printf("读取全文索引版本失败(%s): %v", job.table, err)
			continue
		}
		var n int
		if err := ix.db.QueryRow(`SELECT count(*) FROM ` + job.rows).Scan(&n); err != nil {
			log.Printf("统计 %s 失败: %v", job.rows, err)
			continue
		}
		if n > 0 {
			start := time.Now()
			if _, err := ix.db.Exec(job.ddl); err != nil {
				log.Printf("回填 %s 失败(检索将回退 LIKE): %v", job.table, err)
				continue
			}
			log.Printf("回填 %s 完成: %d 行,用时 %s", job.table, n, time.Since(start).Round(time.Millisecond))
		}
		if _, err := ix.db.Exec(`INSERT OR REPLACE INTO meta(k, v) VALUES (?, '1')`, job.marker); err != nil {
			log.Printf("记录 %s 版本失败: %v", job.table, err)
		}
	}
}

// NeedsScan reports whether the index is older than maxAge (or never built).
func (ix *Index) NeedsScan(maxAge time.Duration) bool {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	return ix.lastScan.IsZero() || time.Since(ix.lastScan) > maxAge
}

// lastScanText formats the last scan time for logs.
func (ix *Index) lastScanText() string {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	if ix.lastScan.IsZero() {
		return "从未"
	}
	return time.Since(ix.lastScan).Round(time.Minute).String() + "前"
}

func (ix *Index) Close() error {
	ix.mu.Lock()
	if ix.closing {
		ix.mu.Unlock()
		return nil
	}
	ix.closing = true
	ix.mu.Unlock()
	ix.cancel()
	// 后台任务收到 ctx 取消后会在 WalkDir/循环检查点退出;兜底 20s 避免卡死关停。
	done := make(chan struct{})
	go func() { ix.bg.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		log.Printf("索引后台任务关停超时,继续关闭数据库")
	}
	return ix.db.Close()
}

// Maintain 执行 SQLite 轻量维护:截断 WAL、刷新查询计划统计(housekeeping 周期调用)。
func (ix *Index) Maintain() {
	_, _ = ix.db.Exec(`PRAGMA wal_checkpoint(TRUNCATE)`)
	_, _ = ix.db.Exec(`PRAGMA optimize`)
}

// MaintainDaily 执行每日一次的维护:在 Maintain 基础上做 incremental_vacuum。
//
// SQLite 删除行后只把页标为空闲,文件不会自动变小;长期增删(回收站清理、
// 索引重建)会让 index.db 停留在历史峰值。incremental_vacuum 把这些空闲页还给
// 文件系统,且不像 VACUUM 那样需要整库重写/双倍空间。
//
// 前提是库开启了 auto_vacuum=INCREMENTAL:老库需要一次 VACUUM 才能切换,
// 因此在启动时尝试一次(仅当当前模式为 NONE 时),失败只记日志不阻塞。
func (ix *Index) MaintainDaily() {
	ix.Maintain()
	if _, err := ix.db.Exec(`PRAGMA incremental_vacuum`); err != nil {
		log.Printf("incremental_vacuum 失败(需先 VACUUM 切换 auto_vacuum): %v", err)
	}
}

// enableIncrementalVacuum 尝试把库切到 auto_vacuum=INCREMENTAL。
// auto_vacuum 只能在 VACUUM 时生效,所以老库会有一次整库重写;
// 这里只在模式仍为 NONE 时执行一次,之后重启不再重复。
func (ix *Index) enableIncrementalVacuum() error {
	var mode int
	if err := ix.db.QueryRow(`PRAGMA auto_vacuum`).Scan(&mode); err != nil {
		return err
	}
	if mode == 2 { // 2 = INCREMENTAL
		return nil
	}
	if _, err := ix.db.Exec(`PRAGMA auto_vacuum = INCREMENTAL`); err != nil {
		return err
	}
	if _, err := ix.db.Exec(`VACUUM`); err != nil {
		return err
	}
	return nil
}

// FileFreeBytes 估算 files 表中的空闲页字节数,供健康检查观察膨胀程度。
func (ix *Index) FileFreeBytes() int64 {
	var free int64
	if err := ix.db.QueryRow(`PRAGMA freelist_count`).Scan(&free); err != nil {
		return 0
	}
	var page int64
	if err := ix.db.QueryRow(`PRAGMA page_size`).Scan(&page); err != nil {
		return 0
	}
	return free * page
}

// refreshCount recomputes non-dir file count.
func (ix *Index) refreshCount() error {
	var n int
	if err := ix.db.QueryRow(`SELECT COUNT(*) FROM files WHERE is_dir = 0`).Scan(&n); err != nil {
		return err
	}
	ix.mu.Lock()
	ix.fileCount = n
	ix.mu.Unlock()
	return nil
}

// ============================================================
//  存储空间趋势快照
// ============================================================

// Snapshot 记录当前各库的占用快照;同一小时只保留一条;顺便清理 400 天前的数据。
func (ix *Index) Snapshot() error {
	ts := time.Now().Truncate(time.Hour).Unix()
	rows, err := ix.db.Query(
		`SELECT lib_id, COUNT(*), COALESCE(SUM(size), 0) FROM files WHERE is_dir = 0 GROUP BY lib_id`)
	if err != nil {
		return err
	}
	type snap struct {
		libID string
		files int64
		bytes int64
	}
	var snaps []snap
	for rows.Next() {
		var s snap
		if err := rows.Scan(&s.libID, &s.files, &s.bytes); err != nil {
			_ = rows.Close()
			return err
		}
		snaps = append(snaps, s)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()

	tx, err := ix.db.Begin()
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	for _, s := range snaps {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO storage_snapshots
			(lib_id, ts, bytes, files) VALUES (?,?,?,?)`, s.libID, ts, s.bytes, s.files); err != nil {
			return err
		}
	}
	// 清理 400 天前的历史,避免快照表无限增长。
	if _, err := tx.Exec(`DELETE FROM storage_snapshots WHERE ts < ?`,
		time.Now().Unix()-400*86400); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	committed = true
	return nil
}

// ScanAll rescans every enabled library in the background (non-blocking).
func (ix *Index) ScanAll(cfg *Config) {
	cfgSnapshot := *cfg
	cfgSnapshot.Libraries = append([]Library(nil), cfg.Libraries...)
	for i := range cfgSnapshot.Libraries {
		cfgSnapshot.Libraries[i].Exclude = append([]string(nil), cfgSnapshot.Libraries[i].Exclude...)
	}

	ix.mu.Lock()
	if ix.scanning {
		ix.mu.Unlock()
		return
	}
	ix.scanning = true
	ix.scanNote = "扫描中…"
	ix.mu.Unlock()

	ix.startBG(func() {
		start := time.Now()
		vaultDir := vaultDirForConfig(&cfgSnapshot)
		var scanErrors []string
		scannedLibs := make(map[string]bool)
		for _, lib := range cfgSnapshot.Libraries {
			if ix.stopping() {
				return
			}
			if !lib.Enabled {
				continue
			}
			if _, err := os.Stat(lib.Path); err != nil {
				scanErrors = append(scanErrors, fmt.Sprintf("%s: 存储库不可用: %v", lib.Name, err))
				log.Printf("库 %s 不可用,保留旧索引: %v", lib.Name, err)
				continue
			}
			if err := ix.scanLib(&cfgSnapshot, lib, vaultDir); err != nil {
				scanErrors = append(scanErrors, fmt.Sprintf("%s: %v", lib.Name, err))
				log.Printf("库 %s 索引扫描失败,保留旧索引: %v", lib.Name, err)
				continue
			}
			scannedLibs[lib.ID] = true
		}
		if len(scanErrors) == 0 {
			if err := ix.removeUnconfiguredLibraries(scannedLibs); err != nil {
				scanErrors = append(scanErrors, "清理已移除存储库索引失败: "+err.Error())
			}
		}
		if err := ix.refreshCount(); err != nil {
			scanErrors = append(scanErrors, "统计索引失败: "+err.Error())
		}
		scanFinished := time.Now()
		if len(scanErrors) == 0 {
			if _, err := ix.db.Exec(`INSERT OR REPLACE INTO meta(k, v) VALUES ('last_scan', ?)`,
				strconv.FormatInt(scanFinished.Unix(), 10)); err != nil {
				scanErrors = append(scanErrors, "保存扫描时间失败: "+err.Error())
			}
		}
		// 扫描成功后记一条空间快照(失败只记日志,不影响扫描结果)。
		if len(scanErrors) == 0 {
			if err := ix.Snapshot(); err != nil {
				log.Printf("记录存储空间快照失败: %v", err)
			}
		}
		ix.mu.Lock()
		ix.scanning = false
		if len(scanErrors) == 0 {
			ix.lastScan = scanFinished
			ix.scanNote = fmt.Sprintf("完成,共 %d 个文件,用时 %s", ix.fileCount, time.Since(start).Round(time.Second))
		} else {
			ix.scanNote = "部分失败: " + strings.Join(scanErrors, "; ")
		}
		note := ix.scanNote
		ix.mu.Unlock()
		log.Printf("索引扫描结束: %s (用时 %s)", note, time.Since(start).Round(time.Second))
		// 扫描结束后触发内容索引增量入队(异步,不阻塞)。
		if !ix.stopping() {
			ix.fireAfterIndex()
		}
	})
}

func (ix *Index) removeUnconfiguredLibraries(enabled map[string]bool) error {
	tx, err := ix.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.Query(`SELECT DISTINCT lib_id FROM files`)
	if err != nil {
		return err
	}
	var stale []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			_ = rows.Close()
			return err
		}
		if !enabled[id] {
			stale = append(stale, id)
		}
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, id := range stale {
		if _, err := tx.Exec(`DELETE FROM files WHERE lib_id = ?`, id); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// scanLib replaces one library's rows atomically; failed walks keep the old index.
// 扫描期间占用一个后台 IO 槽位(见 iolimiter.go),避免与巡检/内容抽取抢盘。
func (ix *Index) scanLib(cfg *Config, lib Library, vaultDir string) error {
	tx, err := ix.db.Begin()
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	// 全量扫描一个库会持续读盘数十秒,占用一个后台 IO 槽位让巡检/内容抽取让路。
	releaseIO := ix.io.Acquire(nil)
	defer releaseIO()

	if _, err := tx.Exec(`DELETE FROM files WHERE lib_id = ?`, lib.ID); err != nil {
		return err
	}
	stmt, err := tx.Prepare(`INSERT OR REPLACE INTO files
		(lib_id,path,parent,name,is_dir,size,mod_time,kind) VALUES (?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	stmtClosed := false
	defer func() {
		if !stmtClosed {
			_ = stmt.Close()
		}
	}()

	type row struct {
		path, parent, name, kind string
		isDir                    bool
		size, modTime            int64
	}
	batch := make([]row, 0, 2000)
	flush := func() error {
		if len(batch) == 0 {
			return nil
		}
		for _, r := range batch {
			id := 0
			if r.isDir {
				id = 1
			}
			if _, err := stmt.Exec(lib.ID, r.path, r.parent, r.name, id, r.size, r.modTime, r.kind); err != nil {
				return err
			}
		}
		batch = batch[:0]
		return nil
	}

	count := 0
	walkErr := filepath.WalkDir(lib.Path, func(p string, d fs.DirEntry, err error) error {
		if ix.stopping() {
			return context.Canceled
		}
		if err != nil {
			return err
		}
		if dec := indexWalkDecision(cfg, &lib, vaultDir, p, d); dec.skip {
			if dec.skipSubtree {
				return filepath.SkipDir
			}
			return nil
		}
		if p == filepath.Clean(lib.Path) {
			return nil
		}
		vpath := VirtualPath(&lib, p)
		parentV := DirVirtual(vpath)
		info, ierr := d.Info()
		if ierr != nil {
			return ierr
		}
		size := info.Size()
		mt := info.ModTime().Unix()
		kind := "other"
		if d.IsDir() {
			kind = "dir"
		} else {
			kind = kindForExt(fileExt(p))
		}
		batch = append(batch, row{vpath, parentV, d.Name(), kind, d.IsDir(), size, mt})
		count++
		if len(batch) >= 2000 {
			if err := flush(); err != nil {
				return err
			}
			ix.mu.Lock()
			ix.scanNote = fmt.Sprintf("扫描 %s: 已处理 %d…", lib.Name, count)
			ix.mu.Unlock()
		}
		return nil
	})
	if walkErr != nil {
		return walkErr
	}
	if err := flush(); err != nil {
		return err
	}
	if err := stmt.Close(); err != nil {
		return err
	}
	stmtClosed = true
	if err := tx.Commit(); err != nil {
		return err
	}
	committed = true
	log.Printf("库 %s 索引完成: %d 项", lib.Name, count)
	return nil
}

// walkDecision says how the indexer treats one walked entry.
type walkDecision struct {
	skip        bool // do not index this entry
	skipSubtree bool // do not descend (the entry is a hidden/excluded dir)
}

// indexWalkDecision mirrors the index filter rules (vault, library trash
// folder, excluded sub-paths, .part temp files) for both full scans and
// incremental updates.
func indexWalkDecision(cfg *Config, lib *Library, vaultDir, p string, d fs.DirEntry) walkDecision {
	if vaultDir != "" && withinRoot(vaultDir, p) {
		return walkDecision{skip: true, skipSubtree: d.IsDir()}
	}
	if withinRoot(trashDirFor(lib), p) {
		return walkDecision{skip: true, skipSubtree: d.IsDir()}
	}
	// 跳过操作系统回收站/卷影信息等无权限且无意义的数据
	if d.IsDir() {
		switch strings.ToLower(d.Name()) {
		case "$recycle.bin", "system volume information", "found.000", "$windows.~bt", "$windows.~ws":
			return walkDecision{skip: true, skipSubtree: true}
		}
	}
	if d.IsDir() && cfg.ExcludedAbs(lib, p) {
		return walkDecision{skip: true, skipSubtree: true}
	}
	if !d.IsDir() && strings.HasSuffix(strings.ToLower(d.Name()), ".part") {
		return walkDecision{skip: true}
	}
	return walkDecision{}
}

// ============================================================
//  增量索引更新
// ============================================================

// IndexChange is one incremental index update: remove an old virtual path (or
// whole subtree) and/or re-index a new one.
type IndexChange struct {
	Remove string
	Add    string
}

// UpdatePaths applies incremental index changes in the background
// (non-blocking). Changes submitted while a full scan is running are skipped —
// the in-flight full scan rebuilds everything anyway.
func (ix *Index) UpdatePaths(cfg *Config, changes ...IndexChange) {
	if len(changes) == 0 {
		return
	}
	ix.mu.Lock()
	busy := ix.scanning
	ix.mu.Unlock()
	if busy {
		return
	}
	cfgSnapshot := *cfg
	cfgSnapshot.Libraries = append([]Library(nil), cfg.Libraries...)
	for i := range cfgSnapshot.Libraries {
		cfgSnapshot.Libraries[i].Exclude = append([]string(nil), cfgSnapshot.Libraries[i].Exclude...)
	}
	ix.startBG(func() {
		vaultDir := vaultDirForConfig(&cfgSnapshot)
		for _, ch := range changes {
			if ix.stopping() {
				return
			}
			if ch.Remove != "" {
				ix.removeSubtreeRows(libIDOf(ch.Remove), ch.Remove)
			}
			if ch.Add != "" {
				if err := ix.updateSubtree(&cfgSnapshot, ch.Add, vaultDir); err != nil {
					log.Printf("增量索引 %s 失败: %v", ch.Add, err)
				}
			}
		}
		if err := ix.refreshCount(); err != nil {
			log.Printf("更新索引计数失败: %v", err)
		}
	})
}

// libIDOf returns the library id part of a virtual path ("" when empty).
func libIDOf(vpath string) string {
	vpath = strings.TrimPrefix(vpath, "/")
	if i := strings.Index(vpath, "/"); i >= 0 {
		return vpath[:i]
	}
	return vpath
}

// removeSubtreeRows drops one row (file) or a whole subtree (directory).
func (ix *Index) removeSubtreeRows(libID, vpath string) {
	vpath = path.Clean("/" + strings.TrimPrefix(vpath, "/"))
	pat := likeEscape(vpath) + "/%"
	if _, err := ix.db.Exec(
		`DELETE FROM files WHERE lib_id = ? AND (path = ? COLLATE NOCASE OR path LIKE ? ESCAPE '\')`,
		libID, vpath, pat); err != nil {
		log.Printf("移除索引 %s 失败: %v", vpath, err)
	}
}

// likeEscape escapes SQL LIKE wildcards so a path matches literally.
func likeEscape(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	return strings.ReplaceAll(s, `_`, `\_`)
}

// libFromVPath finds the enabled library of a virtual path inside the config
// snapshot and returns it with the slash-separated library-relative path.
func libFromVPath(cfg *Config, vpath string) (*Library, string, bool) {
	vpath = path.Clean("/" + strings.TrimPrefix(vpath, "/"))
	parts := strings.Split(strings.TrimPrefix(vpath, "/"), "/")
	if parts[0] == "" {
		return nil, "", false
	}
	for i := range cfg.Libraries {
		lib := &cfg.Libraries[i]
		if lib.ID == parts[0] && lib.Enabled && lib.Path != "" {
			rel := ""
			if len(parts) > 1 {
				rel = strings.Join(parts[1:], "/")
			}
			return lib, rel, true
		}
	}
	return nil, "", false
}

// updateSubtree (re-)indexes one virtual path: a file becomes a single row,
// a directory is walked with the same filters as a full scan. Missing or
// filtered paths just clear their stale rows.
func (ix *Index) updateSubtree(cfg *Config, vpath, vaultDir string) error {
	lib, rel, ok := libFromVPath(cfg, vpath)
	if !ok {
		return nil
	}
	if rel == "" {
		// 整个库路径:退化为单库重扫
		if _, err := os.Stat(lib.Path); err != nil {
			return nil
		}
		return ix.scanLib(cfg, *lib, vaultDir)
	}
	abs := filepath.Join(lib.Path, filepath.FromSlash(rel))
	info, err := os.Stat(abs)
	if err != nil {
		ix.removeSubtreeRows(lib.ID, vpath)
		return nil
	}
	if info.IsDir() {
		if cfg.ExcludedAbs(lib, abs) ||
			(vaultDir != "" && withinRoot(vaultDir, abs)) ||
			withinRoot(trashDirFor(lib), abs) {
			ix.removeSubtreeRows(lib.ID, vpath)
			return nil
		}
	} else if strings.HasSuffix(strings.ToLower(info.Name()), ".part") {
		ix.removeSubtreeRows(lib.ID, vpath)
		return nil
	}
	if err := ix.ensureAncestorRows(lib, abs); err != nil {
		return err
	}
	return ix.insertSubtree(cfg, lib, vaultDir, abs)
}

// ensureAncestorRows makes sure every directory between the library root and
// abs (exclusive) has an index row, in case the dir chain is brand new.
func (ix *Index) ensureAncestorRows(lib *Library, abs string) error {
	root := filepath.Clean(lib.Path)
	dir := filepath.Clean(abs)
	if !withinRoot(root, dir) {
		return nil
	}
	var ancestors []string
	for {
		dir = filepath.Dir(dir)
		if !withinRoot(root, dir) || filepath.Clean(dir) == root {
			break
		}
		ancestors = append(ancestors, dir)
	}
	for i := len(ancestors) - 1; i >= 0; i-- {
		p := ancestors[i]
		info, err := os.Stat(p)
		if err != nil || !info.IsDir() {
			continue
		}
		vp := VirtualPath(lib, p)
		if _, err := ix.db.Exec(`INSERT OR IGNORE INTO files
			(lib_id,path,parent,name,is_dir,size,mod_time,kind) VALUES (?,?,?,?,1,0,?,?)`,
			lib.ID, vp, DirVirtual(vp), filepath.Base(p), info.ModTime().Unix(), "dir"); err != nil {
			return err
		}
	}
	return nil
}

// insertSubtree walks abs and inserts/replaces index rows for it and its
// descendants (single tx; on error the old rows are kept).
func (ix *Index) insertSubtree(cfg *Config, lib *Library, vaultDir, abs string) error {
	tx, err := ix.db.Begin()
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()
	stmt, err := tx.Prepare(`INSERT OR REPLACE INTO files
		(lib_id,path,parent,name,is_dir,size,mod_time,kind) VALUES (?,?,?,?,?,?,?,?)`)
	if err != nil {
		return err
	}
	defer func() { _ = stmt.Close() }()

	walkErr := filepath.WalkDir(abs, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if dec := indexWalkDecision(cfg, lib, vaultDir, p, d); dec.skip {
			if dec.skipSubtree {
				return filepath.SkipDir
			}
			return nil
		}
		pi, ierr := d.Info()
		if ierr != nil {
			return ierr
		}
		vpath := VirtualPath(lib, p)
		kind := "other"
		id := 0
		if d.IsDir() {
			kind = "dir"
			id = 1
		} else {
			kind = kindForExt(fileExt(p))
		}
		if _, err := stmt.Exec(lib.ID, vpath, DirVirtual(vpath), d.Name(), id, pi.Size(), pi.ModTime().Unix(), kind); err != nil {
			return err
		}
		return nil
	})
	if walkErr != nil {
		return walkErr
	}
	if err := stmt.Close(); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	committed = true
	return nil
}

// RescanLib rescans one library in the background (used after a library is
// added, renamed, re-pointed or its exclusion rules change). Skipped when a
// scan is already running or the library is disabled/unknown.
func (ix *Index) RescanLib(cfg *Config, libID string) {
	cfgSnapshot := *cfg
	cfgSnapshot.Libraries = append([]Library(nil), cfg.Libraries...)
	for i := range cfgSnapshot.Libraries {
		cfgSnapshot.Libraries[i].Exclude = append([]string(nil), cfgSnapshot.Libraries[i].Exclude...)
	}
	var lib *Library
	for i := range cfgSnapshot.Libraries {
		if cfgSnapshot.Libraries[i].ID == libID {
			lib = &cfgSnapshot.Libraries[i]
			break
		}
	}
	if lib == nil || !lib.Enabled {
		return
	}
	ix.mu.Lock()
	busy := ix.scanning
	ix.mu.Unlock()
	if busy {
		return
	}
	ix.startBG(func() {
		if ix.stopping() {
			return
		}
		if _, err := os.Stat(lib.Path); err != nil {
			log.Printf("库 %s 不可用,跳过增量扫描: %v", lib.Name, err)
			return
		}
		if err := ix.scanLib(&cfgSnapshot, *lib, vaultDirForConfig(&cfgSnapshot)); err != nil {
			if ix.stopping() {
				return
			}
			log.Printf("库 %s 增量扫描失败,保留旧索引: %v", lib.Name, err)
			return
		}
		if err := ix.refreshCount(); err != nil && !ix.stopping() {
			log.Printf("更新索引计数失败: %v", err)
		}
	})
}

// ============================================================
//  周期性增量对账:发现资源管理器等外部改动。
// ============================================================

// reconcileRow 是磁盘上「应有」的一条索引行。
type reconcileRow struct {
	path, parent, name, kind string
	isDir                    bool
	size, modTime            int64
}

// ReconcileLib 用 WalkDir 得到磁盘上应有的行,与该库现有 DB 行做差异比较,
// 仅对差异写入(新增/大小/时间/类型变化 → INSERT OR REPLACE;库有盘无 → 删除),
// 单事务提交。库不可用(os.Stat 失败)保留旧索引返回 nil;全量扫描进行中则跳过。
func (ix *Index) ReconcileLib(cfg *Config, lib Library) error {
	ix.mu.Lock()
	scanning := ix.scanning
	ix.mu.Unlock()
	if scanning {
		return nil
	}
	if _, err := os.Stat(lib.Path); err != nil {
		log.Printf("库 %s 不可用,跳过对账,保留旧索引: %v", lib.Name, err)
		return nil
	}
	vaultDir := vaultDirForConfig(cfg)

	// 对账同样要遍历整库,纳入后台 IO 限流。
	releaseIO := ix.io.Acquire(nil)
	defer releaseIO()

	disk := make(map[string]reconcileRow)
	walkErr := filepath.WalkDir(lib.Path, func(p string, d fs.DirEntry, err error) error {
		if ix.stopping() {
			return context.Canceled
		}
		if err != nil {
			return err
		}
		if dec := indexWalkDecision(cfg, &lib, vaultDir, p, d); dec.skip {
			if dec.skipSubtree {
				return filepath.SkipDir
			}
			return nil
		}
		if p == filepath.Clean(lib.Path) {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return ierr
		}
		vpath := VirtualPath(&lib, p)
		kind := "other"
		if d.IsDir() {
			kind = "dir"
		} else {
			kind = kindForExt(fileExt(p))
		}
		disk[vpath] = reconcileRow{
			path: vpath, parent: DirVirtual(vpath), name: d.Name(), kind: kind,
			isDir: d.IsDir(), size: info.Size(), modTime: info.ModTime().Unix(),
		}
		return nil
	})
	if walkErr != nil {
		return walkErr
	}

	// 读取该库现有 DB 行(is_dir → int)。
	type dbRow struct {
		isDir   int
		size    int64
		modTime int64
	}
	dbRows := make(map[string]dbRow)
	rows, err := ix.db.Query(`SELECT path,is_dir,size,mod_time FROM files WHERE lib_id = ?`, lib.ID)
	if err != nil {
		return err
	}
	for rows.Next() {
		var p string
		var r dbRow
		if err := rows.Scan(&p, &r.isDir, &r.size, &r.modTime); err != nil {
			_ = rows.Close()
			return err
		}
		dbRows[p] = r
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	_ = rows.Close()

	tx, err := ix.db.Begin()
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback()
		}
	}()

	var changed, removed int
	for vpath, r := range disk {
		id := 0
		if r.isDir {
			id = 1
		}
		old, ok := dbRows[vpath]
		if !ok || old.isDir != id || old.size != r.size || old.modTime != r.modTime {
			if _, err := tx.Exec(`INSERT OR REPLACE INTO files
				(lib_id,path,parent,name,is_dir,size,mod_time,kind) VALUES (?,?,?,?,?,?,?,?)`,
				lib.ID, r.path, r.parent, r.name, id, r.size, r.modTime, r.kind); err != nil {
				return err
			}
			changed++
		}
		delete(dbRows, vpath)
	}
	// 剩余即「库有盘无」的残留行,删除。
	for vpath := range dbRows {
		if _, err := tx.Exec(`DELETE FROM files WHERE lib_id = ? AND path = ?`, lib.ID, vpath); err != nil {
			return err
		}
		removed++
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	committed = true
	if changed > 0 || removed > 0 {
		log.Printf("库 %s 对账: 新增/更新 %d 项,移除 %d 项", lib.Name, changed, removed)
	}
	return nil
}

// StartReconcileAll 在后台单飞触发一次全库对账(供 HTTP /api/index/refresh 使用)。
// 返回 true 表示任务已启动;扫描/对账进行中或索引关闭时返回 false。
func (ix *Index) StartReconcileAll(cfg *Config) bool {
	ix.mu.Lock()
	if ix.closing || ix.scanning || ix.reconciling {
		ix.mu.Unlock()
		return false
	}
	ix.reconciling = true
	ix.mu.Unlock()
	accepted := ix.startBG(func() {
		defer func() {
			ix.mu.Lock()
			ix.reconciling = false
			ix.mu.Unlock()
		}()
		ix.reconcileAllWork(cfg)
	})
	if !accepted {
		ix.mu.Lock()
		ix.reconciling = false
		ix.mu.Unlock()
	}
	return accepted
}

// reconcileAllWork 是全库对账的实际工作体(同步),由 ReconcileAll 与 StartReconcileAll 复用。
func (ix *Index) reconcileAllWork(cfg *Config) {
	cfgSnapshot := *cfg
	cfgSnapshot.Libraries = append([]Library(nil), cfg.Libraries...)
	for i := range cfgSnapshot.Libraries {
		cfgSnapshot.Libraries[i].Exclude = append([]string(nil), cfgSnapshot.Libraries[i].Exclude...)
		cfgSnapshot.Libraries[i].MediaHide = append([]string(nil), cfgSnapshot.Libraries[i].MediaHide...)
	}

	for _, lib := range cfgSnapshot.Libraries {
		if ix.stopping() {
			return
		}
		if !lib.Enabled {
			continue
		}
		if err := ix.ReconcileLib(&cfgSnapshot, lib); err != nil {
			if ix.stopping() {
				return
			}
			log.Printf("库 %s 对账失败,保留旧索引: %v", lib.Name, err)
		}
	}
	if err := ix.refreshCount(); err != nil && !ix.stopping() {
		log.Printf("更新索引计数失败: %v", err)
	}
	if ix.stopping() {
		return
	}
	// 对账完成后记一条空间快照(失败只记日志,不影响对账结果)。
	if err := ix.Snapshot(); err != nil {
		log.Printf("记录存储空间快照失败: %v", err)
	}
	// 对账结束后触发内容索引增量入队(异步,不阻塞)。
	ix.fireAfterIndex()
}

// ReconcileAll 对每个启用库同步对账(供周期任务/内部调用);reconciling 防止重入。
func (ix *Index) ReconcileAll(cfg *Config) {
	ix.mu.Lock()
	if ix.closing || ix.scanning || ix.reconciling {
		ix.mu.Unlock()
		return
	}
	ix.reconciling = true
	ix.mu.Unlock()
	defer func() {
		ix.mu.Lock()
		ix.reconciling = false
		ix.mu.Unlock()
	}()
	ix.reconcileAllWork(cfg)
}

// ReconcileAllSync 无条件同步对账(供测试使用,绕过扫描/重入检查)。
func (ix *Index) ReconcileAllSync(cfg *Config) { ix.reconcileAllWork(cfg) }

// RemoveLibRows drops every indexed row of one library (used when a library is
// removed from the config or disabled).
func (ix *Index) RemoveLibRows(libID string) {
	ix.startBG(func() {
		if ix.stopping() {
			return
		}
		if _, err := ix.db.Exec(`DELETE FROM files WHERE lib_id = ?`, libID); err != nil {
			if ix.stopping() {
				return
			}
			log.Printf("移除库 %s 索引失败: %v", libID, err)
			return
		}
		if err := ix.refreshCount(); err != nil && !ix.stopping() {
			log.Printf("更新索引计数失败: %v", err)
		}
	})
}

func kindForExt(ext string) string {
	switch {
	case isVideoExt(ext):
		return "video"
	case isImageExt(ext):
		return "image"
	case ext == "mp3" || ext == "flac" || ext == "wav" || ext == "aac" || ext == "ogg" || ext == "m4a" || ext == "wma":
		return "audio"
	}
	return "other"
}

// Search does a substring match on file names (case-insensitive via LIKE).
// searchFTSMinRunes 是走 trigram 索引的最小查询长度。
// trigram 的分词单元是 3 个字符,更短的查询在索引里查不到任何 token。
const searchFTSMinRunes = 3

// searchScope 决定一次搜索覆盖的范围:只文件、只文件夹,或两者都要。
// 默认是「只文件」——老客户端(Android)不带参数时行为必须保持不变。
type searchScope string

const (
	scopeFile searchScope = "file" // 只搜文件
	scopeDir  searchScope = "dir"  // 只搜文件夹
	scopeAll  searchScope = "all"  // 文件夹 + 文件
)

// parseSearchScope 解析外部传入的 type 参数;无法识别时退回「只文件」,
// 这样老客户端不带 type(或传了别的值)时仍是原来的行为。
func parseSearchScope(s string) searchScope {
	switch searchScope(strings.ToLower(strings.TrimSpace(s))) {
	case scopeDir:
		return scopeDir
	case scopeAll:
		return scopeAll
	default:
		return scopeFile
	}
}

// scopeDirCond 拼出 is_dir 过滤条件;scopeAll 不加限制。
// prefix 用于 FTS 路径(files.is_dir)与 LIKE 路径(is_dir)的表名差异。
func scopeDirCond(scope searchScope, prefix string) string {
	switch scope {
	case scopeDir:
		return ` AND ` + prefix + `is_dir = 1`
	case scopeAll:
		return ""
	default:
		return ` AND ` + prefix + `is_dir = 0`
	}
}

// BackupNameSize 是备份去重查询的一项:文件名 + 大小。
type BackupNameSize struct {
	Name string `json:"name"`
	Size int64  `json:"size"`
}

// FindBackupMatches 判断备份目录(含子目录)中是否已有同名同大小的文件。
// 仅供相册备份去重使用:同名同大小视为同一份,避免整理到子目录后再次上传。
func (ix *Index) FindBackupMatches(libID, dir string, items []BackupNameSize) []bool {
	out := make([]bool, len(items))
	if ix == nil || len(items) == 0 {
		return out
	}
	prefix := likeEscape(strings.TrimSuffix(dir, "/")+"/") + "%"
	for i, it := range items {
		if it.Name == "" || it.Size < 0 {
			continue
		}
		var one int
		err := ix.db.QueryRow(`SELECT 1 FROM files
			WHERE lib_id = ? AND is_dir = 0 AND name = ? COLLATE NOCASE AND size = ?
				AND path LIKE ? ESCAPE '\' LIMIT 1`,
			libID, it.Name, it.Size, prefix).Scan(&one)
		out[i] = err == nil
	}
	return out
}

// Search 按文件名检索。≥3 字符走 files_fts(trigram,子串语义);
// 更短的查询(如中文两字词)回退 LIKE 全表扫 —— 此时 LIKE 反而更快。
// 两条路径的返回顺序一致(先文件夹,再视频/图片/音频,最后按文件名),便于前端复用。
// scopes 可选:不传或传空按「只搜文件」处理,保持旧客户端的行为不变。
func (ix *Index) Search(q string, libID string, limit int, scopes ...searchScope) ([]IndexHit, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	scope := scopeFile
	if len(scopes) > 0 && scopes[0] != "" {
		scope = scopes[0]
	}
	q = strings.TrimSpace(q)
	if q == "" {
		return []IndexHit{}, nil
	}
	if len([]rune(q)) >= searchFTSMinRunes {
		hits, err := ix.searchNameFTS(q, libID, limit, scope)
		if err == nil {
			return hits, nil
		}
		// 索引不可用(老库未回填/虚拟表缺失)时静默退回 LIKE,不影响可用性。
		log.Printf("文件名全文检索失败,回退 LIKE: %v", err)
	}
	return ix.searchNameLike(q, libID, limit, scope)
}

// searchNameFTS 用 files_fts 做子串检索:引号包裹成短语,内部引号双写转义。
func (ix *Index) searchNameFTS(q, libID string, limit int, scope searchScope) ([]IndexHit, error) {
	match := `"` + strings.ReplaceAll(q, `"`, `""`) + `"`
	where := `files_fts MATCH ?`
	args := []any{match}
	if libID != "" {
		where += ` AND files.lib_id = ?`
		args = append(args, libID)
	}
	where += scopeDirCond(scope, "files.")
	args = append(args, limit)
	rows, err := ix.db.Query(`SELECT files.lib_id,files.path,files.name,files.size,files.mod_time,files.kind,files.is_dir
		FROM files_fts JOIN files ON files.rowid = files_fts.rowid
		WHERE `+where+`
		ORDER BY files.is_dir DESC, CASE files.kind WHEN 'video' THEN 0 WHEN 'image' THEN 1 WHEN 'audio' THEN 2 ELSE 3 END, files.name
		LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanHits(rows)
}

// searchNameLike 是短查询的回退路径。
func (ix *Index) searchNameLike(q, libID string, limit int, scope searchScope) ([]IndexHit, error) {
	args := []any{"%" + likeEscape(q) + "%"}
	where := `name LIKE ? ESCAPE '\'` + scopeDirCond(scope, "")
	if libID != "" {
		where += " AND lib_id = ?"
		args = append(args, libID)
	}
	args = append(args, limit)
	rows, err := ix.db.Query(`SELECT lib_id,path,name,size,mod_time,kind,is_dir FROM files WHERE `+where+
		` ORDER BY is_dir DESC, CASE kind WHEN 'video' THEN 0 WHEN 'image' THEN 1 WHEN 'audio' THEN 2 ELSE 3 END, name LIMIT ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanHits(rows)
}

// Media lists files of one kind (video/image/audio) for the media view.
// hidden 为「不在媒体库展示」的完整虚拟前缀(如 /lib1/dir),命中的路径被排除。
func (ix *Index) Media(kind, libID, sortBy string, offset, limit int, hidden []string) ([]IndexHit, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}
	order := "name"
	if sortBy == "mtime" {
		order = "mod_time DESC"
	} else if sortBy == "size" {
		order = "size DESC"
	} else {
		order = "name"
	}
	args := []any{kind}
	where := "kind = ?"
	if libID != "" {
		where += " AND lib_id = ?"
		args = append(args, libID)
	}
	// 排除「不在媒体库展示」的前缀:等于前缀本身,或位于其子目录下。
	for _, prefix := range hidden {
		prefix = strings.TrimSuffix(strings.ReplaceAll(prefix, "\\", "/"), "/")
		if prefix == "" {
			continue
		}
		where += ` AND path <> ? COLLATE NOCASE AND path NOT LIKE ? ESCAPE '\'`
		args = append(args, prefix, likeEscape(prefix)+"/%")
	}
	args = append(args, limit, offset)
	rows, err := ix.db.Query(`SELECT lib_id,path,name,size,mod_time,kind,is_dir FROM files WHERE `+where+
		` ORDER BY `+order+` LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanHits(rows)
}

func scanHits(rows *sql.Rows) ([]IndexHit, error) {
	// 结果集可能有 6 列(不带 is_dir)或 7 列(带 is_dir):按实际列数决定读法,
	// 这样历史调用点(存储分析等只 SELECT 6 列的查询)不必同步改 SQL。
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	hasIsDir := len(cols) >= 7
	out := []IndexHit{}
	for rows.Next() {
		var h IndexHit
		var isDir int
		dest := []any{&h.LibID, &h.Path, &h.Name, &h.Size, &h.ModTime, &h.Kind}
		if hasIsDir {
			dest = append(dest, &isDir)
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		if !hasIsDir && h.Kind == "dir" {
			// 老查询没有 is_dir 列,按 kind 推断(目录行的 kind 固定为 "dir")。
			isDir = 1
		}
		// 目录条目的 size 固定为 0、kind 固定为 "dir",前端据此画文件夹图标。
		if isDir != 0 {
			h.IsDir = true
			h.Size = 0
			h.Kind = "dir"
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

// Stats returns counts per kind.
func (ix *Index) Stats() map[string]int {
	out := map[string]int{}
	rows, err := ix.db.Query(`SELECT kind, COUNT(*) FROM files GROUP BY kind`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var k string
		var n int
		if rows.Scan(&k, &n) == nil {
			out[k] = n
		}
	}
	return out
}

// Status returns scan state for the API.
func (ix *Index) Status() map[string]any {
	ix.mu.Lock()
	defer ix.mu.Unlock()
	var last int64
	if !ix.lastScan.IsZero() {
		last = ix.lastScan.Unix()
	}
	return map[string]any{
		"scanning":    ix.scanning,
		"reconciling": ix.reconciling,
		"note":        ix.scanNote,
		"fileCount":   ix.fileCount,
		"lastScan":    last,
	}
}

// MediaUnderPaths 返回给定虚拟路径集合(目录含其子目录)下的媒体列表。
// kind 为 video|image|audio;sortBy 为 ""(name) | mtime | size。
// 供「合集」媒体解析使用:合集条目的 vpath 是显式选择,解析结果绕过 MediaHide
// (不在这里过滤,由调用方决定)。返回的是 IndexHit 切片,IsDir 恒为 false。
func (ix *Index) MediaUnderPaths(kind string, paths []string, sortBy string, offset, limit int) ([]IndexHit, error) {
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	if offset < 0 {
		offset = 0
	}
	order := "name"
	if sortBy == "mtime" {
		order = "mod_time DESC"
	} else if sortBy == "size" {
		order = "size DESC"
	}
	args := []any{kind}
	where := "kind = ?"
	var clauses []string
	for _, p := range paths {
		p = strings.TrimSuffix(strings.ReplaceAll(strings.TrimSpace(p), "\\", "/"), "/")
		if p == "" {
			continue
		}
		clauses = append(clauses, "(path = ? COLLATE NOCASE OR path LIKE ? ESCAPE '\\')")
		args = append(args, p, likeEscape(p)+"/%")
	}
	if len(clauses) == 0 {
		return []IndexHit{}, nil
	}
	where += " AND (" + strings.Join(clauses, " OR ") + ")"
	args = append(args, limit, offset)
	rows, err := ix.db.Query(`SELECT lib_id,path,name,size,mod_time,kind FROM files WHERE `+where+
		` ORDER BY `+order+` LIMIT ? OFFSET ?`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanHits(rows)
}
