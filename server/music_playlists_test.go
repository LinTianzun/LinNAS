package main

// music_playlists_test.go 为音乐自定义歌单模块(music_playlists.go)补齐单元测试。
// 覆盖:新建/读取/更新/删除、按账号隔离、持久化重载、原子写。

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func newPlaylistTestServer(t *testing.T) *Server {
	t.Helper()
	return &Server{playlists: newPlaylistStore(t.TempDir())}
}

func reqAs(t *testing.T, s *Session, method, target string, body string) *http.Request {
	t.Helper()
	var rdr *strings.Reader
	if body == "" {
		rdr = strings.NewReader("")
	} else {
		rdr = strings.NewReader(body)
	}
	req := httptest.NewRequest(method, target, rdr)
	return req.WithContext(withUser(req.Context(), s))
}

func TestPlaylistCreateListUpdateDelete(t *testing.T) {
	s := newPlaylistTestServer(t)
	sess := &Session{UserID: "u1", Username: "alice"}

	// 1) 新建
	createRec := httptest.NewRecorder()
	s.handleMusicPlaylistsCreate(createRec, reqAs(t, sess, http.MethodPost, "/api/music/playlists",
		`{"name":"通勤","items":[{"path":"/lib1/music/a.mp3","name":"a.mp3","size":123,"modTime":1795923293}]}`))
	if createRec.Code != http.StatusOK {
		t.Fatalf("create status=%d body=%s", createRec.Code, createRec.Body.String())
	}
	var created playlist
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("create 响应不是歌单 JSON: %v", err)
	}
	if created.ID == "" || created.Name != "通勤" || len(created.Items) != 1 || created.Items[0].Path != "/lib1/music/a.mp3" {
		t.Fatalf("create 返回不符: %+v", created)
	}
	if created.CreatedAt == 0 || created.UpdatedAt == 0 {
		t.Fatalf("create 时间戳缺失: %+v", created)
	}

	// 2) 读取
	listRec := httptest.NewRecorder()
	s.handleMusicPlaylistsList(listRec, reqAs(t, sess, http.MethodGet, "/api/music/playlists", ""))
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status=%d body=%s", listRec.Code, listRec.Body.String())
	}
	if !strings.Contains(listRec.Body.String(), `"playlists"`) || !strings.Contains(listRec.Body.String(), `"通勤"`) {
		t.Fatalf("list 响应缺少歌单: %s", listRec.Body.String())
	}

	// 3) 更新(改名 + 换曲目)
	updRec := httptest.NewRecorder()
	s.handleMusicPlaylistsUpdate(updRec, reqAs(t, sess, http.MethodPut, "/api/music/playlists",
		`{"id":"`+created.ID+`","name":"夜跑","items":[{"path":"/lib1/music/b.mp3"}]}`))
	if updRec.Code != http.StatusOK {
		t.Fatalf("update status=%d body=%s", updRec.Code, updRec.Body.String())
	}
	var updated playlist
	if err := json.Unmarshal(updRec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("update 响应不是歌单 JSON: %v", err)
	}
	if updated.Name != "夜跑" || len(updated.Items) != 1 || updated.Items[0].Path != "/lib1/music/b.mp3" {
		t.Fatalf("update 返回不符: %+v", updated)
	}
	// 名字缺省时用路径末段补齐
	if updated.Items[0].Name != "b.mp3" {
		t.Fatalf("items 名字应补齐为路径末段: %+v", updated.Items[0])
	}

	// 4) 删除
	delRec := httptest.NewRecorder()
	s.handleMusicPlaylistsDelete(delRec, reqAs(t, sess, http.MethodDelete, "/api/music/playlists?id="+created.ID, ""))
	if delRec.Code != http.StatusOK {
		t.Fatalf("delete status=%d body=%s", delRec.Code, delRec.Body.String())
	}
	listRec2 := httptest.NewRecorder()
	s.handleMusicPlaylistsList(listRec2, reqAs(t, sess, http.MethodGet, "/api/music/playlists", ""))
	if strings.Contains(listRec2.Body.String(), `"通勤"`) || strings.Contains(listRec2.Body.String(), `"夜跑"`) {
		t.Fatalf("删除后不应还能看到歌单: %s", listRec2.Body.String())
	}

	// 5) 删除不存在的歌单 → 404
	delRec2 := httptest.NewRecorder()
	s.handleMusicPlaylistsDelete(delRec2, reqAs(t, sess, http.MethodDelete, "/api/music/playlists?id=pl_missing", ""))
	if delRec2.Code != http.StatusNotFound {
		t.Fatalf("delete 不存在应 404, got %d", delRec2.Code)
	}

	// 6) 参数校验:空歌单名 400、更新缺 id 400
	badRec := httptest.NewRecorder()
	s.handleMusicPlaylistsCreate(badRec, reqAs(t, sess, http.MethodPost, "/api/music/playlists", `{"name":"  "}`))
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("空歌单名应 400, got %d", badRec.Code)
	}
	badRec2 := httptest.NewRecorder()
	s.handleMusicPlaylistsUpdate(badRec2, reqAs(t, sess, http.MethodPut, "/api/music/playlists", `{"name":"x"}`))
	if badRec2.Code != http.StatusBadRequest {
		t.Fatalf("更新缺 id 应 400, got %d", badRec2.Code)
	}
}

