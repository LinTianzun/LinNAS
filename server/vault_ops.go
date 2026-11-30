package main

import (
	"archive/zip"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// ============================================================
//  保险箱内的文件操作:重命名 / 移动 / 复制 / 详情 / 打包下载
//
//  所有接口都以「显示路径」(相对保险箱根、不含 .lvault)为输入,
//  内部再经 vaultLookup 解析到真实磁盘容器;写操作一律用 v2 的
//  token 文件名 + 加密显示名,绝不泄露明文。
// ============================================================

// rewriteVaultNameInPlace 只改写容器 header 里的显示名,数据区原样保留。
// 返回 false 表示该容器头部区放不下新显示名(例如旧版 512 字节头部区遇上
// 长中文名),需要整文件重写。
func rewriteVaultNameInPlace(mk []byte, abs, display string) (bool, error) {
	f, err := os.OpenFile(abs, os.O_RDWR, 0)
	if err != nil {
		return false, err
	}
	defer func() { _ = f.Close() }()
	h, dataStart, err := readLvaultHeader(f)
	if err != nil {
		return false, err
	}
	enc, nonce, serr := sealVaultName(mk, display)
	if serr != nil {
		return true, serr
	}
	h.Name = enc
	h.NameNonce = nonce
	// 新名字放不进原头部区时退回整文件重写,绝不能用更大的预留区覆盖密文。
	if ferr := lvaultHeaderFits(h, dataStart); ferr != nil {
		return false, nil
	}
	if _, werr := writeLvaultHeaderFixed(f, h, dataStart); werr != nil {
		return true, werr
	}
	return true, nil
}

// rewriteVaultFileAs 解密源容器到 destDir 下、以 display 为显示名的新容器,然后删除源。
// 用在旧容器无法原地改 header 的罕见情况。
func (s *Server) rewriteVaultFileAs(mk []byte, srcAbs, destDir, display string) (string, error) {
	ef, err := openEncryptedFile(srcAbs, mk)
	if err != nil {
		return "", err
	}
	dst := s.vaultFilePath(mk, destDir, display)
	tmp := dst + ".part"
	_, werr := writeEncryptedStreamNamed(tmp, io.NewSectionReader(ef, 0, ef.PlainSize()), mk, display)
	cerr := ef.Close()
	if werr != nil || cerr != nil {
		_ = os.Remove(tmp)
		if werr != nil {
			return "", werr
		}
		return "", cerr
	}
	if err := os.Rename(tmp, dst); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	_ = os.Remove(srcAbs)
	return dst, nil
}

// vaultRenameFile 把单个文件改成新显示名(容器可能换磁盘名)。
func (s *Server) vaultRenameFile(mk []byte, abs, display string, encrypted bool) (string, error) {
	parent := filepath.Dir(abs)
	if !encrypted {
		dst := filepath.Join(parent, display)
		if filepath.Clean(dst) == filepath.Clean(abs) {
			return abs, nil
		}
		return dst, os.Rename(abs, dst)
	}
	inPlace, err := rewriteVaultNameInPlace(mk, abs, display)
	if err != nil {
		return "", err
	}
	if !inPlace {
		return s.rewriteVaultFileAs(mk, abs, parent, display)
	}
	dst := s.vaultFilePath(mk, parent, display)
	if filepath.Clean(dst) == filepath.Clean(abs) {
		return abs, nil
	}
	if err := os.Rename(abs, dst); err != nil {
		return "", err
	}
	return dst, nil
}

// vaultRekeyTree 在目录被改名/移动后,按新路径重算其中每个容器的磁盘名。
// 旧容器会顺带写入加密显示名,避免改名后显示成 token。
func (s *Server) vaultRekeyTree(mk []byte, rootAbs string) error {
	if _, err := os.Stat(rootAbs); err != nil {
		return nil
	}
	return filepath.WalkDir(rootAbs, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if !isEncryptedContainer(p) {
			return nil
		}
		disp, h, derr := vaultContainerDisplay(mk, p)
		if derr != nil || disp == "" {
			return nil
		}
		if h.Name == "" || h.NameNonce == "" {
			// 旧 v1 容器:先把显示名加密写进 header,否则改名后会显示成 token。
			if ok, rerr := rewriteVaultNameInPlace(mk, p, disp); rerr != nil || !ok {
				return rerr
			}
		}
		dir := filepath.Dir(p)
		target := s.vaultFilePath(mk, dir, disp)
		if filepath.Clean(target) == filepath.Clean(p) {
			return nil
		}
		if _, serr := os.Lstat(target); serr == nil {
			return nil // 存在冲突时保留原名,避免覆盖
		}
		return os.Rename(p, target)
	})
}

