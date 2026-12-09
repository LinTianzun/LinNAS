//go:build !windows

package main

// logicalDrives has no drive-letter concept outside Windows; return an empty
// (non-nil, same JSON shape as the Windows path) list.
func logicalDrives() []map[string]any {
	return []map[string]any{}
}
