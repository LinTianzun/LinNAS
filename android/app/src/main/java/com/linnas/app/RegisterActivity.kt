package com.linnas.app

import android.os.Bundle
import android.view.View
import android.view.WindowManager
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import com.google.android.material.textfield.TextInputEditText
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * 自助注册页(任务③):用户名 / 密码 / 确认密码 → POST /api/register。
 * 注册成功后账号为「待审批」,需管理员在用户管理里批准后才能登录;
 * 服务端在口令访问模式(0 用户)下会拒绝注册,文案原样展示。
 */
class RegisterActivity : AppCompatActivity() {

    private val client = LinNasClient()

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    override fun onCreate(savedInstanceState: Bundle?) {
        setTheme(ThemeStore.styleRes(this))
        super.onCreate(savedInstanceState)
        Prefs.init(applicationContext)
        setContentView(R.layout.activity_register)
        @Suppress("DEPRECATION")
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)

        val etUser = findViewById<TextInputEditText>(R.id.etRegUser)
        val etPw = findViewById<TextInputEditText>(R.id.etRegPw)
        val etPw2 = findViewById<TextInputEditText>(R.id.etRegPw2)
        val error = findViewById<TextView>(R.id.registerError)
        val btnRegister = findViewById<MaterialButton>(R.id.btnRegister)
        val btnBack = findViewById<MaterialButton>(R.id.btnBackLogin)

        btnBack.setOnClickListener { finish() }

        btnRegister.setOnClickListener {
            val u = etUser.text.toString().trim()
            val p = etPw.text.toString()
            val p2 = etPw2.text.toString()
            val err = when {
                u.length < 2 || u.length > 32 -> "用户名长度需为 2-32 个字符"
                u.any { it.isWhitespace() } -> "用户名不能包含空格"
                p.length < 4 -> "密码至少 4 位"
                p != p2 -> "两次输入的密码不一致"
                else -> null
            }
            if (err != null) {
                error.visibility = View.VISIBLE
                error.text = err
                return@setOnClickListener
            }
            btnRegister.isEnabled = false
            error.visibility = View.GONE
            lifecycleScope.launch {
                try {
                    val msg = withContext(Dispatchers.IO) { client.register(u, p) }
                    toast(msg)
                    finish()
                } catch (e: Exception) {
                    btnRegister.isEnabled = true
                    error.visibility = View.VISIBLE
                    error.text = "注册失败: ${e.message}"
                }
            }
        }
    }
}
