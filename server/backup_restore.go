package main

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// runRestoreCommand 处理「从 .lnbak 归档恢复」的命令行模式:
//
//	linNasPro-server.exe -restore-backup <归档> [-restore-dest <目录>] [-restore-password <口令>]
//
// 口令也可通过环境变量 LINNAS_BACKUP_PASSWORD 提供。恢复只解压到新目录,
// 不改动正在运行的数据目录;确认无误后再由用户替换。
// 返回 true 表示已按恢复模式处理,调用方应直接退出。
func runRestoreCommand(args []string) bool {
	file, dest, password := "", "", os.Getenv("LINNAS_BACKUP_PASSWORD")
	for i := 0; i < len(args); i++ {
		switch arg := args[i]; {
		case arg == "-restore-backup":
			if i+1 < len(args) {
				i++
				file = args[i]
			}
		case strings.HasPrefix(arg, "-restore-backup="):
			file = strings.TrimPrefix(arg, "-restore-backup=")
		case arg == "-restore-dest":
			if i+1 < len(args) {
				i++
				dest = args[i]
			}
		case strings.HasPrefix(arg, "-restore-dest="):
			dest = strings.TrimPrefix(arg, "-restore-dest=")
		case arg == "-restore-password":
			if i+1 < len(args) {
				i++
				password = args[i]
			}
		case strings.HasPrefix(arg, "-restore-password="):
			password = strings.TrimPrefix(arg, "-restore-password=")
		}
	}
	if strings.TrimSpace(file) == "" {
		return false
	}
	if strings.TrimSpace(dest) == "" {
		dest = fmt.Sprintf("linnas-restore-%s", time.Now().Format("20060102-150405"))
	}
	report, err := restoreBackupArchive(file, dest, password)
	if err != nil {
		fmt.Fprintf(os.Stderr, "恢复失败: %v\n", err)
		writeRestoreReport(dest, "恢复失败: "+err.Error())
		os.Exit(1)
	}
	fmt.Println(report)
	writeRestoreReport(dest, report)
	return true
}

// restoreBackupArchive 解压并校验归档到新目录,校验通过后才改名到最终目录。
func restoreBackupArchive(archivePath, dest, password string) (string, error) {
	src, err := os.Open(archivePath)
	if err != nil {
		return "", err
	}
	defer src.Close()
	stream, encrypted, err := openBackupStream(src, password)
	if err != nil {
		return "", err
	}
	gz, err := gzip.NewReader(stream)
	if err != nil {
		return "", errors.New("归档内容无法解压,请检查口令或文件是否损坏")
	}
	absDest, err := filepath.Abs(dest)
	if err != nil {
		return "", err
	}
	if _, err := os.Stat(absDest); err == nil {
		return "", fmt.Errorf("目标目录已存在,请换一个空目录: %s", absDest)
	}
	tmpDir := absDest + ".partial"
	_ = os.RemoveAll(tmpDir)
	if err := os.MkdirAll(tmpDir, 0o755); err != nil {
		return "", err
	}
	success := false
	defer func() {
		if !success {
			_ = os.RemoveAll(tmpDir)
		}
	}()

	tr := tar.NewReader(gz)
	seen := map[string]backupManifestFile{}
	var manifest *backupManifest
	var total int64
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			return "", err
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		name := filepath.ToSlash(hdr.Name)
		if name == "manifest.json" {
			raw, readErr := io.ReadAll(tr)
			if readErr != nil {
				return "", readErr
			}
			var m backupManifest
			if json.Unmarshal(raw, &m) != nil {
				return "", errors.New("manifest.json 无法解析")
			}
			manifest = &m
			continue
		}
		if name == "" || strings.Contains(name, "..") {
			return "", fmt.Errorf("归档包含非法路径: %q", name)
		}
		target := filepath.Join(tmpDir, filepath.FromSlash(name))
		rel, relErr := filepath.Rel(tmpDir, target)
		if relErr != nil || strings.HasPrefix(rel, "..") {
			return "", fmt.Errorf("归档包含越界路径: %q", name)
		}
		if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
			return "", err
		}
		f, err := os.OpenFile(target, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
		if err != nil {
			return "", err
		}
		h := sha256.New()
		n, copyErr := io.Copy(io.MultiWriter(f, h), tr)
		closeErr := f.Close()
		if copyErr != nil {
			return "", copyErr
		}
		if closeErr != nil {
			return "", closeErr
		}
		total += n
		seen[name] = backupManifestFile{Path: name, Size: n, SHA256: hex.EncodeToString(h.Sum(nil))}
	}
	if manifest == nil {
		return "", errors.New("归档缺少 manifest.json")
	}
	for _, mf := range manifest.Files {
		got, ok := seen[mf.Path]
		if !ok {
			return "", fmt.Errorf("归档缺少文件: %s", mf.Path)
		}
		if got.Size != mf.Size || !strings.EqualFold(got.SHA256, mf.SHA256) {
			return "", fmt.Errorf("文件校验失败: %s", mf.Path)
		}
	}
	if err := os.Rename(tmpDir, absDest); err != nil {
		return "", err
	}
	success = true
	enc := "未加密"
	if encrypted {
		enc = "AES-256-GCM"
	}
	return fmt.Sprintf("恢复完成: %d 个文件 / %.1f MB → %s(加密: %s)\n"+
		"确认内容无误后,停止服务并用该目录替换原数据目录。",
		len(seen), float64(total)/(1024*1024), absDest, enc), nil
}

// writeRestoreReport 在恢复目录旁写一份结果文件,便于无控制台的 windowsgui 构建排查。
func writeRestoreReport(dest, text string) {
	target := dest + "-restore-report.txt"
	_ = os.WriteFile(target, []byte(text+"\n"+time.Now().Format(time.RFC3339)+"\n"), 0o600)
}
