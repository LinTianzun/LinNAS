package com.linnas.app

import com.linnas.app.share.ShareIntake
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** 分享入口纯规则单元测试:URI 归并、文件名兜底、大小汇总、默认上传目录。 */
class ShareIntakeTest {

    @Test
    fun mergeUrisDedupesAndTrims() {
        val merged = ShareIntake.mergeUris(
            listOf("  content://a ", null, "content://b"),
            listOf("content://a", "", "content://c"),
        )
        assertEquals(listOf("content://a", "content://b", "content://c"), merged)
    }

    @Test
    fun mergeUrisEmptyWhenAllBlank() {
        assertTrue(ShareIntake.mergeUris(listOf(null, " ", ""), listOf("")).isEmpty())
    }

    @Test
    fun fallbackNamePrefersDisplayName() {
        assertEquals("照片.jpg", ShareIntake.fallbackName(" 照片.jpg ", "content://x/y"))
    }

    @Test
    fun fallbackNameFallsBackToUriLastSegment() {
        assertEquals("doc.pdf", ShareIntake.fallbackName(null, "content://media/外部/doc.pdf"))
    }

    @Test
    fun fallbackNameDecodesAndDefaultsToChinese() {
        assertEquals("我的 文件.txt", ShareIntake.fallbackName("", "content://a/%E6%88%91%E7%9A%84%20%E6%96%87%E4%BB%B6.txt"))
        assertEquals("分享文件", ShareIntake.fallbackName(null, "content://"))
    }

    @Test
    fun safeNameStripsInvalidAndReserved() {
        assertEquals("a_b_t_x.txt", ShareIntake.safeName("a/b\\t:x.txt"))
        assertEquals("CON_", ShareIntake.safeName("CON"))
        assertEquals("nul_", ShareIntake.safeName("nul"))
        assertEquals("", ShareIntake.safeName(".."))
        assertEquals("", ShareIntake.safeName("   "))
    }

    @Test
    fun totalKnownSizeIgnoresUnknown() {
        assertEquals(300L, ShareIntake.totalKnownSize(listOf(100L, -1L, 200L, 0L)))
    }

    @Test
    fun summaryDescribesFilesAndSizes() {
        assertEquals("", ShareIntake.summary(0, listOf(1L)))
        assertEquals("2 个文件 · 大小未知", ShareIntake.summary(2, listOf(-1L, 0L)))
        assertEquals("2 个文件 · 300 B", ShareIntake.summary(2, listOf(100L, 200L)))
        assertTrue(ShareIntake.summary(2, listOf(100L, -1L)).contains("部分大小未知"))
    }

    @Test
    fun humanSizeFormatsBuckets() {
        assertEquals("512 B", ShareIntake.humanSize(512))
        assertEquals("1.5 KB", ShareIntake.humanSize(1536))
        assertEquals("1.0 MB", ShareIntake.humanSize(1048576))
    }

    @Test
    fun defaultUploadDirPrefersRecentWritableThenFirstLib() {
        val libs = listOf("lib1", "lib2")
        assertEquals("/lib1/a/b", ShareIntake.defaultUploadDir(listOf("/lib1/a/b", "/lib9/x"), libs))
        assertEquals("/lib1", ShareIntake.defaultUploadDir(listOf("/lib9/x"), libs))
        assertEquals("", ShareIntake.defaultUploadDir(listOf("/lib1"), emptyList()))
    }

    @Test
    fun defaultUploadDirFallsBackToRootWhenPathIsLibRoot() {
        assertEquals("/lib1", ShareIntake.defaultUploadDir(listOf("/lib1/"), listOf("lib1")))
    }

    @Test
    fun snippetCollapsesNewlinesAndTruncates() {
        assertEquals("a b  c", ShareIntake.snippet("a\nb\r c"))
        assertEquals(60, ShareIntake.snippet("x".repeat(200)).length)
        assertTrue(ShareIntake.snippet("x".repeat(200)).endsWith("…"))
    }
}
