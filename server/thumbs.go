package main

import (
	"crypto/sha1"
	"encoding/hex"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// ============================================================
//  缩略图磁盘缓存布局与清理
//
//  布局:DataDir/thumbs/<sha1(lower(abs))>/<width>_<mtime36>.jpg
//  —— 以「源文件绝对路径的哈希」为一级目录,同一个文件的所有宽度/历史版本
//     都在同一子目录下,便于按文件整体清除(导入保险箱、删除、移动、改名等)。
//
//  安全红线:缓存只服务「正常可见」的文件。任何把文件移入保险箱/回收站的
//  操作都必须调用 purgeThumbFor/purgeThumbForTree 清掉它此前生成的明文缩略图,
//  否则密文文件仍会在正常 thumbs 目录里留下可直接查看的明文预览。
// ============================================================

// thumbsDir 返回缩略图缓存根目录。
func thumbsDir(dataDir string) string { return filepath.Join(dataDir, "thumbs") }

// thumbDirFor 返回某源文件绝对路径对应的缩略图子目录。
func thumbDirFor(dataDir, abs string) string {
	sum := sha1.Sum([]byte(strings.ToLower(filepath.Clean(abs))))
	return filepath.Join(thumbsDir(dataDir), hex.EncodeToString(sum[:]))
}

// thumbFileFor 返回某源文件在给定宽度与 mtime(ns) 下的缩略图文件路径。
func thumbFileFor(dataDir, abs string, mtimeNano int64, width int) string {
	name := strconv.Itoa(width) + "_" + strconv.FormatInt(mtimeNano, 36) + ".jpg"
	return filepath.Join(thumbDirFor(dataDir, abs), name)
}

// purgeThumbFor 删除某个源文件的全部缓存缩略图(所有宽度/历史版本)。
func (s *Server) purgeThumbFor(abs string) {
	if abs == "" {
		return
	}
	_ = os.RemoveAll(thumbDirFor(s.cfg.DataDir, abs))
}

// purgeThumbForTree 递归删除一个文件或目录下所有文件的缓存缩略图。
// 需在源文件仍存在(尚未移动/删除)时调用。
func (s *Server) purgeThumbForTree(root string) {
	if root == "" {
		return
	}
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		s.purgeThumbFor(p)
		return nil
	})
}

// purgeStaleThumbs 删除超过 maxAge 未更新的缩略图子目录,并清理升级前遗留的
// 扁平 *.jpg 缓存(旧布局无法按文件反查,直接丢弃待按需重建)。返回清理项数。
func (s *Server) purgeStaleThumbs(maxAge time.Duration) int {
	root := thumbsDir(s.cfg.DataDir)
	ents, err := os.ReadDir(root)
	if err != nil {
		return 0
	}
	cutoff := time.Now().Add(-maxAge)
	n := 0
	for _, e := range ents {
		info, ierr := e.Info()
		if ierr != nil {
			continue
		}
		if e.IsDir() {
			if info.ModTime().Before(cutoff) {
				if os.RemoveAll(filepath.Join(root, e.Name())) == nil {
					n++
				}
			}
			continue
		}
		// 旧版扁平缓存(升级前遗留)一律清理。
		lower := strings.ToLower(e.Name())
		if strings.HasSuffix(lower, ".jpg") {
			if os.Remove(filepath.Join(root, e.Name())) == nil {
				n++
			}
		}
	}
	return n
}

// purgeLegacyFlatThumbs 启动时清理旧布局的扁平缩略图文件(不含子目录)。
func purgeLegacyFlatThumbs(dataDir string) int {
	root := thumbsDir(dataDir)
	ents, err := os.ReadDir(root)
	if err != nil {
		return 0
	}
	n := 0
	for _, e := range ents {
		if e.IsDir() {
			continue
		}
		if strings.HasSuffix(strings.ToLower(e.Name()), ".jpg") {
			if os.Remove(filepath.Join(root, e.Name())) == nil {
				n++
			}
		}
	}
	return n
}
