package main

import (
	"strings"
	"testing"
)

// TestSearchNamePaths 覆盖文件名检索的两条路径:FTS(≥3 字符)与 LIKE(<3 字符),
// 并确认结果顺序、库过滤、删除同步都与旧实现一致。
func TestSearchNamePaths(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatalf("OpenIndex: %v", err)
	}
	defer ix.Close()

	add := func(lib, path, name, kind string, isDir int) {
		t.Helper()
		if _, err := ix.db.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind)
			VALUES(?,?,?,?,?,?,?,?)`, lib, path, DirVirtual(path), name, isDir, 100, 1, kind); err != nil {
			t.Fatalf("insert files: %v", err)
		}
	}
	add("lib1", "/lib1/照片备份.zip", "照片备份.zip", "other", 0)
	add("lib1", "/lib1/旅行照片.mp4", "旅行照片.mp4", "video", 0)
	add("lib1", "/lib1/照片", "照片", "dir", 1)
	add("lib1", "/lib1/report.pdf", "report.pdf", "other", 0)
	add("lib2", "/lib2/照片归档", "照片归档", "dir", 1)

	names := func(q, lib string) []string {
		t.Helper()
		hits, err := ix.Search(q, lib, 50)
		if err != nil {
			t.Fatalf("Search(%q,%q): %v", q, lib, err)
		}
		out := []string{}
		for _, h := range hits {
			out = append(out, h.Name)
		}
		return out
	}

	// ≥3 字符中文 → FTS;视频排在其它类型前;目录不被返回。
	got := names("照片备份", "")
	if len(got) != 1 || got[0] != "照片备份.zip" {
		t.Fatalf("照片备份 = %v", got)
	}
	got = names("旅行照片", "")
	if len(got) != 1 || got[0] != "旅行照片.mp4" {
		t.Fatalf("旅行照片 = %v", got)
	}
	// 2 字符中文 → LIKE 回退,命中两个库里的文件,排除目录。
	got = names("照片", "")
	if len(got) != 2 || got[0] != "旅行照片.mp4" || got[1] != "照片备份.zip" {
		t.Fatalf("照片 = %v, want [旅行照片.mp4 照片备份.zip]", got)
	}
	// 库过滤
	got = names("照片", "lib1")
	if len(got) != 2 {
		t.Fatalf("lib1 照片 = %v", got)
	}
	// 英文子串(≥3)走 FTS
	got = names("epor", "")
	if len(got) != 1 || got[0] != "report.pdf" {
		t.Fatalf("epor = %v", got)
	}
	// 大小写不敏感
	if got := names("REPORT", ""); len(got) != 1 {
		t.Fatalf("REPORT = %v, want report.pdf", got)
	}
	// LIKE 通配符必须被转义,不能变成「匹配任意」
	if got := names("%", ""); len(got) != 0 {
		t.Fatalf("%% 被当成通配符: %v", got)
	}
	if got := names("_", ""); len(got) != 0 {
		t.Fatalf("_ 被当成通配符: %v", got)
	}

	// 重命名(UPDATE name)后 FTS 跟随更新
	if _, err := ix.db.Exec(`UPDATE files SET name = '旅行相册.mp4' WHERE path = '/lib1/旅行照片.mp4'`); err != nil {
		t.Fatal(err)
	}
	if got := names("旅行照片", ""); len(got) != 0 {
		t.Fatalf("旧文件名仍有 FTS 命中: %v", got)
	}
	if got := names("旅行相册", ""); len(got) != 1 || got[0] != "旅行相册.mp4" {
		t.Fatalf("新文件名未进 FTS: %v", got)
	}

	// 删除后 FTS 同步
	if _, err := ix.db.Exec(`DELETE FROM files WHERE path = '/lib1/旅行照片.mp4'`); err != nil {
		t.Fatal(err)
	}
	if got := names("旅行相册", ""); len(got) != 0 {
		t.Fatalf("删除后仍有命中: %v", got)
	}
}

// TestSearchNameFTSFallsBackOnError 虚拟表缺失时应静默回退 LIKE,而不是报错。
func TestSearchNameFTSFallsBackOnError(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	if _, err := ix.db.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind)
		VALUES('lib1','/lib1/abc.txt','/lib1','abc.txt',0,1,1,'other')`); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.db.Exec(`DROP TABLE files_fts`); err != nil {
		t.Fatal(err)
	}
	hits, err := ix.Search("abc.txt", "", 10)
	if err != nil {
		t.Fatalf("FTS 缺失时 Search 应回退而非报错: %v", err)
	}
	if len(hits) != 1 {
		t.Fatalf("回退路径命中 %d 条,期望 1", len(hits))
	}
}

