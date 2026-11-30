package com.linnas.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 设备 UA 构造纯函数单元测试(服务端「设备管理」识别 App 与机型)。 */
class DeviceUserAgentTest {

    @Test
    fun buildsStandardUa() {
        val ua = DeviceUserAgent.build("1.8.18", "Pixel 8", "14")
        assertEquals("LinNas-Android/1.8.18 (Pixel 8; Android 14)", ua)
    }

    @Test
    fun trimsAndFallsBackOnBlankFields() {
        val ua = DeviceUserAgent.build("  ", " ", "")
        assertEquals("LinNas-Android/unknown (unknown-device; Android unknown)", ua)
    }

    @Test
    fun recognizesAppUa() {
        assertTrue(DeviceUserAgent.isApp("LinNas-Android/1.8.18 (Pixel 8; Android 14)"))
        assertTrue(DeviceUserAgent.isApp("  linnas-android/2.0 (X; Android 13)"))
    }

    @Test
    fun rejectsBrowserUa() {
        assertFalse(DeviceUserAgent.isApp("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120"))
    }
}
