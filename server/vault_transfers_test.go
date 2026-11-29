package main

// vault_transfers_test.go 为保险箱传输记录模块(vault_transfers.go)补齐单元测试。
// 覆盖:记录写入、条目上限 200 条淘汰、持久化重载。

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"testing"
)

func TestVaultTransferStoreAdd(t *testing.T) {
	st := newVaultTransferStore(t.TempDir())
	st.Add(vaultTransfer{Kind: "upload", User: "alice", Name: "a.mp4", Size: 100, Path: "/a.mp4"})
	st.Add(vaultTransfer{Kind: "download", User: "bob", Name: "b.mp4", Size: 200, Path: "/b.mp4"})

	items := st.List()
	if len(items) != 2 {
		t.Fatalf("记录 %d 条,期望 2", len(items))
	}
	// 新的在前:第二条(后写入的)排在最前。
	if items[0].Kind != "download" || items[1].Kind != "upload" {
		t.Fatalf("顺序不对(新的应在最前): %+v", items)
	}
	// 缺省的 id / time 由 store 补齐。
	if items[0].ID == "" || items[0].Time == 0 {
		t.Fatalf("id/time 未自动补齐: %+v", items[0])
	}
	if items[0].User != "bob" || items[0].Size != 200 || items[0].Path != "/b.mp4" {
		t.Fatalf("字段不符: %+v", items[0])
	}
}

func TestVaultTransferStoreCap(t *testing.T) {
	st := newVaultTransferStore(t.TempDir())
	for i := 0; i < vaultTransferMax+25; i++ {
		st.Add(vaultTransfer{Kind: "upload", Name: "f" + strconv.Itoa(i), Time: int64(i)})
	}
	items := st.List()
	if len(items) != vaultTransferMax {
		t.Fatalf("记录 %d 条,期望上限 %d", len(items), vaultTransferMax)
	}
	// 最新的那条在最前,最旧的被淘汰。
	if items[0].Name != "f"+strconv.Itoa(vaultTransferMax+24) {
		t.Fatalf("最前应是最新记录: %s", items[0].Name)
	}
	last := items[len(items)-1]
	if last.Name != "f25" {
		t.Fatalf("最旧的记录应被淘汰,实际末尾是 %s", last.Name)
	}
}

func TestVaultTransferPersistenceReload(t *testing.T) {
	dataDir := t.TempDir()
	st := newVaultTransferStore(dataDir)
	st.Add(vaultTransfer{Kind: "export", User: "carol", Name: "c.mp3", Size: 7, Path: "/lib1/c.mp3"})

	// 落盘文件是 vault-transfers.json,内容是 {"items":[...]}。
	raw, err := os.ReadFile(st.path)
	if err != nil {
		t.Fatalf("vault-transfers.json 未落盘: %v", err)
	}
	var doc vaultTransfersDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("vault-transfers.json 不是合法 JSON: %v", err)
	}
	if len(doc.Items) != 1 || doc.Items[0].Kind != "export" || doc.Items[0].User != "carol" {
		t.Fatalf("落盘内容不符: %s", raw)
	}
	if _, err := os.Stat(st.path + ".tmp"); err == nil {
		t.Fatal("原子写后不应残留 .tmp 文件")
	}

	// 重新打开应完整恢复。
	reloaded := newVaultTransferStore(dataDir)
	items := reloaded.List()
	if len(items) != 1 || items[0].Name != "c.mp3" || items[0].Size != 7 {
		t.Fatalf("重载后的记录不符: %+v", items)
	}
}

func TestVaultTransfersHandler(t *testing.T) {
	s := &Server{vaultTransfers: newVaultTransferStore(t.TempDir())}
	s.vaultTransfers.Add(vaultTransfer{Kind: "upload", User: "alice", Name: "a.mp4", Size: 42, Path: "/a.mp4"})

	rec := httptest.NewRecorder()
	s.handleVaultTransfers(rec, httptest.NewRequest(http.MethodGet, "/api/vault/transfers", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var resp struct {
		Items []vaultTransfer `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	if len(resp.Items) != 1 || resp.Items[0].Name != "a.mp4" || resp.Items[0].User != "alice" {
		t.Fatalf("响应内容不符: %s", rec.Body.String())
	}
}
