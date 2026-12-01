package main

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ============================================================
//  异地备份:把应用状态(不含媒体文件)打包成单个归档,可选 AES-256-GCM
//  加密,写入本机 / 外置盘目录或 UNC 共享,并自动轮换旧归档。
//
//  设计要点:
//   - 与 scripts/linnas-state.ps1 共用同一份状态清单语义,备份内容保持一致。
//   - SQLite 使用 VACUUM INTO 生成一致快照;数据库未打开时退回复制原始文件。
//   - 归档格式:固定头 + (可选)分块 AES-256-GCM + tar.gz;最后写入 manifest。
//   - 同一时间只允许一个备份任务,失败会记录在历史里并由总览告警提示。
// ============================================================

const (
	backupMagic       = "LNBK"
	backupFormat      = 1
	backupChunkSize   = 1 << 20 // 1 MiB / 块
	backupHeaderSize  = 4 + 1 + 1 + 16 + 8 + 4
	backupKDFIter     = 120000
	backupKDFKeyLen   = 32
	backupTagSize     = 16 // GCM 默认 tag 长度
	backupArchiveExt  = ".lnbak"
	backupHistorySize = 20
	backupFailureWait = 30 * time.Minute
)

// backupStateFiles 与 scripts/linnas-state.ps1 的 LinnasStateFiles 保持一致
// (数据库与目录通配单独处理,见 collectBackupEntries)。
var backupStateFiles = []string{
	"config.json",
	"users.json",
	"sessions.json",
	"shares.json",
	"audit.log",
	"vault.json",
	"alerts.json",
	"patrol.json",
	"playback.json",
	"organize.json",
	"organize/jobs.json",
	"inbox.json",
	"linnas.log",
}

// backupRun 是一次备份的结果记录。
type backupRun struct {
	ID         string `json:"id"`
	StartedAt  int64  `json:"startedAt"`
	FinishedAt int64  `json:"finishedAt"`
	OK         bool   `json:"ok"`
	Trigger    string `json:"trigger"` // schedule | manual
	File       string `json:"file"`    // 目标目录下的归档文件名
	Bytes      int64  `json:"bytes"`
	Files      int    `json:"files"`
	Encrypted  bool   `json:"encrypted"`
	Error      string `json:"error,omitempty"`
}

type backupHistoryDoc struct {
	Runs []backupRun `json:"runs"`
}

// backupManager 负责备份历史、单飞状态与目标目录操作。
type backupManager struct {
	mu      sync.Mutex
	dataDir string
	path    string
	runs    []backupRun // 最新的在前
	running bool
}

func newBackupManager(dataDir string) *backupManager {
	b := &backupManager{dataDir: dataDir, path: filepath.Join(dataDir, "backup_history.json")}
	b.load()
	return b
}

func (b *backupManager) load() {
	raw, err := os.ReadFile(b.path)
	if err != nil {
		return
	}
	var doc backupHistoryDoc
	if json.Unmarshal(raw, &doc) == nil {
		b.runs = doc.Runs
	}
}

func (b *backupManager) saveLocked() {
	if len(b.runs) > backupHistorySize {
		b.runs = b.runs[:backupHistorySize]
	}
	raw, err := json.MarshalIndent(backupHistoryDoc{Runs: b.runs}, "", "  ")
	if err != nil {
		return
	}
	tmp := b.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return
	}
	_ = os.Rename(tmp, b.path)
}

func (b *backupManager) isRunning() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.running
}

// lastRun 返回最近一次备份记录(没有则为 nil)。
func (b *backupManager) lastRun() *backupRun {
	b.mu.Lock()
	defer b.mu.Unlock()
	if len(b.runs) == 0 {
		return nil
	}
	r := b.runs[0]
	return &r
}

// lastSuccess 返回最近一次成功的备份记录。
func (b *backupManager) lastSuccess() *backupRun {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, r := range b.runs {
		if r.OK {
			rr := r
			return &rr
		}
	}
	return nil
}

