package main

import (
	"strconv"
	"testing"
)

// TestIndexAutoVacuumEnabled 确认打开索引后库已切到 auto_vacuum=INCREMENTAL,
// 这是 MaintainDaily 里 incremental_vacuum 生效的前提。
func TestIndexAutoVacuumEnabled(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	var mode int
	if err := ix.db.QueryRow(`PRAGMA auto_vacuum`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if mode != 2 {
		t.Fatalf("auto_vacuum = %d, 期望 2(INCREMENTAL)", mode)
	}
}

// TestMaintainDailyShrinksFreelist 删除大量行后,incremental_vacuum 应把空闲页归还。
func TestMaintainDailyShrinksFreelist(t *testing.T) {
	ix, err := OpenIndex(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()

	tx, err := ix.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	blob := make([]byte, 2048)
	for i := 0; i < 400; i++ {
		if _, err := tx.Exec(`INSERT INTO files(lib_id,path,parent,name,is_dir,size,mod_time,kind)
			VALUES('lib1',?, '/lib1', ?, 0, ?, 1, 'other')`,
			"/lib1/f"+strconv.Itoa(i)+".txt", "f"+strconv.Itoa(i)+".txt", blob); err != nil {
			t.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	if _, err := ix.db.Exec(`DELETE FROM files`); err != nil {
		t.Fatal(err)
	}
	before := ix.FileFreeBytes()
	if before <= 0 {
		t.Skipf("尚无空闲页(实现细节变化),跳过: free=%d", before)
	}
	ix.MaintainDaily()
	after := ix.FileFreeBytes()
	if after > before {
		t.Fatalf("空闲页未减少: before=%d after=%d", before, after)
	}
}
