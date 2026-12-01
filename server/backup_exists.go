package main

import (
	"net/http"
	"strings"
)

// handleBackupExists POST /api/backup/exists
// 请求 {dir, items:[{name,size}]},返回 {existing:[bool]}。
// 用于相册备份去重:若备份目录(含子目录)已有同名同大小文件,客户端直接跳过,
// 避免用户把照片整理进子目录后又被重新备份一份。
func (s *Server) handleBackupExists(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Dir   string           `json:"dir"`
		Items []BackupNameSize `json:"items"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	dir := strings.TrimSpace(req.Dir)
	if dir == "" || len(req.Items) == 0 || len(req.Items) > 200 {
		writeErr(w, http.StatusBadRequest, "参数无效")
		return
	}
	lib, _, err := s.cfg.Resolve(dir)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	existing := make([]bool, len(req.Items))
	if s.index != nil {
		existing = s.index.FindBackupMatches(lib.ID, dir, req.Items)
	}
	writeJSON(w, http.StatusOK, map[string]any{"existing": existing})
}
