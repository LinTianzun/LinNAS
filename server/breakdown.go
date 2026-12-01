package main

import (
	"log"
	"net/http"
	"sort"
	"strconv"
	"strings"
)

// ============================================================
//  空间构成:按顶层目录或文件类型聚合索引里的体积
//  目录聚合在 Go 侧完成——索引里的 path 是虚拟路径(/libN/...),
//  取库根后的第一段作为「顶层目录」,直接位于库根的文件并入「根目录文件」。
// ============================================================

// breakdownItem 是空间构成里的一项(顶层目录或文件类型)。
type breakdownItem struct {
	Key   string `json:"key"`
	Name  string `json:"name"`
	LibID string `json:"libId,omitempty"`
	Files int64  `json:"files"`
	Bytes int64  `json:"bytes"`
	// Dir 为 true 表示这是一个目录分组,前端据此决定是否显示「展开」箭头。
	Dir bool `json:"dir"`
}

type breakdownResp struct {
	Group      string          `json:"group"`
	Lib        string          `json:"lib"`
	Path       string          `json:"path"`
	TotalBytes int64           `json:"totalBytes"`
	TotalFiles int64           `json:"totalFiles"`
	Count      int             `json:"count"`
	Items      []breakdownItem `json:"items"`
}

var breakdownKindLabels = map[string]string{
	"video": "视频",
	"image": "图片",
	"audio": "音频",
	"other": "其他文件",
}

// handleStorageBreakdown GET /api/storage/breakdown?group=dir|kind&lib=&limit=
// 返回聚合后的体积与条目数,items 按体积降序;count 是聚合分组总数(可能大于返回条数)。
func (s *Server) handleStorageBreakdown(w http.ResponseWriter, r *http.Request) {
	if s.index == nil {
		writeErr(w, 503, "索引未启用")
		return
	}
	q := r.URL.Query()
	group := strings.TrimSpace(q.Get("group"))
	if group != "kind" {
		group = "dir"
	}
	libID := strings.TrimSpace(q.Get("lib"))
	// path 是二级下钻:传入某个目录的虚拟路径,只聚合它下面的直接子目录。
	basePath := strings.TrimSpace(q.Get("path"))
	if basePath != "" {
		basePath = strings.TrimRight(basePath, "/")
		if !strings.HasPrefix(basePath, "/") || strings.Contains(basePath, "..") {
			writeErr(w, 400, "路径不合法")
			return
		}
		parts := strings.SplitN(strings.TrimPrefix(basePath, "/"), "/", 2)
		owner := parts[0]
		if s.cfg.LibraryByID(owner) == nil {
			writeErr(w, 404, "存储库不存在")
			return
		}
		if libID != "" && libID != owner {
			writeErr(w, 400, "路径与存储库不匹配")
			return
		}
		libID = owner
	}
	limit := 12
	if v, err := strconv.Atoi(q.Get("limit")); err == nil && v > 0 {
		limit = v
	}
	if limit > 50 {
		limit = 50
	}
	if libID != "" && s.cfg.LibraryByID(libID) == nil {
		writeErr(w, 404, "存储库不存在")
		return
	}

	resp := breakdownResp{Group: group, Lib: libID, Path: basePath, Items: []breakdownItem{}}
	var err error
	if group == "kind" {
		if basePath != "" {
			// 类型维度不支持二级下钻,忽略 path 保持行为可预期。
			resp.Path = ""
		}
		err = s.breakdownByKind(&resp, libID)
	} else {
		err = s.breakdownByDir(&resp, libID, basePath)
	}
	if err != nil {
		log.Printf("空间构成:统计失败: %v", err)
		writeErr(w, 500, "统计失败: "+err.Error())
		return
	}

	sort.Slice(resp.Items, func(i, j int) bool {
		if resp.Items[i].Bytes != resp.Items[j].Bytes {
			return resp.Items[i].Bytes > resp.Items[j].Bytes
		}
		return resp.Items[i].Name < resp.Items[j].Name
	})
	resp.Count = len(resp.Items)
	if len(resp.Items) > limit {
		resp.Items = resp.Items[:limit]
	}
	writeJSON(w, 200, resp)
}

