package main

import (
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"strings"
)

// ============================================================
//  保险箱目录自动识别 / 旧版接管
//
//  旧版 LinNAS 与早期 LinNasPro 可能把保险箱放在盘符根或库根
//  (H:\.linNasVault),而当前配置里写的是库内 (H:\NAS\.linNasVault)。
//  启动时探测若干候选位置,自动切到真正有数据的目录,避免
//  「升级后保险箱是空的 / 数据对不上」。
//
//  判定标准是「数据量」而不是「容器个数」:盘符根那种只有几个测试小文件
//  的目录会输给真正装着几个 GB 的库内保险箱。
// ============================================================

// legacyVaultMinBytes 是「接管另一个目录」所需的最小数据量门槛,
// 避免几个空壳/测试容器把用户正常配置的小保险箱顶掉。
const legacyVaultMinBytes = 8 << 20 // 8 MB

// legacyDataDirName 是旧版数据目录名(本仓库沿用 linnas-data),用于探测旧保险箱位置。
const legacyDataDirName = "linnas-data"

// resolveVaultDir 返回启动时解析出的保险箱实际目录;必要时把接管结果写回配置。
func resolveVaultDir(cfg *Config) string {
	if cfg == nil {
		return ""
	}
	configured := strings.TrimSpace(cfg.VaultDir)
	if configured != "" {
		configured = filepath.Clean(configured)
	}

	// 默认位置(忽略显式配置后的计算结果)
	plainCfg := *cfg
	plainCfg.VaultDir = ""
	fallback := vaultDirForConfig(&plainCfg)

	type candidate struct {
		dir        string
		files      int
		containers int
		bytes      int64
	}
	seen := map[string]bool{}
	var cands []candidate
	add := func(dir string) {
		if strings.TrimSpace(dir) == "" {
			return
		}
		dir = filepath.Clean(dir)
		key := strings.ToLower(dir)
		if seen[key] {
			return
		}
		seen[key] = true
		files, containers, bytes := probeVaultDir(dir)
		if files == 0 {
			return
		}
		cands = append(cands, candidate{dir: dir, files: files, containers: containers, bytes: bytes})
	}
	add(configured)
	add(fallback)
	for _, l := range cfg.Libraries {
		if !l.Enabled || strings.TrimSpace(l.Path) == "" {
			continue
		}
		p := filepath.Clean(l.Path)
		add(filepath.Join(p, ".linNasVault"))
		if parent := filepath.Dir(p); parent != p {
			add(filepath.Join(parent, ".linNasVault"))
		}
	}
	add(filepath.Join(cfg.DataDir, "vault"))
	add(filepath.Join(filepath.Dir(cfg.DataDir), legacyDataDirName, "vault"))

	if len(cands) == 0 {
		if configured != "" {
			return configured
		}
		return fallback
	}
	best := cands[0]
	for _, c := range cands[1:] {
		if vaultCandidateBetter(c.bytes, c.containers, c.files, best.bytes, best.containers, best.files) {
			best = c
		}
	}
	if configured == "" {
		log.Printf("保险箱目录自动识别: %s (文件 %d 个,加密容器 %d 个,%.1f MB)", best.dir, best.files, best.containers, float64(best.bytes)/(1<<20))
		cfg.VaultDir = best.dir
		return best.dir
	}
	if strings.EqualFold(best.dir, configured) {
		return configured
	}
	// 配置指向的目录是空的:直接接管探测到的真实数据。
	cfgFiles, _, cfgBytes := probeVaultDir(configured)
	if cfgFiles == 0 || (best.bytes >= legacyVaultMinBytes && cfgBytes*4 < best.bytes) {
		log.Printf("保险箱目录自动接管旧数据: %s (%.1f MB / %d 个文件) → %s (%.1f MB / %d 个文件,加密容器 %d 个)",
			configured, float64(cfgBytes)/(1<<20), cfgFiles,
			best.dir, float64(best.bytes)/(1<<20), best.files, best.containers)
		cfg.VaultDir = best.dir
		_ = cfg.SaveConfig()
		return best.dir
	}
	return configured
}

// vaultCandidateBetter 按「数据量 > 容器数 > 文件数」比较两个候选目录。
func vaultCandidateBetter(bytes int64, containers, files int, bestBytes int64, bestContainers, bestFiles int) bool {
	if bytes != bestBytes {
		return bytes > bestBytes
	}
	if containers != bestContainers {
		return containers > bestContainers
	}
	return files > bestFiles
}

// probeVaultDir 统计目录里的文件数、.lvault 容器数与总字节数,用于判断数据量。
func probeVaultDir(dir string) (files, containers int, bytes int64) {
	info, err := os.Stat(dir)
	if err != nil || !info.IsDir() {
		return 0, 0, 0
	}
	const maxEntries = 20000
	_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if p == dir || d.IsDir() {
			return nil
		}
		name := strings.ToLower(d.Name())
		if strings.HasSuffix(name, ".part") || strings.HasSuffix(name, ".tmp") {
			return nil
		}
		files++
		if strings.HasSuffix(name, vaultExt) {
			containers++
		}
		if fi, ierr := d.Info(); ierr == nil {
			bytes += fi.Size()
		}
		if files >= maxEntries {
			return fs.SkipAll
		}
		return nil
	})
	return files, containers, bytes
}
