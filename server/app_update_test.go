package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCompareVersion(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"1.8.0", "1.8.0", 0},
		{"1.8.0", "1.7.0", 1},
		{"1.7.0", "1.8.0", -1},
		{"1.10.0", "1.9.9", 1},
		{"2.0", "1.99.99", 1},
		{"1.8", "1.8.0", 0},
		{"1.8.1", "1.8", 1},
	}
	for _, c := range cases {
		if got := compareVersion(c.a, c.b); got != c.want {
			t.Errorf("compareVersion(%q,%q)=%d want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestVersionFromAPKName(t *testing.T) {
	cases := []struct {
		name string
		want string
	}{
		{"linNas-1.8.0-debug.apk", "1.8.0"},
		{"linNas-1.7.0-debug.apk", "1.7.0"},
		{"linNas-1.10.2-debug.apk", "1.10.2"},
		{"weird.apk", ""},
	}
	for _, c := range cases {
		if got := versionFromAPKName(c.name); got != c.want {
			t.Errorf("versionFromAPKName(%q)=%q want %q", c.name, got, c.want)
		}
	}
}

// readAppVersion 是 /api/app/version 的数据来源:有 android-version.json 用它,
// 否则回退扫描 linNas-<版本>-*.apk;空目录返回 false(端点即 404)。
func TestReadAppVersionFromJSONThenAPKFallback(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "android-version.json"),
		[]byte(`{"versionName":"1.8.16","versionCode":25,"file":"linNas-1.8.16-debug.apk","notes":"n"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "linNas-1.8.16-debug.apk"), []byte("apk"), 0o644); err != nil {
		t.Fatal(err)
	}
	v, ok := readAppVersion(dir)
	if !ok || v.VersionName != "1.8.16" || v.VersionCode != 25 || v.File != "linNas-1.8.16-debug.apk" {
		t.Fatalf("readAppVersion(json)=%+v ok=%v", v, ok)
	}

	dir2 := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir2, "linNas-1.9.3-debug.apk"), []byte("apk"), 0o644); err != nil {
		t.Fatal(err)
	}
	v2, ok2 := readAppVersion(dir2)
	if !ok2 || v2.VersionName != "1.9.3" || v2.File != "linNas-1.9.3-debug.apk" {
		t.Fatalf("readAppVersion(apk fallback)=%+v ok=%v", v2, ok2)
	}

	if _, ok3 := readAppVersion(t.TempDir()); ok3 {
		t.Fatal("空目录不应返回版本信息")
	}
}
