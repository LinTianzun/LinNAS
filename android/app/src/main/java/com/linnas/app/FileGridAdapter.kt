package com.linnas.app

import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import coil.load

/** 文件页的「网格」视图(卡片式),复用 item_media 布局。 */
class FileGridAdapter(
    private val thumbUrlFor: (String) -> String,
    private val onOpen: (ListRow) -> Unit,
    private val onMore: (ListRow, View) -> Unit,
    private val hiddenFor: ((Entry) -> Boolean)? = null,
    private val selectingFor: () -> Boolean = { false },
    private val selectedFor: (ListRow) -> Boolean = { false },
    private val onLongPress: ((ListRow, View) -> Unit)? = null,
) : RecyclerView.Adapter<FileGridAdapter.VH>() {

    private val items = mutableListOf<ListRow>()
    private var basePath: String = ""

    fun submit(rows: List<ListRow>, basePath: String = "") {
        items.clear(); items.addAll(rows); this.basePath = basePath
        notifyDataSetChanged()
    }

    class VH(root: View) : RecyclerView.ViewHolder(root) {
        val thumb: ImageView = root.findViewById(R.id.mthumb)
        val name: TextView = root.findViewById(R.id.mname)
        val hide: ImageView = root.findViewById(R.id.mhide)
        val check: ImageView = root.findViewById(R.id.mcheck)
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) =
        VH(LayoutInflater.from(parent.context).inflate(R.layout.item_media, parent, false))

    override fun getItemCount() = items.size

    override fun onBindViewHolder(h: VH, position: Int) {
        val row = items[position]
        val ctx = h.itemView.context
        h.thumb.scaleType = ImageView.ScaleType.CENTER_CROP
        h.thumb.imageTintList = null
        h.hide.visibility = View.GONE
        val selecting = selectingFor()
        val checked = selecting && row is ListRow.FileRow && selectedFor(row)
        h.check.visibility = if (selecting && row is ListRow.FileRow) View.VISIBLE else View.GONE
        h.check.alpha = if (checked) 1f else 0.35f
        when (row) {
            is ListRow.Lib -> {
                h.name.text = row.lib.name
                h.thumb.setImageResource(R.drawable.ic_cloud)
                h.thumb.scaleType = ImageView.ScaleType.CENTER
                h.thumb.imageTintList = ThemeColors.csl(ctx, R.attr.lPrimary)
                h.thumb.setBackgroundColor(ThemeColors.color(ctx, R.attr.lSurfaceHigh))
                h.thumb.contentDescription = "存储库图标"
            }
            is ListRow.FileRow -> {
                val e = row.e
                h.name.text = e.name
                h.hide.visibility = if (hiddenFor?.invoke(e) == true) View.VISIBLE else View.GONE
                val ext = e.name.substringAfterLast('.', "").lowercase()
                val fullVpath = e.vpath ?: if (basePath.isNotEmpty()) "$basePath/${e.name}" else ""
                if (!e.isDir && (ext in FileListAdapter.VIDEO || ext in FileListAdapter.IMAGE) && fullVpath.isNotEmpty()) {
                    h.thumb.load(thumbUrlFor(fullVpath)) { crossfade(true) }
                    h.thumb.contentDescription = "封面"
                } else {
                    val (icon, tint, label) = when {
                        e.isDir -> Triple(R.drawable.ic_folder, R.attr.lPrimary, "文件夹")
                        ext in FileListAdapter.VIDEO -> Triple(R.drawable.ic_video, R.attr.lPrimary, "视频")
                        ext in FileListAdapter.IMAGE -> Triple(R.drawable.ic_image, R.attr.lPrimary, "图片")
                        ext in FileListAdapter.AUDIO -> Triple(R.drawable.ic_music, R.attr.lPrimary, "音乐")
                        else -> Triple(R.drawable.ic_file, R.attr.lTextDim, "文件")
                    }
                    h.thumb.scaleType = ImageView.ScaleType.CENTER
                    h.thumb.setBackgroundColor(ThemeColors.color(ctx, R.attr.lSurfaceHigh))
                    h.thumb.setImageResource(icon)
                    h.thumb.imageTintList = ThemeColors.csl(ctx, tint)
                    h.thumb.contentDescription = label
                }
            }
        }
        h.itemView.setOnClickListener { onOpen(row) }
        if (onLongPress != null) {
            h.itemView.setOnLongClickListener { v -> onLongPress.invoke(row, v); true }
        } else {
            h.itemView.setOnLongClickListener { onMore(row, it); true }
        }
    }
}
