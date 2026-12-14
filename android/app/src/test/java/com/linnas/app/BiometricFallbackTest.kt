package com.linnas.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** BL-020: 生物识别降级路径与版本检查失败提示的纯策略测试(不依赖真机)。 */
class BiometricFallbackTest {
    @Test
    fun `总开关关闭时优先失败不弹系统验证`() {
        assertEquals(BiometricGate.AuthRoute.DISABLED, BiometricGate.routeFor(false, true))
        assertEquals(BiometricGate.MSG_DISABLED, "已在设置中关闭生物识别")
    }

    @Test
    fun `无生物识别硬件时降级到锁屏凭据`() {
        assertEquals(BiometricGate.AuthRoute.CREDENTIAL, BiometricGate.routeFor(true, false))
        assertEquals(BiometricGate.AuthRoute.BIOMETRIC, BiometricGate.routeFor(true, true))
    }

    @Test
    fun `单次失败提示与弹窗关闭提示可区分`() {
        assertEquals("验证失败,请重试", BiometricGate.MSG_RETRY)
        assertEquals(false, BiometricGate.MSG_RETRY == BiometricGate.MSG_DISABLED)
    }
}
