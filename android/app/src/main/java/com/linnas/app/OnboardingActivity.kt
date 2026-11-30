package com.linnas.app

import android.content.Intent
import android.os.Bundle
import android.widget.Button
import androidx.appcompat.app.AppCompatActivity

/**
 * 首次启动引导页。
 *
 * 新装/升级到本版本后第一次打开 App 显示，向用户介绍核心能力，
 * 提供「开始使用」与「跳过」两个出口，两者都会标记引导已完成并进入主界面。
 * 权限不在此页申请 —— 统一按需请求：用户用到某功能时才请求对应权限。
 */
class OnboardingActivity : AppCompatActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        setContentView(R.layout.activity_onboarding)

        findViewById<Button>(R.id.btnStart).setOnClickListener {
            finishOnboarding()
        }
        findViewById<Button>(R.id.btnSkip).setOnClickListener {
            finishOnboarding()
        }
    }

    /** 标记引导已完成，跳转主界面并关闭本页。 */
    private fun finishOnboarding() {
        Prefs.setOnboarded(true)
        startActivity(Intent(this, MainActivity::class.java))
        finish()
    }
}
