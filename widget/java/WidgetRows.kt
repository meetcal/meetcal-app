package __PACKAGE_NAME__.widget

import android.view.View
import android.widget.RemoteViews
import __PACKAGE_NAME__.R

internal const val MAX_ROWS = 20

internal fun RemoteViews.showRows(rows: List<RemoteViews>) {
  setViewVisibility(R.id.widget_empty, if (rows.isEmpty()) View.VISIBLE else View.GONE)
  removeAllViews(R.id.rows)
  rows.forEach { row -> addView(R.id.rows, row) }
}

internal fun RemoteViews.setTextOrHide(viewId: Int, text: String) {
  setViewVisibility(viewId, if (text.isBlank()) View.GONE else View.VISIBLE)
  setTextViewText(viewId, text)
}