// TestEnsureSearchIndexesBackfills 老库(有 files 行、无版本标记)启动时应回填。
func TestEnsureSearchIndexesBackfills(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	if _, err := ix.db.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind)
		VALUES('lib1','/lib1/needle.txt','/lib1','needle.txt',0,1,1,'other')`); err != nil {
		t.Fatal(err)
	}
	// 清空 FTS,模拟「索引建立于 FTS 特性之前」的老库。
	if _, err := ix.db.Exec(`INSERT INTO files_fts(files_fts) VALUES('delete-all')`); err != nil {
		t.Fatal(err)
	}
	ix.ensureSearchIndexes()
	var n int
	if err := ix.db.QueryRow(`SELECT count(*) FROM files_fts WHERE files_fts MATCH '"needle"'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("回填后 FTS 命中 %d, 期望 1", n)
	}
}

// TestSearchEmptyQuery 空查询返回空结果,不触发任何扫描。
func TestSearchEmptyQuery(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	for _, q := range []string{"", "   ", "\n\t"} {
		hits, err := ix.Search(q, "", 10)
		if err != nil {
			t.Fatalf("Search(%q) 报错: %v", q, err)
		}
		if len(hits) != 0 {
			t.Fatalf("Search(%q) = %v, 期望空", q, hits)
		}
	}
}

