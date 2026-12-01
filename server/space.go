package main

// ============================================================
//  对话空间:同一账号的 Web 与 Android 之间的私人收件箱
//  - 消息与附件元数据存 DataDir/space.db,与可重建的 index.db 分离;
//  - 附件文件存 DataDir/space/files/<附件ID>.bin,不进入普通存储库;
//  - 账号隔离键复用 playbackUserKey(未登录的局域网开放模式归入 guest);
//  - 大文件复用现有分块上传协议(init 由本文件提供,chunk/status/complete
//    仍走 /api/upload/*),complete 时写入附件表而不是文件索引。
// ============================================================

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	// spaceMaxTextRunes 限制单条文字消息长度,避免把数据库/界面撑爆。
	spaceMaxTextRunes = 4000
	// spaceMaxAttachments 限制一条消息携带的附件数量。
	spaceMaxAttachments = 20
	// spaceDefaultPage / spaceMaxPage 控制单次拉取消息数量。
	spaceDefaultPage = 50
	spaceMaxPage     = 200
	// spaceOrphanTTL 是未关联到消息的附件保留时间,超时由后台维护清理。
	spaceOrphanTTL = 24 * time.Hour
)

// errSpaceReplyMissing 表示引用回复指向的消息不存在或不属于当前账号。
var errSpaceReplyMissing = errors.New("引用的消息不存在")

// errSpaceAttachmentBusy 表示附件不存在、已属于其他消息,或不属于当前账号。
var errSpaceAttachmentBusy = errors.New("附件不存在或已被使用")

var (
	errSpaceQuota        = errors.New("对话空间附件配额不足")
	errSpaceFileTooLarge = errors.New("附件超过单文件大小上限")
)

// spaceAttachment 是一条消息附带的文件/图片元数据。
type spaceAttachment struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Mime    string `json:"mime"`
	Created int64  `json:"created"`
	URL     string `json:"url"`
	VPath   string `json:"-"` // 非空表示存储库文件链接
}

// spaceMessage 是对话空间里的一条消息。
type spaceMessage struct {
	Seq         int64             `json:"seq"`
	Kind        string            `json:"kind"` // text | image | file
	Text        string            `json:"text"`
	Sender      string            `json:"sender"`
	ClientID    string            `json:"clientId,omitempty"`
	DeviceID    string            `json:"deviceId,omitempty"`   // 发送端稳定标识,用于判断「是否本机发出」
	DeviceName  string            `json:"deviceName,omitempty"` // 发送端可读名称(Pixel 7 / Chrome · Windows)
	Platform    string            `json:"platform,omitempty"`   // PC | Android | iOS
	Created     int64             `json:"created"`
	ReplyTo     int64             `json:"replyTo,omitempty"`
	ReplySender string            `json:"replySender,omitempty"`
	ReplyText   string            `json:"replyText,omitempty"`
	Attachments []spaceAttachment `json:"attachments,omitempty"`
}

// spaceMessageColumns 是查询消息时统一使用的列顺序,新增列时只需改这里。
const spaceMessageColumns = `seq, kind, body, sender, client_id, device_id, device_name, platform, created, reply_to, reply_sender, reply_text`

// spaceStatus 同时提供未读与容量信息,供入口角标和设置页共用。
type spaceStatus struct {
	Latest          int64 `json:"latest"`
	ReadSeq         int64 `json:"readSeq"`
	Unread          int64 `json:"unread"`
	MessageCount    int64 `json:"messageCount"`
	AttachmentBytes int64 `json:"attachmentBytes"`
	QuotaBytes      int64 `json:"quotaBytes"`
	MaxFileBytes    int64 `json:"maxFileBytes"`
	RetentionDays   int   `json:"retentionDays"`
}

// spaceDevice 是发送端身份,由请求头 X-Device-Id / X-Device-Name 与 UA 推导。
type spaceDevice struct {
	ID       string
	Name     string
	Platform string
}

// spaceStore 是对话空间的 SQLite 存储。
type spaceStore struct {
	db       *sql.DB
	filesDir string
	// uploadMu 串行化对话附件的容量预检、分块写入与完成入库,
	// 使并发上传不能把同一账号的实际占用推过配额。
	uploadMu sync.Mutex
}

func openSpaceStore(dataDir string) (*spaceStore, error) {
	if strings.TrimSpace(dataDir) == "" {
		return nil, errors.New("数据目录为空")
	}
	filesDir := filepath.Join(dataDir, "space", "files")
	if err := os.MkdirAll(filesDir, 0o755); err != nil {
		return nil, err
	}
	dbPath := filepath.Join(dataDir, "space.db")
	dsn := "file:" + filepath.ToSlash(dbPath) +
		"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(4)
	if err := applySchemaMigrations(db, "space", dbPath, []schemaMigration{
		{version: 1, name: "baseline", apply: spaceSchemaV1},
	}); err != nil {
		_ = db.Close()
		return nil, err
	}
	return &spaceStore{db: db, filesDir: filesDir}, nil
}

// spaceSchemaV1 是对话空间的基线结构(幂等 DDL):
// 新库直接建全;旧库由 ensure* 补齐缺失列,并在 schema_migrations 登记版本。
func spaceSchemaV1(ex schemaExecer) error {
	for _, stmt := range []string{
		`CREATE TABLE IF NOT EXISTS space_messages (
			seq       INTEGER PRIMARY KEY AUTOINCREMENT,
			owner     TEXT NOT NULL,
			kind      TEXT NOT NULL,
			body      TEXT NOT NULL,
			sender    TEXT NOT NULL,
			client_id TEXT NOT NULL DEFAULT '',
			created   INTEGER NOT NULL,
			reply_to     INTEGER NOT NULL DEFAULT 0,
			reply_sender TEXT NOT NULL DEFAULT '',
			reply_text   TEXT NOT NULL DEFAULT ''
		)`,
		`CREATE INDEX IF NOT EXISTS idx_space_msg_owner_seq ON space_messages(owner, seq)`,
		// 同一账号内 client_id 幂等:离线重试不会产生重复消息。
		`CREATE UNIQUE INDEX IF NOT EXISTS idx_space_msg_client
			ON space_messages(owner, client_id) WHERE client_id <> ''`,
		`CREATE TABLE IF NOT EXISTS space_attachments (
			id          TEXT PRIMARY KEY,
			owner       TEXT NOT NULL,
			message_seq INTEGER NOT NULL DEFAULT 0,
			name        TEXT NOT NULL,
			size        INTEGER NOT NULL,
			mime        TEXT NOT NULL,
			path        TEXT NOT NULL,
			vpath       TEXT NOT NULL DEFAULT '',
			created     INTEGER NOT NULL
		)`,
		`CREATE INDEX IF NOT EXISTS idx_space_att_msg ON space_attachments(message_seq)`,
		`CREATE INDEX IF NOT EXISTS idx_space_att_owner ON space_attachments(owner, created)`,
		// 已读位置按账号 + 设备隔离;read_seq 只能单调向前。
		`CREATE TABLE IF NOT EXISTS space_read_cursors (
			owner     TEXT NOT NULL,
			device_id TEXT NOT NULL,
			read_seq  INTEGER NOT NULL DEFAULT 0,
			updated   INTEGER NOT NULL,
			PRIMARY KEY(owner, device_id)
		)`,
	} {
		if _, err := ex.Exec(stmt); err != nil {
			return err
		}
	}
	if err := ensureSpaceAttachmentColumns(ex); err != nil {
		return err
	}
	return ensureSpaceMessageColumns(ex)
}

