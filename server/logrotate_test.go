package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// 日志轮转:超过上限后旧文件按 .1/.2 备份,数量不超过 backups,单文件不超过 max。
func TestRotatingFileRotates(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "linnas.log")
	const max = 10
	const backups = 2
	r, err := newRotatingFile(path, max, backups)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 25; i++ {
		if _, err := r.Write([]byte("0123456789")); err != nil { // 每次 10 字节,写满即轮转
			t.Fatal(err)
		}
	}
	_ = r.Close()

	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(ents) > 1+backups {
		t.Fatalf("轮转后文件数 = %d, 超过 1+backups=%d: %v", len(ents), 1+backups, names(ents))
	}
	for _, e := range ents {
		if !strings.HasPrefix(e.Name(), "linnas.log") {
			t.Fatalf("出现了意外文件: %s", e.Name())
		}
		info, _ := e.Info()
		if info.Size() > max {
			t.Fatalf("%s 大小 %d 超过上限 %d", e.Name(), info.Size(), max)
		}
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("当前日志文件不存在: %v", err)
	}
}

func names(ents []os.DirEntry) []string {
	out := make([]string, len(ents))
	for i, e := range ents {
		out[i] = e.Name()
	}
	return out
}
