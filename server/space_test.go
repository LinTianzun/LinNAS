package main

import (
	"database/sql"
	"errors"
	"os"
	"strings"
	"testing"
	"time"
)

// ============================================================
//  对话空间(space.go)单元测试
//  覆盖:纯函数(引用摘要 / MIME 归一化 / 内联判断)、
//  发送幂等(client_id)、游标翻页、已读游标单调、
//  删除与账号隔离、孤立附件清理。
// ============================================================

func newTestSpaceStore(t *testing.T) *spaceStore {
	t.Helper()
	st, err := openSpaceStore(t.TempDir())
	if err != nil {
		t.Fatalf("openSpaceStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

// spaceInsertAttachment 直接写一条待绑定附件记录(message_seq=0),并落真实文件,
// 供 send 绑定测试使用;返回附件 ID。
func spaceInsertAttachment(t *testing.T, st *spaceStore, owner, name string, size int64) string {
	t.Helper()
	id := "att-" + strings.ReplaceAll(name, " ", "_")
	created := time.Now().Unix()
	_, err := st.db.Exec(`INSERT INTO space_attachments(id, owner, message_seq, name, size, mime, path, vpath, created)
		VALUES(?, ?, 0, ?, ?, 'image/png', ?, '', ?)`, id, owner, name, size, st.filePath(id), created)
	if err != nil {
		t.Fatalf("插入附件记录: %v", err)
	}
	if werr := os.WriteFile(st.filePath(id), []byte(strings.Repeat("x", int(size))), 0o644); werr != nil {
		t.Fatalf("写附件文件: %v", werr)
	}
	return id
}

// TestSpaceReplySnippet 引用摘要:合并空白、空正文回退、超长截断。
func TestSpaceReplySnippet(t *testing.T) {
	if got := spaceReplySnippet("  a \n\t b   c "); got != "a b c" {
		t.Errorf("应合并空白, got %q", got)
	}
	if got := spaceReplySnippet("   "); got != "[附件]" {
		t.Errorf("空正文应回退为[附件], got %q", got)
	}
	if got := spaceReplySnippet(""); got != "[附件]" {
		t.Errorf("空串应回退为[附件], got %q", got)
	}
	long := strings.Repeat("中", 200)
	got := spaceReplySnippet(long)
	if n := len([]rune(got)); n != 121 { // 120 字 + 省略号
		t.Errorf("应截断到 120 字+省略号, got %d rune", n)
	}
	if !strings.HasSuffix(got, "…") {
		t.Errorf("截断结果应以省略号结尾, got %q", got)
	}
}

// TestSanitizeMime 归一化:拒绝注入头、超长与空值回退。
func TestSanitizeMime(t *testing.T) {
	if got := sanitizeMime("image/png", "a.png"); got != "image/png" {
		t.Errorf("合法 MIME 应保留, got %q", got)
	}
	// 带换行应丢弃并按扩展名回退,防响应头注入。
	if got := sanitizeMime("image/png\r\nX-Inject: 1", "a.png"); got != "image/png" {
		t.Errorf("含换行的 MIME 应丢弃并按扩展名回退, got %q", got)
	}
	// 超长应丢弃。
	if got := sanitizeMime(strings.Repeat("a", 200), "a.bin"); got != "application/octet-stream" {
		t.Errorf("超长 MIME 应回退到 octet-stream, got %q", got)
	}
	// 空值按扩展名推断。
	if got := sanitizeMime("", "a.pdf"); got != "application/pdf" {
		t.Errorf("空 MIME 应按扩展名推断, got %q", got)
	}
	if got := sanitizeMime("", "a.unknownext"); got != "application/octet-stream" {
		t.Errorf("未知扩展名应回退 octet-stream, got %q", got)
	}
}

// TestIsInlineMime 内联判断:媒体/文本/PDF 内联,其余走下载。
func TestIsInlineMime(t *testing.T) {
	inline := []string{"image/png", "IMAGE/JPEG", "video/mp4", "audio/flac", "text/plain", "application/pdf"}
	for _, m := range inline {
		if !isInlineMime(m) {
			t.Errorf("%s 应可内联", m)
		}
	}
	download := []string{"application/zip", "application/octet-stream", ""}
	for _, m := range download {
		if isInlineMime(m) {
			t.Errorf("%q 不应内联", m)
		}
	}
}

// TestSpaceStoreSendAndClientIdIdempotency 同一 client_id 重复发送应返回同一条,不产生重复。
func TestSpaceStoreSendAndClientIdIdempotency(t *testing.T) {
	st := newTestSpaceStore(t)
	dev := spaceDevice{ID: "dev-1", Name: "Pixel 7", Platform: "Android"}
	m1, err := st.send("alice", "你好", "alice", "cid-1", nil, dev, 0)
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	if m1.Kind != "text" || m1.Text != "你好" || m1.DeviceID != "dev-1" || m1.Platform != "Android" {
		t.Fatalf("首条消息字段不符: %+v", m1)
	}
	// 同 client_id 重发(离线重试)→ 幂等返回同一条。
	m2, err := st.send("alice", "你好", "alice", "cid-1", nil, dev, 0)
	if err != nil {
		t.Fatalf("重发: %v", err)
	}
	if m2.Seq != m1.Seq {
		t.Fatalf("同一 client_id 应返回同一 seq: %d vs %d", m2.Seq, m1.Seq)
	}
	// 不同 client_id → 新消息。
	m3, err := st.send("alice", "第二条", "alice", "cid-2", nil, dev, 0)
	if err != nil {
		t.Fatalf("send2: %v", err)
	}
	if m3.Seq == m1.Seq {
		t.Fatal("不同 client_id 应产生新消息")
	}
	if m3.Kind != "text" {
		t.Errorf("无附件应为 text, got %q", m3.Kind)
	}
}

// TestSpaceStoreSendAttachmentKinds 单图→image,多附件/非图→file。
func TestSpaceStoreSendAttachmentKinds(t *testing.T) {
	st := newTestSpaceStore(t)
	a1 := spaceInsertAttachment(t, st, "alice", "pic.png", 1024)
	m, err := st.send("alice", "", "alice", "img-1", []string{a1}, spaceDevice{ID: "d"}, 0)
	if err != nil {
		t.Fatalf("send image: %v", err)
	}
	if m.Kind != "image" {
		t.Errorf("单 PNG 附件应为 image, got %q", m.Kind)
	}
	if len(m.Attachments) != 1 || m.Attachments[0].Name != "pic.png" || m.Attachments[0].URL == "" {
		t.Fatalf("附件未正确绑定: %+v", m.Attachments)
	}
	// 已被占用的附件不能再次绑定。
	if _, err := st.send("alice", "", "alice", "img-2", []string{a1}, spaceDevice{ID: "d"}, 0); !errors.Is(err, errSpaceAttachmentBusy) {
		t.Fatalf("复用已绑定附件应报 errSpaceAttachmentBusy, got %v", err)
	}
	// 多附件(再插一张 + 一张 pdf)→ file。
	a2 := spaceInsertAttachment(t, st, "alice", "doc.pdf", 2048)
	st.db.Exec(`UPDATE space_attachments SET mime='application/pdf' WHERE id=?`, a2)
	mf, err := st.send("alice", "", "alice", "file-1", []string{a2}, spaceDevice{ID: "d"}, 0)
	if err != nil {
		t.Fatalf("send file: %v", err)
	}
	if mf.Kind != "file" {
		t.Errorf("单个非图附件应为 file, got %q", mf.Kind)
	}
}

// TestSpaceStoreReplySnapshot 引用回复快照发送者与摘要;引用不存在的消息报错。
func TestSpaceStoreReplySnapshot(t *testing.T) {
	st := newTestSpaceStore(t)
	base, err := st.send("alice", "原始消息", "bob", "base-1", nil, spaceDevice{ID: "d"}, 0)
	if err != nil {
		t.Fatalf("send base: %v", err)
	}
	rep, err := st.send("alice", "回复你", "alice", "rep-1", nil, spaceDevice{ID: "d"}, base.Seq)
	if err != nil {
		t.Fatalf("send reply: %v", err)
	}
	if rep.ReplyTo != base.Seq || rep.ReplySender != "bob" || rep.ReplyText != "原始消息" {
		t.Fatalf("引用快照不符: replyTo=%d sender=%q text=%q", rep.ReplyTo, rep.ReplySender, rep.ReplyText)
	}
	// 引用不存在的 seq → errSpaceReplyMissing。
	if _, err := st.send("alice", "x", "alice", "rep-2", nil, spaceDevice{ID: "d"}, 99999); !errors.Is(err, errSpaceReplyMissing) {
		t.Fatalf("引用不存在消息应报 errSpaceReplyMissing, got %v", err)
	}
}

// TestSpaceStoreListCursor 游标翻页:before 向前翻历史,after 增量补消息。
func TestSpaceStoreListCursor(t *testing.T) {
	st := newTestSpaceStore(t)
	dev := spaceDevice{ID: "d"}
	for i := 0; i < 5; i++ {
		if _, err := st.send("alice", string(rune('a'+i)), "alice", "", nil, dev, 0); err != nil {
			t.Fatalf("send %d: %v", i, err)
		}
	}
	// 首屏最近 3 条,升序。
	msgs, latest, err := st.list("alice", 0, 0, 3)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if latest != 5 {
		t.Errorf("latest 应为 5, got %d", latest)
	}
	if len(msgs) != 3 || msgs[0].Seq != 3 || msgs[2].Seq != 5 {
		t.Fatalf("首屏应返回 seq 3,4,5 升序, got %v", seqs(msgs))
	}
	// before=3 向前翻:seq < 3 的最近 2 条。
	hist, _, err := st.list("alice", 0, 3, 2)
	if err != nil {
		t.Fatalf("list before: %v", err)
	}
	if len(hist) != 2 || hist[0].Seq != 1 || hist[1].Seq != 2 {
		t.Fatalf("before=3 应返回 seq 1,2, got %v", seqs(hist))
	}
	// after=3 增量:seq > 3。
	inc, _, err := st.list("alice", 3, 0, 10)
	if err != nil {
		t.Fatalf("list after: %v", err)
	}
	if len(inc) != 2 || inc[0].Seq != 4 || inc[1].Seq != 5 {
		t.Fatalf("after=3 应返回 seq 4,5, got %v", seqs(inc))
	}
	// limit 边界:0 → 默认页;超大 → 封顶。
	if d, _, _ := st.list("alice", 0, 0, 0); len(d) != 5 {
		t.Errorf("limit=0 应用默认页且只返回存在的 5 条, got %d", len(d))
	}
}

// TestSpaceStoreMarkReadMonotonic 已读游标只能单调向前,且被夹在 [0, latest]。
func TestSpaceStoreMarkReadMonotonic(t *testing.T) {
	st := newTestSpaceStore(t)
	dev := spaceDevice{ID: "d"}
	for i := 0; i < 3; i++ {
		st.send("alice", "m", "alice", "", nil, dev, 0)
	}
	if err := st.markRead("alice", "dev-1", 2); err != nil {
		t.Fatalf("markRead: %v", err)
	}
	// 回退到更小值不应生效。
	if err := st.markRead("alice", "dev-1", 1); err != nil {
		t.Fatalf("markRead back: %v", err)
	}
	s, err := st.status("alice", "dev-1", 1<<30, 1<<20, 30)
	if err != nil {
		t.Fatalf("status: %v", err)
	}
	if s.ReadSeq != 2 {
		t.Errorf("read_seq 应保持单调(2), got %d", s.ReadSeq)
	}
	if s.Latest != 3 || s.Unread != 1 {
		t.Errorf("latest=3 unread 应为 1, got latest=%d unread=%d", s.Latest, s.Unread)
	}
	// 超过 latest 应被夹到 latest。
	if err := st.markRead("alice", "dev-1", 999); err != nil {
		t.Fatalf("markRead clamp: %v", err)
	}
	s2, _ := st.status("alice", "dev-1", 1<<30, 1<<20, 30)
	if s2.ReadSeq != 3 {
		t.Errorf("read_seq 应被夹到 latest=3, got %d", s2.ReadSeq)
	}
	// 不同设备游标独立。
	if err := st.markRead("alice", "dev-2", 1); err != nil {
		t.Fatalf("markRead dev2: %v", err)
	}
	if s3, _ := st.status("alice", "dev-2", 1<<30, 1<<20, 30); s3.ReadSeq != 1 {
		t.Errorf("dev-2 游标应独立为 1, got %d", s3.ReadSeq)
	}
	// 空设备标识应拒绝。
	if err := st.markRead("alice", "", 1); err == nil {
		t.Error("空 deviceID 应报错")
	}
}

// TestSpaceStoreDeleteAndIsolation 删除只影响本账号;跨账号不可见/不可删。
func TestSpaceStoreDeleteAndIsolation(t *testing.T) {
	st := newTestSpaceStore(t)
	dev := spaceDevice{ID: "d"}
	mA, _ := st.send("alice", "alice 的", "alice", "", nil, dev, 0)
	mB, _ := st.send("bob", "bob 的", "bob", "", nil, dev, 0)

	// bob 删除自己的消息成功。
	ids, err := st.delete("bob", mB.Seq)
	if err != nil {
		t.Fatalf("bob delete: %v", err)
	}
	_ = ids
	if _, err := st.messageBySeq("bob", mB.Seq); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("删除后应不存在, got %v", err)
	}
	// alice 无法删除 bob 已删的消息 → ErrNoRows;也无法跨账号删 alice 自己看不到的。
	if _, err := st.delete("bob", mA.Seq); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("跨账号删除应报 ErrNoRows, got %v", err)
	}
	// alice 的消息仍在,且 bob 看不到 alice 的消息。
	if _, err := st.messageBySeq("alice", mA.Seq); err != nil {
		t.Fatalf("alice 消息应保留: %v", err)
	}
	if bl, _, _ := st.list("bob", 0, 0, 50); len(bl) != 0 {
		t.Errorf("bob 不应看到 alice 的消息, got %d", len(bl))
	}
}

// TestSpaceStoreCleanupOrphans 孤立附件(未绑定消息且超时)应被清理并删除文件。
func TestSpaceStoreCleanupOrphans(t *testing.T) {
	st := newTestSpaceStore(t)
	// 直接插入两条 message_seq=0 的附件:一条很旧,一条刚创建。
	old := "old-att"
	fresh := "fresh-att"
	oldCreated := time.Now().Add(-48 * time.Hour).Unix()
	freshCreated := time.Now().Unix()
	for _, tc := range []struct {
		id      string
		created int64
	}{{old, oldCreated}, {fresh, freshCreated}} {
		if _, err := st.db.Exec(`INSERT INTO space_attachments(id, owner, message_seq, name, size, mime, path, vpath, created)
			VALUES(?, 'alice', 0, 'n', 1, 'image/png', ?, '', ?)`, tc.id, st.filePath(tc.id), tc.created); err != nil {
			t.Fatalf("插入: %v", err)
		}
		if werr := os.WriteFile(st.filePath(tc.id), []byte("x"), 0o644); werr != nil {
			t.Fatalf("写文件: %v", werr)
		}
	}
	// cutoff = 24h 前:旧附件应被清,新附件保留。
	removed, err := st.cleanupOrphans(time.Now().Add(-24 * time.Hour))
	if err != nil {
		t.Fatalf("cleanupOrphans: %v", err)
	}
	if removed != 1 {
		t.Errorf("应清理 1 个孤立附件, got %d", removed)
	}
	if _, err := os.Stat(st.filePath(old)); !os.IsNotExist(err) {
		t.Error("旧附件文件应被删除")
	}
	if _, err := os.Stat(st.filePath(fresh)); err != nil {
		t.Error("新附件文件应保留")
	}
}

// TestSpaceStoreAccountIsolationAttachments 附件按账号归属校验,跨账号取不到。
func TestSpaceStoreAccountIsolationAttachments(t *testing.T) {
	st := newTestSpaceStore(t)
	id := spaceInsertAttachment(t, st, "alice", "a.png", 10)
	if _, err := st.attachment("alice", id); err != nil {
		t.Fatalf("alice 应能取自己的附件: %v", err)
	}
	if _, err := st.attachment("bob", id); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("bob 取 alice 的附件应报 ErrNoRows, got %v", err)
	}
}

func seqs(msgs []spaceMessage) []int64 {
	out := make([]int64, 0, len(msgs))
	for _, m := range msgs {
		out = append(out, m.Seq)
	}
	return out
}
