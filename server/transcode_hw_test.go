package main

import (
	"strings"
	"testing"
)

// listedEncoders 应能从 ffmpeg -encoders 输出中解析出编码器名。
// 用一段真实的 ffmpeg 输出(截断)验证正则,不依赖本机是否装了 ffmpeg。
func TestListedEncodersParsesOutput(t *testing.T) {
	// 无法直接注入输出(listedEncoders 内部跑 ffmpeg),改为验证正则逻辑:
	// 复刻 listedEncoders 的解析,喂入典型输出行。
	out := "" +
		" V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n" +
		" V..... h264_qsv             H.264 (Intel Quick Sync Video acceleration) (codec h264)\n" +
		" V....D h264_amf             AMD AMF H.264 Encoder (codec h264)\n" +
		" V....D h264_mf              H264 via MediaFoundation (codec h264)\n" +
		" V....D libx264              libx264 H.264 (codec h264)\n"
	re := encodersLineRe
	got := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		if m := re.FindStringSubmatch(line); m != nil {
			got[m[1]] = true
		}
	}
	for _, want := range []string{"h264_nvenc", "h264_qsv", "h264_amf", "h264_mf", "libx264"} {
		if !got[want] {
			t.Errorf("解析结果缺少 %s: got %v", want, got)
		}
	}
	if got["nvenc_blah"] {
		t.Errorf("不应解析出不存在的编码器")
	}
}

// encoderArgs 在未探测到硬件编码器时应回退 libx264 + veryfast + zerolatency。
func TestEncoderArgsFallsBackToLibx264(t *testing.T) {
	// 临时清空选中编码器,模拟「无可用硬件编码器」。
	oldName, oldPreset, oldExtra := hwEncName, hwEncPreset, hwEncExtra
	defer func() { hwEncName, hwEncPreset, hwEncExtra = oldName, oldPreset, oldExtra }()
	hwEncName, hwEncPreset, hwEncExtra = "", "", nil

	codec, preset, extra := encoderArgs()
	if codec != "libx264" {
		t.Fatalf("codec = %q, want libx264", codec)
	}
	if preset != "veryfast" {
		t.Fatalf("preset = %q, want veryfast", preset)
	}
	if strings.Join(extra, " ") != "-tune zerolatency" {
		t.Fatalf("extra = %v, want [-tune zerolatency]", extra)
	}
}

// encoderArgs 在选中硬件编码器时应返回该编码器及其 preset/额外参数。
func TestEncoderArgsUsesHardwareEncoder(t *testing.T) {
	oldName, oldPreset, oldExtra := hwEncName, hwEncPreset, hwEncExtra
	defer func() { hwEncName, hwEncPreset, hwEncExtra = oldName, oldPreset, oldExtra }()
	hwEncName, hwEncPreset, hwEncExtra = "h264_nvenc", "p1", []string{"-tune", "ull", "-rc", "vbr"}

	codec, preset, extra := encoderArgs()
	if codec != "h264_nvenc" {
		t.Fatalf("codec = %q, want h264_nvenc", codec)
	}
	if preset != "" {
		t.Fatalf("硬件编码器 preset 应并入 extra 返回空, got %q", preset)
	}
	joined := strings.Join(extra, " ")
	if !strings.Contains(joined, "-preset p1") || !strings.Contains(joined, "-tune ull") {
		t.Fatalf("extra 应含 -preset p1 与 -tune ull, got %v", extra)
	}
}

// markEncoderBroken 应把选中的硬件编码器拉黑并回退 libx264,且重复拉黑返回 false。
func TestMarkEncoderBrokenFallsBackAndDedupes(t *testing.T) {
	oldName, oldPreset, oldExtra := hwEncName, hwEncPreset, hwEncExtra
	defer func() { hwEncName, hwEncPreset, hwEncExtra = oldName, oldPreset, oldExtra }()
	hwEncBrokenMu.Lock()
	hwEncBroken = map[string]bool{}
	hwEncBrokenMu.Unlock()
	defer func() {
		hwEncBrokenMu.Lock()
		hwEncBroken = map[string]bool{}
		hwEncBrokenMu.Unlock()
	}()
	hwEncName, hwEncPreset, hwEncExtra = "h264_qsv", "veryfast", nil

	if !markEncoderBroken("h264_qsv") {
		t.Fatal("首次拉黑应返回 true(切换到 libx264)")
	}
	if hwEncName != "" {
		t.Fatalf("拉黑后 hwEncName = %q, want 空(libx264)", hwEncName)
	}
	if markEncoderBroken("h264_qsv") {
		t.Fatal("重复拉黑应返回 false")
	}
	// libx264 不应被拉黑
	if markEncoderBroken("libx264") {
		t.Fatal("libx264 不应被拉黑")
	}
}

// hwEncoderCandidates 应非空且每个候选都有 name/probeID。
func TestHWEncoderCandidatesWellFormed(t *testing.T) {
	if len(hwEncoderCandidates) == 0 {
		t.Fatal("硬件编码器候选不应为空")
	}
	seen := map[string]bool{}
	for _, c := range hwEncoderCandidates {
		if c.name == "" || c.probeID == "" {
			t.Fatalf("候选 %+v 缺少 name/probeID", c)
		}
		if seen[c.name] {
			t.Fatalf("候选编码器名重复: %s", c.name)
		}
		seen[c.name] = true
	}
	// 首选应为 NVENC(最常见且成熟)
	if hwEncoderCandidates[0].name != "h264_nvenc" {
		t.Fatalf("首选硬件编码器应为 h264_nvenc, got %s", hwEncoderCandidates[0].name)
	}
}