// ensureSpaceMessageColumns 为旧库补上发送端设备列(SQLite 不支持加列时 IF NOT EXISTS)。
func ensureSpaceMessageColumns(db schemaExecer) error {
	rows, err := db.Query(`PRAGMA table_info(space_messages)`)
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for rows.Next() {
		var (
			cid, notNull, pk int
			name, typ        string
			dflt             any
		)
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		have[name] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, col := range []struct{ name, ddl string }{
		{"device_id", "TEXT NOT NULL DEFAULT ''"},
		{"device_name", "TEXT NOT NULL DEFAULT ''"},
		{"platform", "TEXT NOT NULL DEFAULT ''"},
		{"reply_to", "INTEGER NOT NULL DEFAULT 0"},
		{"reply_sender", "TEXT NOT NULL DEFAULT ''"},
		{"reply_text", "TEXT NOT NULL DEFAULT ''"},
	} {
		if have[col.name] {
			continue
		}
		if _, err := db.Exec(`ALTER TABLE space_messages ADD COLUMN ` + col.name + ` ` + col.ddl); err != nil {
			return err
		}
	}
	return nil
}

// ensureSpaceAttachmentColumns 为旧库补充 vpath:非空表示附件是存储库文件链接,不占对话空间配额。
func ensureSpaceAttachmentColumns(db schemaExecer) error {
	rows, err := db.Query(`PRAGMA table_info(space_attachments)`)
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &dflt, &pk); err != nil {
			rows.Close()
			return err
		}
		have[name] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	if !have["vpath"] {
		if _, err := db.Exec(`ALTER TABLE space_attachments ADD COLUMN vpath TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	return nil
}

// spaceDeviceOf 从请求头与 UA 识别消息来源端,供两端区分「本机/对端」。
func spaceDeviceOf(r *http.Request) spaceDevice {
	ua := normUA(r.UserAgent())
	did := strings.TrimSpace(r.Header.Get("X-Device-Id"))
	name := strings.TrimSpace(r.Header.Get("X-Device-Name"))
	platform := spacePlatform(ua)
	if name == "" {
		name = spaceClientLabel(ua)
	}
	if len(name) > 80 {
		name = name[:80]
	}
	if did == "" {
		// 旧客户端没有 X-Device-Id:用规范化 UA 派生稳定标识,
		// 至少能区分「PC 浏览器」与「Android 浏览器」。
		sum := sha256.Sum256([]byte("ua:" + canonicalUA(ua)))
		did = hex.EncodeToString(sum[:6])
	}
	if len(did) > 128 {
		did = did[:128]
	}
	return spaceDevice{ID: did, Name: name, Platform: platform}
}

func spacePlatform(ua string) string {
	lu := strings.ToLower(ua)
	switch {
	case strings.Contains(lu, "linnaspro-android"), strings.Contains(lu, "android"):
		return "Android"
	case strings.Contains(lu, "iphone"), strings.Contains(lu, "ipad"), strings.Contains(lu, "ios"):
		return "iOS"
	default:
		return "PC"
	}
}

// spaceClientLabel 为没有上报名(X-Device-Name)的请求推断可读名称。
func spaceClientLabel(ua string) string {
	ua = strings.TrimSpace(ua)
	if ua == "" {
		return "未知客户端"
	}
	lu := strings.ToLower(ua)
	var browser, osName string
	switch {
	case strings.Contains(lu, "edg/"):
		browser = "Edge"
	case strings.Contains(lu, "firefox/"):
		browser = "Firefox"
	case strings.Contains(lu, "chrome/"), strings.Contains(lu, "crios/"):
		browser = "Chrome"
	case strings.Contains(lu, "safari/"):
		browser = "Safari"
	}
	switch {
	case strings.Contains(lu, "windows"):
		osName = "Windows"
	case strings.Contains(lu, "android"):
		osName = "Android"
	case strings.Contains(lu, "iphone"), strings.Contains(lu, "ipad"):
		osName = "iOS"
	case strings.Contains(lu, "mac os"), strings.Contains(lu, "macintosh"):
		osName = "macOS"
	case strings.Contains(lu, "linux"):
		osName = "Linux"
	}
	switch {
	case browser != "" && osName != "":
		return browser + " · " + osName
	case browser != "":
		return browser
	case osName != "":
		return osName
	case strings.HasPrefix(lu, "linnaspro-android/"):
		return "Android App"
	}
	return "未知客户端"
}

// applySpaceAliases 用设备管理里的命名覆盖消息来源名称,
// 让设备改名后历史消息也立即显示新名称。
func (s *Server) applySpaceAliases(msgs []spaceMessage) {
	if s.devices == nil {
		return
	}
	cache := map[string]string{}
	for i := range msgs {
		did := msgs[i].DeviceID
		if did == "" {
			continue
		}
		name, ok := cache[did]
		if !ok {
			name = s.devices.displayNameFor(did)
			cache[did] = name
		}
		if name != "" {
			msgs[i].DeviceName = name
		}
	}
}

func (st *spaceStore) Close() error {
	if st == nil || st.db == nil {
		return nil
	}
	return st.db.Close()
}

// spaceStore 惰性打开对话空间数据库;首次失败后不再反复重试。
func (s *Server) spaceStore() *spaceStore {
	s.spaceMu.Lock()
	defer s.spaceMu.Unlock()
	if s.space != nil {
		return s.space
	}
	if s.spaceFail {
		return nil
	}
	sp, err := openSpaceStore(s.cfg.DataDir)
	if err != nil {
		log.Printf("打开对话空间数据库失败(对话空间不可用): %v", err)
		s.spaceFail = true
		return nil
	}
	s.space = sp
	return sp
}

// spaceOwner 返回当前请求的账号隔离键。
func spaceOwner(r *http.Request) string { return playbackUserKey(r) }

func (st *spaceStore) attachURL(id string) string {
	return "/api/space/attachment?id=" + id
}

// send 追加一条消息,并把指定附件关联到该消息。
// clientID 非空时按 (owner, clientID) 幂等,重复提交返回已有消息。
func (st *spaceStore) send(owner, text, sender, clientID string, attIDs []string, dev spaceDevice, replyTo int64) (spaceMessage, error) {
	if clientID != "" {
		var seq int64
		err := st.db.QueryRow(`SELECT seq FROM space_messages WHERE owner = ? AND client_id = ?`,
			owner, clientID).Scan(&seq)
		if err == nil {
			return st.messageBySeq(owner, seq)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return spaceMessage{}, err
		}
	}

	tx, err := st.db.Begin()
	if err != nil {
		return spaceMessage{}, err
	}
	defer func() { _ = tx.Rollback() }()

	atts := make([]spaceAttachment, 0, len(attIDs))
	for _, id := range attIDs {
		var a spaceAttachment
		err := tx.QueryRow(`SELECT id, name, size, mime, created FROM space_attachments
			WHERE id = ? AND owner = ? AND message_seq = 0`, id, owner).
			Scan(&a.ID, &a.Name, &a.Size, &a.Mime, &a.Created)
		if errors.Is(err, sql.ErrNoRows) {
			return spaceMessage{}, errSpaceAttachmentBusy
		}
		if err != nil {
			return spaceMessage{}, err
		}
		a.URL = st.attachURL(a.ID)
		atts = append(atts, a)
	}

	kind := "text"
	if len(atts) > 0 {
		kind = "file"
		if len(atts) == 1 && strings.HasPrefix(strings.ToLower(atts[0].Mime), "image/") {
			kind = "image"
		}
	}
	// 引用回复只快照发送者与摘要,原消息删除后仍能显示引用内容。
	var replySender, replyText string
	if replyTo > 0 {
		var origSender, origBody string
		err := tx.QueryRow(`SELECT sender, body FROM space_messages WHERE owner = ? AND seq = ?`,
			owner, replyTo).Scan(&origSender, &origBody)
		if errors.Is(err, sql.ErrNoRows) {
			return spaceMessage{}, errSpaceReplyMissing
		}
		if err != nil {
			return spaceMessage{}, err
		}
		replySender = origSender
		replyText = spaceReplySnippet(origBody)
	}
	created := time.Now().Unix()
	res, err := tx.Exec(`INSERT INTO space_messages
		(owner, kind, body, sender, client_id, device_id, device_name, platform, created, reply_to, reply_sender, reply_text)
		VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		owner, kind, text, sender, clientID, dev.ID, dev.Name, dev.Platform, created,
		replyTo, replySender, replyText)
	if err != nil {
		// 并发重复提交:唯一索引冲突后回读已存在的那条。
		if clientID != "" {
			var seq int64
			if qerr := st.db.QueryRow(`SELECT seq FROM space_messages WHERE owner = ? AND client_id = ?`,
				owner, clientID).Scan(&seq); qerr == nil {
				return st.messageBySeq(owner, seq)
			}
		}
		return spaceMessage{}, err
	}
	seq, err := res.LastInsertId()
	if err != nil {
		return spaceMessage{}, err
	}
	for i := range atts {
		if _, err := tx.Exec(`UPDATE space_attachments SET message_seq = ? WHERE id = ? AND owner = ?`,
			seq, atts[i].ID, owner); err != nil {
			return spaceMessage{}, err
		}
	}
	// 发送者已经在会话里,本机游标随新消息前进,不给自己显示未读角标。
	if dev.ID != "" {
		if _, err := tx.Exec(`INSERT INTO space_read_cursors(owner, device_id, read_seq, updated)
			VALUES(?, ?, ?, ?)
			ON CONFLICT(owner, device_id) DO UPDATE SET
				read_seq = MAX(space_read_cursors.read_seq, excluded.read_seq),
				updated = excluded.updated`, owner, dev.ID, seq, created); err != nil {
			return spaceMessage{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return spaceMessage{}, err
	}
	return spaceMessage{
		Seq: seq, Kind: kind, Text: text, Sender: sender,
		ClientID: clientID, DeviceID: dev.ID, DeviceName: dev.Name, Platform: dev.Platform,
		Created: created, ReplyTo: replyTo, ReplySender: replySender, ReplyText: replyText,
		Attachments: atts,
	}, nil
}

// shareFile 把存储库文件作为链接附件发送到对话空间,不复制文件、不占对话空间配额。
func (st *spaceStore) shareFile(owner, vpath, name string, size int64, mimeType, sender, clientID string, dev spaceDevice) (spaceMessage, error) {
	if clientID != "" {
		var seq int64
		if err := st.db.QueryRow(`SELECT seq FROM space_messages WHERE owner = ? AND client_id = ?`,
			owner, clientID).Scan(&seq); err == nil {
			return st.messageBySeq(owner, seq)
		}
	}
	kind := "file"
	if strings.HasPrefix(strings.ToLower(mimeType), "image/") {
		kind = "image"
	}
	tx, err := st.db.Begin()
	if err != nil {
		return spaceMessage{}, err
	}
	defer func() { _ = tx.Rollback() }()
	created := time.Now().Unix()
	res, err := tx.Exec(`INSERT INTO space_messages
		(owner, kind, body, sender, client_id, device_id, device_name, platform, created)
		VALUES(?, ?, '', ?, ?, ?, ?, ?, ?)`,
		owner, kind, sender, clientID, dev.ID, dev.Name, dev.Platform, created)
	if err != nil {
		return spaceMessage{}, err
	}
	seq, err := res.LastInsertId()
	if err != nil {
		return spaceMessage{}, err
	}
	att := spaceAttachment{
		ID: "fa" + randHex(12), Name: name, Size: size, Mime: mimeType,
		Created: created, VPath: vpath,
	}
	if _, err := tx.Exec(`INSERT INTO space_attachments(id, owner, message_seq, name, size, mime, path, vpath, created)
		VALUES(?, ?, ?, ?, ?, ?, '', ?, ?)`,
		att.ID, owner, seq, att.Name, att.Size, att.Mime, att.VPath, att.Created); err != nil {
		return spaceMessage{}, err
	}
	if dev.ID != "" {
		if _, err := tx.Exec(`INSERT INTO space_read_cursors(owner, device_id, read_seq, updated)
			VALUES(?, ?, ?, ?)
			ON CONFLICT(owner, device_id) DO UPDATE SET
				read_seq = MAX(space_read_cursors.read_seq, excluded.read_seq),
				updated = excluded.updated`, owner, dev.ID, seq, created); err != nil {
			return spaceMessage{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return spaceMessage{}, err
	}
	att.URL = st.attachURL(att.ID)
	return spaceMessage{
		Seq: seq, Kind: kind, Sender: sender, ClientID: clientID,
		DeviceID: dev.ID, DeviceName: dev.Name, Platform: dev.Platform,
		Created: created, Attachments: []spaceAttachment{att},
	}, nil
}

// openSpaceAttachment 打开附件:存储库链接读源文件,普通附件读 space/files。
func (s *Server) openSpaceAttachment(st *spaceStore, att spaceAttachment) (*os.File, time.Time, error) {
	if att.VPath != "" {
		_, abs, err := s.cfg.Resolve(att.VPath)
		if err != nil {
			return nil, time.Time{}, err
		}
		f, err := os.Open(abs)
		if err != nil {
			return nil, time.Time{}, err
		}
		info, err := f.Stat()
		if err != nil {
			_ = f.Close()
			return nil, time.Time{}, err
		}
		return f, info.ModTime(), nil
	}
	f, err := os.Open(st.filePath(att.ID))
	if err != nil {
		return nil, time.Time{}, err
	}
	return f, time.Unix(att.Created, 0), nil
}

// spaceReplySnippet 生成引用摘要:合并空白并截断到 120 个字符。
func spaceReplySnippet(body string) string {
	s := strings.Join(strings.Fields(body), " ")
	if s == "" {
		return "[附件]"
	}
	if r := []rune(s); len(r) > 120 {
		return string(r[:120]) + "…"
	}
	return s
}

// list 按游标拉取消息,返回消息列表与当前最大 seq。
//   - before > 0:返回 seq < before 的最近 limit 条(升序),用于向前翻历史;
//   - after  > 0:返回 seq > after 的最早 limit 条(升序),用于增量补消息;
//   - 两者都为 0:返回最近 limit 条(升序),用于首屏。
func (st *spaceStore) list(owner string, after, before int64, limit int) ([]spaceMessage, int64, error) {
	if limit <= 0 {
		limit = spaceDefaultPage
	}
	if limit > spaceMaxPage {
		limit = spaceMaxPage
	}
	var latest int64
	if err := st.db.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM space_messages WHERE owner = ?`, owner).
		Scan(&latest); err != nil {
		return nil, 0, err
	}
	var rows *sql.Rows
	var err error
	switch {
	case before > 0:
		rows, err = st.db.Query(`SELECT `+spaceMessageColumns+`
			FROM space_messages WHERE owner = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
			owner, before, limit)
	case after > 0:
		rows, err = st.db.Query(`SELECT `+spaceMessageColumns+`
			FROM space_messages WHERE owner = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
			owner, after, limit)
	default:
		rows, err = st.db.Query(`SELECT `+spaceMessageColumns+`
			FROM space_messages WHERE owner = ? ORDER BY seq DESC LIMIT ?`, owner, limit)
	}
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	msgs := make([]spaceMessage, 0, limit)
	for rows.Next() {
		var m spaceMessage
		if err := scanSpaceMessage(rows, &m); err != nil {
			return nil, 0, err
		}
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	// DESC 查询与 after 增量都需要按 seq 升序交给客户端。
	if before > 0 || (after == 0 && before == 0) {
		for i, j := 0, len(msgs)-1; i < j; i, j = i+1, j-1 {
			msgs[i], msgs[j] = msgs[j], msgs[i]
		}
	}
	if err := st.attachAll(owner, msgs); err != nil {
		return nil, 0, err
	}
	return msgs, latest, nil
}

func (st *spaceStore) messageBySeq(owner string, seq int64) (spaceMessage, error) {
	var m spaceMessage
	err := st.db.QueryRow(`SELECT `+spaceMessageColumns+`
		FROM space_messages WHERE owner = ? AND seq = ?`, owner, seq).
		Scan(&m.Seq, &m.Kind, &m.Text, &m.Sender, &m.ClientID,
			&m.DeviceID, &m.DeviceName, &m.Platform, &m.Created,
			&m.ReplyTo, &m.ReplySender, &m.ReplyText)
	if err != nil {
		return spaceMessage{}, err
	}
	msgs := []spaceMessage{m}
	if err := st.attachAll(owner, msgs); err != nil {
		return spaceMessage{}, err
	}
	m.Attachments = msgs[0].Attachments
	return m, nil
}

// scanSpaceMessage 按 spaceMessageColumns 的顺序读取一行消息。
func scanSpaceMessage(rows *sql.Rows, m *spaceMessage) error {
	return rows.Scan(&m.Seq, &m.Kind, &m.Text, &m.Sender, &m.ClientID,
		&m.DeviceID, &m.DeviceName, &m.Platform, &m.Created,
		&m.ReplyTo, &m.ReplySender, &m.ReplyText)
}

// latest 返回当前账号的最大消息序号。
func (st *spaceStore) latest(owner string) (int64, error) {
	var latest int64
	err := st.db.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM space_messages WHERE owner = ?`, owner).Scan(&latest)
	return latest, err
}

// search 在正文与附件名中查找消息(按 seq 倒序,最多 100 条)。
func (st *spaceStore) search(owner, q string, limit int) ([]spaceMessage, error) {
	q = strings.TrimSpace(q)
	if q == "" {
		return []spaceMessage{}, nil
	}
	if limit <= 0 || limit > 100 {
		limit = 100
	}
	pattern := "%" + likeEscape(q) + "%"
	rows, err := st.db.Query(`SELECT `+spaceMessageColumns+` FROM space_messages m
		WHERE m.owner = ? AND (m.body LIKE ? ESCAPE '\' OR EXISTS (
			SELECT 1 FROM space_attachments a
			WHERE a.owner = m.owner AND a.message_seq = m.seq AND a.name LIKE ? ESCAPE '\'))
		ORDER BY m.seq DESC LIMIT ?`, owner, pattern, pattern, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	msgs := make([]spaceMessage, 0, limit)
	for rows.Next() {
		var m spaceMessage
		if err := scanSpaceMessage(rows, &m); err != nil {
			return nil, err
		}
		msgs = append(msgs, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := st.attachAll(owner, msgs); err != nil {
		return nil, err
	}
	return msgs, nil
}

// attachAll 一次性把附件挂到消息列表上,避免逐条查询。
func (st *spaceStore) attachAll(owner string, msgs []spaceMessage) error {
	if len(msgs) == 0 {
		return nil
	}
	bySeq := make(map[int64]int, len(msgs))
	args := make([]any, 0, len(msgs)+1)
	args = append(args, owner)
	for i := range msgs {
		bySeq[msgs[i].Seq] = i
		args = append(args, msgs[i].Seq)
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(msgs)), ",")
	rows, err := st.db.Query(`SELECT message_seq, id, name, size, mime, created
		FROM space_attachments WHERE owner = ? AND message_seq IN (`+placeholders+`)
		ORDER BY created ASC, id ASC`, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var seq int64
		var a spaceAttachment
		if err := rows.Scan(&seq, &a.ID, &a.Name, &a.Size, &a.Mime, &a.Created); err != nil {
			return err
		}
		a.URL = st.attachURL(a.ID)
		if i, ok := bySeq[seq]; ok {
			msgs[i].Attachments = append(msgs[i].Attachments, a)
		}
	}
	return rows.Err()
}

// attachment 按账号校验附件归属。
func (st *spaceStore) attachment(owner, id string) (spaceAttachment, error) {
	var a spaceAttachment
	err := st.db.QueryRow(`SELECT id, name, size, mime, created, vpath FROM space_attachments
		WHERE id = ? AND owner = ?`, id, owner).
		Scan(&a.ID, &a.Name, &a.Size, &a.Mime, &a.Created, &a.VPath)
	if err != nil {
		return spaceAttachment{}, err
	}
	a.URL = st.attachURL(a.ID)
	return a, nil
}

// delete 删除一条消息及其附件,返回需要从磁盘删除的附件 ID。
func (st *spaceStore) delete(owner string, seq int64) ([]string, error) {
	tx, err := st.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()

	rows, err := tx.Query(`SELECT id FROM space_attachments
		WHERE owner = ? AND message_seq = ? AND vpath = ''`, owner, seq)
	if err != nil {
		return nil, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`DELETE FROM space_attachments WHERE owner = ? AND message_seq = ?`, owner, seq); err != nil {
		return nil, err
	}
	res, err := tx.Exec(`DELETE FROM space_messages WHERE owner = ? AND seq = ?`, owner, seq)
	if err != nil {
		return nil, err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, sql.ErrNoRows
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ids, nil
}

// cleanupOrphans 删除超过 cutoff 仍未关联消息的附件记录,返回删除数量。
func (st *spaceStore) cleanupOrphans(cutoff time.Time) (int, error) {
	rows, err := st.db.Query(`SELECT id FROM space_attachments WHERE message_seq = 0 AND created < ?`,
		cutoff.Unix())
	if err != nil {
		return 0, err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	// 上传中断留下的 .part 按同一时限清理(与是否有孤立附件记录无关)。
	if entries, err := os.ReadDir(st.filesDir); err == nil {
		for _, e := range entries {
			if e.IsDir() || !strings.HasSuffix(e.Name(), ".part") {
				continue
			}
			if info, ierr := e.Info(); ierr == nil && info.ModTime().Before(cutoff) {
				_ = os.Remove(filepath.Join(st.filesDir, e.Name()))
			}
		}
	}
	if len(ids) == 0 {
		return 0, nil
	}
	if _, err := st.db.Exec(`DELETE FROM space_attachments WHERE message_seq = 0 AND created < ?`,
		cutoff.Unix()); err != nil {
		return 0, err
	}
	for _, id := range ids {
		_ = os.Remove(st.filePath(id))
	}
	return len(ids), nil
}

func (st *spaceStore) filePath(id string) string {
	return filepath.Join(st.filesDir, id+".bin")
}

func (s *Server) effectiveSpaceQuotaMB() int {
	if s.cfg.SpaceQuotaMB <= 0 {
		return defaultSpaceQuotaMB
	}
	return s.cfg.SpaceQuotaMB
}

func (s *Server) effectiveSpaceMaxFileMB() int {
	if s.cfg.SpaceMaxFileMB <= 0 {
		return defaultSpaceMaxFileMB
	}
	return s.cfg.SpaceMaxFileMB
}

func spaceMBToBytes(mb int) int64 {
	if mb > 1024*1024 {
		mb = 1024 * 1024
	}
	return int64(mb) << 20
}

func (s *Server) spaceQuotaBytes() int64 { return spaceMBToBytes(s.effectiveSpaceQuotaMB()) }
func (s *Server) spaceMaxFileBytes() int64 {
	return spaceMBToBytes(s.effectiveSpaceMaxFileMB())
}

// status 返回当前账号的未读数与实际附件占用(包含尚未发送的孤立附件)。
func (st *spaceStore) status(owner, deviceID string, quotaBytes, maxFileBytes int64, retentionDays int) (spaceStatus, error) {
	out := spaceStatus{QuotaBytes: quotaBytes, MaxFileBytes: maxFileBytes, RetentionDays: retentionDays}
	err := st.db.QueryRow(`SELECT read_seq FROM space_read_cursors WHERE owner = ? AND device_id = ?`,
		owner, deviceID).Scan(&out.ReadSeq)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return spaceStatus{}, err
	}
	if err := st.db.QueryRow(`SELECT COALESCE(MAX(seq), 0), COUNT(*),
		COALESCE(SUM(CASE WHEN seq > ? THEN 1 ELSE 0 END), 0)
		FROM space_messages WHERE owner = ?`, out.ReadSeq, owner).
		Scan(&out.Latest, &out.MessageCount, &out.Unread); err != nil {
		return spaceStatus{}, err
	}
	if err := st.db.QueryRow(`SELECT COALESCE(SUM(size), 0) FROM space_attachments
		WHERE owner = ? AND vpath = ''`, owner).
		Scan(&out.AttachmentBytes); err != nil {
		return spaceStatus{}, err
	}
	return out, nil
}

// markRead 单调推进游标,并把客户端序号钳制到当前 latest,避免错误的大序号藏掉未来消息。
func (st *spaceStore) markRead(owner, deviceID string, seq int64) error {
	if deviceID == "" {
		return errors.New("设备标识为空")
	}
	tx, err := st.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var latest int64
	if err := tx.QueryRow(`SELECT COALESCE(MAX(seq), 0) FROM space_messages WHERE owner = ?`, owner).
		Scan(&latest); err != nil {
		return err
	}
	if seq < 0 {
		seq = 0
	}
	if seq > latest {
		seq = latest
	}
	if _, err := tx.Exec(`INSERT INTO space_read_cursors(owner, device_id, read_seq, updated)
		VALUES(?, ?, ?, ?)
		ON CONFLICT(owner, device_id) DO UPDATE SET
			read_seq = MAX(space_read_cursors.read_seq, excluded.read_seq),
			updated = excluded.updated`, owner, deviceID, seq, time.Now().Unix()); err != nil {
		return err
	}
	return tx.Commit()
}

// spaceUploadBudget 返回一个新上传或续传会话最多可以占用的总字节数。
// 调用方必须持有 st.uploadMu;其他在途上传按声明大小预留,未知大小按已接收量计。
func (s *Server) spaceUploadBudget(st *spaceStore, owner, excludeID string) (int64, error) {
	quota := s.spaceQuotaBytes()
	var used int64
	if err := st.db.QueryRow(`SELECT COALESCE(SUM(size), 0) FROM space_attachments
		WHERE owner = ? AND vpath = ''`, owner).
		Scan(&used); err != nil {
		return 0, err
	}
	if used < 0 {
		return 0, errors.New("对话空间占用统计异常")
	}
	if used >= quota {
		return 0, nil
	}
	remaining := quota - used
	s.uploads.mu.RLock()
	defer s.uploads.mu.RUnlock()
	for _, other := range s.uploads.sessions {
		if !other.Space || other.Owner != owner || other.ID == excludeID {
			continue
		}
		reserved := other.Received
		if other.Size > 0 {
			reserved = other.Size
		}
		if reserved < 0 {
			return 0, errors.New("对话空间上传大小异常")
		}
		if reserved >= remaining {
			remaining = 0
			break
		}
		remaining -= reserved
	}
	if maxFile := s.spaceMaxFileBytes(); remaining > maxFile {
		remaining = maxFile
	}
	return remaining, nil
}

// cleanup 在事务中删除消息与附件记录;调用方在提交成功后再删除磁盘文件。
// owner 为空仅用于后台按保留期清理所有账号;all=true 时必须指定账号。
func (st *spaceStore) cleanup(owner string, cutoff time.Time, all bool) (int64, []spaceAttachment, error) {
	if all && owner == "" {
		return 0, nil, errors.New("拒绝清理所有账号的对话空间")
	}
	filter := "created < ?"
	args := []any{cutoff.Unix()}
	if all {
		filter = "owner = ?"
		args = []any{owner}
	} else if owner != "" {
		filter = "owner = ? AND created < ?"
		args = []any{owner, cutoff.Unix()}
	}

	tx, err := st.db.Begin()
	if err != nil {
		return 0, nil, err
	}
	defer func() { _ = tx.Rollback() }()
	var messageCount int64
	if err := tx.QueryRow(`SELECT COUNT(*) FROM space_messages WHERE `+filter, args...).
		Scan(&messageCount); err != nil {
		return 0, nil, err
	}
	attFilter := "message_seq IN (SELECT seq FROM space_messages WHERE " + filter + ")"
	attArgs := append([]any(nil), args...)
	if all {
		attFilter = "owner = ?" // 同时清掉上传后尚未关联消息的附件
		attArgs = []any{owner}
	}
	rows, err := tx.Query(`SELECT id, size, vpath FROM space_attachments WHERE `+attFilter, attArgs...)
	if err != nil {
		return 0, nil, err
	}
	var atts []spaceAttachment
	for rows.Next() {
		var a spaceAttachment
		if err := rows.Scan(&a.ID, &a.Size, &a.VPath); err != nil {
			rows.Close()
			return 0, nil, err
		}
		atts = append(atts, a)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, nil, err
	}
	if _, err := tx.Exec(`DELETE FROM space_attachments WHERE `+attFilter, attArgs...); err != nil {
		return 0, nil, err
	}
	if _, err := tx.Exec(`DELETE FROM space_messages WHERE `+filter, args...); err != nil {
		return 0, nil, err
	}
	if err := tx.Commit(); err != nil {
		return 0, nil, err
	}
	return messageCount, atts, nil
}

func (st *spaceStore) removeAttachmentFiles(atts []spaceAttachment) int64 {
	var freed int64
	for _, a := range atts {
		if a.VPath != "" {
			continue // 存储库链接不占空间,删除消息不能删源文件
		}
		if err := os.Remove(st.filePath(a.ID)); err == nil {
			freed += a.Size
		}
	}
	return freed
}

// ---- handlers ----

func (s *Server) currentSpaceStatus(st *spaceStore, r *http.Request) (spaceStatus, error) {
	owner := spaceOwner(r)
	return st.status(owner, spaceDeviceOf(r).ID, s.spaceQuotaBytes(), s.spaceMaxFileBytes(), s.cfg.SpaceRetentionDays)
}

// handleSpaceStatus GET /api/space/status — 未读角标、占用与当前策略。
func (s *Server) handleSpaceStatus(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	status, err := s.currentSpaceStatus(sp, r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取对话空间状态失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// handleSpaceRead POST /api/space/read {seq} — 单调推进本机已读游标。
func (s *Server) handleSpaceRead(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		Seq int64 `json:"seq"`
	}
	if err := readJSON(r, &req); err != nil || req.Seq < 0 {
		writeErr(w, http.StatusBadRequest, "已读序号无效")
		return
	}
	owner := spaceOwner(r)
	if err := sp.markRead(owner, spaceDeviceOf(r).ID, req.Seq); err != nil {
		writeErr(w, http.StatusInternalServerError, "保存已读状态失败: "+err.Error())
		return
	}
	status, err := s.currentSpaceStatus(sp, r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取未读状态失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

// handleSpaceCleanup POST /api/space/cleanup {all:true};all=false 时按保留期清理。
func (s *Server) handleSpaceCleanup(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		All bool `json:"all"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	if !req.All && s.cfg.SpaceRetentionDays <= 0 {
		writeErr(w, http.StatusBadRequest, "尚未设置对话保留期")
		return
	}
	cutoff := time.Now().AddDate(0, 0, -s.cfg.SpaceRetentionDays)
	messages, atts, err := sp.cleanup(spaceOwner(r), cutoff, req.All)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "清理对话空间失败: "+err.Error())
		return
	}
	freed := sp.removeAttachmentFiles(atts)
	status, err := s.currentSpaceStatus(sp, r)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取清理后状态失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "deletedMessages": messages, "deletedAttachments": len(atts),
		"freedBytes": freed, "status": status,
	})
}

// handleSpaceMessages GET /api/space/messages?after=&before=&limit=
func (s *Server) handleSpaceMessages(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	limit := spaceDefaultPage
	if v, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && v > 0 {
		limit = v
	}
	after, _ := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
	before, _ := strconv.ParseInt(r.URL.Query().Get("before"), 10, 64)
	owner := spaceOwner(r)
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query != "" {
		msgs, serr := sp.search(owner, query, limit)
		if serr != nil {
			writeErr(w, http.StatusInternalServerError, "搜索消息失败: "+serr.Error())
			return
		}
		latest, _ := sp.latest(owner)
		s.applySpaceAliases(msgs)
		writeJSON(w, http.StatusOK, map[string]any{
			"messages":   msgs,
			"latest":     latest,
			"query":      query,
			"total":      len(msgs),
			"serverTime": time.Now().Unix(),
		})
		return
	}
	msgs, latest, err := sp.list(owner, after, before, limit)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取消息失败: "+err.Error())
		return
	}
	s.applySpaceAliases(msgs)
	writeJSON(w, http.StatusOK, map[string]any{
		"messages":   msgs,
		"latest":     latest,
		"serverTime": time.Now().Unix(),
	})
}

// handleSpaceSend POST /api/space/messages {text, clientId, attachments:[id]}
func (s *Server) handleSpaceSend(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		Text        string   `json:"text"`
		ClientID    string   `json:"clientId"`
		Attachments []string `json:"attachments"`
		ReplyTo     int64    `json:"replyTo"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	text := strings.TrimSpace(req.Text)
	if utf8.RuneCountInString(text) > spaceMaxTextRunes {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("文字消息不能超过 %d 字", spaceMaxTextRunes))
		return
	}
	if text == "" && len(req.Attachments) == 0 {
		writeErr(w, http.StatusBadRequest, "消息不能为空")
		return
	}
	if len(req.Attachments) > spaceMaxAttachments {
		writeErr(w, http.StatusBadRequest, "单条消息附件过多")
		return
	}
	if len(req.ClientID) > 128 {
		writeErr(w, http.StatusBadRequest, "clientId 过长")
		return
	}
	owner := spaceOwner(r)
	msg, err := sp.send(owner, text, currentUserName(r), strings.TrimSpace(req.ClientID),
		req.Attachments, spaceDeviceOf(r), req.ReplyTo)
	if errors.Is(err, errSpaceAttachmentBusy) || errors.Is(err, errSpaceReplyMissing) {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "发送失败: "+err.Error())
		return
	}
	s.publishSpaceEvent(owner, "message", msg.Seq)
	out := []spaceMessage{msg}
	s.applySpaceAliases(out)
	writeJSON(w, http.StatusOK, out[0])
}

// handleSpaceDelete POST /api/space/messages/delete {seq}
func (s *Server) handleSpaceDelete(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		Seq int64 `json:"seq"`
	}
	if err := readJSON(r, &req); err != nil || req.Seq <= 0 {
		writeErr(w, http.StatusBadRequest, "消息序号无效")
		return
	}
	ids, err := sp.delete(spaceOwner(r), req.Seq)
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "消息不存在")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "删除失败: "+err.Error())
		return
	}
	for _, id := range ids {
		_ = os.Remove(sp.filePath(id))
	}
	s.publishSpaceEvent(spaceOwner(r), "delete", req.Seq)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// handleSpaceShare POST /api/space/share {vpath} 把存储库文件作为链接分享到对话空间。
func (s *Server) handleSpaceShare(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		VPath    string `json:"vpath"`
		ClientID string `json:"clientId"`
	}
	if err := readJSON(r, &req); err != nil || strings.TrimSpace(req.VPath) == "" {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	_, abs, err := s.cfg.Resolve(strings.TrimSpace(req.VPath))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.inVault(abs) || s.inTrash(abs) {
		writeErr(w, http.StatusForbidden, "该位置的文件不能分享到对话空间")
		return
	}
	info, err := os.Stat(abs)
	if err != nil || info.IsDir() {
		writeErr(w, http.StatusNotFound, "文件不存在")
		return
	}
	if info.Size() > s.spaceMaxFileBytes() {
		writeErr(w, http.StatusRequestEntityTooLarge, "文件超过对话空间单文件上限")
		return
	}
	mimeType := mime.TypeByExtension(filepath.Ext(abs))
	if mimeType == "" {
		mimeType = "application/octet-stream"
	}
	owner := spaceOwner(r)
	msg, err := sp.shareFile(owner, req.VPath, filepath.Base(abs), info.Size(), mimeType,
		currentUserName(r), strings.TrimSpace(req.ClientID), spaceDeviceOf(r))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "分享失败: "+err.Error())
		return
	}
	s.publishSpaceEvent(owner, "message", msg.Seq)
	out := []spaceMessage{msg}
	s.applySpaceAliases(out)
	writeJSON(w, http.StatusOK, out[0])
}

// handleSpaceAttachment GET /api/space/attachment?id=&dl=1
func (s *Server) handleSpaceAttachment(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	att, err := sp.attachment(spaceOwner(r), r.URL.Query().Get("id"))
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "附件不存在")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取附件失败: "+err.Error())
		return
	}
	f, modTime, err := s.openSpaceAttachment(sp, att)
	if err != nil {
		writeErr(w, http.StatusNotFound, "附件文件不存在")
		return
	}
	defer f.Close()
	if ct := strings.TrimSpace(att.Mime); ct != "" {
		w.Header().Set("Content-Type", ct)
	}
	disp := "inline"
	if r.URL.Query().Get("dl") == "1" || !isInlineMime(att.Mime) {
		disp = "attachment"
	}
	if cd := mime.FormatMediaType(disp, map[string]string{"filename": att.Name}); cd != "" {
		w.Header().Set("Content-Disposition", cd)
	}
	// 附件按随机 ID 不可变,允许客户端缓存,减少重复下载。
	w.Header().Set("Cache-Control", "private, max-age=86400")
	http.ServeContent(w, r, att.Name, modTime, f)
}

func isInlineMime(m string) bool {
	m = strings.ToLower(strings.TrimSpace(m))
	return strings.HasPrefix(m, "image/") || strings.HasPrefix(m, "video/") ||
		strings.HasPrefix(m, "audio/") || strings.HasPrefix(m, "text/") ||
		m == "application/pdf"
}

// handleSpaceAttachmentSave POST /api/space/attachments/save {id, vpath}
// 把对话附件显式复制到用户指定的普通存储库目录。
func (s *Server) handleSpaceAttachmentSave(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		ID    string `json:"id"`
		VPath string `json:"vpath"`
	}
	if err := readJSON(r, &req); err != nil || strings.TrimSpace(req.ID) == "" {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	att, err := sp.attachment(spaceOwner(r), req.ID)
	if errors.Is(err, sql.ErrNoRows) {
		writeErr(w, http.StatusNotFound, "附件不存在")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "读取附件失败: "+err.Error())
		return
	}
	lib, dirAbs, err := s.cfg.Resolve(req.VPath)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if s.inVault(dirAbs) {
		writeErr(w, http.StatusForbidden, "请通过「隐私保险箱」保存")
		return
	}
	if lib.ReadOnly {
		writeErr(w, http.StatusForbidden, errReadOnly.Error())
		return
	}
	if info, statErr := os.Stat(dirAbs); statErr != nil || !info.IsDir() {
		writeErr(w, http.StatusNotFound, "目标目录不存在")
		return
	}
	src, _, err := s.openSpaceAttachment(sp, att)
	if err != nil {
		writeErr(w, http.StatusNotFound, "附件文件不存在")
		return
	}
	defer src.Close()
	name := att.Name
	if !SafeName(name) {
		name = "附件"
	}
	dest := filepath.Join(dirAbs, uniqueName(dirAbs, name))
	out, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "保存失败: "+err.Error())
		return
	}
	if _, err := io.Copy(out, src); err != nil {
		_ = out.Close()
		_ = os.Remove(dest)
		writeErr(w, http.StatusInternalServerError, "保存失败: "+err.Error())
		return
	}
	if err := out.Close(); err != nil {
		_ = os.Remove(dest)
		writeErr(w, http.StatusInternalServerError, "保存失败: "+err.Error())
		return
	}
	vpath := VirtualPath(lib, dest)
	s.indexUpdate(IndexChange{Add: vpath})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "vpath": vpath, "name": filepath.Base(dest),
	})
}