func TestPlaylistPerUserIsolation(t *testing.T) {
	s := newPlaylistTestServer(t)
	alice := &Session{UserID: "u1", Username: "alice"}
	bob := &Session{UserID: "u2", Username: "bob"}

	rec := httptest.NewRecorder()
	s.handleMusicPlaylistsCreate(rec, reqAs(t, alice, http.MethodPost, "/api/music/playlists", `{"name":"阿列克斯的歌单"}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("create status=%d", rec.Code)
	}
	var created playlist
	_ = json.Unmarshal(rec.Body.Bytes(), &created)

	// bob 看不到 alice 的歌单;也改不掉、删不掉。
	bobList := httptest.NewRecorder()
	s.handleMusicPlaylistsList(bobList, reqAs(t, bob, http.MethodGet, "/api/music/playlists", ""))
	if strings.Contains(bobList.Body.String(), "阿列克斯的歌单") {
		t.Fatalf("bob 不应看到 alice 的歌单: %s", bobList.Body.String())
	}
	bobUpd := httptest.NewRecorder()
	s.handleMusicPlaylistsUpdate(bobUpd, reqAs(t, bob, http.MethodPut, "/api/music/playlists",
		`{"id":"`+created.ID+`","name":"被抢走了"}`))
	if bobUpd.Code != http.StatusNotFound {
		t.Fatalf("bob 更新别人的歌单应 404, got %d", bobUpd.Code)
	}
	bobDel := httptest.NewRecorder()
	s.handleMusicPlaylistsDelete(bobDel, reqAs(t, bob, http.MethodDelete, "/api/music/playlists?id="+created.ID, ""))
	if bobDel.Code != http.StatusNotFound {
		t.Fatalf("bob 删除别人的歌单应 404, got %d", bobDel.Code)
	}
	// alice 仍然拥有原歌单,且名字未被篡改。
	aliceList := httptest.NewRecorder()
	s.handleMusicPlaylistsList(aliceList, reqAs(t, alice, http.MethodGet, "/api/music/playlists", ""))
	if !strings.Contains(aliceList.Body.String(), "阿列克斯的歌单") {
		t.Fatalf("alice 自己的歌单丢失: %s", aliceList.Body.String())
	}
}

func TestPlaylistPersistenceReload(t *testing.T) {
	dataDir := t.TempDir()
	s := &Server{playlists: newPlaylistStore(dataDir)}
	sess := &Session{UserID: "u1", Username: "alice"}
	// 隔离键由 playlistUserKey 决定(优先 UserID),这里取实际落盘用的键。
	key := playlistUserKey(reqAs(t, sess, http.MethodGet, "/api/music/playlists", ""))

	rec := httptest.NewRecorder()
	s.handleMusicPlaylistsCreate(rec, reqAs(t, sess, http.MethodPost, "/api/music/playlists",
		`{"name":"持久化","items":[{"path":"/lib1/m.mp3","name":"m.mp3"}]}`))
	if rec.Code != http.StatusOK {
		t.Fatalf("create status=%d", rec.Code)
	}

	// 文件确实落盘,且没有残留的 .tmp(原子替换把临时文件挪成了正式文件)。
	raw, err := os.ReadFile(s.playlists.path)
	if err != nil {
		t.Fatalf("playlists.json 未落盘: %v", err)
	}
	var doc playlistsDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatalf("playlists.json 不是合法 JSON: %v", err)
	}
	if len(doc.Playlists[key]) != 1 || doc.Playlists[key][0].Name != "持久化" {
		t.Fatalf("playlists.json 内容不符(键 %q): %s", key, raw)
	}
	if _, err := os.Stat(s.playlists.path + ".tmp"); err == nil {
		t.Fatal("原子写后不应残留 .tmp 文件")
	}

	// 新建一个 store 指向同一目录:数据应完整重载。
	reloaded := newPlaylistStore(dataDir)
	got := reloaded.List(key)
	if len(got) != 1 || got[0].Name != "持久化" || len(got[0].Items) != 1 || got[0].Items[0].Path != "/lib1/m.mp3" {
		t.Fatalf("重载后的歌单不符: %+v", got)
	}
	// 其他账号的分组是空的(按账号隔离)。
	if others := reloaded.List("id:someone-else"); len(others) != 0 {
		t.Fatalf("别的账号不应有歌单: %+v", others)
	}
}

func TestPlaylistStoreAtomicWrite(t *testing.T) {
	// 直接驱动 store 层,确认写盘成功且 id 稳定唯一。
	st := newPlaylistStore(t.TempDir())
	a, err := st.Create("name:u", "A", nil)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	b, err := st.Create("name:u", "B", nil)
	if err != nil {
		t.Fatalf("Create: %v", err)
	}
	if a.ID == b.ID || a.ID == "" || b.ID == "" {
		t.Fatalf("歌单 id 应唯一且非空: %q vs %q", a.ID, b.ID)
	}
	if !strings.HasPrefix(a.ID, "pl_") {
		t.Fatalf("歌单 id 应带 pl_ 前缀: %q", a.ID)
	}
	// 原子性:更新同一歌单两次,最终文件内容等于内存里的最后状态。
	if _, ok, err := st.Update("name:u", a.ID, "A2", nil, true, false); err != nil || !ok {
		t.Fatalf("Update: ok=%v err=%v", ok, err)
	}
	raw, err := os.ReadFile(st.path)
	if err != nil {
		t.Fatal(err)
	}
	var doc playlistsDoc
	if err := json.Unmarshal(raw, &doc); err != nil {
		t.Fatal(err)
	}
	names := map[string]bool{}
	for _, pl := range doc.Playlists["name:u"] {
		names[pl.Name] = true
	}
	if !names["A2"] || !names["B"] || names["A"] {
		t.Fatalf("落盘状态不符: %s", raw)
	}
}