// copyVaultFileAs 把一个保险箱文件复制到 destDir(必要时改用新显示名)。
func (s *Server) copyVaultFileAs(mk []byte, srcAbs, destDir, display string, encrypted bool) (string, error) {
	disp := s.vaultUniqueDisplay(destDir, mk, display)
	if !encrypted {
		dst := filepath.Join(destDir, disp)
		return dst, copyFile(srcAbs, dst, 0o644)
	}
	dst := s.vaultFilePath(mk, destDir, disp)
	if err := copyFile(srcAbs, dst, 0o600); err != nil {
		return "", err
	}
	if disp != display {
		ok, rerr := rewriteVaultNameInPlace(mk, dst, disp)
		if rerr != nil {
			_ = os.Remove(dst)
			return "", rerr
		}
		if !ok {
			_ = os.Remove(dst)
			return s.rewriteVaultFileAs(mk, srcAbs, destDir, disp)
		}
	}
	return dst, nil
}

// copyVaultTree 递归复制保险箱目录到 destParentAbs,返回新目录绝对路径。
func (s *Server) copyVaultTree(mk []byte, srcDir, destParentAbs string) (string, error) {
	base := vaultUniqueDirName(destParentAbs, filepath.Base(srcDir))
	dstDir := filepath.Join(destParentAbs, base)
	if err := os.MkdirAll(dstDir, 0o755); err != nil {
		return "", err
	}
	err := filepath.WalkDir(srcDir, func(p string, d fs.DirEntry, werr error) error {
		if werr != nil {
			return werr
		}
		rel, rerr := filepath.Rel(srcDir, p)
		if rerr != nil {
			return rerr
		}
		if rel == "." {
			return nil
		}
		if d.IsDir() {
			return os.MkdirAll(filepath.Join(dstDir, rel), 0o755)
		}
		disp := filepath.Base(p)
		encrypted := isEncryptedContainer(p)
		if encrypted {
			if dd, _, derr := vaultContainerDisplay(mk, p); derr == nil && dd != "" {
				disp = dd
			}
		}
		targetDir := filepath.Join(dstDir, filepath.Dir(rel))
		_, cerr := s.copyVaultFileAs(mk, p, targetDir, disp, encrypted)
		return cerr
	})
	if err != nil {
		_ = os.RemoveAll(dstDir)
		return "", err
	}
	return dstDir, nil
}

// moveVaultFile 把文件移到 destDir,必要时改写 header 显示名。
func (s *Server) moveVaultFile(mk []byte, abs, destDir, display string, encrypted bool) (string, error) {
	if encrypted {
		cur, _, _ := vaultContainerDisplay(mk, abs)
		if cur != "" && cur != display {
			ok, err := rewriteVaultNameInPlace(mk, abs, display)
			if err != nil {
				return "", err
			}
			if !ok {
				return s.rewriteVaultFileAs(mk, abs, destDir, display)
			}
		}
		target := s.vaultFilePath(mk, destDir, display)
		if filepath.Clean(target) == filepath.Clean(abs) {
			return target, nil
		}
		return target, os.Rename(abs, target)
	}
	target := filepath.Join(destDir, display)
	if filepath.Clean(target) == filepath.Clean(abs) {
		return target, nil
	}
	return target, os.Rename(abs, target)
}