// handleSpaceUploadInit POST /api/space/upload/init {name, size, mime}
// 后续分块仍走 /api/upload/chunk,完成走 /api/upload/complete(space 分支)。
func (s *Server) handleSpaceUploadInit(w http.ResponseWriter, r *http.Request) {
	sp := s.spaceStore()
	if sp == nil {
		writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
		return
	}
	var req struct {
		Name string `json:"name"`
		Size int64  `json:"size"`
		Mime string `json:"mime"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "请求格式错误")
		return
	}
	if req.Size < 0 {
		writeErr(w, http.StatusBadRequest, "文件大小不能为负数")
		return
	}
	if req.Size > s.spaceMaxFileBytes() {
		writeErr(w, http.StatusRequestEntityTooLarge,
			fmt.Sprintf("%s(%d MB)", errSpaceFileTooLarge.Error(), s.effectiveSpaceMaxFileMB()))
		return
	}
	if !SafeName(req.Name) {
		writeErr(w, http.StatusBadRequest, "文件名不合法")
		return
	}
	mimeType := sanitizeMime(req.Mime, req.Name)
	sp.uploadMu.Lock()
	defer sp.uploadMu.Unlock()
	budget, err := s.spaceUploadBudget(sp, spaceOwner(r), "")
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "校验对话空间配额失败: "+err.Error())
		return
	}
	if req.Size > budget {
		writeErr(w, http.StatusRequestEntityTooLarge,
			fmt.Sprintf("%s(每账号上限 %d MB)", errSpaceQuota.Error(), s.effectiveSpaceQuotaMB()))
		return
	}
	sess, err := s.uploads.reserveSpace(spaceOwner(r), sp.filesDir, req.Name, req.Size, mimeType)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "准备上传失败: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"uploadId":  sess.ID,
		"received":  sess.Received,
		"chunkSize": chunkSize,
	})
}

// sanitizeMime 过滤非法字符并按扩展名补齐,避免把任意字符串写进响应头。
func sanitizeMime(raw, name string) string {
	m := strings.TrimSpace(raw)
	if strings.ContainsAny(m, "\r\n") || len(m) > 128 {
		m = ""
	}
	if m == "" {
		m = mime.TypeByExtension(filepath.Ext(name))
	}
	if m == "" {
		m = "application/octet-stream"
	}
	return m
}

// finalizeSpaceUpload 在调用方持有 sess.mu 时把 .part 落到最终文件并写入附件表。
func (s *Server) finalizeSpaceUpload(sess *uploadSession) (spaceAttachment, error) {
	sp := s.spaceStore()
	if sp == nil {
		return spaceAttachment{}, errors.New("对话空间不可用")
	}
	sp.uploadMu.Lock()
	defer sp.uploadMu.Unlock()
	if sess.Received > s.spaceMaxFileBytes() {
		return spaceAttachment{}, errSpaceFileTooLarge
	}
	budget, err := s.spaceUploadBudget(sp, sess.Owner, sess.ID)
	if err != nil {
		return spaceAttachment{}, err
	}
	if sess.Received > budget {
		return spaceAttachment{}, errSpaceQuota
	}
	sess.closePart()
	if err := os.Rename(sess.DestAbs+".part", sess.DestAbs); err != nil {
		return spaceAttachment{}, err
	}
	att := spaceAttachment{
		ID:      sess.AttachmentID,
		Name:    sess.FileName,
		Size:    sess.Received,
		Mime:    sess.Mime,
		Created: time.Now().Unix(),
	}
	att.URL = sp.attachURL(att.ID)
	_, err = sp.db.Exec(`INSERT INTO space_attachments(id, owner, message_seq, name, size, mime, path, created)
		VALUES(?, ?, 0, ?, ?, ?, ?, ?)`,
		att.ID, sess.Owner, att.Name, att.Size, att.Mime, filepath.Base(sess.DestAbs), att.Created)
	if err != nil {
		_ = os.Remove(sess.DestAbs)
		return spaceAttachment{}, err
	}
	return att, nil
}
