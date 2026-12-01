package com.linnas.app

/**
 * 设置 Tab 纯状态 —— 从 MainActivitySettings 的 canAdmin / roleLabel 抽取。
 * 纯函数,不依赖 Android Context,可 JVM 单测。与旧实现口径一致。
 */
object SettingsState {

    /** 管理入口可见性:口令模式(非多用户)视为管理员;多用户模式需 admin 角色。 */
    fun canAdmin(multiUser: Boolean, role: String): Boolean = !multiUser || role == "admin"
}