// handleVaultRename POST /api/vault/rename {path,newName}
func (s *Server) handleVaultRename(w http.ResponseWriter, r *http.Request) {
	vmk, ok := s.vaultRequestKey(w, r)
	if !ok {
		return
	}
	defer zeroKeyBytes(vmk)
	var req struct {
		Path    string `json:"path"`
		NewName string `json:"newName"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if !SafeName(req.NewName) {
		writeErr(w, 400, "名称不合法")
		return
	}
	abs, encrypted, disp, err := s.vaultLookup(req.Path, vmk)
	if err != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	if filepath.Clean(abs) == filepath.Clean(s.vaultDir()) {
		writeErr(w, 400, "不能重命名保险箱根目录")
		return
	}
	info, ierr := os.Stat(abs)
	if ierr != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	parent := filepath.Dir(abs)
	if !strings.EqualFold(disp, req.NewName) && s.vaultNameTaken(parent, vmk, req.NewName) {
		writeErr(w, 409, "同名文件已存在")
		return
	}
	if info.IsDir() {
		dst := filepath.Join(parent, req.NewName)
		if _, serr := os.Lstat(dst); serr == nil && !strings.EqualFold(dst, abs) {
			writeErr(w, 409, "同名文件夹已存在")
			return
		}
		if err := os.Rename(abs, dst); err != nil {
			writeErr(w, 500, "重命名失败: "+err.Error())
			return
		}
		_ = s.vaultRekeyTree(vmk, dst)
		_ = hideVaultPath(dst)
	} else {
		if _, err := s.vaultRenameFile(vmk, abs, req.NewName, encrypted); err != nil {
			writeErr(w, 500, "重命名失败: "+err.Error())
			return
		}
	}
	writeJSON(w, 200, map[string]string{
		"name": req.NewName,
		"path": joinRel(s.vaultDirRel(parent), req.NewName),
	})
}

// handleVaultMove POST /api/vault/move {paths:[],dest:"子目录"}
func (s *Server) handleVaultMove(w http.ResponseWriter, r *http.Request) {
	vmk, ok := s.vaultRequestKey(w, r)
	if !ok {
		return
	}
	defer zeroKeyBytes(vmk)
	var req struct {
		Paths []string `json:"paths"`
		Dest  string   `json:"dest"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if len(req.Paths) == 0 {
		writeErr(w, 400, "没有选中文件")
		return
	}
	destAbs, derr := s.vaultAbs(req.Dest)
	if derr != nil {
		writeErr(w, 400, "目标文件夹无效")
		return
	}
	if info, err := os.Stat(destAbs); err != nil || !info.IsDir() {
		writeErr(w, 404, "目标文件夹不存在")
		return
	}
	errs := []string{}
	moved := 0
	for _, rel := range req.Paths {
		abs, encrypted, disp, err := s.vaultLookup(rel, vmk)
		if err != nil || filepath.Clean(abs) == filepath.Clean(s.vaultDir()) {
			errs = append(errs, rel+": 文件不存在")
			continue
		}
		if filepath.Clean(abs) == filepath.Clean(destAbs) || withinRoot(abs, destAbs) {
			errs = append(errs, disp+": 不能移动到自身内部")
			continue
		}
		info, serr := os.Stat(abs)
		if serr != nil {
			errs = append(errs, disp+": 文件不存在")
			continue
		}
		if info.IsDir() {
			dst := filepath.Join(destAbs, vaultUniqueDirName(destAbs, filepath.Base(abs)))
			if rerr := os.Rename(abs, dst); rerr != nil {
				errs = append(errs, disp+": 移动失败: "+rerr.Error())
				continue
			}
			_ = s.vaultRekeyTree(vmk, dst)
			_ = hideVaultPath(dst)
		} else {
			newDisp := s.vaultUniqueDisplay(destAbs, vmk, disp)
			if _, rerr := s.moveVaultFile(vmk, abs, destAbs, newDisp, encrypted); rerr != nil {
				errs = append(errs, disp+": 移动失败: "+rerr.Error())
				continue
			}
		}
		moved++
	}
	writeJSON(w, 200, map[string]any{"ok": len(errs) == 0, "count": moved, "errors": errs})
}

// handleVaultCopy POST /api/vault/copy {paths:[],dest:"子目录"}
func (s *Server) handleVaultCopy(w http.ResponseWriter, r *http.Request) {
	vmk, ok := s.vaultRequestKey(w, r)
	if !ok {
		return
	}
	defer zeroKeyBytes(vmk)
	var req struct {
		Paths []string `json:"paths"`
		Dest  string   `json:"dest"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	if len(req.Paths) == 0 {
		writeErr(w, 400, "没有选中文件")
		return
	}
	destAbs, derr := s.vaultAbs(req.Dest)
	if derr != nil {
		writeErr(w, 400, "目标文件夹无效")
		return
	}
	if info, err := os.Stat(destAbs); err != nil || !info.IsDir() {
		writeErr(w, 404, "目标文件夹不存在")
		return
	}
	errs := []string{}
	copied := 0
	for _, rel := range req.Paths {
		abs, encrypted, disp, err := s.vaultLookup(rel, vmk)
		if err != nil || filepath.Clean(abs) == filepath.Clean(s.vaultDir()) {
			errs = append(errs, rel+": 文件不存在")
			continue
		}
		info, serr := os.Stat(abs)
		if serr != nil {
			errs = append(errs, disp+": 文件不存在")
			continue
		}
		if info.IsDir() {
			if withinRoot(abs, destAbs) {
				errs = append(errs, disp+": 不能复制到自身内部")
				continue
			}
			if _, rerr := s.copyVaultTree(vmk, abs, destAbs); rerr != nil {
				errs = append(errs, disp+": 复制失败: "+rerr.Error())
				continue
			}
		} else if _, rerr := s.copyVaultFileAs(vmk, abs, destAbs, disp, encrypted); rerr != nil {
			errs = append(errs, disp+": 复制失败: "+rerr.Error())
			continue
		}
		copied++
	}
	writeJSON(w, 200, map[string]any{"ok": len(errs) == 0, "count": copied, "errors": errs})
}

// handleVaultInfo POST /api/vault/info {path}
func (s *Server) handleVaultInfo(w http.ResponseWriter, r *http.Request) {
	vmk, ok := s.vaultRequestKey(w, r)
	if !ok {
		return
	}
	defer zeroKeyBytes(vmk)
	var req struct {
		Path string `json:"path"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, 400, "请求格式错误")
		return
	}
	abs, encrypted, disp, err := s.vaultLookup(req.Path, vmk)
	if err != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	info, ierr := os.Stat(abs)
	if ierr != nil {
		writeErr(w, 404, "文件不存在")
		return
	}
	resp := map[string]any{
		"name":      disp,
		"path":      req.Path,
		"size":      info.Size(),
		"modTime":   info.ModTime().Unix(),
		"isDir":     info.IsDir(),
		"encrypted": encrypted,
	}
	if info.IsDir() {
		files, bytes := vaultTreeStats(abs)
		resp["size"] = bytes
		resp["fileCount"] = files
		resp["kind"] = "dir"
	} else {
		resp["kind"] = kindForExt(fileExt(disp))
	}
	writeJSON(w, 200, resp)
}

