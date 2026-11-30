package main

import (
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// ============================================================
//  保险箱导入 / 导出的加密搬运
//
//  导入:存储库明文 → 分块加密写成 token.lvault(显示名加密进 header)→ 删源。
//  导出:读容器头解出显示名 → 解密流写明文到存储库 → 删容器。
//  目录按原结构递归处理(目录名仍明文);旧的 v1 容器 / 明文保险箱文件按兼容路径处理。
//  任何一步失败都不删源文件,半成品会被清掉,不会留下无法解密的残片。
// ============================================================

// vaultImportOne 把库里的明文文件/目录加密搬进保险箱,返回保险箱内的最终路径。
func (s *Server) vaultImportOne(vmk []byte, srcAbs, destDirAbs string) (string, error) {
	info, err := os.Stat(srcAbs)
	if err != nil {
		return "", err
	}
	base := filepath.Base(srcAbs)
	if info.IsDir() {
		dstDir := filepath.Join(destDirAbs, vaultUniqueDirName(destDirAbs, base))
		if err := s.encryptTree(srcAbs, dstDir, vmk); err != nil {
			_ = os.RemoveAll(dstDir)
			return "", err
		}
		// 源目录即将被移入保险箱:清掉其下所有文件此前生成的明文缩略图缓存。
		s.purgeThumbForTree(srcAbs)
		if err := os.RemoveAll(srcAbs); err != nil {
			_ = os.RemoveAll(dstDir)
			return "", err
		}
		return dstDir, nil
	}
	display := s.vaultUniqueDisplay(destDirAbs, vmk, base)
	dst := s.vaultFilePath(vmk, destDirAbs, display)
	in, oerr := os.Open(srcAbs)
	if oerr != nil {
		return "", oerr
	}
	_, werr := writeEncryptedStreamNamed(dst, in, vmk, display)
	cerr := in.Close()
	if werr != nil {
		_ = os.Remove(dst)
		return "", werr
	}
	if cerr != nil {
		_ = os.Remove(dst)
		return "", cerr
	}
	if err := os.Remove(srcAbs); err != nil {
		_ = os.Remove(dst)
		return "", err
	}
	// 文件已移入保险箱:清除它在正常 thumbs 目录里的明文缩略图。
	s.purgeThumbFor(srcAbs)
	return dst, nil
}

// encryptTree 递归把 srcDir 的明文加密到 dstDir(每个文件一个 token.lvault 容器)。
func (s *Server) encryptTree(srcDir, dstDir string, vmk []byte) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	return filepath.WalkDir(srcDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, rerr := filepath.Rel(srcDir, p)
		if rerr != nil {
			return rerr
		}
		if rel == "." {
			return nil
		}
		dst := filepath.Join(dstDir, rel)
		if d.IsDir() {
			return os.MkdirAll(dst, 0o755)
		}
		display := filepath.Base(p)
		target := s.vaultFilePath(vmk, filepath.Dir(dst), display)
		in, oerr := os.Open(p)
		if oerr != nil {
			return oerr
		}
		_, werr := writeEncryptedStreamNamed(target, in, vmk, display)
		cerr := in.Close()
		if werr != nil {
			return werr
		}
		return cerr
	})
}

// vaultExportOne 把保险箱里的文件/目录解密搬进存储库,返回存储库内的最终路径。
func (s *Server) vaultExportOne(vmk []byte, srcAbs, destDirAbs string) (string, error) {
	return s.vaultExportOneProgress(vmk, srcAbs, destDirAbs, nil)
}

