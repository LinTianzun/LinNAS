package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestRoutePolicyManifest 是「路由清单 ⇄ 授权矩阵」的对照表。
//
// 目的:新增 /api/ 接口时,若忘记在 security.go 的 authorize 中守卫,或忘记在
// 本表登记期望策略,本测试会直接失败。它不替代 authorize_test.go 的语义用例
// (那组用例解释「为什么」某个角色被放行),这里只回答「每条路由对 user /
// viewer 的最终决策是什么」。
//
// 维护方式:新增路由 → 在 apiRoutes() 注册 → 若本测试报「未登记」,在此表补一行
// 期望值;若报表中期望与实际不符,说明授权分支需要复查。
func TestRoutePolicyManifest(t *testing.T) {
	type policy struct{ user, viewer bool }
	want := map[string]policy{
		"GET /api/health":                      {user: true, viewer: true},
		"GET /api/libs":                        {user: true, viewer: true},
		"POST /api/libs":                       {user: false, viewer: false},
		"DELETE /api/libs":                     {user: false, viewer: false},
		"GET /api/disks":                       {user: true, viewer: true},
		"GET /api/overview":                    {user: true, viewer: true},
		"GET /api/playback":                    {user: true, viewer: true},
		"POST /api/playback":                   {user: true, viewer: true},
		"GET /api/playback/recent":             {user: true, viewer: true},
		"GET /api/backup/prefs":                {user: true, viewer: true},
		"POST /api/backup/prefs":               {user: true, viewer: true},
		"POST /api/backup/exists":              {user: true, viewer: true},
		"GET /api/storage/summary":             {user: true, viewer: true},
		"GET /api/storage/large":               {user: true, viewer: true},
		"POST /api/storage/duplicates/scan":    {user: true, viewer: false},
		"GET /api/storage/duplicates":          {user: true, viewer: true},
		"GET /api/storage/trend":               {user: true, viewer: true},
		"GET /api/storage/breakdown":           {user: true, viewer: true},
		"GET /api/disks/health":                {user: true, viewer: true},
		"POST /api/storage/patrol/start":       {user: true, viewer: false},
		"GET /api/storage/patrol/status":       {user: true, viewer: true},
		"POST /api/storage/patrol/cancel":      {user: true, viewer: false},
		"GET /api/storage/patrol/last":         {user: true, viewer: true},
		"GET /api/organize/rules":              {user: false, viewer: false},
		"POST /api/organize/rules":             {user: false, viewer: false},
		"PUT /api/organize/rules":              {user: false, viewer: false},
		"DELETE /api/organize/rules":           {user: false, viewer: false},
		"POST /api/organize/preview":           {user: false, viewer: false},
		"POST /api/organize/run":               {user: false, viewer: false},
		"POST /api/organize/cancel":            {user: false, viewer: false},
		"GET /api/organize/status":             {user: false, viewer: false},
		"GET /api/organize/jobs":               {user: false, viewer: false},
		"POST /api/organize/undo":              {user: false, viewer: false},
		"GET /api/alerts":                      {user: true, viewer: true},
		"POST /api/alerts/ack":                 {user: true, viewer: true},
		"GET /api/notifications":               {user: true, viewer: true},
		"GET /api/inbox":                       {user: true, viewer: true},
		"POST /api/inbox":                      {user: true, viewer: true},
		"DELETE /api/inbox":                    {user: true, viewer: true},
		"POST /api/inbox/archive":              {user: true, viewer: true},
		"POST /api/inbox/discard":              {user: true, viewer: true},
		"GET /api/ls":                          {user: true, viewer: true},
		"GET /api/size":                        {user: true, viewer: true},
		"GET /api/info":                        {user: true, viewer: true},
		"GET /api/subtitle":                    {user: true, viewer: true},
		"GET /api/subtitle/content":            {user: true, viewer: true},
		"GET /api/raw":                         {user: true, viewer: true},
		"GET /api/stream":                      {user: true, viewer: true},
		"GET /api/thumb":                       {user: true, viewer: true},
		"GET /api/search":                      {user: true, viewer: true},
		"GET /api/search/content":              {user: true, viewer: true},
		"GET /api/music/playlists":             {user: true, viewer: true},
		"GET /api/collections":                 {user: true, viewer: true},
		"POST /api/collections":                {user: true, viewer: true},
		"POST /api/collections/update":         {user: true, viewer: true},
		"POST /api/collections/delete":         {user: true, viewer: true},
		"POST /api/collections/entries":        {user: true, viewer: true},
		"POST /api/collections/entries/remove": {user: true, viewer: true},
		"GET /api/collections/media":           {user: true, viewer: true},
		"GET /api/space/messages":              {user: true, viewer: true},
		"GET /api/space/events":                {user: true, viewer: true},
		"POST /api/space/messages":             {user: true, viewer: true},
		"POST /api/space/share":                {user: true, viewer: true},
		"GET /api/space/status":                {user: true, viewer: true},
		"POST /api/space/read":                 {user: true, viewer: true},
		"POST /api/space/cleanup":              {user: true, viewer: true},
		"POST /api/space/messages/delete":      {user: true, viewer: true},
		"GET /api/space/attachment":            {user: true, viewer: true},
		"POST /api/space/attachments/save":     {user: true, viewer: true},
		"POST /api/space/upload/init":          {user: true, viewer: true},
		"POST /api/music/playlists":            {user: true, viewer: true},
		"PUT /api/music/playlists":             {user: true, viewer: true},
		"DELETE /api/music/playlists":          {user: true, viewer: true},
		"GET /api/content/status":              {user: true, viewer: true},
		"GET /api/media":                       {user: true, viewer: true},
		"GET /api/index/status":                {user: true, viewer: true},
		"POST /api/reindex":                    {user: true, viewer: false},
		"POST /api/index/refresh":              {user: true, viewer: false},
		"POST /api/mkdir":                      {user: true, viewer: false},
		"POST /api/rename":                     {user: true, viewer: false},
		"POST /api/delete":                     {user: true, viewer: false},
		"POST /api/upload/init":                {user: true, viewer: false},
		"GET /api/upload/status":               {user: true, viewer: true},
		"POST /api/upload/chunk":               {user: true, viewer: false},
		"POST /api/upload/complete":            {user: true, viewer: false},
		"POST /api/upload/abort":               {user: true, viewer: false},
		"GET /api/fs/dirs":                     {user: true, viewer: true},
		"POST /api/fs/mkdir":                   {user: false, viewer: false},
		"POST /api/libs/update":                {user: false, viewer: false},
		"POST /api/libs/media-hide":            {user: true, viewer: false},
		"POST /api/move":                       {user: true, viewer: false},
		"POST /api/copy":                       {user: true, viewer: false},
		"GET /api/settings":                    {user: true, viewer: true},
		"POST /api/settings":                   {user: false, viewer: false},
		"GET /api/vault/status":                {user: true, viewer: true},
		"POST /api/vault/setup":                {user: true, viewer: false},
		"POST /api/vault/password":             {user: true, viewer: false},
		"POST /api/vault/unlock":               {user: true, viewer: true},
		"POST /api/vault/lock":                 {user: true, viewer: true},
		"GET /api/vault/ls":                    {user: true, viewer: true},
		"POST /api/vault/upload":               {user: true, viewer: false},
		"GET /api/vault/raw":                   {user: true, viewer: true},
		"GET /api/vault/thumb":                 {user: true, viewer: true},
		"POST /api/vault/delete":               {user: true, viewer: false},
		"POST /api/vault/mkdir":                {user: true, viewer: false},
		"POST /api/vault/import":               {user: true, viewer: false},
		"POST /api/vault/export":               {user: true, viewer: false},
		"GET /api/vault/tasks":                 {user: true, viewer: true},
		"GET /api/vault/task":                  {user: true, viewer: true},
		"POST /api/vault/rename":               {user: true, viewer: false},
		"POST /api/vault/move":                 {user: true, viewer: false},
		"POST /api/vault/copy":                 {user: true, viewer: false},
		"POST /api/vault/info":                 {user: true, viewer: false},
		"GET /api/vault/zip":                   {user: true, viewer: true},
		"POST /api/vault/migrate":              {user: true, viewer: false},
		"GET /api/vault/transfers":             {user: true, viewer: true},
		"GET /api/devices":                     {user: true, viewer: true},
		"POST /api/devices/clear":              {user: false, viewer: false},
		"POST /api/devices/update":             {user: false, viewer: false},
		"POST /api/devices/kick":               {user: false, viewer: false},
		"GET /api/auth/status":                 {user: true, viewer: true},
		"POST /api/auth/login":                 {user: true, viewer: true},
		"POST /api/register":                   {user: true, viewer: true},
		"GET /api/setup/status":                {user: true, viewer: true},
		"POST /api/setup/complete":             {user: true, viewer: true},
		"GET /api/auth/me":                     {user: true, viewer: true},
		"POST /api/auth/logout":                {user: true, viewer: true},
		"GET /api/auth/sessions":               {user: true, viewer: true},
		"POST /api/auth/revoke":                {user: true, viewer: true},
		"GET /api/users":                       {user: false, viewer: false},
		"POST /api/users":                      {user: false, viewer: false},
		"DELETE /api/users":                    {user: false, viewer: false},
		"POST /api/users/update":               {user: false, viewer: false},
		"POST /api/users/password":             {user: true, viewer: true},
		"GET /api/audit":                       {user: false, viewer: false},
		"GET /api/audit/paged":                 {user: false, viewer: false},
		"POST /api/shares":                     {user: true, viewer: false},
		"GET /api/shares":                      {user: true, viewer: true},
		"DELETE /api/shares":                   {user: true, viewer: false},
		"GET /api/remote":                      {user: true, viewer: true},
		"POST /api/remote/serve":               {user: false, viewer: false},
		"GET /api/autostart":                   {user: true, viewer: true},
		"POST /api/autostart":                  {user: false, viewer: false},
		"GET /api/trash":                       {user: true, viewer: true},
		"GET /api/trash/thumb":                 {user: true, viewer: true},
		"POST /api/trash/restore":              {user: true, viewer: false},
		"POST /api/trash/delete":               {user: true, viewer: false},
		"POST /api/trash/empty":                {user: true, viewer: false},
		"POST /api/maintenance/cleanup":        {user: false, viewer: false},
		"GET /api/zip":                         {user: true, viewer: true},
		"GET /api/zip/list":                    {user: true, viewer: true},
		"POST /api/zip/extract":                {user: true, viewer: true},
		"GET /api/zip/extract/status":          {user: true, viewer: true},
		"POST /api/zip/extract/cancel":         {user: true, viewer: true},
		"GET /api/app/version":                 {user: true, viewer: true},
		"GET /api/app/apk":                     {user: true, viewer: true},
		"GET /api/wol":                         {user: true, viewer: true},
		"POST /api/wol":                        {user: false, viewer: false},
		"DELETE /api/wol":                      {user: false, viewer: false},
		"POST /api/wol/send":                   {user: false, viewer: false},
		"GET /api/hotspot":                     {user: true, viewer: true},
		"POST /api/hotspot":                    {user: true, viewer: false},
		"GET /api/qr":                          {user: true, viewer: true},
		"POST /api/system/open":                {user: true, viewer: false},
		"GET /api/system/backup/status":        {user: false, viewer: false},
		"POST /api/system/backup/run":          {user: false, viewer: false},
		"POST /api/system/backup/verify":       {user: false, viewer: false},
	}

	s := &Server{}
	routes := s.apiRoutes()
	seen := make(map[string]bool, len(routes))
	for _, rt := range routes {
		key := rt.Method + " " + rt.Pattern
		if seen[key] {
			t.Errorf("路由重复注册: %s", key)
			continue
		}
		seen[key] = true
		// 每条路由必须显式声明 Role;零值 roleUnknown 表示未声明,
		// 此时 authorize 会 fail-closed 拒绝,意味着该接口永远无法访问。
		if rt.Role == roleUnknown {
			t.Errorf("%s: 未声明 Role(roleUnknown),authorize 会默认拒绝,请在 apiRoutes 中显式指定", key)
			continue
		}
		exp, ok := want[key]
		if !ok {
			t.Errorf("路由未在授权清单登记: %s(请在 route_test.go 的 want 中补期望策略)", key)
			continue
		}
		for _, role := range []string{"user", "viewer"} {
			req := httptest.NewRequest(rt.Method, rt.Pattern, nil)
			got := s.authorize(&Session{Role: role, Username: "tester"}, req)
			expect := exp.user
			if role == "viewer" {
				expect = exp.viewer
			}
			if got != expect {
				t.Errorf("%s role=%s: authorize=%v, 期望 %v", key, role, got, expect)
			}
		}
		// admin 必须始终放行(除未知路径),否则管理台会被自己的策略锁死。
		req := httptest.NewRequest(rt.Method, rt.Pattern, nil)
		if !s.authorize(&Session{Role: "admin"}, req) {
			t.Errorf("%s: admin 被拒绝,授权矩阵有误", key)
		}
	}
	for key := range want {
		if !seen[key] {
			t.Errorf("授权清单里的路由已不存在: %s(请同步删除)", key)
		}
	}

	// 未知路由(fail-closed):不在路由表里的 /api/ 路径对 user/viewer 必须被拒绝,
	// 防止手写 if 时代「未登记即放行」的默认行为回归。
	// admin 是受信角色,保持放行(与历史行为一致),避免管理台被自己锁死。
	unknown := []struct{ method, path string }{
		{http.MethodGet, "/api/nonexistent"},
		{http.MethodPost, "/api/nonexistent"},
		{http.MethodDelete, "/api/nonexistent"},
		{http.MethodGet, "/api/"},
	}
	for _, u := range unknown {
		req := httptest.NewRequest(u.method, u.path, nil)
		if s.authorize(&Session{Role: "user"}, req) {
			t.Errorf("未知路由 %s %s: user 应被 fail-closed 拒绝", u.method, u.path)
		}
		if s.authorize(&Session{Role: "viewer"}, req) {
			t.Errorf("未知路由 %s %s: viewer 应被 fail-closed 拒绝", u.method, u.path)
		}
	}
	// nil session 一律拒绝。
	if s.authorize(nil, httptest.NewRequest(http.MethodGet, "/api/ls", nil)) {
		t.Errorf("nil session 应被拒绝")
	}
}

