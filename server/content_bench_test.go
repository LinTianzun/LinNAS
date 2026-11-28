package main

import (
	"fmt"
	"testing"
)

// 正文搜索基准:量化 FTS5(≥3 字符)与 LIKE(<3 字符)两条路径的耗时基线。
// 用法: go test -run '^$' -bench 'BenchmarkSearchContent' -benchtime=200x .
func benchSeedIndex(b *testing.B, n int) *Index {
	b.Helper()
	ix, err := OpenIndex(b.TempDir())
	if err != nil {
		b.Fatalf("OpenIndex: %v", err)
	}
	tx, err := ix.db.Begin()
	if err != nil {
		b.Fatal(err)
	}
	stmt, err := tx.Prepare(`INSERT INTO content(lib_id,path,mtime,size,text,indexed_at) VALUES(?,?,?,?,?,?)`)
	if err != nil {
		b.Fatal(err)
	}
	for i := 0; i < n; i++ {
		text := fmt.Sprintf("这是第 %d 号文档，内容关于照片备份、视频整理与资料归档；批次 %d。", i, i%20)
		if _, err := stmt.Exec("lib1", fmt.Sprintf("/docs/file-%d.txt", i), 1, int64(len(text)), text, 1); err != nil {
			b.Fatal(err)
		}
	}
	_ = stmt.Close()
	if err := tx.Commit(); err != nil {
		b.Fatal(err)
	}
	return ix
}

func BenchmarkSearchContentFTS(b *testing.B) {
	ix := benchSeedIndex(b, 2000)
	defer ix.Close()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := ix.SearchContent("照片备份", "", 50); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkSearchContentShortLike(b *testing.B) {
	ix := benchSeedIndex(b, 2000)
	defer ix.Close()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := ix.SearchContent("照片", "", 50); err != nil {
			b.Fatal(err)
		}
	}
}