// vaultExportOneProgress 与 vaultExportOne 相同,额外按已写出的明文字节回调进度。
func (s *Server) vaultExportOneProgress(vmk []byte, srcAbs, destDirAbs string, onBytes func(int64)) (string, error) {
	info, err := os.Stat(srcAbs)
	if err != nil {
		return "", err
	}
	base := filepath.Base(srcAbs)
	if info.IsDir() {
		dstDir := filepath.Join(destDirAbs, base)
		if _, serr := os.Stat(dstDir); serr == nil {
			dstDir = filepath.Join(destDirAbs, uniqueName(destDirAbs, base))
		}
		if err := s.decryptTree(vmk, srcAbs, dstDir, onBytes); err != nil {
			_ = os.RemoveAll(dstDir)
			return "", err
		}
		if err := os.RemoveAll(srcAbs); err != nil {
			_ = os.RemoveAll(dstDir)
			return "", err
		}
		return dstDir, nil
	}
	display := base
	if isEncryptedContainer(srcAbs) {
		disp, _, derr := vaultContainerDisplay(vmk, srcAbs)
		if derr == nil && disp != "" {
			display = disp
		} else {
			display = vaultDisplayName(base)
		}
	}
	dst := filepath.Join(destDirAbs, display)
	if _, serr := os.Stat(dst); serr == nil {
		dst = filepath.Join(destDirAbs, uniqueName(destDirAbs, display))
	}
	if err := s.exportVaultFileProgress(vmk, srcAbs, dst, onBytes); err != nil {
		_ = os.Remove(dst)
		return "", err
	}
	if err := os.Remove(srcAbs); err != nil {
		_ = os.Remove(dst)
		return "", err
	}
	return dst, nil
}

// decryptTree 递归把保险箱目录解密到 dstDir(明文)。目录名明文,文件名用 header 里的显示名。
func (s *Server) decryptTree(vmk []byte, srcDir, dstDir string, onBytes func(int64)) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	return filepath.WalkDir(srcDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, rerr := filepath.Rel(srcDir, p)
		if rerr != nil {
			return rerr
		}
		if rel == "." {
			return nil
		}
		if d.IsDir() {
			return os.MkdirAll(filepath.Join(dstDir, rel), 0o755)
		}
		dst := filepath.Join(dstDir, rel)
		if isEncryptedContainer(p) {
			display, _, derr := vaultContainerDisplay(vmk, p)
			if derr != nil || display == "" {
				display = vaultDisplayName(filepath.Base(p))
			}
			dst = filepath.Join(dstDir, filepath.Dir(rel), display)
			return decryptFileToProgress(vmk, p, dst, onBytes)
		}
		return copyFileProgress(p, dst, 0o644, onBytes)
	})
}

// exportVaultFile 把一个保险箱文件写成明文:dst 为存储库里的目标明文路径。
func (s *Server) exportVaultFile(vmk []byte, srcAbs, dst string) error {
	return s.exportVaultFileProgress(vmk, srcAbs, dst, nil)
}

func (s *Server) exportVaultFileProgress(vmk []byte, srcAbs, dst string, onBytes func(int64)) error {
	if !isEncryptedContainer(srcAbs) {
		// 旧的明文保险箱文件(M3 迁移前):直接复制出来。
		return copyFileProgress(srcAbs, dst, 0o644, onBytes)
	}
	return decryptFileToProgress(vmk, srcAbs, dst, onBytes)
}

// decryptFileTo 把 .lvault 容器解密流写入 dst(明文),不在磁盘留明文临时文件。
func decryptFileTo(vmk []byte, srcAbs, dst string) error {
	return decryptFileToProgress(vmk, srcAbs, dst, nil)
}

func decryptFileToProgress(vmk []byte, srcAbs, dst string, onBytes func(int64)) error {
	ef, err := openEncryptedFile(srcAbs, vmk)
	if err != nil {
		return err
	}
	defer func() { _ = ef.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	sr := io.NewSectionReader(ef, 0, ef.PlainSize())
	if _, cerr := io.Copy(out, progressReader{r: sr, on: onBytes}); cerr != nil {
		_ = out.Close()
		return cerr
	}
	return out.Close()
}

// progressReader 在读取时按字节回调(用于保险箱导出/导入的实时进度)。
type progressReader struct {
	r  io.Reader
	on func(int64)
}

func (p progressReader) Read(b []byte) (int, error) {
	n, err := p.r.Read(b)
	if n > 0 && p.on != nil {
		p.on(int64(n))
	}
	return n, err
}

// copyFileProgress 复制文件并按已写入字节回调进度。
func copyFileProgress(src, dst string, mode os.FileMode, onBytes func(int64)) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode)
	if err != nil {
		return err
	}
	if _, cerr := io.Copy(out, progressReader{r: in, on: onBytes}); cerr != nil {
		_ = out.Close()
		return cerr
	}
	return out.Close()
}

