package main

// ============================================================
//  归档格式识别与统一遍历(zip / tar / tar.gz / tgz / gz)
//
//  预览与解压都通过 archiveWalker 顺序读取条目,共用同一套安全校验,
//  避免为每种格式各写一份预览 / 解压逻辑。
//
//  说明:
//   - zip 可按中央目录随机打开条目;tar / tar.gz / gz 只能顺序读取,
//     调用方必须消费或主动跳过当前条目内容,walker 负责丢弃剩余部分;
//   - gz 不是归档,按"单个文件"处理,输出名去掉 .gz 扩展名;
//   - 符号链接 / 硬链接 / 设备文件 / 加密条目标记为不可安全写出。
// ============================================================

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
)

type archiveKind int

const (
	archiveNone archiveKind = iota
	archiveZip
	archiveTar
	archiveTarGz
	archiveGz
)

// errStopWalk 让遍历提前结束;walker 把它当作正常结束,不再继续扫描。
var errStopWalk = errors.New("archive: stop walk")

// archiveKindOf 按扩展名识别归档格式(不区分大小写)。
// 注意 .tar.gz 必须先于 .gz 判断。
func archiveKindOf(name string) archiveKind {
	lower := strings.ToLower(strings.TrimSpace(name))
	switch {
	case strings.HasSuffix(lower, ".zip"):
		return archiveZip
	case strings.HasSuffix(lower, ".tar.gz"), strings.HasSuffix(lower, ".tgz"):
		return archiveTarGz
	case strings.HasSuffix(lower, ".tar"):
		return archiveTar
	case strings.HasSuffix(lower, ".gz"):
		return archiveGz
	}
	return archiveNone
}

// archiveLabel 返回给用户看的格式名,用于错误提示。
func archiveLabel(k archiveKind) string {
	switch k {
	case archiveZip:
		return "ZIP"
	case archiveTar:
		return "TAR"
	case archiveTarGz:
		return "TAR.GZ"
	case archiveGz:
		return "GZ"
	}
	return "归档"
}

// archiveEntry 是遍历时暴露给调用方的条目元数据。
type archiveEntry struct {
	Name       string
	IsDir      bool
	Size       int64 // 未压缩大小;无法得知时为 -1
	Compressed int64 // 压缩后大小;仅 zip 可得,其它为 -1
	ModTime    int64
	Regular    bool // 可安全写成普通文件
	Symlink    bool
	Encrypt    bool
	Unsup      bool // 硬链接 / 设备 / FIFO / 非常规压缩等不可安全还原的条目
}

// archiveWalker 顺序遍历归档;r 仅在一次回调内有效。
type archiveWalker interface {
	Walk(ctx context.Context, fn func(e archiveEntry, r io.Reader) error) error
	Close() error
}

// openArchive 按格式打开归档,只做格式级别的初始化(不保证内容完整)。
func openArchive(abs string, kind archiveKind) (archiveWalker, error) {
	switch kind {
	case archiveZip:
		zr, err := zip.OpenReader(abs)
		if err != nil {
			return nil, err
		}
		return &zipWalker{zr: zr}, nil
	case archiveTar:
		f, err := os.Open(abs)
		if err != nil {
			return nil, err
		}
		return &tarWalker{f: f, tr: tar.NewReader(f)}, nil
	case archiveTarGz:
		f, err := os.Open(abs)
		if err != nil {
			return nil, err
		}
		gz, err := gzip.NewReader(f)
		if err != nil {
			_ = f.Close()
			return nil, err
		}
		return &tarWalker{f: f, tr: tar.NewReader(gz), gz: gz}, nil
	case archiveGz:
		f, err := os.Open(abs)
		if err != nil {
			return nil, err
		}
		gz, err := gzip.NewReader(f)
		if err != nil {
			_ = f.Close()
			return nil, err
		}
		name := strings.TrimSuffix(filepath.Base(abs), filepath.Ext(abs))
		return &gzWalker{f: f, gz: gz, name: name, size: gzipSizeHint(f)}, nil
	}
	return nil, errors.New("不支持的归档格式")
}

// validateArchive 快速校验归档能否被正确识别,供解压接口同步返回 400。
func validateArchive(abs string, kind archiveKind) error {
	switch kind {
	case archiveZip:
		zr, err := zip.OpenReader(abs)
		if err != nil {
			return err
		}
		return zr.Close()
	case archiveTar:
		f, err := os.Open(abs)
		if err != nil {
			return err
		}
		defer f.Close()
		if _, err := tar.NewReader(f).Next(); err != nil && err != io.EOF {
			return err
		}
		return nil
	case archiveTarGz, archiveGz:
		f, err := os.Open(abs)
		if err != nil {
			return err
		}
		defer f.Close()
		gz, err := gzip.NewReader(f)
		if err != nil {
			return err
		}
		return gz.Close()
	}
	return errors.New("不支持的归档格式")
}

// errReader 用于条目打开失败时占位,让调用方在读取阶段拿到错误。
type errReader struct{ err error }

func (r errReader) Read([]byte) (int, error) { return 0, r.err }

// ---------------------------- ZIP ----------------------------

type zipWalker struct{ zr *zip.ReadCloser }

