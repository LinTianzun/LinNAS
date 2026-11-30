package com.linnas.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** splitDownloadRanges:大文件并行分段下载的区间切分(纯函数)。 */
class SplitDownloadRangesTest {

    private fun total(ranges: List<LongRange>): Long =
        ranges.sumOf { (it.last - it.first + 1) }

    @Test
    fun `empty for invalid input`() {
        assertTrue(splitDownloadRanges(0, 3).isEmpty())
        assertTrue(splitDownloadRanges(100, 0).isEmpty())
        assertTrue(splitDownloadRanges(-5, 3).isEmpty())
    }

    @Test
    fun `covers exactly total bytes`() {
        for (total in listOf(1L, 2L, 10L, 100L, 64L * 1024 * 1024, 100L * 1024 * 1024 + 7)) {
            val ranges = splitDownloadRanges(total, 3)
            assertEquals("total=$total", total, total(ranges))
        }
    }

    @Test
    fun `ranges are contiguous and in order`() {
        val total = 100L
        val ranges = splitDownloadRanges(total, 3)
        assertEquals(3, ranges.size)
        assertEquals(0L, ranges[0].first)
        for (i in 1 until ranges.size) {
            assertEquals("gap before range $i", ranges[i - 1].last + 1, ranges[i].first)
        }
        assertEquals(total - 1, ranges.last().last)
    }

    @Test
    fun `splits evenly when divisible`() {
        val ranges = splitDownloadRanges(99, 3)
        assertEquals(3, ranges.size)
        assertEquals(33, ranges[0].last - ranges[0].first + 1)
        assertEquals(33, ranges[1].last - ranges[1].first + 1)
        assertEquals(33, ranges[2].last - ranges[2].first + 1)
    }

    @Test
    fun `extra bytes go to first ranges`() {
        // 100 % 3 = 1 extra byte -> 第一段多 1
        val ranges = splitDownloadRanges(100, 3)
        assertEquals(34, ranges[0].last - ranges[0].first + 1)
        assertEquals(33, ranges[1].last - ranges[1].first + 1)
        assertEquals(33, ranges[2].last - ranges[2].first + 1)
    }

    @Test
    fun `does not create more ranges than bytes`() {
        val ranges = splitDownloadRanges(2, 5)
        assertEquals(2, ranges.size)
        assertEquals(1, ranges[0].last - ranges[0].first + 1)
        assertEquals(1, ranges[1].last - ranges[1].first + 1)
    }

    @Test
    fun `single byte total`() {
        val ranges = splitDownloadRanges(1, 3)
        assertEquals(1, ranges.size)
        assertEquals(0L, ranges[0].first)
        assertEquals(0L, ranges[0].last)
    }
}