// startAsync 尝试启动一次后台备份;已有任务在运行时返回 false。
func (b *backupManager) startAsync(s *Server, trigger string) bool {
	b.mu.Lock()
	if b.running {
		b.mu.Unlock()
		return false
	}
	b.running = true
	b.mu.Unlock()
	go func() {
		run := b.execute(s, trigger)
		b.mu.Lock()
		b.runs = append([]backupRun{run}, b.runs...)
		b.saveLocked()
		b.running = false
		b.mu.Unlock()
	}()
	return true
}

// runNow 同步执行一次备份,只用于测试与内部调用。
func (b *backupManager) runNow(s *Server, trigger string) backupRun {
	run := b.execute(s, trigger)
	b.mu.Lock()
	b.runs = append([]backupRun{run}, b.runs...)
	b.saveLocked()
	b.mu.Unlock()
	return run
}

// execute 执行一次完整备份:收集状态 → 打包加密 → 原子改名 → 轮换旧归档。
// 任何失败都会写入 run.Error 并记录日志,不会 panic。
func (b *backupManager) execute(s *Server, trigger string) backupRun {
	run := backupRun{ID: randHex(6), StartedAt: time.Now().Unix(), Trigger: trigger}
	fail := func(err error) backupRun {
		run.FinishedAt = time.Now().Unix()
		run.OK = false
		run.Error = err.Error()
		log.Printf("异地备份失败(%s): %v", trigger, err)
		return run
	}
	target, err := prepareBackupTarget(s.cfg.BackupTarget, s.cfg.DataDir)
	if err != nil {
		return fail(err)
	}
	run.Encrypted = strings.TrimSpace(s.cfg.BackupPassword) != ""

	tmpDir, err := os.MkdirTemp("", "linnas-backup-")
	if err != nil {
		return fail(err)
	}
	defer os.RemoveAll(tmpDir)

	entries, err := s.collectBackupEntries(tmpDir)
	if err != nil {
		return fail(err)
	}

	name := nextBackupName(target, time.Now())
	tmpPath := filepath.Join(target, "."+name+".part")
	f, err := os.OpenFile(tmpPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return fail(fmt.Errorf("无法写入备份目录: %w", err))
	}
	if err := writeBackupStream(f, s.cfg.BackupPassword, entries); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fail(err)
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		_ = os.Remove(tmpPath)
		return fail(err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fail(err)
	}
	finalPath := filepath.Join(target, name)
	if err := os.Rename(tmpPath, finalPath); err != nil {
		_ = os.Remove(tmpPath)
		return fail(err)
	}

	run.FinishedAt = time.Now().Unix()
	run.OK = true
	run.File = name
	run.Files = len(entries)
	if info, statErr := os.Stat(finalPath); statErr == nil {
		run.Bytes = info.Size()
	}
	pruneBackups(target, s.cfg.BackupKeep)
	log.Printf("异地备份完成: %s (%d 个文件, %.1f MB, 加密=%v)",
		finalPath, run.Files, float64(run.Bytes)/(1024*1024), run.Encrypted)
	return run
}

// prepareBackupTarget 校验并准备备份目录,返回绝对路径。
func prepareBackupTarget(target, dataDir string) (string, error) {
	target = strings.TrimSpace(target)
	if target == "" {
		return "", errors.New("尚未设置备份目标目录")
	}
	abs, err := filepath.Abs(target)
	if err != nil {
		return "", fmt.Errorf("备份目录无效: %w", err)
	}
	if dataDir != "" {
		dataAbs, err := filepath.Abs(dataDir)
		if err == nil && pathWithin(abs, dataAbs) {
			return "", errors.New("备份目录不能位于数据目录内")
		}
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return "", fmt.Errorf("无法创建备份目录: %w", err)
	}
	probe, err := os.CreateTemp(abs, ".linnas-probe-*")
	if err != nil {
		return "", fmt.Errorf("备份目录不可写: %w", err)
	}
	probeName := probe.Name()
	_ = probe.Close()
	_ = os.Remove(probeName)
	return abs, nil
}

