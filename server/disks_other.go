//go:build !windows

package main

import (
	"errors"
	"net/http"
)

// errNotWindows marks APIs that are only implemented on Windows.
var errNotWindows = errors.New("该功能仅在 Windows 上可用")

// diskUsage is implemented on Windows via GetDiskFreeSpaceExW (see disks.go).
// On other platforms it returns an error; callers already treat errors as
// "unknown capacity" and skip the entry.
func diskUsage(dir string) (free uint64, total uint64, err error) {
	return 0, 0, errNotWindows
}

// handleDisks reports free/total space of each registered library root.
// Windows-only implementation lives in disks.go.
func (s *Server) handleDisks(w http.ResponseWriter, r *http.Request) {
	writeErr(w, http.StatusNotImplemented, "磁盘容量查询仅在 Windows 上可用")
}