// vaultTreeStats 统计目录下文件数与总字节数(跳过半成品)。
func vaultTreeStats(root string) (files int, bytes int64) {
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		name := strings.ToLower(d.Name())
		if strings.HasSuffix(name, ".part") || strings.HasSuffix(name, ".tmp") {
			return nil
		}
		if info, ierr := d.Info(); ierr == nil {
			files++
			bytes += info.Size()
		}
		return nil
	})
	return files, bytes
}

// handleVaultZip GET /api/vault/zip?paths=a,b&vt=&name=
// 边解密边打包流式下载,不在磁盘落明文临时文件。
func (s *Server) handleVaultZip(w http.ResponseWriter, r *http.Request) {
	vmk, ok := s.vaultRequestKey(w, r)
	if !ok {
		return
	}
	defer zeroKeyBytes(vmk)
	q := r.URL.Query()
	var rels []string
	for _, raw := range q["paths"] {
		for _, v := range strings.Split(raw, ",") {
			if v = strings.TrimSpace(v); v != "" {
				rels = append(rels, v)
			}
		}
	}
	if len(rels) == 0 {
		writeErr(w, 400, "未选择要下载的条目")
		return
	}
	name := strings.TrimSpace(q.Get("name"))
	if name == "" {
		name = "保险箱下载"
	}
	if !strings.HasSuffix(strings.ToLower(name), ".zip") {
		name += ".zip"
	}

	type item struct {
		abs       string
		encrypted bool
		display   string
	}
	var items []item
	used := map[string]bool{}
	for _, rel := range rels {
		abs, encrypted, disp, err := s.vaultLookup(rel, vmk)
		if err != nil {
			writeErr(w, 404, "条目不存在: "+rel)
			return
		}
		uniq := disp
		for i := 1; used[uniq]; i++ {
			ext := filepath.Ext(disp)
			uniq = strings.TrimSuffix(disp, ext) + " (" + itoa(i) + ")" + ext
		}
		used[uniq] = true
		items = append(items, item{abs: abs, encrypted: encrypted, display: uniq})
	}

	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", "attachment; filename*=UTF-8''"+urlPathEscape(name))
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)

	zw := zip.NewWriter(w)
	for _, it := range items {
		info, err := os.Stat(it.abs)
		if err != nil {
			continue
		}
		if info.IsDir() {
			_ = s.zipVaultDir(zw, vmk, it.abs, it.display)
			continue
		}
		_ = addVaultZipFile(zw, vmk, it.abs, it.encrypted, it.display)
	}
	_ = zw.Close()
}