// pathWithin 判断 child 是否等于 parent 或位于 parent 之下(忽略大小写)。
func pathWithin(child, parent string) bool {
	c := strings.TrimRight(filepath.Clean(child), `\/`)
	p := strings.TrimRight(filepath.Clean(parent), `\/`)
	if c == "" || p == "" {
		return false
	}
	if strings.EqualFold(c, p) {
		return true
	}
	return strings.HasPrefix(strings.ToLower(c), strings.ToLower(p)+string(os.PathSeparator)) ||
		strings.HasPrefix(strings.ToLower(c), strings.ToLower(p)+"/")
}

// nextBackupName 生成 linnas-backup-时间戳.lnbak;同一秒重复时追加序号。
func nextBackupName(target string, now time.Time) string {
	base := "linnas-backup-" + now.Format("20060102-150405")
	name := base + backupArchiveExt
	for i := 2; ; i++ {
		if _, err := os.Stat(filepath.Join(target, name)); errors.Is(err, os.ErrNotExist) {
			return name
		}
		name = fmt.Sprintf("%s-%d%s", base, i, backupArchiveExt)
	}
}

// pruneBackups 只保留最近 keep 份归档(按文件名排序,时间戳可直接比较)。
func pruneBackups(target string, keep int) {
	if keep <= 0 {
		return
	}
	matches, err := filepath.Glob(filepath.Join(target, "linnas-backup-*"+backupArchiveExt))
	if err != nil {
		return
	}
	sort.Sort(sort.Reverse(sort.StringSlice(matches)))
	for i, p := range matches {
		if i < keep {
			continue
		}
		if err := os.Remove(p); err == nil {
			log.Printf("轮换旧备份: %s", filepath.Base(p))
		}
	}
}

// ---- 状态清单收集 ----

type backupEntry struct {
	Name string // tar 内的相对路径(正斜杠)
	Path string // 源文件路径;Data 非空时忽略
	Data []byte
}

// collectBackupEntries 汇总所有需要备份的文件,数据库使用一致快照。
func (s *Server) collectBackupEntries(tmpDir string) ([]backupEntry, error) {
	entries, err := s.snapshotDatabases(tmpDir)
	if err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, e := range entries {
		seen[e.Name] = true
	}
	add := func(rel, path string) {
		rel = filepath.ToSlash(rel)
		if seen[rel] {
			return
		}
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			return
		}
		seen[rel] = true
		entries = append(entries, backupEntry{Name: rel, Path: path})
	}
	for _, rel := range backupStateFiles {
		add(rel, filepath.Join(s.cfg.DataDir, rel))
	}
	matches, _ := filepath.Glob(filepath.Join(s.cfg.DataDir, "organize", "journal-*.jsonl"))
	for _, m := range matches {
		if rel, err := filepath.Rel(s.cfg.DataDir, m); err == nil {
			add(rel, m)
		}
	}
	for _, dir := range []string{"vault", filepath.Join("space", "files")} {
		root := filepath.Join(s.cfg.DataDir, dir)
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			if rel, relErr := filepath.Rel(s.cfg.DataDir, path); relErr == nil {
				add(rel, path)
			}
			return nil
		})
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name < entries[j].Name })
	if len(entries) == 0 {
		return nil, errors.New("数据目录为空,没有可备份的状态文件")
	}
	return entries, nil
}

// snapshotDatabases 用 VACUUM INTO 导出 index.db 与 space.db 的一致快照。
// 数据库尚未打开时退回复制原始文件(连同 WAL/SHM)。
func (s *Server) snapshotDatabases(tmpDir string) ([]backupEntry, error) {
	var out []backupEntry
	if s.index != nil && s.index.db != nil {
		dst := filepath.Join(tmpDir, "index.db")
		if err := vacuumInto(s.index.db, dst); err != nil {
			return nil, fmt.Errorf("快照索引数据库失败: %w", err)
		}
		out = append(out, backupEntry{Name: "index.db", Path: dst})
	} else {
		out = append(out, rawDBEntries(s.cfg.DataDir, "index.db")...)
	}
	s.spaceMu.Lock()
	sp := s.space
	s.spaceMu.Unlock()
	if sp != nil && sp.db != nil {
		dst := filepath.Join(tmpDir, "space.db")
		if err := vacuumInto(sp.db, dst); err != nil {
			return nil, fmt.Errorf("快照对话空间数据库失败: %w", err)
		}
		out = append(out, backupEntry{Name: "space.db", Path: dst})
	} else {
		out = append(out, rawDBEntries(s.cfg.DataDir, "space.db")...)
	}
	return out, nil
}

