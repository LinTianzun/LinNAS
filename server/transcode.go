package main

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// transcodeCopyBuf 复用转码流的读取缓冲(512 KiB),减少从 ffmpeg 管道
// 读取时的系统调用次数。转码输出动辄数百 MB,默认 io.Copy 的 32 KiB 缓冲
// 会产生大量小读取;复用缓冲避免每个转码请求重新分配大块内存。
var transcodeCopyBuf = sync.Pool{
	New: func() any {
		b := make([]byte, 512<<10)
		return &b
	},
}

// streamVideo transcodes a video with ffmpeg while streaming it to the client.
// When the request starts from the beginning (no ?t= seek), the output is also
// written to a disk cache so that repeat playback can be served with full
// Range/seek support (http.ServeContent) instead of re-transcoding.
func (s *Server) streamVideo(w http.ResponseWriter, r *http.Request, abs string, info os.FileInfo, t string) {
	ff := findFFmpeg()
	if ff == "" {
		writeErr(w, 503, "未安装 ffmpeg,无法转码该格式")
		return
	}
	cacheAllowed := t == "" || t == "0"
	var final, part string
	var pf *os.File
	if cacheAllowed {
		keyRaw := fmt.Sprintf("%s|%d|%d|v1", strings.ToLower(abs), info.ModTime().UnixNano(), info.Size())
		sum := sha1.Sum([]byte(keyRaw))
		dir := filepath.Join(s.cfg.DataDir, "transcode")
		if err := os.MkdirAll(dir, 0o755); err == nil {
			final = filepath.Join(dir, hex.EncodeToString(sum[:])+".mp4")
			if f, err := os.Open(final); err == nil {
				defer f.Close()
				st, _ := f.Stat()
				w.Header().Set("Content-Type", "video/mp4")
				w.Header().Set("Cache-Control", "public, max-age=86400")
				w.Header().Set("Accept-Ranges", "bytes")
				http.ServeContent(w, r, filepath.Base(final), st.ModTime(), f)
				return
			}
			part = final + ".part"
			if f, err := os.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644); err == nil {
				pf = f
			}
		}
	}
	cleanup := func() {
		if pf != nil {
			_ = pf.Close()
			pf = nil
		}
	}

	probeHardwareEncoder(ff) // 确保硬件编码器已探测(进程内一次)
	codec, preset, extra := encoderArgs()
	args := append([]string{"-v", "error", "-nostdin"}, extra...)
	if t != "" && t != "0" {
		args = append(args, "-ss", t)
	}
	if preset != "" {
		args = append(args, "-preset", preset)
	}
	args = append(args,
		"-i", abs,
		"-c:v", codec,
		"-c:a", "aac", "-b:a", "160k", "-ac", "2",
		"-movflags", "frag_keyframe+empty_moov+default_base_moof",
		"-f", "mp4",
		"pipe:1",
	)
	cmd := exec.Command(ff, args...)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		if part != "" {
			cleanup()
			_ = os.Remove(part)
		}
		writeErr(w, 500, "启动转码失败: "+err.Error())
		return
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		if part != "" {
			cleanup()
			_ = os.Remove(part)
		}
		writeErr(w, 500, "启动转码失败: "+err.Error())
		return
	}
	stop := make(chan struct{})
	go func() {
		select {
		case <-r.Context().Done():
			if cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
		case <-stop:
		}
	}()

	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	flusher, _ := w.(http.Flusher)
	var dst io.Writer = w
	if pf != nil {
		dst = io.MultiWriter(w, pf)
	}
	fw := &flushWriter{w: dst, f: flusher}
	// 复用 512 KiB 缓冲,减少从 ffmpeg 管道读取的系统调用次数。
	buf := transcodeCopyBuf.Get().(*[]byte)
	n, copyErr := io.CopyBuffer(fw, stdout, *buf)
	transcodeCopyBuf.Put(buf)
	close(stop)
	waitErr := cmd.Wait()
	// 硬件编码器运行期失败(探测通过但真实转码报错)时拉黑,使后续请求回退 libx264。
	// 本次请求的 HTTP 头已发出、无法重试,只能保证下一个请求不再撞同一个坏编码器。
	// 判定:用了非 libx264 编码器 + 几乎无输出(转码输出应为数百 KB 起) + ffmpeg/拷贝异常。
	if codec != "libx264" && n < 64*1024 && (waitErr != nil || copyErr != nil) {
		if markEncoderBroken(codec) {
			log.Printf("转码输出异常(%d bytes,wait=%v copy=%v),已切换到 libx264: %s",
				n, waitErr, copyErr, strings.TrimSpace(stderr.String()))
		}
	}
	if copyErr == nil && pf != nil {
		_ = pf.Close()
		pf = nil
		if err := os.Rename(part, final); err != nil {
			_ = os.Remove(part)
		} else if mb := s.cfg.TranscodeCacheMB; mb > 0 {
			// 转码缓存写入成功后,异步按最久未用淘汰,避免缓存无限增长
			go s.trimTranscodeCache(mb)
		}
	} else if pf != nil {
		cleanup()
		_ = os.Remove(part)
	}
	if copyErr != nil {
		log.Printf("转码流出错 %s: %v %s", abs, copyErr, strings.TrimSpace(stderr.String()))
	}
}

// trimTranscodeCache 按最久未用(mtime)淘汰 DataDir/transcode 下的 .mp4,
// 使缓存总量不超过 maxMB。maxMB <= 0 表示不限制。返回删除数量与释放字节数。
func (s *Server) trimTranscodeCache(maxMB int) (removed int, freed int64) {
	if maxMB <= 0 {
		return 0, 0
	}
	dir := filepath.Join(s.cfg.DataDir, "transcode")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, 0
	}
	type fentry struct {
		path string
		size int64
		mod  time.Time
	}
	var files []fentry
	var total int64
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(strings.ToLower(e.Name()), ".mp4") {
			continue
		}
		info, ierr := e.Info()
		if ierr != nil {
			continue
		}
		files = append(files, fentry{filepath.Join(dir, e.Name()), info.Size(), info.ModTime()})
		total += info.Size()
	}
	limit := int64(maxMB) * 1024 * 1024
	if total <= limit {
		return 0, 0
	}
	sort.Slice(files, func(i, j int) bool { return files[i].mod.Before(files[j].mod) })
	for _, f := range files {
		if total <= limit {
			break
		}
		if err := os.Remove(f.path); err == nil {
			total -= f.size
			removed++
			freed += f.size
		}
	}
	if removed > 0 {
		log.Printf("转码缓存超限,淘汰 %d 个文件,释放 %.1f MB", removed, float64(freed)/(1024*1024))
	}
	return removed, freed
}