func (w *zipWalker) Walk(ctx context.Context, fn func(archiveEntry, io.Reader) error) error {
	for _, f := range w.zr.File {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		isDir := strings.HasSuffix(f.Name, "/") || f.FileInfo().IsDir()
		mode := f.Mode()
		e := archiveEntry{
			Name:       f.Name,
			IsDir:      isDir,
			Size:       zipEntrySize(f),
			Compressed: zipEntryCompressed(f),
			ModTime:    f.Modified.Unix(),
			Symlink:    mode&os.ModeSymlink != 0,
			Encrypt:    f.Flags&0x1 != 0,
			Unsup:      zipUnsupportedMethod(f),
		}
		e.Regular = !isDir && mode.IsRegular()
		if !isDir && !e.Regular && !e.Symlink {
			e.Unsup = true
		}

		var r io.Reader
		rc, openErr := f.Open()
		if openErr == nil {
			r = rc
		} else {
			r = errReader{err: openErr}
		}
		werr := fn(e, r)
		if rc != nil {
			_ = rc.Close()
		}
		if werr != nil {
			if errors.Is(werr, errStopWalk) {
				return nil
			}
			return werr
		}
	}
	return nil
}

func (w *zipWalker) Close() error { return w.zr.Close() }

// ---------------------------- TAR / TAR.GZ ----------------------------

type tarWalker struct {
	f  *os.File
	tr *tar.Reader
	gz *gzip.Reader
}

func (w *tarWalker) Walk(ctx context.Context, fn func(archiveEntry, io.Reader) error) error {
	for {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		hdr, err := w.tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		switch hdr.Typeflag {
		case tar.TypeXGlobalHeader, tar.TypeXHeader, tar.TypeGNULongName, tar.TypeGNULongLink:
			continue // 扩展头由 archive/tar 内部处理,这里跳过
		}
		e := archiveEntry{
			Name:       hdr.Name,
			Size:       hdr.Size,
			Compressed: -1,
			ModTime:    hdr.ModTime.Unix(),
		}
		switch hdr.Typeflag {
		case tar.TypeDir:
			e.IsDir = true
		case tar.TypeReg, tar.TypeRegA:
			e.Regular = true
		case tar.TypeSymlink:
			e.Symlink = true
		case tar.TypeLink:
			e.Unsup = true // 硬链接:安全起见不还原
		default:
			e.Unsup = true // 设备 / FIFO / 其它特殊条目
		}
		if werr := fn(e, w.tr); werr != nil {
			if errors.Is(werr, errStopWalk) {
				return nil
			}
			return werr
		}
	}
}

func (w *tarWalker) Close() error {
	var err error
	if w.gz != nil {
		err = w.gz.Close()
	}
	if cerr := w.f.Close(); cerr != nil && err == nil {
		err = cerr
	}
	return err
}

// ---------------------------- GZ(单文件) ----------------------------

type gzWalker struct {
	f    *os.File
	gz   *gzip.Reader
	name string
	size int64
}

func (w *gzWalker) Walk(ctx context.Context, fn func(archiveEntry, io.Reader) error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	e := archiveEntry{Name: w.name, Size: w.size, Compressed: -1, Regular: true}
	if err := fn(e, w.gz); err != nil && !errors.Is(err, errStopWalk) {
		return err
	}
	return nil
}

func (w *gzWalker) Close() error {
	err := w.gz.Close()
	if cerr := w.f.Close(); cerr != nil && err == nil {
		err = cerr
	}
	return err
}

// gzipSizeHint 读取 gzip 尾部 ISIZE(未压缩大小 mod 2^32)用于预览显示;
// 不可用时返回 -1。超过 4 GiB 的归档会回绕,仅作参考。
func gzipSizeHint(f *os.File) int64 {
	st, err := f.Stat()
	if err != nil || st.Size() < 4 {
		return -1
	}
	var buf [4]byte
	if _, err := f.ReadAt(buf[:], st.Size()-4); err != nil {
		return -1
	}
	size := int64(binary.LittleEndian.Uint32(buf[:]))
	if size < 0 || size > 1<<62 {
		return -1
	}
	return size
}

// archiveScanResult 是一次预扫描的统计结果。
type archiveScanResult struct {
	Skipped []string
	Files   int   // 可解压的普通文件数
	Picked  int   // 选中的条目数(含目录)
	Bytes   int64 // 选中文件未压缩大小合计
	TooMany bool  // 选中条目超过上限
}

// archivePreScan 遍历归档做安全过滤与限额统计,不写入任何文件。
// 选中条目的危险/不支持项会记入 Skipped;返回的 error 表示归档读取失败。
func archivePreScan(w archiveWalker, entries []string) (archiveScanResult, error) {
	var res archiveScanResult
	err := w.Walk(context.Background(), func(e archiveEntry, _ io.Reader) error {
		clean, ok := zipEntryPath(e.Name)
		if !ok {
			res.Skipped = appendSkip(res.Skipped, e.Name+"(路径不安全)")
			return nil
		}
		if !zipEntrySelected(clean, entries) {
			return nil
		}
		if e.Encrypt {
			res.Skipped = appendSkip(res.Skipped, clean+"(加密条目)")
			return nil
		}
		if e.Symlink {
			res.Skipped = appendSkip(res.Skipped, clean+"(符号链接)")
			return nil
		}
		if e.Unsup {
			res.Skipped = appendSkip(res.Skipped, clean+"(不支持的条目类型)")
			return nil
		}
		if !e.IsDir {
			if !e.Regular {
				res.Skipped = appendSkip(res.Skipped, clean+"(非普通文件)")
				return nil
			}
			if e.Size > zipExtractMaxTotal {
				res.Skipped = appendSkip(res.Skipped, clean+"(超过单次解压上限)")
				return nil
			}
			if e.Compressed > 0 && e.Size > zipExtractRatioFloor &&
				e.Size/e.Compressed > zipExtractMaxRatio {
				res.Skipped = appendSkip(res.Skipped, clean+"(压缩比异常)")
				return nil
			}
			if e.Size > 0 {
				res.Bytes += e.Size
			}
			res.Files++
		}
		res.Picked++
		if res.Picked > zipExtractMaxEntries {
			res.TooMany = true
			return errStopWalk
		}
		return nil
	})
	return res, err
}