// breakdownByKind 按 kind 聚合(视频 / 图片 / 音频 / 其他),未知 kind 并入「其他文件」。
func (s *Server) breakdownByKind(resp *breakdownResp, libID string) error {
	sql := `SELECT kind, COUNT(*), COALESCE(SUM(size), 0) FROM files WHERE is_dir = 0`
	args := []any{}
	if libID != "" {
		sql += ` AND lib_id = ?`
		args = append(args, libID)
	}
	sql += ` GROUP BY kind`

	rows, err := s.index.db.Query(sql, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	agg := map[string]*breakdownItem{}
	for rows.Next() {
		var kind string
		var n, bytes int64
		if err := rows.Scan(&kind, &n, &bytes); err != nil {
			return err
		}
		key := kind
		if _, ok := breakdownKindLabels[key]; !ok {
			key = "other"
		}
		it := agg[key]
		if it == nil {
			it = &breakdownItem{Key: key, Name: breakdownKindLabels[key]}
			agg[key] = it
		}
		it.Files += n
		it.Bytes += bytes
		resp.TotalFiles += n
		resp.TotalBytes += bytes
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, it := range agg {
		resp.Items = append(resp.Items, *it)
	}
	return nil
}

// breakdownByDir 按顶层目录聚合;库根下的散文件并入「根目录文件」。
// basePath 非空时只统计该目录下的内容:直接子目录各自成组,直接位于该目录的
// 文件并入「本目录文件」,用于页面内二级下钻。
func (s *Server) breakdownByDir(resp *breakdownResp, libID, basePath string) error {
	libNames := map[string]string{}
	for _, l := range s.cfg.Libraries {
		libNames[l.ID] = l.Name
	}
	multiLib := libID == "" && len(libNames) > 1
	prefix := ""
	if basePath != "" {
		prefix = basePath + "/"
	}

	sql := `SELECT lib_id, path, size FROM files WHERE is_dir = 0`
	args := []any{}
	if libID != "" {
		sql += ` AND lib_id = ?`
		args = append(args, libID)
	}
	if prefix != "" {
		// instr(path, prefix) = 1 相当于「以 prefix 开头」,避免 LIKE 通配符转义问题。
		sql += ` AND instr(path, ?) = 1`
		args = append(args, prefix)
	}
	rows, err := s.index.db.Query(sql, args...)
	if err != nil {
		return err
	}
	defer rows.Close()

	directLabel := "根目录文件"
	if basePath != "" {
		directLabel = "本目录文件"
	}
	agg := map[string]*breakdownItem{}
	for rows.Next() {
		var id, path string
		var size int64
		if err := rows.Scan(&id, &path, &size); err != nil {
			return err
		}
		resp.TotalFiles++
		resp.TotalBytes += size
		rest := ""
		if prefix != "" {
			rest = strings.TrimPrefix(path, prefix)
			if rest == path {
				continue
			}
		} else {
			rest = strings.TrimPrefix(path, "/"+id+"/")
			if rest == "" || rest == path {
				continue
			}
		}
		var key, name string
		isDirGroup := false
		if i := strings.IndexByte(rest, '/'); i > 0 {
			isDirGroup = true
			key = "/" + id + "/" + rest[:i]
			if prefix != "" {
				key = prefix + rest[:i]
			}
			name = rest[:i]
		} else {
			// 直接位于当前层级的文件
			if prefix != "" {
				key = basePath
			} else {
				key = "/" + id
			}
			name = directLabel
		}
		it := agg[key]
		if it == nil {
			if multiLib {
				libName := libNames[id]
				if libName == "" {
					libName = id
				}
				if name == directLabel {
					name = libName + " " + directLabel
				} else {
					name = libName + " / " + name
				}
			}
			it = &breakdownItem{Key: key, Name: name, LibID: id, Dir: isDirGroup}
			agg[key] = it
		}
		it.Files++
		it.Bytes += size
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, it := range agg {
		resp.Items = append(resp.Items, *it)
	}
	return nil
}
