package main

import (
	"bytes"
	"io"
	"testing"
)

// TestTranscodeCopyBufPoolSize 验证转码流缓冲池返回 512 KiB 的缓冲,
// 且 Get/Put 循环复用同一块内存(不每次重新分配)。
func TestTranscodeCopyBufPoolSize(t *testing.T) {
	buf := transcodeCopyBuf.Get().(*[]byte)
	if len(*buf) != 512<<10 {
		t.Fatalf("转码缓冲大小应为 512 KiB,实际 %d", len(*buf))
	}
	transcodeCopyBuf.Put(buf)

	// 归还后再取,应拿到同一底层数组(Pool 复用)。
	buf2 := transcodeCopyBuf.Get().(*[]byte)
	if &(*buf)[0] != &(*buf2)[0] {
		t.Fatalf("缓冲池未复用同一底层数组")
	}
	transcodeCopyBuf.Put(buf2)
}

// TestFlushWriterBufferedCopy 验证用大缓冲经 flushWriter 拷贝时,
// 输出与一次性 io.Copy 完全一致,且每一批写入都触发了 Flush。
func TestFlushWriterBufferedCopy(t *testing.T) {
	// 构造比 512 KiB 缓冲更大的输入,确保至少跨多批写入。
	payload := bytes.Repeat([]byte("0123456789abcdef"), (512<<10)/16*2+7) // 约 1 MiB + 余数
	var out bytes.Buffer
	flushes := 0
	fw := &flushWriter{w: &out, f: flushFunc(func() { flushes++ })}

	// plainReader 故意不实现 io.WriterTo,模拟 ffmpeg 的 stdout 管道:
	// 否则 io.CopyBuffer 会委托给 bytes.Reader.WriteTo 一次性写出、绕过缓冲。
	src := struct{ io.Reader }{bytes.NewReader(payload)}

	buf := transcodeCopyBuf.Get().(*[]byte)
	n, err := io.CopyBuffer(fw, src, *buf)
	transcodeCopyBuf.Put(buf)
	if err != nil {
		t.Fatalf("CopyBuffer 出错: %v", err)
	}
	if n != int64(len(payload)) {
		t.Fatalf("拷贝字节数不符: got %d want %d", n, len(payload))
	}
	if !bytes.Equal(out.Bytes(), payload) {
		t.Fatalf("拷贝输出与输入不一致")
	}
	// 大于一个缓冲的输入应触发多次 Flush(每批一次)。
	if flushes < 2 {
		t.Fatalf("跨多批写入应触发多次 Flush,实际 %d", flushes)
	}
}

// flushFunc 把函数适配成 http.Flusher。
type flushFunc func()

func (f flushFunc) Flush() { f() }
