package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// ============================================================
//  设备管理:记录访问过的客户端(IP + User-Agent + 活跃时间)
//  别名 / 禁止访问等元数据持久化到 DataDir/devices.json;
//  访问记录本身只驻留内存(重启后随下一次访问重建)。
// ============================================================

const deviceOnlineWindow = 2 * time.Minute

type deviceInfo struct {
	Key     string `json:"-"` // 归并键:did:xxx 或 ip:xxx
	ID      string `json:"id"`
	IP      string `json:"ip"`
	UA      string `json:"ua"`
	Name    string `json:"name"` // 客户端上报名(X-Device-Name);为空时前端按 UA 推导
	Alias   string `json:"alias,omitempty"`
	Blocked bool   `json:"blocked,omitempty"`
	First   int64  `json:"first"`
	Last    int64  `json:"last"`
	Count   int64  `json:"count"`
}

type deviceMeta struct {
	Alias   string `json:"alias,omitempty"`
	Blocked bool   `json:"blocked,omitempty"`
}

type deviceMetaDoc struct {
	Meta map[string]deviceMeta `json:"meta"`
}

type deviceRegistry struct {
	mu   sync.Mutex
	m    map[string]*deviceInfo // 归并键(did:xxx / ip:xxx) -> 记录
	meta map[string]deviceMeta  // 设备 ID -> 别名/禁止状态
	dids map[string]string      // 客户端设备 ID -> 归并键(跨 IP 变化保持稳定)
	path string
}

func newDeviceRegistry(dataDir string) *deviceRegistry {
	d := &deviceRegistry{
		m:    map[string]*deviceInfo{},
		meta: map[string]deviceMeta{},
		dids: map[string]string{},
		path: filepath.Join(dataDir, "devices.json"),
	}
	d.load()
	return d
}

// deviceID 用 IP+UA 的摘要作为稳定标识(重启后不变,可供别名/禁止状态复用)。
// 没有 X-Device-Id 的旧客户端仍走这条兜底路径。
func deviceID(ip, ua string) string {
	_, id := deviceIdentity(ip, ua, "")
	return id
}

// canonicalUA 去掉客户端版本号等易变字段,保证升级 App 后仍是同一个设备键。
// 例:LinNas-Android/1.8.24 (Pixel; Android 13) → LinNas-Android (Pixel; Android 13)
func canonicalUA(ua string) string {
	ua = normUA(ua)
	const appPrefix = "linnas-android/"
	if strings.HasPrefix(strings.ToLower(ua), appPrefix) {
		if i := strings.IndexByte(ua, ' '); i > 0 {
			return "LinNas-Android" + ua[i:]
		}
		return "LinNas-Android"
	}
	return ua
}

// legacyDeviceID 是旧版「IP + 完整 UA(含 App 版本)」的摘要,
// 用于把升级前保存的别名 / 禁止状态迁移到新的稳定设备 ID 上。
func legacyDeviceID(ip, ua string) string {
	sum := sha256.Sum256([]byte(ip + "|" + normUA(ua)))
	return hex.EncodeToString(sum[:6])
}

// deviceIdentity 计算设备的归并键与展示 ID。
// 优先用客户端上报的稳定 X-Device-Id;没有时按 IP 归并:
// 同一台机器上的 App、浏览器、下载器、播放器不再各算一台设备。
func deviceIdentity(ip, ua, did string) (key, id string) {
	did = strings.TrimSpace(did)
	if did != "" {
		if len(did) > 128 {
			did = did[:128]
		}
		key = "did:" + did
	} else {
		key = "ip:" + strings.TrimSpace(ip)
	}
	sum := sha256.Sum256([]byte(key))
	return key, hex.EncodeToString(sum[:6])
}

func (d *deviceRegistry) load() {
	raw, err := os.ReadFile(d.path)
	if err != nil {
		return
	}
	var doc deviceMetaDoc
	if json.Unmarshal(raw, &doc) == nil && doc.Meta != nil {
		d.meta = doc.Meta
	}
}

func (d *deviceRegistry) saveLocked() {
	raw, err := json.MarshalIndent(deviceMetaDoc{Meta: d.meta}, "", "  ")
	if err != nil {
		return
	}
	_ = os.WriteFile(d.path, raw, 0o600)
}

// normUA 统一 UA 的清洗规则,保证记录与禁止判断使用同一 key。
func normUA(ua string) string {
	ua = strings.TrimSpace(ua)
	if len(ua) > 400 {
		ua = ua[:400]
	}
	return ua
}

