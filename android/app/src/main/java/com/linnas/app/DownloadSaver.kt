package com.linnas.app

import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.DocumentsContract
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import java.io.File

/**
 * 把下载好的临时文件保存到用户可见的位置:
 * 1) 用户在设置里选过「下载文件夹」→ 通过 SAF 写入该目录(与普通下载一致);
 * 2) 没选过 → 写入系统「下载/LinNas」,在文件管理器里能直接找到;
 * 3) Android 9 及以下又没授权写公共目录 → 退回 App 外部下载目录(至少提示会说明位置)。
 *
 * 保险箱下载也走这里,避免再落到 App 私有目录 `Android/data/...` 里找不着。
 */
object DownloadSaver {

    /** @param label 展示给用户的保存位置;@param mime 打开文件时用的类型。 */
    data class Saved(val label: String, val uri: Uri?, val file: File?, val mime: String)

    fun save(ctx: Context, src: File, name: String): Saved? {
        val safeName = sanitize(name)
        val mime = mimeOf(safeName)
        val tree = UiPrefs.downloadTreeUri(ctx)
        if (tree.isNotBlank()) {
            val uri = copyToTree(ctx, tree, src, safeName, mime)
            if (uri != null) {
                val label = UiPrefs.downloadTreeName(ctx).ifBlank { "下载目录" }
                return Saved(label, uri, null, mime)
            }
        }
        return saveToPublicDownloads(ctx, src, safeName, mime)
    }

    private fun copyToTree(ctx: Context, treeUri: String, src: File, name: String, mime: String): Uri? = try {
        val tree = Uri.parse(treeUri)
        val parent = DocumentsContract.buildDocumentUriUsingTree(
            tree, DocumentsContract.getTreeDocumentId(tree)
        )
        val doc = DocumentsContract.createDocument(ctx.contentResolver, parent, mime, name)
        ctx.contentResolver.openOutputStream(doc!!)?.use { out ->
            src.inputStream().use { it.copyTo(out) }
        }
        doc
    } catch (_: Exception) {
        null
    }

    private fun saveToPublicDownloads(ctx: Context, src: File, name: String, mime: String): Saved? {
        if (Build.VERSION.SDK_INT >= 29) {
            return try {
                val values = ContentValues().apply {
                    put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                    put(MediaStore.MediaColumns.MIME_TYPE, mime)
                    put(
                        MediaStore.MediaColumns.RELATIVE_PATH,
                        Environment.DIRECTORY_DOWNLOADS + "/LinNas",
                    )
                    put(MediaStore.MediaColumns.IS_PENDING, 1)
                }
                val uri = ctx.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: return null
                ctx.contentResolver.openOutputStream(uri)?.use { out ->
                    src.inputStream().use { it.copyTo(out) }
                }
                val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                ctx.contentResolver.update(uri, done, null, null)
                Saved("下载/LinNas", uri, null, mime)
            } catch (_: Exception) {
                null
            }
        }
        // Android 9 及以下写公共「下载」需要存储权限;没授权时不硬失败,
        // 退回 App 外部下载目录(卸载应用会删除,但至少能通过提示说清位置)。
        val canWrite = ContextCompat.checkSelfPermission(
            ctx, android.Manifest.permission.WRITE_EXTERNAL_STORAGE,
        ) == PackageManager.PERMISSION_GRANTED
        val dir = if (canWrite) {
            File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                "LinNas",
            )
        } else {
            ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: File(ctx.filesDir, "Download")
        }
        return try {
            dir.mkdirs()
            val dst = uniqueFile(dir, name)
            src.inputStream().use { input -> dst.outputStream().use { input.copyTo(it) } }
            val label = if (canWrite) "下载/LinNas" else "应用下载目录(Android/data)"
            Saved(label, null, dst, mime)
        } catch (_: Exception) {
            null
        }
    }

    private fun uniqueFile(dir: File, name: String): File {
        var f = File(dir, name)
        if (!f.exists()) return f
        val base = name.substringBeforeLast('.', name)
        val ext = name.substringAfterLast('.', "")
        var i = 1
        while (f.exists()) {
            val candidate = if (ext.isBlank()) "$base ($i)" else "$base ($i).$ext"
            f = File(dir, candidate)
            i++
        }
        return f
    }

    private fun sanitize(name: String): String =
        name.replace('/', '_').replace('\\', '_').ifBlank { "vault_${System.currentTimeMillis()}" }

    fun mimeOf(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return when (ext) {
            in FileListAdapter.VIDEO -> "video/*"
            in FileListAdapter.AUDIO -> "audio/*"
            in FileListAdapter.IMAGE -> "image/*"
            "apk" -> "application/vnd.android.package-archive"
            "zip" -> "application/zip"
            "pdf" -> "application/pdf"
            "txt" -> "text/plain"
            else -> "application/octet-stream"
        }
    }
}
