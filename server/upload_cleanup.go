package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// cleanupOrphanUploadParts 在启动时清理上次进程遗留的过期 .part 上传分片。
// 上传会话只存在内存中,但客户端用「同名同大小重新 init」仍可按 .part 续传,
// 因此只清理超过 maxAge 的孤立分片,保留近期的续传可能。返回清理数量。
func cleanupOrphanUploadParts(cfg *Config, maxAge time.Duration) int {
	cutoff := time.Now().Add(-maxAge)
	n := 0
	for _, lib := range cfg.Libraries {
		if !lib.Enabled || lib.Path == "" {
			continue
		}
		_ = filepath.WalkDir(lib.Path, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			// 不进入保险箱/回收站等隐藏目录。
			if d.IsDir() {
				base := filepath.Base(p)
				if base == ".linNasVault" || base == ".linNasTrash" {
					return filepath.SkipDir
				}
				return nil
			}
			if !strings.HasSuffix(strings.ToLower(d.Name()), ".part") {
				return nil
			}
			if info, ierr := d.Info(); ierr == nil && info.ModTime().After(cutoff) {
				return nil
			}
			if os.Remove(p) == nil {
				n++
			}
			return nil
		})
	}
	return n
}