func rawDBEntries(dataDir, base string) []backupEntry {
	var out []backupEntry
	for _, suffix := range []string{"", "-wal", "-shm"} {
		p := filepath.Join(dataDir, base+suffix)
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() {
			out = append(out, backupEntry{Name: base + suffix, Path: p})
		}
	}
	return out
}

// vacuumInto 在 busy 时重试一次,生成一致的数据库副本。
func vacuumInto(db *sql.DB, dst string) error {
	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		_ = os.Remove(dst)
		if _, err := db.Exec("VACUUM INTO " + sqlQuote(dst)); err == nil {
			return nil
		} else {
			lastErr = err
		}
		time.Sleep(500 * time.Millisecond)
	}
	return lastErr
}

func sqlQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", "''") + "'"
}

// ---- 归档写入 / 读取 ----

type backupManifestFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

type backupManifest struct {
	Format    int                  `json:"format"`
	CreatedAt int64                `json:"createdAt"`
	Version   string               `json:"version"`
	Encrypted bool                 `json:"encrypted"`
	Files     []backupManifestFile `json:"files"`
}

// writeBackupStream 写入头 + (可选加密的) tar.gz。
func writeBackupStream(dst io.Writer, password string, entries []backupEntry) error {
	password = strings.TrimSpace(password)
	encrypted := password != ""
	salt := make([]byte, 16)
	prefix := make([]byte, 8)
	var aead cipher.AEAD
	if encrypted {
		if _, err := rand.Read(salt); err != nil {
			return err
		}
		if _, err := rand.Read(prefix); err != nil {
			return err
		}
		key := pbkdf2Key([]byte(password), salt, backupKDFIter, backupKDFKeyLen)
		block, err := aes.NewCipher(key)
		if err != nil {
			return err
		}
		if aead, err = cipher.NewGCM(block); err != nil {
			return err
		}
	}
	if err := writeBackupHeader(dst, encrypted, salt, prefix); err != nil {
		return err
	}

	var sink io.Writer = dst
	var cw *backupChunkWriter
	if encrypted {
		cw = &backupChunkWriter{w: dst, aead: aead, prefix: prefix, buf: make([]byte, 0, backupChunkSize)}
		sink = cw
	}
	bw := bufio.NewWriterSize(sink, 64<<10)
	if _, _, err := writeTarGz(bw, entries); err != nil {
		return err
	}
	if err := bw.Flush(); err != nil {
		return err
	}
	if cw != nil {
		return cw.Close()
	}
	return nil
}

func writeBackupHeader(w io.Writer, encrypted bool, salt, prefix []byte) error {
	h := make([]byte, 0, backupHeaderSize)
	h = append(h, backupMagic...)
	h = append(h, backupFormat)
	if encrypted {
		h = append(h, 1)
	} else {
		h = append(h, 0)
	}
	if len(salt) != 16 || len(prefix) != 8 {
		return errors.New("备份头参数错误")
	}
	h = append(h, salt...)
	h = append(h, prefix...)
	var cs [4]byte
	binary.BigEndian.PutUint32(cs[:], backupChunkSize)
	h = append(h, cs[:]...)
	_, err := w.Write(h)
	return err
}

