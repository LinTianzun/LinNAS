//go:build windows

package main

import (
	"syscall"
	"unsafe"
)

var (
	procGetLogicalDrives = modkernel32.NewProc("GetLogicalDrives")
	procGetDriveTypeW    = modkernel32.NewProc("GetDriveTypeW")
)

// logicalDrives lists usable Windows drive roots.
func logicalDrives() []map[string]any {
	out := []map[string]any{}
	mask, _, _ := procGetLogicalDrives.Call()
	for i := 0; i < 26; i++ {
		if mask&(1<<uint(i)) == 0 {
			continue
		}
		letter := string(rune('A'+i)) + ":\\"
		lp, err := syscall.UTF16PtrFromString(letter)
		if err != nil {
			continue
		}
		t, _, _ := procGetDriveTypeW.Call(uintptr(unsafe.Pointer(lp)))
		typ := "unknown"
		switch t {
		case 2:
			typ = "removable"
		case 3:
			typ = "fixed"
		case 4:
			typ = "network"
		case 5:
			typ = "cdrom"
		case 6:
			typ = "ramdisk"
		}
		if typ == "cdrom" || typ == "unknown" {
			continue
		}
		m := map[string]any{"letter": letter, "name": letter, "type": typ}
		if free, total, derr := diskUsage(letter); derr == nil {
			m["freeMB"] = free / 1e6
			m["totalMB"] = total / 1e6
		}
		out = append(out, m)
	}
	return out
}
