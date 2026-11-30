package main

import (
	"log"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"time"
)

// 转码硬件编码器:libx264 是纯 CPU 编码,是视频转码的吞吐瓶颈。
// 现代显卡提供硬件 H.264 编码器(NVIDIA NVENC / Intel QSV / AMD AMF),吞吐可达 CPU 的数倍,
// 且几乎不占用 CPU。这里在服务启动后探测一次可用的硬件编码器,转码时优先使用,
// 探测不到或运行期失败则回退到 libx264。

// hwEncoder 描述一个候选硬件编码器及其低延迟参数。
// 不同编码器对 -preset 的取值/语义不同,且大多不支持 libx264 的 -tune zerolatency,
// 因此每个编码器自带「低延迟参数」而非复用 libx264 的固定参数。
type hwEncoder struct {
	name     string   // 传给 ffmpeg -c:v 的编码器名
	preset   string   // -preset 取值(硬件编码器为 p1(最快)~p7(最慢))
	extra    []string // 额外低延迟参数
	probeID  string   // ffmpeg -encoders 输出中该编码器的标识(用于快速预筛)
	requires string   // 额外依赖说明(仅注释用)
}

// hwEncoderCandidates 按优先级排列。NVENC(N 卡)最常见且成熟,故优先;
// QSV(I 卡/A 卡核显)次之;AMF(A 卡独显)再次;Media Foundation 是 Windows 兜底。
var hwEncoderCandidates = []hwEncoder{
	{name: "h264_nvenc", preset: "p1", extra: []string{"-tune", "ull", "-rc", "vbr", "-cq", "23"}, probeID: "h264_nvenc", requires: "NVIDIA GPU + 驱动"},
	{name: "h264_qsv", preset: "veryfast", extra: []string{"-async_depth", "1"}, probeID: "h264_qsv", requires: "Intel/AMD 核显 + 驱动"},
	{name: "h264_amf", preset: "speed", extra: []string{"-usage", "ultralowlatency"}, probeID: "h264_amf", requires: "AMD GPU + 驱动"},
	{name: "h264_mf", preset: "", extra: []string{"-rate_control", "quality"}, probeID: "h264_mf", requires: "Windows Media Foundation"},
}

var (
	hwEncOnce     sync.Once
	hwEncName     string   // 选中的硬件编码器名,空表示用 libx264
	hwEncPreset   string   // 选中编码器的 -preset(可与 hwEncName 一起缓存)
	hwEncExtra    []string // 选中编码器的额外参数
	hwEncProbed   bool     // 是否已成功探测到 ffmpeg(用于区分「无 ffmpeg」与「无硬编」)
	hwEncBrokenMu sync.Mutex
	hwEncBroken   = map[string]bool{} // 运行期被判定不可用的编码器(编码失败即拉黑,本次进程内不再用)
)

// encodersLineRe 从 ffmpeg -encoders 的输出行中提取编码器名(第二列)。
// 典型行:` V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)` → 捕获 h264_nvenc。
var encodersLineRe = regexp.MustCompile(`^\s*\S+\s+([A-Za-z0-9_]+)\s`)

// encoderArgs 返回转码应使用的视频编码器及参数。
// 返回 (编码器名, -preset 值(可为空), 额外参数切片)。编码器名为 libx264 时 preset=veryfast、
// 额外含 -tune zerolatency(保持既有软件编码行为)。
func encoderArgs() (codec, preset string, extra []string) {
	if hwEncName == "" {
		return "libx264", "veryfast", []string{"-tune", "zerolatency"}
	}
	args := []string{}
	if hwEncPreset != "" {
		args = append(args, "-preset", hwEncPreset)
	}
	args = append(args, hwEncExtra...)
	return hwEncName, "", args
}

// probeHardwareEncoder 探测一次可用的硬件 H.264 编码器。
// 两步过滤:
//  1. ffmpeg -encoders 预筛:确认编码器被编译进该 ffmpeg(便宜,一次调用);
//  2. 对每个通过预筛的候选做一次真实编码测试(prepHWEncoderTest),确认 GPU/驱动真的可用——
//     因为 -encoders 只能证明「编译进去了」,不能证明「这台机器能跑」。
//
// 任一候选测试通过即选中并缓存;全部失败则保持 libx264。结果在进程生命周期内缓存一次。
func probeHardwareEncoder(ff string) {
	hwEncOnce.Do(func() {
		if ff == "" {
			return
		}
		hwEncProbed = true
		available := listedEncoders(ff)
		for _, cand := range hwEncoderCandidates {
			if !available[cand.probeID] {
				continue
			}
			if hwEncoderWorks(ff, cand) {
				hwEncName = cand.name
				hwEncPreset = cand.preset
				hwEncExtra = cand.extra
				log.Printf("转码使用硬件编码器 %s(探测通过)", cand.name)
				return
			}
			log.Printf("硬件编码器 %s 预筛通过但编码测试失败,跳过", cand.name)
		}
		log.Printf("未探测到可用硬件编码器,转码使用 libx264(CPU)")
	})
}

// listedEncoders 跑一次 ffmpeg -encoders,返回输出中出现过的编码器名集合。
// 解析失败返回空集合(此时所有候选都被跳过,安全回退 libx264)。
func listedEncoders(ff string) map[string]bool {
	out, err := exec.Command(ff, "-hide_banner", "-encoders").CombinedOutput()
	if err != nil {
		return nil
	}
	re := encodersLineRe
	set := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		if m := re.FindStringSubmatch(line); m != nil {
			set[m[1]] = true
		}
	}
	return set
}

// hwEncoderWorks 对候选编码器做一次极小的真实编码,确认 GPU/驱动可用。
// 用 lavfi 生成 64x64 黑帧,编码 1 帧到 null muxer;成功(退出码 0)即视为可用。
func hwEncoderWorks(ff string, cand hwEncoder) bool {
	args := []string{"-hide_banner", "-v", "error", "-nostdin",
		"-f", "lavfi", "-i", "color=black:s=64x64:d=0.1",
		"-frames:v", "1",
		"-c:v", cand.name,
	}
	if cand.preset != "" {
		args = append(args, "-preset", cand.preset)
	}
	args = append(args, cand.extra...)
	args = append(args, "-f", "null", "-")
	cmd := exec.Command(ff, args...)
	cmd.Stdout = nil
	cmd.Stderr = nil
	// 硬件初始化失败会立刻退出,给个宽松超时防极端情况挂死。
	if err := cmd.Start(); err != nil {
		return false
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		return err == nil
	case <-time.After(10 * time.Second):
		_ = cmd.Process.Kill()
		return false
	}
}

// markEncoderBroken 运行期把某个硬件编码器拉黑(首次真实转码失败时调用),
// 使本次进程内后续转码回退到 libx264,避免每个请求都撞同一个坏编码器。
// 返回 true 表示这次拉黑后确实切换到了 libx264(调用方据此重试)。
func markEncoderBroken(name string) bool {
	hwEncBrokenMu.Lock()
	defer hwEncBrokenMu.Unlock()
	if name == "" || name == "libx264" || hwEncBroken[name] {
		return false
	}
	hwEncBroken[name] = true
	if hwEncName == name {
		hwEncName = ""
		hwEncPreset = ""
		hwEncExtra = nil
		log.Printf("硬件编码器 %s 运行期失败,本次进程回退 libx264(CPU)", name)
		return true
	}
	return false
}

// currentEncoderName 返回当前选中的视频编码器名(诊断/测试用)。
func currentEncoderName() string {
	if hwEncName == "" {
		return "libx264"
	}
	return hwEncName
}