// writeTarGz 把条目与 manifest 写进 tar.gz,返回清单与条目数。
func writeTarGz(out io.Writer, entries []backupEntry) (backupManifest, int, error) {
	manifest := backupManifest{
		Format:    backupFormat,
		CreatedAt: time.Now().Unix(),
		Version:   Version,
		Files:     make([]backupManifestFile, 0, len(entries)),
	}
	gz := gzip.NewWriter(out)
	tw := tar.NewWriter(gz)
	now := time.Now()
	for _, e := range entries {
		var (
			body io.Reader
			size int64
			mod  time.Time
			f    *os.File
		)
		if e.Data != nil {
			size = int64(len(e.Data))
			body = bytes.NewReader(e.Data)
			mod = now
		} else {
			info, err := os.Stat(e.Path)
			if err != nil {
				continue
			}
			opened, err := os.Open(e.Path)
			if err != nil {
				continue
			}
			f = opened
			size = info.Size()
			mod = info.ModTime()
			body = f
		}
		name := filepath.ToSlash(e.Name)
		hdr := &tar.Header{Name: name, Mode: 0o600, Size: size, ModTime: mod, Typeflag: tar.TypeReg}
		if err := tw.WriteHeader(hdr); err != nil {
			if f != nil {
				_ = f.Close()
			}
			return manifest, 0, err
		}
		h := sha256.New()
		n, err := io.Copy(tw, io.TeeReader(body, h))
		if f != nil {
			_ = f.Close()
		}
		if err != nil {
			return manifest, 0, err
		}
		manifest.Files = append(manifest.Files, backupManifestFile{
			Path: name, Size: n, SHA256: hex.EncodeToString(h.Sum(nil)),
		})
	}
	raw, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return manifest, 0, err
	}
	hdr := &tar.Header{Name: "manifest.json", Mode: 0o600, Size: int64(len(raw)), ModTime: now, Typeflag: tar.TypeReg}
	if err := tw.WriteHeader(hdr); err != nil {
		return manifest, 0, err
	}
	if _, err := tw.Write(raw); err != nil {
		return manifest, 0, err
	}
	if err := tw.Close(); err != nil {
		return manifest, 0, err
	}
	if err := gz.Close(); err != nil {
		return manifest, 0, err
	}
	return manifest, len(manifest.Files), nil
}

// backupChunkWriter 把明文按固定大小分块加密,每块前缀 uint32 明文长度。
type backupChunkWriter struct {
	w       io.Writer
	aead    cipher.AEAD
	prefix  []byte
	counter uint32
	buf     []byte
}

func (c *backupChunkWriter) Write(p []byte) (int, error) {
	total := len(p)
	for len(p) > 0 {
		space := backupChunkSize - len(c.buf)
		if space > len(p) {
			space = len(p)
		}
		c.buf = append(c.buf, p[:space]...)
		p = p[space:]
		if len(c.buf) == backupChunkSize {
			if err := c.flush(); err != nil {
				return total - len(p), err
			}
		}
	}
	return total, nil
}

func (c *backupChunkWriter) flush() error {
	if len(c.buf) == 0 {
		return nil
	}
	nonce := make([]byte, 12)
	copy(nonce, c.prefix)
	binary.BigEndian.PutUint32(nonce[8:], c.counter)
	c.counter++
	sealed := c.aead.Seal(nil, nonce, c.buf, nil)
	var lenBuf [4]byte
	binary.BigEndian.PutUint32(lenBuf[:], uint32(len(c.buf)))
	if _, err := c.w.Write(lenBuf[:]); err != nil {
		return err
	}
	if _, err := c.w.Write(sealed); err != nil {
		return err
	}
	c.buf = c.buf[:0]
	return nil
}

func (c *backupChunkWriter) Close() error { return c.flush() }

// backupChunkReader 解密密文块,验证失败说明口令错误或归档损坏。
type backupChunkReader struct {
	r       *bufio.Reader
	aead    cipher.AEAD
	prefix  []byte
	counter uint32
	pending []byte
}

func (c *backupChunkReader) Read(p []byte) (int, error) {
	for len(c.pending) == 0 {
		var lenBuf [4]byte
		if _, err := io.ReadFull(c.r, lenBuf[:]); err != nil {
			if err == io.EOF {
				return 0, io.EOF
			}
			if err == io.ErrUnexpectedEOF {
				return 0, errors.New("备份归档不完整")
			}
			return 0, err
		}
		n := int(binary.BigEndian.Uint32(lenBuf[:]))
		if n <= 0 || n > backupChunkSize {
			return 0, errors.New("备份归档块长度异常")
		}
		sealed := make([]byte, n+backupTagSize)
		if _, err := io.ReadFull(c.r, sealed); err != nil {
			return 0, errors.New("备份归档不完整")
		}
		nonce := make([]byte, 12)
		copy(nonce, c.prefix)
		binary.BigEndian.PutUint32(nonce[8:], c.counter)
		c.counter++
		plain, err := c.aead.Open(nil, nonce, sealed, nil)
		if err != nil {
			return 0, errors.New("备份口令错误或归档已损坏")
		}
		c.pending = plain
	}
	n := copy(p, c.pending)
	c.pending = c.pending[n:]
	return n, nil
}

