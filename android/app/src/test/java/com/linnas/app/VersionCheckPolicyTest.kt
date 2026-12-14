package com.linnas.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** BL-020: 版本检查 HTTP 404/401/5xx 的降级提示,2xx 不报错。 */
class VersionCheckPolicyTest {
    @Test
    fun `404 带服务端原因时优先展示原因`() {
        assertEquals(
            "服务端无可用更新包:没有可用于当前平台的安装包",
            versionCheckError(404, """{"error":"没有可用于当前平台的安装包"}""")
        )
    }

    @Test
    fun `404 无结构化错误时降级为通用提示`() {
        assertEquals("服务端暂不支持在线更新检查", versionCheckError(404, ""))
        assertEquals("服务端暂不支持在线更新检查", versionCheckError(404, "not json"))
    }

    @Test
    fun `401 与其它失败码给出明确提示`() {
        assertEquals("登录状态已失效,请重新登录", versionCheckError(401, ""))
        assertEquals("检查更新失败(HTTP 500)", versionCheckError(500, "boom"))
    }

    @Test
    fun `2xx 返回 null 表示没有错误`() {
        assertNull(versionCheckError(200, "{\"versionCode\":30}"))
        assertNull(versionCheckError(204, ""))
    }
}