// vaultMovePlainIntoVault 是导入的快速路径:先把明文原样搬进保险箱目录
// (同盘 rename 几乎瞬时;跨盘退化为带进度复制),随后由后台加密任务改写为 .lvault。
// 因此「导入」不再等待加密完成,大文件目录也能很快看到。
func (s *Server) vaultMovePlainIntoVault(srcAbs, destDirAbs string, mk []byte, onBytes func(int64)) (string, error) {
	info, err := os.Stat(srcAbs)
	if err != nil {
		return "", err
	}
	base := filepath.Base(srcAbs)
	if info.IsDir() {
		dstDir := filepath.Join(destDirAbs, vaultUniqueDirName(destDirAbs, base))
		if rerr := os.Rename(srcAbs, dstDir); rerr != nil {
			if cerr := copyTreeProgress(srcAbs, dstDir, onBytes); cerr != nil {
				_ = os.RemoveAll(dstDir)
				return "", cerr
			}
			if rerr2 := os.RemoveAll(srcAbs); rerr2 != nil {
				_ = os.RemoveAll(dstDir)
				return "", rerr2
			}
		} else if onBytes != nil {
			onBytes(dirPlainBytes(dstDir))
		}
		s.purgeThumbForTree(srcAbs)
		return dstDir, nil
	}
	display := s.vaultUniqueDisplay(destDirAbs, mk, base)
	dst := filepath.Join(destDirAbs, display)
	if rerr := os.Rename(srcAbs, dst); rerr != nil {
		// 跨盘:先写 .part 再原子改名,避免自动加密扫到半成品。
		tmp := dst + ".part"
		if cerr := copyFileWithBytes(srcAbs, tmp, onBytes); cerr != nil {
			_ = os.Remove(tmp)
			return "", cerr
		}
		if rerr2 := os.Rename(tmp, dst); rerr2 != nil {
			_ = os.Remove(tmp)
			return "", rerr2
		}
		if rerr2 := os.Remove(srcAbs); rerr2 != nil {
			_ = os.Remove(dst)
			return "", rerr2
		}
	} else if onBytes != nil {
		onBytes(info.Size())
	}
	s.purgeThumbFor(srcAbs)
	return dst, nil
}

// copyFileWithBytes 复制文件并在成功/失败时都按已复制字节回调。
func copyFileWithBytes(src, dst string, onBytes func(int64)) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, cerr := io.Copy(out, progressReader{r: in, on: onBytes}); cerr != nil {
		_ = out.Close()
		return cerr
	}
	return out.Close()
}

// copyTreeProgress 跨盘复制整棵目录,按文件字节回调进度。
func copyTreeProgress(srcDir, dstDir string, onBytes func(int64)) error {
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return err
	}
	return filepath.WalkDir(srcDir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, rerr := filepath.Rel(srcDir, p)
		if rerr != nil {
			return rerr
		}
		if rel == "." {
			return nil
		}
		dst := filepath.Join(dstDir, rel)
		if d.IsDir() {
			return os.MkdirAll(dst, 0o755)
		}
		tmp := dst + ".part"
		if cerr := copyFileWithBytes(p, tmp, onBytes); cerr != nil {
			_ = os.Remove(tmp)
			return cerr
		}
		if rerr := os.Rename(tmp, dst); rerr != nil {
			_ = os.Remove(tmp)
			return rerr
		}
		return nil
	})
}

// dirPlainBytes 统计目录下文件的明文总字节数。
func dirPlainBytes(root string) int64 {
	var total int64
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			total += info.Size()
		}
		return nil
	})
	return total
}
