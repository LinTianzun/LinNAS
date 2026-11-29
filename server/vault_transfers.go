package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// ============================================================
//  保险箱传输记录
//
//  保险箱的上传/下载/导入/导出是「内容搬运」,量可能很大,与 setup/unlock
//  这类管理动作不同:单独落盘 DataDir/vault-transfers.json,不再混进普通
//  操作日志(security_audit.go 已把传输类路径从 shouldAudit 排除)。
//  最多保留 vaultTransferMax 条(新的在前),线程安全 + 原子写。
// ============================================================

// vaultTransferMax 是持久化保留的记录条数上限,超出时淘汰最旧的。
const vaultTransferMax = 200

// vaultTransfer 是一条保险箱传输记录。
type vaultTransfer struct {
	ID   string `json:"id"`
	Time int64  `json:"time"`
	User string `json:"user"`
	// kind: upload | download | import | export
	Kind string `json:"kind"`
	Name string `json:"name"`
	Size int64  `json:"size"`
	Path string `json:"path"`
}

// vaultTransfersDoc 是 vault-transfers.json 的落盘结构。
type vaultTransfersDoc struct {
	Items []vaultTransfer `json:"items"`
}

// vaultTransferStore 保存保险箱传输记录,落盘 DataDir/vault-transfers.json。
type vaultTransferStore struct {
	mu    sync.Mutex
	items []vaultTransfer // 新的在前
	path  string
}

func newVaultTransferStore(dataDir string) *vaultTransferStore {
	st := &vaultTransferStore{
		path: filepath.Join(dataDir, "vault-transfers.json"),
	}
	if raw, err := os.ReadFile(st.path); err == nil {
		var doc vaultTransfersDoc
		if json.Unmarshal(raw, &doc) == nil {
			st.items = doc.Items
		}
	}
	return st
}

// saveLocked 先写临时文件再原子替换(调用方需持有 mu)。
func (st *vaultTransferStore) saveLocked() error {
	raw, err := json.MarshalIndent(vaultTransfersDoc{Items: st.items}, "", "  ")
	if err != nil {
		return err
	}
	tmp := st.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, st.path)
}

// Add 记录一次传输;新的插在最前面,超过上限时从尾部淘汰最旧的。
func (st *vaultTransferStore) Add(e vaultTransfer) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if e.ID == "" {
		e.ID = "vt_" + randHex(6)
	}
	if e.Time == 0 {
		e.Time = time.Now().Unix()
	}
	// 头部插入保持「新的在前」,列表页无需再排序。
	st.items = append([]vaultTransfer{e}, st.items...)
	if len(st.items) > vaultTransferMax {
		st.items = st.items[:vaultTransferMax]
	}
	_ = st.saveLocked()
}

// List 返回记录副本(新的在前),给 /api/vault/transfers 响应用。
func (st *vaultTransferStore) List() []vaultTransfer {
	st.mu.Lock()
	defer st.mu.Unlock()
	out := make([]vaultTransfer, len(st.items))
	copy(out, st.items)
	return out
}

// handleVaultTransfers GET /api/vault/transfers — 保险箱专属传输记录列表。
// 与普通操作日志分离:这里只看内容搬运(上传/下载/导入/导出)。
func (s *Server) handleVaultTransfers(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, map[string]any{"items": s.vaultTransfers.List()})
}

// recordVaultTransfer 在保险箱传输成功后写入一条记录(忽略落盘失败:
// 记录是辅助信息,不应让已成功的传输因此报错)。
func (s *Server) recordVaultTransfer(kind, user, name string, size int64, path string) {
	if s == nil || s.vaultTransfers == nil {
		return
	}
	s.vaultTransfers.Add(vaultTransfer{
		Kind: kind, User: user, Name: name, Size: size, Path: path,
	})
}
