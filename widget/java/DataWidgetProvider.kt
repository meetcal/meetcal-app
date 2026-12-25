package __PACKAGE_NAME__.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.widget.RemoteViews
import __PACKAGE_NAME__.R
import org.json.JSONObject

abstract class DataWidgetProvider : AppWidgetProvider() {
  abstract val prefsKey: String
  abstract val iconRes: Int
  abstract val fallbackTitle: String
  abstract val fallbackSubtitle: String
  abstract val fallbackEmpty: String
  open val rowLayoutRes: Int = R.layout.widget_row_data

  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray
  ) {
    for (appWidgetId in appWidgetIds) {
      try {
        render(context, appWidgetManager, appWidgetId)
      } catch (e: Exception) {
        Log.e(TAG, "DataWidget onUpdate failed", e)
        showMinimal(context, appWidgetManager, appWidgetId)
      }
    }
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle
  ) {
    try {
      render(context, appWidgetManager, appWidgetId)
    } catch (e: Exception) {
      Log.e(TAG, "DataWidget onAppWidgetOptionsChanged failed", e)
      showMinimal(context, appWidgetManager, appWidgetId)
    }
  }

  private fun showMinimal(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int
  ) {
    try {
      val views = RemoteViews(context.packageName, R.layout.widget_initial)
      views.setImageViewResource(R.id.widget_icon, iconRes)
      views.setTextViewText(R.id.widget_title, fallbackTitle)
      appWidgetManager.updateAppWidget(appWidgetId, views)
    } catch (e: Exception) {
      Log.e(TAG, "DataWidget showMinimal failed", e)
    }
  }

  private fun render(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int
  ) {
    val views = RemoteViews(context.packageName, R.layout.widget_list)
    views.setImageViewResource(R.id.widget_icon, iconRes)

    val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val json = prefs.getString(prefsKey, null)
    val payload = if (json != null) {
      try {
        JSONObject(json)
      } catch (_: Exception) {
        null
      }
    } else {
      null
    }

    val title = payload?.optString("title")?.takeUnless { it.isBlank() } ?: fallbackTitle
    val subtitle = payload?.optString("subtitle")?.takeUnless { it.isBlank() } ?: fallbackSubtitle
    val emptyMessage =
      payload?.optString("emptyMessage")?.takeUnless { it.isBlank() } ?: fallbackEmpty
    val linkUrl = payload?.optString("linkURL")?.takeUnless { it.isBlank() }

    deepLinkPendingIntent(context, linkUrl, appWidgetId)?.let {
      views.setOnClickPendingIntent(R.id.widget_root, it)
    }

    views.setTextViewText(R.id.widget_title, title)
    views.setTextOrHide(R.id.widget_subtitle, subtitle)
    views.setTextViewText(R.id.widget_empty, emptyMessage)
    views.showRows(parseRows(payload).take(MAX_ROWS).map { rowViews(context, it) })

    appWidgetManager.updateAppWidget(appWidgetId, views)
  }

  private fun rowViews(context: Context, row: DataRow): RemoteViews =
    RemoteViews(context.packageName, rowLayoutRes).apply {
      setTextViewText(R.id.leading, row.leading)
      setTextOrHide(R.id.title, row.title)
      setTextOrHide(R.id.subtitle, row.subtitle)
      setTextViewText(R.id.trailing, row.trailing)
    }

  companion object {
    private const val TAG = "DataWidgetProvider"
    const val PREFS_NAME = "saved_widget_prefs"
    const val KEY_QUALIFYING = "qualifyingTotalsWidgetData"
    const val KEY_STANDARDS = "standardsWidgetData"
    const val KEY_INTL = "intlRankingsWidgetData"
    const val KEY_ENTITLEMENT_HINT = "premiumEntitlementHint"

    fun updateAllWidgets(context: Context, providerClass: Class<out AppWidgetProvider>) {
      val appWidgetManager = AppWidgetManager.getInstance(context)
      val componentName = ComponentName(context, providerClass)
      val appWidgetIds = appWidgetManager.getAppWidgetIds(componentName)
      if (appWidgetIds.isEmpty()) return
      val intent = Intent(context, providerClass).apply {
        action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
        putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, appWidgetIds)
      }
      context.sendBroadcast(intent)
    }

    private fun parseRows(payload: JSONObject?): List<DataRow> {
      val array = payload?.optJSONArray("rows") ?: return emptyList()
      val rows = mutableListOf<DataRow>()
      for (i in 0 until array.length()) {
        val obj = array.optJSONObject(i) ?: continue
        rows.add(
          DataRow(
            leading = obj.optString("leading", ""),
            title = obj.optString("title", ""),
            subtitle = obj.optString("subtitle", ""),
            trailing = obj.optString("trailing", "")
          )
        )
      }
      return rows
    }
  }
}

private data class DataRow(
  val leading: String,
  val title: String,
  val subtitle: String,
  val trailing: String
)