// resolveLocked 决定本次请求归并到哪条记录(调用方需持有 d.mu)。
// 规则:一个 IP 只保留一条设备记录。
//   - 带 X-Device-Id:先按 dids 找回原记录(跨 IP 变化),否则并入该 IP 已有记录,
//     都没有才新建;
//   - 不带 X-Device-Id:并入该 IP 唯一/代表记录,都没有才按 IP 新建。
func (d *deviceRegistry) resolveLocked(ip, ua, did string) (key, id string) {
	ip = strings.TrimSpace(ip)
	did = strings.TrimSpace(did)
	if len(did) > 128 {
		did = did[:128]
	}
	if did != "" {
		if k, ok := d.dids[did]; ok {
			if rec, has := d.m[k]; has {
				return k, rec.ID
			}
			delete(d.dids, did)
		}
		if k, rec := d.pickByIPLocked(ip); rec != nil {
			d.dids[did] = k
			return k, rec.ID
		}
		key, id = deviceIdentity(ip, ua, did)
		d.dids[did] = key
		return key, id
	}
	if k, rec := d.pickByIPLocked(ip); rec != nil {
		return k, rec.ID
	}
	return deviceIdentity(ip, ua, "")
}

// pickByIPLocked 选同 IP 的代表记录:优先有上报名、最近活跃的一条。
func (d *deviceRegistry) pickByIPLocked(ip string) (string, *deviceInfo) {
	var bestKey string
	var best *deviceInfo
	for k, v := range d.m {
		if v.IP != ip {
			continue
		}
		if best == nil {
			best, bestKey = v, k
			continue
		}
		switch {
		case v.Name != "" && best.Name == "":
			best, bestKey = v, k
		case (v.Name != "") == (best.Name != "") && v.Last > best.Last:
			best, bestKey = v, k
		}
	}
	return bestKey, best
}

func (d *deviceRegistry) record(ip, ua, name, did string) {
	if ip == "" {
		return
	}
	ua = normUA(ua)
	name = strings.TrimSpace(name)
	if len(name) > 80 {
		name = name[:80]
	}
	now := time.Now().Unix()
	d.mu.Lock()
	defer d.mu.Unlock()
	key, id := d.resolveLocked(ip, ua, did)
	legacy := legacyDeviceID(ip, ua)
	// 服务端升级后的第一台旧客户端:把旧 ID 下的别名 / 禁止状态搬过来。
	if legacy != id {
		if _, ok := d.meta[id]; !ok {
			if m, ok := d.meta[legacy]; ok {
				d.meta[id] = m
				delete(d.meta, legacy)
				d.saveLocked()
			}
		}
	}
	di, ok := d.m[key]
	if !ok {
		di = &deviceInfo{Key: key, ID: id, IP: ip, UA: ua, First: now}
		d.m[key] = di
	}
	// 设备 ID 上报后,吸收同一 IP 上此前按 IP 归并的旧记录。
	if ipKey := "ip:" + ip; key != ipKey {
		if old, has := d.m[ipKey]; has {
			if old.First > 0 && (di.First == 0 || old.First < di.First) {
				di.First = old.First
			}
			di.Count += old.Count
			if m, has := d.meta[old.ID]; has {
				if _, exist := d.meta[id]; !exist {
					d.meta[id] = m
				}
				delete(d.meta, old.ID)
				d.saveLocked()
			}
			delete(d.m, ipKey)
		}
	}
	// 设备 ID 稳定归并后,IP / UA(含 App 版本)变化只更新展示,不新建设备。
	di.IP = ip
	di.UA = ua
	// 上报名随请求更新(客户端改名后即时生效);没有上报名时保留已有名称。
	if name != "" {
		di.Name = name
	}
	di.Last = now
	di.Count++
	if m, ok := d.meta[di.ID]; ok {
		di.Alias = m.Alias
		di.Blocked = m.Blocked
	}
}

func (d *deviceRegistry) list() []map[string]any {
	d.mu.Lock()
	items := make([]*deviceInfo, 0, len(d.m))
	for _, v := range d.m {
		c := *v
		if m, ok := d.meta[c.ID]; ok {
			c.Alias = m.Alias
			c.Blocked = m.Blocked
		}
		items = append(items, &c)
	}
	d.mu.Unlock()
	sort.Slice(items, func(i, j int) bool { return items[i].Last > items[j].Last })
	now := time.Now().Unix()
	out := make([]map[string]any, 0, len(items))
	for _, it := range items {
		out = append(out, map[string]any{
			"id":      it.ID,
			"ip":      it.IP,
			"ua":      it.UA,
			"name":    it.Name,
			"alias":   it.Alias,
			"blocked": it.Blocked,
			"online":  now-it.Last <= int64(deviceOnlineWindow/time.Second),
			"first":   it.First,
			"last":    it.Last,
			"count":   it.Count,
		})
	}
	return out
}