// openBackupStream 校验头并返回明文读取器。
func openBackupStream(src io.Reader, password string) (io.Reader, bool, error) {
	br := bufio.NewReader(src)
	hdr := make([]byte, backupHeaderSize)
	if _, err := io.ReadFull(br, hdr); err != nil {
		return nil, false, errors.New("不是有效的 LinNasPro 备份归档")
	}
	if string(hdr[:4]) != backupMagic {
		return nil, false, errors.New("不是有效的 LinNasPro 备份归档")
	}
	if hdr[4] != backupFormat {
		return nil, false, fmt.Errorf("不支持的备份格式版本: %d", hdr[4])
	}
	encrypted := hdr[5]&1 == 1
	if !encrypted {
		return br, false, nil
	}
	password = strings.TrimSpace(password)
	if password == "" {
		return nil, true, errors.New("归档已加密,请先设置备份口令")
	}
	salt := hdr[6:22]
	prefix := hdr[22:30]
	key := pbkdf2Key([]byte(password), salt, backupKDFIter, backupKDFKeyLen)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, true, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, true, err
	}
	return &backupChunkReader{r: br, aead: aead, prefix: prefix}, true, nil
}

// ---- 恢复演练(校验归档完整性,不覆盖任何在线数据) ----

type backupVerifyReport struct {
	OK         bool     `json:"ok"`
	File       string   `json:"file"`
	Encrypted  bool     `json:"encrypted"`
	CreatedAt  int64    `json:"createdAt"`
	Files      int      `json:"files"`
	Bytes      int64    `json:"bytes"`
	Checked    int      `json:"checked"`
	Mismatches []string `json:"mismatches"`
}

// verifyBackupArchive 解密并逐个校验归档内文件的大小与 SHA-256。
func verifyBackupArchive(path, password string) (*backupVerifyReport, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	stream, encrypted, err := openBackupStream(f, password)
	if err != nil {
		return nil, err
	}
	report := &backupVerifyReport{File: filepath.Base(path), Encrypted: encrypted, Mismatches: []string{}}
	gz, err := gzip.NewReader(stream)
	if err != nil {
		return nil, errors.New("备份归档内容无法解压,请检查口令或文件是否损坏")
	}
	tr := tar.NewReader(gz)
	seen := map[string]backupManifestFile{}
	var manifest *backupManifest
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return nil, err
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		name := filepath.ToSlash(hdr.Name)
		if name == "manifest.json" {
			raw, err := io.ReadAll(tr)
			if err != nil {
				return nil, err
			}
			var m backupManifest
			if err := json.Unmarshal(raw, &m); err != nil {
				return nil, errors.New("manifest.json 无法解析")
			}
			manifest = &m
			continue
		}
		h := sha256.New()
		n, err := io.Copy(h, tr)
		if err != nil {
			return nil, err
		}
		seen[name] = backupManifestFile{Path: name, Size: n, SHA256: hex.EncodeToString(h.Sum(nil))}
	}
	if manifest == nil {
		return nil, errors.New("归档缺少 manifest.json")
	}
	report.CreatedAt = manifest.CreatedAt
	report.Files = len(manifest.Files)
	listed := map[string]bool{}
	for _, mf := range manifest.Files {
		listed[mf.Path] = true
		report.Bytes += mf.Size
		got, ok := seen[mf.Path]
		if !ok {
			report.Mismatches = appendMismatch(report.Mismatches, mf.Path+"(缺失)")
			continue
		}
		if got.Size != mf.Size || !strings.EqualFold(got.SHA256, mf.SHA256) {
			report.Mismatches = appendMismatch(report.Mismatches, mf.Path+"(校验不一致)")
		}
	}
	for name := range seen {
		if !listed[name] {
			report.Mismatches = appendMismatch(report.Mismatches, name+"(未登记)")
		}
	}
	report.Checked = len(seen)
	report.OK = len(report.Mismatches) == 0
	return report, nil
}

