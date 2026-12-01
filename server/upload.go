package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// chunkSize is the upload chunk size advertised to clients. 16 MiB 把 5 GB 文件的
// HTTP 往返次数从约 640 次降到 320 次,单块内存占用仍在可控范围。
const chunkSize = 16 << 20

// uploadCopyBuf 复用上传分片的读取缓冲,避免每个分片分配 256 KiB。
var uploadCopyBuf = sync.Pool{
	New: func() any {
		b := make([]byte, 256<<10)
		return &b
	},
}

// uploadSession tracks one in-flight resumable upload.
type uploadSession struct {
	mu        sync.Mutex
	ID        string
	LibID     string
	DestAbs   string
	Size      int64
	Received  int64
	StartedAt int64
	// part 是常驻的 .part 句柄。分片之间不再反复 open/close/seek,
	// 5 GB 文件可少 300+ 次文件句柄操作;受 mu 保护,会话结束/清理时关闭。
	part *os.File
	// Space 为 true 表示这是对话空间附件上传:完成后写入附件表,
	// 不进入存储库索引;Owner/AttachmentID/FileName/Mime 仅此时使用。
	Space        bool
	Owner        string
	AttachmentID string
	FileName     string
	Mime         string
	// OwnerKey 是创建会话时的账号隔离键(playbackUserKey)。后续
	// status/chunk/complete/abort 必须来自同一账号,避免 uploadId 被当作
	// 可转交的 bearer 凭据。创建后不再修改。
	OwnerKey string
}