// zipVaultDir 递归把保险箱目录解密加入 zip,目录显示名作为前缀。
func (s *Server) zipVaultDir(zw *zip.Writer, mk []byte, rootAbs, zipName string) error {
	return filepath.WalkDir(rootAbs, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if p == rootAbs {
			return nil
		}
		rel, rerr := filepath.Rel(rootAbs, p)
		if rerr != nil {
			return nil
		}
		info, ierr := d.Info()
		if ierr != nil {
			return nil
		}
		name := path.Join(zipName, zipSlash(rel))
		if d.IsDir() {
			hdr, herr := zip.FileInfoHeader(info)
			if herr != nil {
				return nil
			}
			hdr.Name = name + "/"
			hdr.Method = zip.Store
			_, _ = zw.CreateHeader(hdr)
			return nil
		}
		disp := filepath.Base(p)
		encrypted := isEncryptedContainer(p)
		if encrypted {
			if dd, _, derr := vaultContainerDisplay(mk, p); derr == nil && dd != "" {
				disp = dd
			}
			if filepath.Dir(rel) == "." {
				name = path.Join(zipName, disp)
			} else {
				name = path.Join(zipName, zipSlash(filepath.Dir(rel)), disp)
			}
		}
		_ = addVaultZipFile(zw, mk, p, encrypted, name)
		return nil
	})
}

// addVaultZipFile 解密一个保险箱文件并写入 zip(不在磁盘落明文)。
func addVaultZipFile(zw *zip.Writer, mk []byte, abs string, encrypted bool, zipName string) error {
	info, err := os.Stat(abs)
	if err != nil {
		return err
	}
	hdr := &zip.FileHeader{Name: zipName, Modified: info.ModTime()}
	if zipStoreExt(strings.ToLower(filepath.Ext(zipName))) {
		hdr.Method = zip.Store
	} else {
		hdr.Method = zip.Deflate
	}
	dst, err := zw.CreateHeader(hdr)
	if err != nil {
		return err
	}
	if encrypted {
		ef, oerr := openEncryptedFile(abs, mk)
		if oerr != nil {
			return oerr
		}
		defer func() { _ = ef.Close() }()
		_, err = io.Copy(dst, io.NewSectionReader(ef, 0, ef.PlainSize()))
		return err
	}
	f, oerr := os.Open(abs)
	if oerr != nil {
		return oerr
	}
	defer func() { _ = f.Close() }()
	_, err = io.Copy(dst, f)
	return err
}