func appendMismatch(list []string, item string) []string {
	if len(list) >= 20 {
		return list
	}
	return append(list, item)
}

// ---- HTTP 接口 ----

// handleBackupStatus GET /api/system/backup/status — 配置、最近结果与归档统计。
func (s *Server) handleBackupStatus(w http.ResponseWriter, r *http.Request) {
	resp := map[string]any{
		"enabled":       s.cfg.BackupEnabled,
		"target":        s.cfg.BackupTarget,
		"intervalHours": s.cfg.BackupIntervalHours,
		"keep":          s.cfg.BackupKeep,
		"hasPassword":   strings.TrimSpace(s.cfg.BackupPassword) != "",
		"running":       s.backup.isRunning(),
	}
	b := s.backup
	b.mu.Lock()
	history := make([]backupRun, 0, 10)
	for i, run := range b.runs {
		if i >= 10 {
			break
		}
		history = append(history, run)
	}
	var last *backupRun
	if len(b.runs) > 0 {
		cp := b.runs[0]
		last = &cp
	}
	b.mu.Unlock()
	resp["lastRun"] = last
	resp["history"] = history
	success := b.lastSuccess()
	var nextAt int64
	if s.cfg.BackupEnabled && strings.TrimSpace(s.cfg.BackupTarget) != "" && success != nil {
		nextAt = success.FinishedAt + int64(s.cfg.BackupIntervalHours)*3600
	}
	resp["nextRunAt"] = nextAt
	var lastSuccessAt int64
	if success != nil {
		lastSuccessAt = success.FinishedAt
	}
	resp["lastSuccessAt"] = lastSuccessAt
	resp["staleAfterHours"] = int(backupStaleLimit(s.cfg).Hours())
	health := "idle"
	switch {
	case !s.cfg.BackupEnabled:
		health = "disabled"
	case strings.TrimSpace(s.cfg.BackupTarget) == "":
		health = "unconfigured"
	case last != nil && !last.OK:
		health = "failed"
	case success != nil && time.Since(time.Unix(success.FinishedAt, 0)) >= backupStaleLimit(s.cfg):
		health = "stale"
	case success != nil:
		health = "ok"
	}
	resp["health"] = health
	count, bytes := archiveStats(s.cfg.BackupTarget)
	resp["archiveCount"] = count
	resp["archiveBytes"] = bytes
	writeJSON(w, 200, resp)
}

// handleBackupRun POST /api/system/backup/run — 异步启动一次手工备份。
func (s *Server) handleBackupRun(w http.ResponseWriter, r *http.Request) {
	if strings.TrimSpace(s.cfg.BackupTarget) == "" {
		writeErr(w, 400, "请先在设置中填写备份目标目录")
		return
	}
	if !s.backup.startAsync(s, "manual") {
		writeErr(w, 409, "已有备份任务正在运行")
		return
	}
	writeJSON(w, 200, map[string]any{"ok": true, "running": true})
}

// handleBackupVerify POST /api/system/backup/verify {file?} — 校验归档(恢复演练)。
func (s *Server) handleBackupVerify(w http.ResponseWriter, r *http.Request) {
	var req struct {
		File string `json:"file"`
	}
	_ = readJSON(r, &req)
	name := strings.TrimSpace(req.File)
	if name != "" {
		name = filepath.Base(name)
		if !strings.HasSuffix(strings.ToLower(name), backupArchiveExt) {
			writeErr(w, 400, "只能校验 .lnbak 备份归档")
			return
		}
	} else {
		if last := s.backup.lastSuccess(); last != nil {
			name = last.File
		}
	}
	if name == "" {
		writeErr(w, 400, "还没有可校验的备份归档")
		return
	}
	target, err := prepareBackupTarget(s.cfg.BackupTarget, s.cfg.DataDir)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	report, err := verifyBackupArchive(filepath.Join(target, name), s.cfg.BackupPassword)
	if err != nil {
		writeErr(w, 400, "校验失败: "+err.Error())
		return
	}
	writeJSON(w, 200, report)
}

