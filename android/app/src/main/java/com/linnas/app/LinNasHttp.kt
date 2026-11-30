package com.linnas.app

import android.content.Context
import coil.ImageLoader
import coil.disk.DiskCache
import okhttp3.CacheControl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * 图片加载专用连接池与 64 MiB 磁盘缓存。
 *
 * 这份带缓存的 OkHttpClient **只**交给 Coil；LinNasClient、TransferService、播放器与
 * APK 更新仍使用各自的无缓存客户端，因此 API、上传、下载、视频流不会写入图片缓存。
 * Coil 内存缓存仍正常生效，磁盘条目只由本应用私有 cacheDir 访问。
 */
object LinNasHttp {
    internal const val CACHE_BYTES = 64L * 1024L * 1024L

    @Volatile private var appContext: Context? = null
    @Volatile private var imageClient: OkHttpClient? = null
    @Volatile private var sharedImageLoader: ImageLoader? = null

    fun init(context: Context) {
        appContext = context.applicationContext
    }

    internal fun imageClient(): OkHttpClient = imageClient ?: synchronized(this) {
        imageClient ?: OkHttpClient.Builder()
            .cache(okhttp3.Cache(File(cacheDirectory(), "okhttp"), CACHE_BYTES))
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .writeTimeout(60, TimeUnit.SECONDS)
            .addInterceptor(deviceIdentityInterceptor())
            .addInterceptor { chain ->
                val request = chain.request()
                val response = chain.proceed(request)
                // 保险箱缩略图/原图是服务端解密后的明文：绝不允许写入磁盘缓存。
                // 强制 no-store 既能阻止 OkHttp 的磁盘缓存，也让 Coil 尊重该头而不落盘；
                // 普通媒体缩略图仍可走私有磁盘缓存。
                val isVault = request.url.encodedPath.startsWith("/api/vault/")
                if (isVault || request.method != "GET" || !response.isSuccessful ||
                    response.header("Content-Type")?.startsWith("image/", true) != true
                ) {
                    response.newBuilder().header("Cache-Control", "no-store").build()
                } else {
                    // 图片 URL 可能带会话 token：只允许本应用私有缓存，禁止共享代理缓存。
                    response.newBuilder().header("Cache-Control", "private, max-age=86400").build()
                }
            }
            .build()
            .also { imageClient = it }
    }

    fun imageLoader(): ImageLoader? = sharedImageLoader ?: synchronized(this) {
        val context = appContext ?: return null
        sharedImageLoader ?: ImageLoader.Builder(context)
            .okHttpClient(imageClient())
            .diskCache {
                DiskCache.Builder()
                    .directory(File(cacheDirectory(), "coil"))
                    .maxSizeBytes(CACHE_BYTES)
                    .build()
            }
            .build()
            .also { sharedImageLoader = it }
    }

    private fun cacheDirectory(): File {
        val context = checkNotNull(appContext) { "LinNasHttp.init 必须由 LinNasApp 先调用" }
        return File(context.cacheDir, "images")
    }
}
