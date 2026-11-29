package main

// audit_paged_test.go 覆盖操作日志分页(契约 §2)与保险箱传输记录与普通审计的分离(§5.1)。
// 所有断言都只依赖 t.TempDir(),不碰真实数据目录。

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

// seedAudit 造一批日志:3 条删除、2 条上传,时间递增。
func seedAudit(t *testing.T) *auditLog {
	t.Helper()
	l := newAuditLog(t.TempDir())
	for i := 0; i < 3; i++ {
		l.Add(AuditEntry{Time: int64(100 + i), User: "alice", Action: "删除", Method: "POST", Path: "/api/delete", Target: "/lib1/a.txt", Status: 200})
	}
	for i := 0; i < 2; i++ {
		l.Add(AuditEntry{Time: int64(200 + i), User: "bob", Action: "上传", Method: "POST", Path: "/api/upload/complete", Target: "/lib1/b.mp4", Status: 200})
	}
	return l
}

// TestAuditPagedPagination 校验 offset/limit 分页与 total 语义。
func TestAuditPagedPagination(t *testing.T) {
	s := &Server{audit: seedAudit(t)}

	// 第 1 页:limit=2,最新在前(上传的两条)。
	rec := httptest.NewRecorder()
	s.handleAuditPaged(rec, httptest.NewRequest(http.MethodGet, "/api/audit/paged?offset=0&limit=2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var page struct {
		Items  []AuditEntry `json:"items"`
		Total  int          `json:"total"`
		Offset int          `json:"offset"`
		Limit  int          `json:"limit"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatalf("响应不是合法 JSON: %v", err)
	}
	if page.Total != 5 || page.Offset != 0 || page.Limit != 2 {
		t.Fatalf("total/offset/limit 不符: %+v", page)
	}
	if len(page.Items) != 2 || page.Items[0].Action != "上传" {
		t.Fatalf("第 1 页内容不符(应最新在前): %+v", page.Items)
	}
	// 两条上传里,后写入的(Time=201)应排最前。
	if page.Items[0].Time != 201 || page.Items[1].Time != 200 {
		t.Fatalf("第 1 页顺序不符: %+v", page.Items)
	}

	// 第 2 页:offset=2 起,拿到剩下的 3 条删除里的前 2 条。
	rec2 := httptest.NewRecorder()
	s.handleAuditPaged(rec2, httptest.NewRequest(http.MethodGet, "/api/audit/paged?offset=2&limit=2", nil))
	var page2 struct {
		Items []AuditEntry `json:"items"`
		Total int          `json:"total"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &page2); err != nil {
		t.Fatalf("第 2 页 JSON: %v", err)
	}
	if page2.Total != 5 || len(page2.Items) != 2 {
		t.Fatalf("第 2 页不符: total=%d len=%d", page2.Total, len(page2.Items))
	}
	if page2.Items[0].Time != 102 || page2.Items[1].Time != 101 {
		t.Fatalf("第 2 页顺序不符: %+v", page2.Items)
	}

	// 越界 offset:返回空数组而不是报错。
	rec3 := httptest.NewRecorder()
	s.handleAuditPaged(rec3, httptest.NewRequest(http.MethodGet, "/api/audit/paged?offset=99&limit=10", nil))
	var page3 struct {
		Items []AuditEntry `json:"items"`
		Total int          `json:"total"`
	}
	if err := json.Unmarshal(rec3.Body.Bytes(), &page3); err != nil {
		t.Fatalf("越界页 JSON: %v", err)
	}
	if len(page3.Items) != 0 || page3.Total != 5 {
		t.Fatalf("越界 offset 应返回空 items 但 total 不变: %+v", page3)
	}
}

// TestAuditPagedDefaultsAndClamp 校验缺省值与上限:limit 缺省 50、超过 500 被钳制。
func TestAuditPagedDefaultsAndClamp(t *testing.T) {
	s := &Server{audit: newAuditLog(t.TempDir())}
	for i := 0; i < 3; i++ {
		s.audit.Add(AuditEntry{Time: int64(i), Action: "删除", User: "u"})
	}

	rec := httptest.NewRecorder()
	s.handleAuditPaged(rec, httptest.NewRequest(http.MethodGet, "/api/audit/paged", nil))
	var page struct {
		Offset int `json:"offset"`
		Limit  int `json:"limit"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &page); err != nil {
		t.Fatal(err)
	}
	if page.Offset != 0 || page.Limit != 50 {
		t.Fatalf("缺省 offset/limit 应为 0/50, got %d/%d", page.Offset, page.Limit)
	}

	rec2 := httptest.NewRecorder()
	s.handleAuditPaged(rec2, httptest.NewRequest(http.MethodGet, "/api/audit/paged?limit=9999", nil))
	var page2 struct {
		Limit int `json:"limit"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &page2); err != nil {
		t.Fatal(err)
	}
	if page2.Limit != 500 {
		t.Fatalf("limit 应被钳制到 500, got %d", page2.Limit)
	}
}

// TestAuditPagedFilter 校验 q(模糊)与 action(精确)过滤,以及 total 随过滤变化。
func TestAuditPagedFilter(t *testing.T) {
	s := &Server{audit: seedAudit(t)}

	// action 精确匹配「删除」→ 3 条。
	rec := httptest.NewRecorder()
	s.handleAuditPaged(rec, httptest.NewRequest(http.MethodGet, "/api/audit/paged?action=删除", nil))
	var byAction struct {
		Items []AuditEntry `json:"items"`
		Total int          `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &byAction); err != nil {
		t.Fatal(err)
	}
	if byAction.Total != 3 || len(byAction.Items) != 3 {
		t.Fatalf("action 过滤应命中 3 条, got total=%d len=%d", byAction.Total, len(byAction.Items))
	}

	// q 按用户名过滤 → bob 只有 2 条上传。
	rec2 := httptest.NewRecorder()
	s.handleAuditPaged(rec2, httptest.NewRequest(http.MethodGet, "/api/audit/paged?q=bob", nil))
	var byUser struct {
		Items []AuditEntry `json:"items"`
		Total int          `json:"total"`
	}
	if err := json.Unmarshal(rec2.Body.Bytes(), &byUser); err != nil {
		t.Fatal(err)
	}
	if byUser.Total != 2 || len(byUser.Items) != 2 || byUser.Items[0].User != "bob" {
		t.Fatalf("q=bob 过滤应命中 2 条, got %+v", byUser)
	}

	// q 按目标路径过滤(大小写不敏感)→ 命中 a.txt 的 3 条删除。
	rec3 := httptest.NewRecorder()
	s.handleAuditPaged(rec3, httptest.NewRequest(http.MethodGet, "/api/audit/paged?q=A.TXT", nil))
	var byPath struct {
		Total int `json:"total"`
	}
	if err := json.Unmarshal(rec3.Body.Bytes(), &byPath); err != nil {
		t.Fatal(err)
	}
	if byPath.Total != 3 {
		t.Fatalf("q=A.TXT 应不区分大小写命中 3 条, got %d", byPath.Total)
	}

	// action + q 组合过滤 → 交集。
	rec4 := httptest.NewRecorder()
	s.handleAuditPaged(rec4, httptest.NewRequest(http.MethodGet, "/api/audit/paged?action=上传&q=bob", nil))
	var combo struct {
		Total int `json:"total"`
	}
	if err := json.Unmarshal(rec4.Body.Bytes(), &combo); err != nil {
		t.Fatal(err)
	}
	if combo.Total != 2 {
		t.Fatalf("action+q 组合应命中 2 条, got %d", combo.Total)
	}
}

// TestVaultTransferPathsExcludedFromAudit 是契约 §5.1 的核心断言:
// 保险箱的上传/导入/导出/下载不进普通操作日志,但 setup/unlock/lock 等仍要记。
func TestVaultTransferPathsExcludedFromAudit(t *testing.T) {
	// 传输类路径:shouldAudit 必须为 false,auditAction 也不应给出动作名。
	for _, p := range []string{"/api/vault/upload", "/api/vault/import", "/api/vault/export", "/api/vault/raw"} {
		req := httptest.NewRequest(http.MethodPost, p, nil)
		if shouldAudit(req) {
			t.Errorf("%s 不应进入普通操作日志", p)
		}
		if got := auditAction(p); got != "" {
			t.Errorf("auditAction(%s) = %q, 期望空", p, got)
		}
	}

	// 非传输类保险箱动作:仍留在普通日志里。
	for _, p := range []string{"/api/vault/setup", "/api/vault/unlock", "/api/vault/lock", "/api/vault/delete", "/api/vault/mkdir", "/api/vault/password"} {
		if got := auditAction(p); got != "保险箱" {
			t.Errorf("auditAction(%s) = %q, 期望 保险箱", p, got)
		}
		// POST 的 setup/delete/mkdir/password 与 unlock/lock 都应被审计。
		if !shouldAudit(httptest.NewRequest(http.MethodPost, p, nil)) {
			t.Errorf("%s 应仍然进入普通操作日志", p)
		}
	}

	// 端到端:穿过审计中间件跑一遍,普通日志里只应出现非传输动作。
	s := &Server{audit: newAuditLog(t.TempDir())}
	h := s.auditLog(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }))
	for _, p := range []string{"/api/vault/upload", "/api/vault/import", "/api/vault/export", "/api/vault/setup", "/api/vault/unlock"} {
		h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, p, nil))
	}
	entries := s.audit.Recent(20)
	if len(entries) != 2 {
		t.Fatalf("普通审计应只有 setup/unlock 2 条, got %d: %+v", len(entries), entries)
	}
	for _, e := range entries {
		if vaultTransferPaths[e.Path] {
			t.Fatalf("传输路径 %s 不应出现在普通审计里", e.Path)
		}
		if e.Action != "保险箱" {
			t.Fatalf("审计动作应为 保险箱, got %q", e.Action)
		}
	}
}