// archiveStats 统计目标目录里的归档数量与总字节数(目录不可用时返回 0)。
func archiveStats(target string) (int, int64) {
	target = strings.TrimSpace(target)
	if target == "" {
		return 0, 0
	}
	matches, err := filepath.Glob(filepath.Join(target, "linnas-backup-*"+backupArchiveExt))
	if err != nil {
		return 0, 0
	}
	var bytes int64
	for _, p := range matches {
		if info, err := os.Stat(p); err == nil {
			bytes += info.Size()
		}
	}
	return len(matches), bytes
}

// backupStaleLimit 是没有成功备份多久后判定为异常:取 2 倍间隔,且不少于 48 小时。
func backupStaleLimit(cfg *Config) time.Duration {
	limit := time.Duration(cfg.BackupIntervalHours) * 2 * time.Hour
	if limit < 48*time.Hour {
		limit = 48 * time.Hour
	}
	return limit
}

// backupAlerts 根据配置与最近结果生成健康告警与完成通知:
//   - 未配置目标目录 / 最近一次失败 → warn(一直保留到恢复或成功)
//   - 最近成功距今超过 backupStaleLimit → warn(stale)
//   - 成功发生在 1 小时内 → info(完成通知,随后自动恢复)
func (s *Server) backupAlerts() []overviewAlert {
	if s.cfg == nil || s.backup == nil || !s.cfg.BackupEnabled {
		return nil
	}
	if strings.TrimSpace(s.cfg.BackupTarget) == "" {
		return []overviewAlert{{ID: "backup:config", Level: "warn", Text: "异地备份已启用,但未设置目标目录"}}
	}
	last := s.backup.lastRun()
	if last != nil && !last.OK {
		text := "异地备份失败"
		if last.Error != "" {
			text += ": " + last.Error
		}
		text += "(最近尝试 " + time.Unix(last.FinishedAt, 0).Format("01-02 15:04") + ")"
		return []overviewAlert{{ID: "backup:failed", Level: "warn", Text: text}}
	}
	success := s.backup.lastSuccess()
	if success == nil {
		return nil
	}
	age := time.Since(time.Unix(success.FinishedAt, 0))
	if age >= backupStaleLimit(s.cfg) {
		return []overviewAlert{{
			ID:    "backup:stale",
			Level: "warn",
			Text:  fmt.Sprintf("异地备份已 %d 小时未成功,请检查备份目录与调度是否正常", int(age.Hours())),
		}}
	}
	if age < time.Hour {
		return []overviewAlert{{
			ID:    "backup:success",
			Level: "info",
			Text: fmt.Sprintf("异地备份完成:%s(%d 个文件,%.1f MB)",
				time.Unix(success.FinishedAt, 0).Format("01-02 15:04"), success.Files,
				float64(success.Bytes)/(1024*1024)),
		}}
	}
	return nil
}

// ---- 定时调度 ----

// startBackupScheduler 启动后台调度:每 5 分钟检查一次是否到点。
func (s *Server) startBackupScheduler() {
	go func() {
		time.Sleep(3 * time.Minute)
		for {
			s.maybeRunScheduledBackup()
			time.Sleep(5 * time.Minute)
		}
	}()
}

// maybeRunScheduledBackup 在启用且到点(或上次失败已过 30 分钟)时启动一次备份。
func (s *Server) maybeRunScheduledBackup() {
	if s.cfg == nil || s.backup == nil || !s.cfg.BackupEnabled {
		return
	}
	if strings.TrimSpace(s.cfg.BackupTarget) == "" {
		return
	}
	if s.backup.isRunning() {
		return
	}
	interval := time.Duration(s.cfg.BackupIntervalHours) * time.Hour
	last := s.backup.lastRun()
	if last != nil {
		ref := time.Unix(last.FinishedAt, 0)
		if last.OK {
			if time.Since(ref) < interval {
				return
			}
		} else if time.Since(ref) < backupFailureWait {
			return
		}
	}
	s.backup.startAsync(s, "schedule")
}
