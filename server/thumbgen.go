package main

import (
	"bytes"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// ============================================================
//  缩略图生成:并发上限 + 同文件去重 + 失败短期缓存
//
//  快速滚动网格时,几百张卡片会同时请求 /api/thumb。若不加约束:
//   1. 每一张都会拉起一个 ffmpeg 进程,机械盘上互相抢 IO,反而更慢;
//   2. 同一张图被多个 <img> 重复请求时,会并行抽帧同一文件;
//   3. 坏文件(截断、无视频流)每次滚动都被重试,白烧 CPU。
//
//  这里用「全局限流 + 单文件去重 + 失败缓存」三件套解决,均不引入新依赖。
// ============================================================

const (
	// ffmpegThumbConcurrency 是同时运行的缩略图 ffmpeg 进程上限。
	// 2 能让机械盘保持顺序读,又给交互路径留出寻道窗口;
	// 转码流(transcode.go)不占用这个配额,避免长连接饿死缩略图。
	ffmpegThumbConcurrency = 2
	// thumbFailTTL 是失败结果的缓存时长:坏文件在这段时间内直接返回错误,
	// 不再重复抽帧;文件被替换(mtime 变化)后 key 变化,自动重试。
	thumbFailTTL = 5 * time.Minute
)

// errThumbRecentlyFailed 表示该文件刚生成失败过,处于失败缓存窗口内。
var errThumbRecentlyFailed = errors.New("缩略图生成近期失败,已暂时跳过")

// thumbCall 是一次进行中的生成任务,多个并发请求共享同一结果。
type thumbCall struct {
	done chan struct{}
	err  error
}

// thumbGen 是全进程共享的缩略图生成调度器。
type thumbGen struct {
	sem chan struct{}

	mu       sync.Mutex
	inflight map[string]*thumbCall
	fails    map[string]time.Time

	// run 执行真正的 ffmpeg 命令,可在单测里替换。
	run func(ff, abs, ext, tmp string, width int) error

	failTTL time.Duration
}

func newThumbGen(concurrency int, failTTL time.Duration) *thumbGen {
	if concurrency <= 0 {
		concurrency = 1
	}
	return &thumbGen{
		sem:      make(chan struct{}, concurrency),
		inflight: map[string]*thumbCall{},
		fails:    map[string]time.Time{},
		failTTL:  failTTL,
		run:      runFFmpegThumb,
	}
}

// Generate 生成缩略图。同一 key 的并发调用只会真正执行一次 fn;
// 失败结果会记入缓存,在 failTTL 内对同一 key 直接返回 errThumbRecentlyFailed。
func (g *thumbGen) Generate(key string, fn func() error) error {
	g.mu.Lock()
	if until, bad := g.fails[key]; bad {
		if time.Now().Before(until) {
			g.mu.Unlock()
			return errThumbRecentlyFailed
		}
		delete(g.fails, key)
	}
	if call, running := g.inflight[key]; running {
		g.mu.Unlock()
		<-call.done
		return call.err
	}
	call := &thumbCall{done: make(chan struct{})}
	g.inflight[key] = call
	g.mu.Unlock()

	// 限流:等一个 ffmpeg 并发额度。请求方已断开也继续跑完(结果可复用),
	// 因此这里不接 ctx,避免半途杀进程留下坏临时文件。
	g.sem <- struct{}{}
	err := fn()
	<-g.sem

	g.mu.Lock()
	call.err = err
	delete(g.inflight, key)
	if err != nil {
		g.fails[key] = time.Now().Add(g.failTTL)
	}
	g.mu.Unlock()
	close(call.done)
	return err
}

// Stats 返回调度器的运行态,供 /api/health 排障。
func (g *thumbGen) Stats() map[string]any {
	if g == nil {
		return map[string]any{"enabled": false}
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	now := time.Now()
	bad := 0
	for _, until := range g.fails {
		if now.Before(until) {
			bad++
		}
	}
	return map[string]any{
		"enabled":      true,
		"limit":        cap(g.sem),
		"inUse":        len(g.sem),
		"inflight":     len(g.inflight),
		"recentFailed": bad,
	}
}

// markOK 清除某个 key 的失败标记(生成成功时调用,避免刚成功却仍被判失败)。
func (g *thumbGen) markOK(key string) {
	g.mu.Lock()
	delete(g.fails, key)
	g.mu.Unlock()
}

// runFFmpegThumb 抽一帧并缩放为 width 宽的 JPEG。
// 视频先在 2s 处取帧(避免黑场开场),失败再退回 0s;图片直接取首帧。
func runFFmpegThumb(ff, abs, ext, tmp string, width int) error {
	args := []string{"-v", "error", "-nostdin"}
	if isVideoExt(ext) {
		args = append(args, "-ss", "00:00:02")
	}
	args = append(args,
		"-i", abs,
		"-frames:v", "1",
		"-vf", fmt.Sprintf("scale=%d:-2", width),
		"-q:v", "4",
		"-f", "image2",
		"-y", tmp,
	)
	var stderr bytes.Buffer
	cmd := exec.Command(ff, args...)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err == nil {
		return nil
	} else if !isVideoExt(ext) {
		return fmt.Errorf("%w: %s", err, trimFFmpegErr(stderr.String()))
	}
	// 视频首帧在 2s 处可能取不到(短片),退回 0s 再试一次。
	var stderr2 bytes.Buffer
	args2 := []string{"-v", "error", "-nostdin", "-i", abs,
		"-frames:v", "1", "-vf", fmt.Sprintf("scale=%d:-2", width),
		"-q:v", "4", "-f", "image2", "-y", tmp}
	cmd2 := exec.Command(ff, args2...)
	cmd2.Stderr = &stderr2
	if err2 := cmd2.Run(); err2 != nil {
		msg := trimFFmpegErr(stderr2.String())
		if msg == "" {
			msg = trimFFmpegErr(stderr.String())
		}
		return fmt.Errorf("%w: %s", err2, msg)
	}
	return nil
}

// trimFFmpegErr 截断 ffmpeg 的 stderr,避免把整段日志塞进 HTTP 响应。
func trimFFmpegErr(s string) string {
	s = strings.TrimSpace(s)
	if len(s) > 300 {
		s = s[:300] + "…"
	}
	return s
}

// buildThumb 生成缩略图到 out(先写临时文件再原子改名),供 serveThumbAbs 调用。
// 已有缓存时直接返回;生成失败按 failTTL 缓存,不重复抽帧。
func (s *Server) buildThumb(ff, abs, ext, out string, width int) error {
	if _, err := os.Stat(out); err == nil {
		return nil
	}
	gen := s.thumbs
	if gen == nil {
		// 未初始化(极少见,例如单测直接构造 Server):退回串行直跑。
		tmp := out + ".tmp.jpg"
		if err := runFFmpegThumb(ff, abs, ext, tmp, width); err != nil {
			_ = os.Remove(tmp)
			return err
		}
		if st, err := os.Stat(tmp); err != nil || st.Size() == 0 {
			_ = os.Remove(tmp)
			return errors.New("缩略图生成失败")
		}
		return os.Rename(tmp, out)
	}
	err := gen.Generate(out, func() error {
		// 拿到额度后复查:排队期间可能已被别的请求生成完成。
		if _, statErr := os.Stat(out); statErr == nil {
			return nil
		}
		tmp := out + "." + strconv.FormatInt(time.Now().UnixNano(), 36) + ".tmp.jpg"
		if runErr := gen.run(ff, abs, ext, tmp, width); runErr != nil {
			_ = os.Remove(tmp)
			log.Printf("缩略图生成失败 %s: %v", abs, runErr)
			return runErr
		}
		st, statErr := os.Stat(tmp)
		if statErr != nil || st.Size() == 0 {
			_ = os.Remove(tmp)
			return errors.New("缩略图生成失败: 输出为空")
		}
		if renameErr := os.Rename(tmp, out); renameErr != nil {
			_ = os.Remove(tmp)
			return renameErr
		}
		return nil
	})
	if err == nil {
		gen.markOK(out)
	}
	return err
}
