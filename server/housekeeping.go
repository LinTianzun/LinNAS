package main

import (
	"log"
	"strconv"
	"time"
)

// startHousekeeping 启动后台维护任务:进程启动 2 分钟后执行一次,之后每 6 小时执行一次。
// 负责:按保留天数自动清理回收站、按上限淘汰转码缓存、清理过期的保险箱会话。
// 这些任务都是「尽力而为」,失败只记录日志,不影响主服务。
func (s *Server) startHousekeeping() {
	go func() {
		time.Sleep(2 * time.Minute)
		s.runHousekeeping()
		ticker := time.NewTicker(6 * time.Hour)
		defer ticker.Stop()
		for range ticker.C {
			s.runHousekeeping()
		}
	}()
}

// runHousekeeping 立即执行一轮维护清理。
func (s *Server) runHousekeeping() {
	if days := s.cfg.TrashRetentionDays; days > 0 {
		if n := s.cleanTrashByAge(days); n > 0 {
			log.Printf("回收站自动清理: 删除 %d 项(保留 %d 天)", n, days)
		}
	}
	if mb := s.cfg.TranscodeCacheMB; mb > 0 {
		if r, freed := s.trimTranscodeCache(mb); r > 0 {
			log.Printf("转码缓存自动淘汰: %d 个文件,释放 %.1f MB", r, float64(freed)/(1024*1024))
		}
	}
	if n := pruneVaultSessions(); n > 0 {
		log.Printf("清理过期保险箱会话: %d 个", n)
	}
	// 清理残留的上传会话与临时分片(客户端中断后无人收尾)。
	if s.uploads != nil {
		if n := s.uploads.cleanupIdle(time.Now().Add(-24 * time.Hour)); n > 0 {
			log.Printf("清理过期上传会话: %d 个", n)
		}
	}
	// 删除长期未访问的缩略图缓存(隐私与体积)。
	if n := s.purgeStaleThumbs(30 * 24 * time.Hour); n > 0 {
		log.Printf("清理过期缩略图缓存: %d 项", n)
	}
	// SQLite 维护:每次截断 WAL、刷新查询计划;每天一次额外归还空闲页。
	if s.index != nil {
		if s.doDailyMaintenance() {
			s.index.MaintainDaily()
		} else {
			s.index.Maintain()
		}
	}
}

// doDailyMaintenance 判断本轮维护是否需要执行「每日一次」的重活(incremental_vacuum)。
// housekeeping 每 6 小时一轮,这里用落盘的时间戳做节流,避免每次重启都重算。
func (s *Server) doDailyMaintenance() bool {
	const key = "daily_maintenance_at"
	now := time.Now()
	if s.index != nil {
		var last string
		if err := s.index.db.QueryRow(`SELECT v FROM meta WHERE k = ?`, key).Scan(&last); err == nil {
			if sec, perr := strconv.ParseInt(last, 10, 64); perr == nil && sec > 0 {
				if now.Sub(time.Unix(sec, 0)) < 24*time.Hour {
					return false
				}
			}
		}
		_, _ = s.index.db.Exec(`INSERT OR REPLACE INTO meta(k, v) VALUES (?, ?)`,
			key, strconv.FormatInt(now.Unix(), 10))
	}
	return true
}