// partFile 返回常驻的 .part 句柄,首次调用时打开。调用方必须持有 sess.mu。
func (s *uploadSession) partFile() (*os.File, error) {
	if s.part != nil {
		return s.part, nil
	}
	f, err := os.OpenFile(s.DestAbs+".part", os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	s.part = f
	return f, nil
}

// closePart 关闭并释放常驻句柄(幂等)。调用方必须持有 sess.mu。
func (s *uploadSession) closePart() {
	if s.part == nil {
		return
	}
	_ = s.part.Close()
	s.part = nil
}

type uploadSessionStore struct {
	mu       sync.RWMutex
	sessions map[string]*uploadSession
}

func newUploadSessionStore() *uploadSessionStore {
	return &uploadSessionStore{sessions: make(map[string]*uploadSession)}
}

// Count 返回当前活跃上传会话数量。
func (u *uploadSessionStore) Count() int {
	u.mu.RLock()
	defer u.mu.RUnlock()
	return len(u.sessions)
}

func (us *uploadSessionStore) reserve(ownerKey, libID, dir, name string, size int64) (*uploadSession, error) {
	us.mu.Lock()
	defer us.mu.Unlock()

	for suffix := 0; ; suffix++ {
		candidateName := name
		if suffix > 0 {
			ext := filepath.Ext(name)
			base := strings.TrimSuffix(name, ext)
			candidateName = fmt.Sprintf("%s (%d)%s", base, suffix, ext)
		}
		dest := filepath.Join(dir, candidateName)

		if _, err := os.Stat(dest); err == nil {
			continue
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}

		inUse := false
		for _, active := range us.sessions {
			if strings.EqualFold(filepath.Clean(active.DestAbs), filepath.Clean(dest)) {
				inUse = true
				break
			}
		}
		if inUse {
			continue
		}

		received := int64(0)
		if st, err := os.Stat(dest + ".part"); err == nil {
			received = st.Size()
			if size > 0 && received > size {
				return nil, fmt.Errorf("已有临时文件大小超过本次上传声明")
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}

		sess := &uploadSession{
			ID:        newUploadID(),
			LibID:     libID,
			DestAbs:   dest,
			Size:      size,
			Received:  received,
			StartedAt: time.Now().Unix(),
			OwnerKey:  ownerKey,
		}
		us.sessions[sess.ID] = sess
		return sess, nil
	}
}

// reserveSpace 为对话空间附件创建一个上传会话。目标文件按随机附件 ID 命名,
// 因此不存在同名冲突;未完成的 .part 由后台维护统一清理。
func (us *uploadSessionStore) reserveSpace(owner, filesDir, name string, size int64, mimeType string) (*uploadSession, error) {
	if err := os.MkdirAll(filesDir, 0o755); err != nil {
		return nil, err
	}
	attID := newUploadID()
	dest := filepath.Join(filesDir, attID+".bin")
	var received int64
	if st, err := os.Stat(dest + ".part"); err == nil {
		received = st.Size()
		if size > 0 && received > size {
			return nil, fmt.Errorf("已有临时文件大小超过本次上传声明")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	sess := &uploadSession{
		ID:           newUploadID(),
		DestAbs:      dest,
		Size:         size,
		Received:     received,
		StartedAt:    time.Now().Unix(),
		Space:        true,
		Owner:        owner,
		AttachmentID: attID,
		FileName:     name,
		Mime:         mimeType,
		OwnerKey:     owner,
	}
	us.mu.Lock()
	us.sessions[sess.ID] = sess
	us.mu.Unlock()
	return sess, nil
}

func (us *uploadSessionStore) get(id string) (*uploadSession, bool) {
	us.mu.RLock()
	defer us.mu.RUnlock()
	sess, ok := us.sessions[id]
	return sess, ok
}

func (us *uploadSessionStore) isCurrent(sess *uploadSession) bool {
	us.mu.RLock()
	defer us.mu.RUnlock()
	return us.sessions[sess.ID] == sess
}

func (us *uploadSessionStore) remove(sess *uploadSession) {
	us.mu.Lock()
	defer us.mu.Unlock()
	if us.sessions[sess.ID] == sess {
		delete(us.sessions, sess.ID)
	}
}

// closeAll 关闭所有会话的常驻句柄(测试清理用;运行期由空闲清理负责)。
func (us *uploadSessionStore) closeAll() {
	us.mu.RLock()
	all := make([]*uploadSession, 0, len(us.sessions))
	for _, sess := range us.sessions {
		all = append(all, sess)
	}
	us.mu.RUnlock()
	for _, sess := range all {
		sess.mu.Lock()
		sess.closePart()
		sess.mu.Unlock()
	}
}

// cleanupIdle 移除 StartedAt 早于 cutoff 的上传会话,并尽力删除对应的 .part 临时文件。
// 返回被清理的会话数量。StartedAt 创建后不再修改,可直接在锁内读取。
func (us *uploadSessionStore) cleanupIdle(cutoff time.Time) int {
	us.mu.Lock()
	var stale []*uploadSession
	for id, sess := range us.sessions {
		if sess.StartedAt < cutoff.Unix() {
			stale = append(stale, sess)
			delete(us.sessions, id)
		}
	}
	us.mu.Unlock()

	removed := 0
	for _, sess := range stale {
		// 关闭常驻句柄后再删临时文件(Windows 下打开中的文件无法删除)。
		sess.mu.Lock()
		sess.closePart()
		sess.mu.Unlock()
		// 删除临时文件是「尽力而为」,失败(如已被完成上传改名)不影响会话清理。
		_ = os.Remove(sess.DestAbs + ".part")
		removed++
	}
	return removed
}

// ---- handlers ----

// uploadOwned 确认上传会话属于当前账号。它把 uploadId 限定为「创建者本人的续传凭据」,
// 不同账号拿到同一 ID 也按不存在处理,避免泄露会话是否存在。
func (s *Server) uploadOwned(r *http.Request, sess *uploadSession) bool {
	return sess.OwnerKey == playbackUserKey(r)
}

// handleUploadInit creates an upload session.
// Request: {"vpath":"/lib1/videos","name":"movie.mp4","size":12345}
// Response: {"uploadId":"...","received":0,"chunkSize":16777216}
func (s *Server) handleUploadInit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		VPath string `json:"vpath"`
		Name  string `json:"name"`
		Size  int64  `json:"size"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if req.Size < 0 {
		writeErr(w, 400, "文件大小不能为负数")
		return
	}
	if !SafeName(req.Name) {
		writeErr(w, 400, "文件名不合法")
		return
	}
	lib, dirAbs, err := s.cfg.Resolve(req.VPath)
	if err != nil {
		writeErr(w, 400, err.Error())
		return
	}
	if s.inVault(dirAbs) {
		writeErr(w, 403, "请通过「隐私保险箱」上传")
		return
	}
	if lib.ReadOnly {
		writeErr(w, 403, errReadOnly.Error())
		return
	}
	if info, err := os.Stat(dirAbs); err != nil || !info.IsDir() {
		writeErr(w, 404, "目标目录不存在")
		return
	}
	sess, err := s.uploads.reserve(playbackUserKey(r), lib.ID, dirAbs, req.Name, req.Size)
	if err != nil {
		writeErr(w, 500, "准备上传失败: "+err.Error())
		return
	}
	writeJSON(w, 200, map[string]any{
		"uploadId":  sess.ID,
		"received":  sess.Received,
		"chunkSize": chunkSize,
	})
}

// handleUploadStatus reports progress for resume.
func (s *Server) handleUploadStatus(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.uploads.get(r.URL.Query().Get("id"))
	if !ok {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	if !s.uploadOwned(r, sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !s.uploads.isCurrent(sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	writeJSON(w, 200, map[string]any{
		"received":  sess.Received,
		"size":      sess.Size,
		"chunkSize": chunkSize,
		"done":      sess.Size > 0 && sess.Received >= sess.Size,
	})
}

// handleUploadChunk appends one chunk. Query: id, offset. Body: raw bytes.
func (s *Server) handleUploadChunk(w http.ResponseWriter, r *http.Request) {
	id := r.URL.Query().Get("id")
	offset, err := strconv.ParseInt(r.URL.Query().Get("offset"), 10, 64)
	if err != nil {
		writeErr(w, 400, "offset 无效")
		return
	}
	sess, ok := s.uploads.get(id)
	if !ok {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	if !s.uploadOwned(r, sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !s.uploads.isCurrent(sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	if offset != sess.Received {
		writeErr(w, 409, fmt.Sprintf("offset 不匹配,期望 %d,收到 %d", sess.Received, offset))
		return
	}
	maxChunk := int64(chunkSize)
	if sess.Space {
		sp := s.spaceStore()
		if sp == nil {
			writeErr(w, http.StatusServiceUnavailable, "对话空间不可用")
			return
		}
		sp.uploadMu.Lock()
		defer sp.uploadMu.Unlock()
		budget, err := s.spaceUploadBudget(sp, sess.Owner, sess.ID)
		if err != nil {
			writeErr(w, 500, "校验对话空间配额失败: "+err.Error())
			return
		}
		allowance := budget - sess.Received
		if allowance <= 0 {
			writeErr(w, http.StatusRequestEntityTooLarge, "附件超过单文件上限或对话空间配额")
			return
		}
		if allowance < maxChunk {
			maxChunk = allowance
		}
	}
	if sess.Size > 0 {
		remaining := sess.Size - sess.Received
		if remaining <= 0 {
			writeErr(w, 409, "上传数据已达到声明大小")
			return
		}
		if remaining < maxChunk {
			maxChunk = remaining
		}
	}
	if r.ContentLength > maxChunk {
		writeErr(w, http.StatusRequestEntityTooLarge, "分块超过允许大小")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxChunk)

	// 复用会话常驻句柄;TRUNCATE/SEEK 只用于丢弃上次失败分片可能残留的尾部。
	f, err := sess.partFile()
	if err != nil {
		writeErr(w, 500, "写文件失败: "+err.Error())
		return
	}
	start := sess.Received
	if err := f.Truncate(start); err != nil {
		sess.closePart()
		writeErr(w, 500, "准备临时文件失败: "+err.Error())
		return
	}
	if _, err := f.Seek(start, io.SeekStart); err != nil {
		sess.closePart()
		writeErr(w, 500, "定位临时文件失败: "+err.Error())
		return
	}
	// 复用 256 KiB 缓冲,减少分片写入的系统调用次数。
	buf := uploadCopyBuf.Get().(*[]byte)
	n, copyErr := io.CopyBuffer(f, r.Body, *buf)
	uploadCopyBuf.Put(buf)
	if copyErr != nil {
		// 回滚到分片起点后关闭句柄:错误分支较少发生,重试时会重新打开。
		if truncateErr := f.Truncate(start); truncateErr != nil {
			sess.closePart()
			writeErr(w, 500, "回滚不完整分块失败: "+truncateErr.Error())
			return
		}
		sess.closePart()
		var maxErr *http.MaxBytesError
		if errors.As(copyErr, &maxErr) {
			writeErr(w, http.StatusRequestEntityTooLarge, "分块超过允许大小")
			return
		}
		writeErr(w, 500, "接收数据失败: "+copyErr.Error())
		return
	}
	if n == 0 {
		sess.closePart()
		writeErr(w, 400, "上传分块不能为空")
		return
	}
	sess.Received += n
	writeJSON(w, 200, map[string]any{"received": sess.Received})
}

// handleUploadComplete renames .part to the final file.
func (s *Server) handleUploadComplete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UploadID string `json:"uploadId"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	sess, ok := s.uploads.get(req.UploadID)
	if !ok {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	if !s.uploadOwned(r, sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !s.uploads.isCurrent(sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	if sess.Size > 0 && sess.Received != sess.Size {
		writeErr(w, 409, fmt.Sprintf("已接收 %d 字节,声明大小为 %d 字节", sess.Received, sess.Size))
		return
	}
	// 对话空间附件:落到 space/files 并写入附件表,不进入文件索引。
	if sess.Space {
		att, err := s.finalizeSpaceUpload(sess)
		if errors.Is(err, errSpaceQuota) || errors.Is(err, errSpaceFileTooLarge) {
			writeErr(w, http.StatusRequestEntityTooLarge, err.Error())
			return
		}
		if err != nil {
			writeErr(w, 500, "完成失败: "+err.Error())
			return
		}
		s.uploads.remove(sess)
		writeJSON(w, 200, map[string]any{"attachment": att})
		return
	}
	lib := s.cfg.LibraryByID(sess.LibID)
	if lib == nil {
		sess.closePart()
		writeErr(w, 500, "存储库已移除")
		return
	}
	// Windows 下重命名前必须先关闭常驻句柄。
	sess.closePart()
	if err := os.Rename(sess.DestAbs+".part", sess.DestAbs); err != nil {
		writeErr(w, 500, "完成失败: "+err.Error())
		return
	}
	s.uploads.remove(sess)
	s.indexUpdate(IndexChange{Add: VirtualPath(lib, sess.DestAbs)})
	writeJSON(w, 200, map[string]string{
		"vpath": VirtualPath(lib, sess.DestAbs),
		"name":  filepath.Base(sess.DestAbs),
	})
}

// handleUploadAbort discards a session and its partial file (used when the
// user cancels an upload).
func (s *Server) handleUploadAbort(w http.ResponseWriter, r *http.Request) {
	var req struct {
		UploadID string `json:"uploadId"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	sess, ok := s.uploads.get(req.UploadID)
	if !ok {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	if !s.uploadOwned(r, sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if !s.uploads.isCurrent(sess) {
		writeErr(w, 404, "上传会话不存在")
		return
	}
	// 先关闭常驻句柄,否则 Windows 上删除会失败(文件被占用)。
	sess.closePart()
	if err := os.Remove(sess.DestAbs + ".part"); err != nil && !errors.Is(err, os.ErrNotExist) {
		writeErr(w, 500, "清理临时文件失败: "+err.Error())
		return
	}
	s.uploads.remove(sess)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// ---- helpers ----

func newUploadID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// uniqueName finds "name (1).ext", "name (2).ext" ... inside dir.
func uniqueName(dir, name string) string {
	x := filepath.Ext(name)
	base := strings.TrimSuffix(name, x)
	for i := 1; ; i++ {
		cand := fmt.Sprintf("%s (%d)%s", base, i, x)
		if _, err := os.Stat(filepath.Join(dir, cand)); err != nil {
			return cand
		}
	}
}
