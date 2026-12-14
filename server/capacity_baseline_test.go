package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"
)

// 容量基线:设置 LINNAS_CAPACITY_FILES 可模拟大库(默认 5000,验收用 245000)。
// 用法: go test -run '^$' -bench 'BenchmarkCapacity' -benchtime=1x .
func capacityFileCount() int {
	if n, err := strconv.Atoi(os.Getenv("LINNAS_CAPACITY_FILES")); err == nil && n > 0 {
		return n
	}
	return 5000
}

func makeCapacityLibrary(b *testing.B) (*Index, *Config, Library, string) {
	b.Helper()
	dir := b.TempDir()
	dataDir := filepath.Join(dir, "data")
	root := filepath.Join(dir, "lib")
	if err := os.MkdirAll(root, 0o755); err != nil {
		b.Fatal(err)
	}
	n := capacityFileCount()
	for i := 0; i < n; i++ {
		p := filepath.Join(root, fmt.Sprintf("dir%03d", i%128), fmt.Sprintf("file%06d.txt", i))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			b.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("linnas capacity baseline"), 0o644); err != nil {
			b.Fatal(err)
		}
	}
	ix, err := OpenIndex(dataDir)
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { _ = ix.Close() })
	return ix, &Config{}, Library{ID: "lib1", Name: "capacity", Path: root, Enabled: true}, dataDir
}

func BenchmarkCapacityScanLib(b *testing.B) {
	ix, cfg, lib, _ := makeCapacityLibrary(b)
	n := capacityFileCount()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := ix.scanLib(cfg, lib, ""); err != nil {
			b.Fatal(err)
		}
	}
	b.ReportMetric(float64(n)*float64(b.N)/b.Elapsed().Seconds(), "files/s")
}

func BenchmarkCapacityReconcileLib(b *testing.B) {
	ix, cfg, lib, _ := makeCapacityLibrary(b)
	if err := ix.scanLib(cfg, lib, ""); err != nil {
		b.Fatal(err)
	}
	n := capacityFileCount()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if err := ix.ReconcileLib(cfg, lib); err != nil {
			b.Fatal(err)
		}
	}
	b.ReportMetric(float64(n)*float64(b.N)/b.Elapsed().Seconds(), "files/s")
}

// 容量基线回归:索引后 WAL checkpoint 可截断,搜索分页稳定且不返回超量结果。
func TestCapacityBaselineCheckpointAndPaging(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "lib")
	if err := os.MkdirAll(root, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 500; i++ {
		p := filepath.Join(root, fmt.Sprintf("f%04d.txt", i))
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	ix, err := OpenIndex(filepath.Join(dir, "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	cfg := &Config{}
	lib := Library{ID: "lib1", Name: "capacity", Path: root, Enabled: true}
	if err := ix.scanLib(cfg, lib, ""); err != nil {
		t.Fatal(err)
	}
	if got := ix.Stats()["other"]; got != 500 {
		t.Fatalf("索引条数 = %d, want 500", got)
	}
	var busy, checkpointed, logTotal int
	err = ix.db.QueryRow(`PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &checkpointed, &logTotal)
	if err != nil {
		t.Fatal(err)
	}
	if busy != 0 {
		t.Fatalf("WAL checkpoint 被阻塞: busy=%d", busy)
	}
	hits, err := ix.Search("f00", "lib1", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(hits) == 0 || len(hits) > 10 {
		t.Fatalf("分页返回 %d 条,应在 1..10", len(hits))
	}
	start := time.Now()
	if _, err := ix.Search("f00", "lib1", 500); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("500 结果搜索耗时超过 5s,存在长尾卡顿")
	}
}
