package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
)

// stateFilePerm 是 JSON 状态文件的落盘权限:仅当前用户可读写。
// 状态文件里有账号、会话、分享口令哈希、保险库配置等敏感内容,一律收紧。
const stateFilePerm os.FileMode = 0o600

// errStateCorrupt 表示状态文件存在、但内容不是合法 JSON。
// 「损坏当空继续跑」是既定策略(状态文件损坏不该让服务起不来),
// 但读取方必须能区分「文件缺失」与「文件损坏」,方便排查与告警。
var errStateCorrupt = errors.New("state file corrupt")

// readStateJSON 读取 JSON 状态文件到 v —— 全服务端唯一的状态读入口。
//
//	文件不存在   → found=false, err=nil(v 保持调用方给的零值)
//	解析成功     → found=true,  err=nil(v 可用)
//	JSON 损坏    → found=false, err=errStateCorrupt(v 内容不可信,调用方必须丢弃)
//	其他 IO 错误 → found=false, err=原错误
//
// 约定:只有 err==nil 时才允许使用 v;否则调用方应保留自己的空文档默认值。
// 缺失与损坏都不该 panic,也不该让服务拒绝启动。
func readStateJSON(path string, v any) (bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, err
	}
	if err := json.Unmarshal(raw, v); err != nil {
		// 注意:Unmarshal 出错时可能已经写了一半进 v,所以这里返回 false,
		// 让调用方按契约丢弃 v,而不是把半成品当结果用。
		return false, errStateCorrupt
	}
	return true, nil
}

// writeStateJSON 把 v 以缩进 JSON 原子写入 path —— 全服务端唯一的状态写入口。
//
// 走 writeFileAtomic(临时文件 → fsync → rename),断电、崩溃或并发写都不会
// 留下半截文件;权限固定 stateFilePerm。父目录不存在时按 0755 创建
// (与 organize 规则/作业目录的既有行为一致)。
//
// 状态文件不要再手写 os.WriteFile:那会绕过原子替换,是丢数据的常见来源。
func writeStateJSON(path string, v any) error {
	raw, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	if dir := filepath.Dir(path); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return writeFileAtomic(path, raw, stateFilePerm)
}

// writeFileAtomic 把数据原子写入 path:先写同目录临时文件 → fsync → rename 覆盖。
// Windows 下 rename 前需先移除已存在的目标文件;敏感内容建议传 0o600。
// 失败时尽力清理临时文件,不改动原文件。
func writeFileAtomic(path string, data []byte, perm os.FileMode) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, perm); err != nil {
		return err
	}
	// 刷盘:确保数据在 rename 前真正落盘,降低断电丢失/半截风险。
	if f, err := os.OpenFile(tmp, os.O_WRONLY, perm); err == nil {
		_ = f.Sync()
		_ = f.Close()
	}
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		os.Remove(tmp)
		return err
	}
	return nil
}
