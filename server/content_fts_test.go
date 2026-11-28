package main

import (
	"testing"
)

// 正文检索:FTS5(≥3 字符)与 LIKE(<3 字符)两条路径都要正确,且触发器同步更新。
func TestContentSearchFTS(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatalf("OpenIndex: %v", err)
	}
	defer ix.Close()

	ins := func(lib, path, text string) {
		t.Helper()
		if _, err := ix.db.Exec(`INSERT INTO content(lib_id,path,mtime,size,text,indexed_at) VALUES(?,?,?,?,?,?)`,
			lib, path, 1, int64(len(text)), text, 1); err != nil {
			t.Fatalf("insert content: %v", err)
		}
	}
	ins("lib1", "/a.txt", "这是一个关于照片备份的说明文档 hello world")
	ins("lib1", "/b.txt", "完全无关的内容")
	ins("lib2", "/c.txt", "另一个照片整理任务")

	hits := func(q, lib string) []string {
		t.Helper()
		r, err := ix.SearchContent(q, lib, 50)
		if err != nil {
			t.Fatalf("SearchContent(%q,%q): %v", q, lib, err)
		}
		out := []string{}
		for _, h := range r.Hits {
			out = append(out, h.Path)
		}
		return out
	}

	// 3 字符中文子串 → FTS 命中 /a.txt
	if got := hits("照片备份", ""); len(got) != 1 || got[0] != "/a.txt" {
		t.Fatalf("照片备份 hits = %v, want [/a.txt]", got)
	}
	// 2 字符中文 → 回退 LIKE,命中 /a.txt + /c.txt
	if got := hits("照片", ""); len(got) != 2 {
		t.Fatalf("照片 hits = %v, want 2 条", got)
	}
	// 英文子串
	if got := hits("hello", ""); len(got) != 1 || got[0] != "/a.txt" {
		t.Fatalf("hello hits = %v", got)
	}
	// 存储库过滤
	if got := hits("照片", "lib2"); len(got) != 1 || got[0] != "/c.txt" {
		t.Fatalf("lib2 过滤 hits = %v, want [/c.txt]", got)
	}
	// 删除触发器应同步移除 FTS 条目
	if _, err := ix.db.Exec(`DELETE FROM content WHERE lib_id='lib1' AND path='/a.txt'`); err != nil {
		t.Fatal(err)
	}
	if got := hits("照片", ""); len(got) != 1 || got[0] != "/c.txt" {
		t.Fatalf("删除后 hits = %v, want [/c.txt]", got)
	}
}