// TestNoAuthRoutesMatchMiddleware 保证 apiRoute.NoAuth 与 withToken 的放行名单一致,
// 避免「路由表说免登录、中间件却要求登录」这种静默不一致。
// 这里用探针处理器代替真实 handler,只观察请求是否穿过鉴权中间件。
func TestNoAuthRoutesMatchMiddleware(t *testing.T) {
	s := &Server{cfg: &Config{Token: "token-for-test"}, auth: newAuthStore(t.TempDir(), 0)}
	for _, rt := range s.apiRoutes() {
		reached := false
		mux := http.NewServeMux()
		mux.HandleFunc(rt.Method+" "+rt.Pattern, func(w http.ResponseWriter, r *http.Request) {
			reached = true
			w.WriteHeader(http.StatusOK)
		})
		shim := &Server{cfg: s.cfg, auth: s.auth, mux: http.NewServeMux()}
		shim.mux.Handle("/api/", shim.withToken(mux))
		req := httptest.NewRequest(rt.Method, rt.Pattern, nil)
		rec := httptest.NewRecorder()
		shim.mux.ServeHTTP(rec, req)
		if rec.Code == http.StatusUnauthorized {
			if rt.NoAuth {
				t.Errorf("%s %s: 路由表标记 NoAuth,但中间件要求登录", rt.Method, rt.Pattern)
			}
			continue
		}
		if !rt.NoAuth && !reached {
			t.Errorf("%s %s: 中间件未拦截未登录请求(状态 %d)", rt.Method, rt.Pattern, rec.Code)
		}
	}
}