// TestSearchLimitClamp 限制外部传入的 limit,避免一次拉全库。
func TestSearchLimitClamp(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	for i := 0; i < 30; i++ {
		if _, err := ix.db.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind)
			VALUES('lib1',?,'/lib1',?,0,1,1,'other')`,
			"/lib1/bulk"+strings.Repeat("x", i)+".txt", "bulk"+strings.Repeat("x", i)+".txt"); err != nil {
			t.Fatal(err)
		}
	}
	hits, err := ix.Search("bulk", "", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) != 3 {
		t.Fatalf("limit=3 返回 %d 条", len(hits))
	}
}

// TestSearchScopeTypes 覆盖契约 §1 的 type=file|dir|all:
// 缺省(不传 type)仍只返回文件(向后兼容老客户端),dir 只返回文件夹,
// all 两者都返回,且文件夹条目的 isDir/kind/size 按契约归一化。
func TestSearchScopeTypes(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatalf("OpenIndex: %v", err)
	}
	defer ix.Close()

	add := func(lib, vpath, name, kind string, isDir int) {
		t.Helper()
		if _, err := ix.db.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind)
			VALUES(?,?,?,?,?,?,?,?)`, lib, vpath, DirVirtual(vpath), name, isDir, 100, 1, kind); err != nil {
			t.Fatalf("insert files: %v", err)
		}
	}
	// 「相册备份」既是文件夹名,也是文件名的一部分,同一个查询能同时命中两者。
	add("lib1", "/lib1/相册备份", "相册备份", "dir", 1)
	add("lib1", "/lib1/相册备份.zip", "相册备份.zip", "other", 0)
	add("lib1", "/lib1/相册视频.mp4", "相册视频.mp4", "video", 0)

	search := func(q string, scope searchScope) []IndexHit {
		t.Helper()
		hits, err := ix.Search(q, "", 50, scope)
		if err != nil {
			t.Fatalf("Search(%q, scope=%s): %v", q, scope, err)
		}
		return hits
	}
	names := func(hits []IndexHit) []string {
		out := []string{}
		for _, h := range hits {
			out = append(out, h.Name)
		}
		return out
	}

	// 1) type=file:只有文件,文件夹不出现(≥3 字符走 FTS)。
	fileHits := search("相册备份", scopeFile)
	if got := names(fileHits); len(got) != 1 || got[0] != "相册备份.zip" {
		t.Fatalf("scope=file 应只返回文件, got %v", got)
	}

	// 2) type=dir:只有文件夹,且 isDir/kind/size 按契约归一化。
	dirHits := search("相册备份", scopeDir)
	if got := names(dirHits); len(got) != 1 || got[0] != "相册备份" {
		t.Fatalf("scope=dir 应只返回文件夹, got %v", got)
	}
	d := dirHits[0]
	if !d.IsDir || d.Kind != "dir" || d.Size != 0 {
		t.Fatalf("文件夹条目应 isDir=true kind=dir size=0, got %+v", d)
	}

	// 3) type=all:两者都有,且文件夹排在前面(is_dir DESC)。
	allHits := search("相册备份", scopeAll)
	gotAll := names(allHits)
	if len(gotAll) != 2 || gotAll[0] != "相册备份" || gotAll[1] != "相册备份.zip" {
		t.Fatalf("scope=all 应返回文件夹+文件且文件夹在前, got %v", gotAll)
	}
	// 文件条目的 isDir 必须是 false,不能被目录标记污染。
	if allHits[1].IsDir {
		t.Fatalf("文件条目不应带 isDir: %+v", allHits[1])
	}

	// 4) 缺省 scope(不传参数)= 只返回文件,保持旧行为不变。
	defaultHits, err := ix.Search("相册备份", "", 50)
	if err != nil {
		t.Fatalf("Search 缺省 scope: %v", err)
	}
	if got := names(defaultHits); len(got) != 1 || got[0] != "相册备份.zip" {
		t.Fatalf("缺省 scope 应只返回文件(向后兼容), got %v", got)
	}

	// 5) 短查询(<3 字符)走 LIKE 回退路径,scope 语义必须与 FTS 路径一致。
	likeDir := search("相册", scopeDir)
	if got := names(likeDir); len(got) != 1 || got[0] != "相册备份" {
		t.Fatalf("LIKE 路径 scope=dir 应只返回文件夹, got %v", got)
	}
	likeAll := search("相册", scopeAll)
	if got := names(likeAll); len(got) != 3 {
		t.Fatalf("LIKE 路径 scope=all 应返回 3 条, got %v", got)
	}
	likeFile := search("相册", scopeFile)
	if got := names(likeFile); len(got) != 2 {
		t.Fatalf("LIKE 路径 scope=file 应返回 2 条文件, got %v", got)
	}
	// 文件夹仍排在最前。
	if !likeAll[0].IsDir || likeAll[0].Name != "相册备份" {
		t.Fatalf("LIKE 路径 scope=all 文件夹应排最前, got %+v", likeAll[0])
	}
}

// TestParseSearchScope 未知/空/大小写混写的 type 一律按「只搜文件」处理,
// 保证老客户端不带参数时的行为不变。
func TestParseSearchScope(t *testing.T) {
	cases := map[string]searchScope{
		"":     scopeFile,
		"file": scopeFile,
		"FILE": scopeFile,
		"dir":  scopeDir,
		" Dir": scopeDir,
		"all":  scopeAll,
		"ALL":  scopeAll,
		"xxx":  scopeFile, // 未知值退回默认,不报错
	}
	for in, want := range cases {
		if got := parseSearchScope(in); got != want {
			t.Fatalf("parseSearchScope(%q) = %q, want %q", in, got, want)
		}
	}
}