// displayNameFor 返回某台设备当前应显示的来源名称:别名 > 客户端上报名称 > 空。
// 供对话空间等场景把历史消息里的旧名称替换成设备管理中的最新命名。
func (d *deviceRegistry) displayNameFor(did string) string {
	did = strings.TrimSpace(did)
	if did == "" {
		return ""
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if key, ok := d.dids[did]; ok {
		if rec, has := d.m[key]; has {
			if m, ok := d.meta[rec.ID]; ok && m.Alias != "" {
				return m.Alias
			}
			return rec.Name
		}
	}
	// 设备本次重启后尚未访问:按稳定 ID 从元数据里找回别名。
	_, id := deviceIdentity("", "", did)
	if m, ok := d.meta[id]; ok && m.Alias != "" {
		return m.Alias
	}
	return ""
}

// get 返回某台设备的快照(用于踢下线时取 IP)。
func (d *deviceRegistry) get(id string) *deviceInfo {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, v := range d.m {
		if v.ID == id {
			c := *v
			return &c
		}
	}
	return nil
}

// blocked reports whether the client is currently banned.
func (d *deviceRegistry) blocked(ip, ua, did string) bool {
	ua = normUA(ua)
	d.mu.Lock()
	defer d.mu.Unlock()
	_, id := d.resolveLocked(ip, ua, did)
	legacy := legacyDeviceID(ip, ua)
	return d.meta[id].Blocked || (legacy != id && d.meta[legacy].Blocked)
}

// update 保存别名与禁止状态;别名置空且未禁止时删除该条元数据。
func (d *deviceRegistry) update(id, alias string, blocked bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if alias == "" && !blocked {
		delete(d.meta, id)
	} else {
		d.meta[id] = deviceMeta{Alias: alias, Blocked: blocked}
	}
	d.saveLocked()
}

// clear 只清空访问记录,保留别名与黑名单。
func (d *deviceRegistry) clear() {
	d.mu.Lock()
	d.m = map[string]*deviceInfo{}
	d.mu.Unlock()
}

// recordDevice middleware records every client touch (best effort).
func (s *Server) recordDevice(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/health" {
			ip, ua := clientIP(r), r.UserAgent()
			did := r.Header.Get("X-Device-Id")
			if s.devices.blocked(ip, ua, did) {
				writeErr(w, http.StatusForbidden, "此设备已被禁止访问")
				return
			}
			s.devices.record(ip, ua, r.Header.Get("X-Device-Name"), did)
		}
		next.ServeHTTP(w, r)
	})
}

// handleDevices GET /api/devices — 已连接/访问过的设备
func (s *Server) handleDevices(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, 200, s.devices.list())
}

// handleDevicesClear POST /api/devices/clear — 清空设备记录(保留别名与黑名单)
func (s *Server) handleDevicesClear(w http.ResponseWriter, r *http.Request) {
	s.devices.clear()
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// handleDevicesUpdate POST /api/devices/update {id,alias,blocked} — 别名 / 禁止访问
func (s *Server) handleDevicesUpdate(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID      string `json:"id"`
		Alias   string `json:"alias"`
		Blocked bool   `json:"blocked"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	id := strings.TrimSpace(req.ID)
	if len(id) < 6 {
		writeErr(w, 400, "设备标识无效")
		return
	}
	alias := strings.TrimSpace(req.Alias)
	if len(alias) > 40 {
		alias = alias[:40]
	}
	s.devices.update(id, alias, req.Blocked)
	writeJSON(w, 200, map[string]bool{"ok": true})
}

// handleDeviceKick POST /api/devices/kick {id} — 踢掉该设备的全部登录会话
func (s *Server) handleDeviceKick(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID string `json:"id"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	d := s.devices.get(strings.TrimSpace(req.ID))
	if d == nil {
		writeErr(w, 404, "未找到该设备")
		return
	}
	except := ""
	if caller := userFrom(r); caller != nil {
		except = caller.Hash
	}
	n := s.auth.RevokeByIP(d.IP, except)
	writeJSON(w, 200, map[string]any{"ok": true, "revoked": n})
}
