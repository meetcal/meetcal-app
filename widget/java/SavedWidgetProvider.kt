package __PACKAGE_NAME__.widget

import android.app.AlarmManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import __PACKAGE_NAME__.R
import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

class SavedWidgetProvider : AppWidgetProvider() {
  override fun onReceive(context: Context, intent: Intent) {
    Log.d(TAG, "onReceive: ${intent.action}")
    super.onReceive(context, intent)
    when (intent.action) {
      ACTION_REFRESH,
      Intent.ACTION_TIME_CHANGED,
      Intent.ACTION_TIMEZONE_CHANGED -> updateAllWidgets(context)
    }
  }

  override fun onUpdate(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetIds: IntArray
  ) {
    for (appWidgetId in appWidgetIds) {
      try {
        updateAppWidget(context, appWidgetManager, appWidgetId)
      } catch (e: Exception) {
        Log.e(TAG, "SavedWidget onUpdate failed", e)
        showMinimalWidget(context, appWidgetManager, appWidgetId)
      }
    }
    scheduleNextRefresh(context)
  }

  override fun onDisabled(context: Context) {
    super.onDisabled(context)
    cancelScheduledRefresh(context)
  }

  override fun onAppWidgetOptionsChanged(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    newOptions: Bundle
  ) {
    try {
      updateAppWidget(context, appWidgetManager, appWidgetId)
    } catch (e: Exception) {
      Log.e(TAG, "SavedWidget onAppWidgetOptionsChanged failed", e)
      showMinimalWidget(context, appWidgetManager, appWidgetId)
    }
  }

  companion object {
    private const val TAG = "SavedWidgetProvider"
    const val PREFS_NAME = "saved_widget_prefs"
    const val KEY_SELECTED_MEET = "selectedMeet"
    const val KEY_SESSIONS_JSON = "savedSessions"
    private const val SAVED_DEEP_LINK = "meetcal:///open/saved"
    private const val ACTION_REFRESH = "__PACKAGE_NAME__.widget.SAVED_WIDGET_REFRESH"
    private const val REFRESH_REQUEST_CODE = 7301
    private const val REFRESH_DELAY_AFTER_START_MS = 1_000L
    private val WHITESPACE = Regex("\\s+")

    fun updateAllWidgets(context: Context) {
      val appWidgetManager = AppWidgetManager.getInstance(context)
      val componentName = ComponentName(context, SavedWidgetProvider::class.java)
      val appWidgetIds = appWidgetManager.getAppWidgetIds(componentName)
      for (appWidgetId in appWidgetIds) {
        try {
          updateAppWidget(context, appWidgetManager, appWidgetId)
        } catch (e: Exception) {
          Log.e(TAG, "SavedWidget updateAllWidgets failed", e)
          showMinimalWidget(context, appWidgetManager, appWidgetId)
        }
      }
      scheduleNextRefresh(context)
    }

    private fun refreshPendingIntent(context: Context): PendingIntent {
      val intent = Intent(context, SavedWidgetProvider::class.java).apply {
        action = ACTION_REFRESH
      }
      return PendingIntent.getBroadcast(
        context,
        REFRESH_REQUEST_CODE,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }

    private fun cancelScheduledRefresh(context: Context) {
      try {
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        alarmManager.cancel(refreshPendingIntent(context))
      } catch (e: Exception) {
        Log.e(TAG, "SavedWidget cancelScheduledRefresh failed", e)
      }
    }

    private fun scheduleNextRefresh(context: Context) {
      try {
        val appWidgetManager = AppWidgetManager.getInstance(context)
        val componentName = ComponentName(context, SavedWidgetProvider::class.java)
        if (appWidgetManager.getAppWidgetIds(componentName).isEmpty()) {
          cancelScheduledRefresh(context)
          return
        }
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val now = System.currentTimeMillis()
        val nextStart = parseSessions(prefs.getString(KEY_SESSIONS_JSON, "[]") ?: "[]")
          .mapNotNull { it.startAtMs }
          .filter { it > now }
          .minOrNull()
        if (nextStart == null) {
          cancelScheduledRefresh(context)
          return
        }
        val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
        alarmManager.set(
          AlarmManager.RTC,
          nextStart + REFRESH_DELAY_AFTER_START_MS,
          refreshPendingIntent(context)
        )
      } catch (e: Exception) {
        Log.e(TAG, "SavedWidget scheduleNextRefresh failed", e)
      }
    }

    private fun showMinimalWidget(
      context: Context,
      appWidgetManager: AppWidgetManager,
      appWidgetId: Int
    ) {
      try {
        val views = RemoteViews(context.packageName, R.layout.widget_initial)
        appWidgetManager.updateAppWidget(appWidgetId, views)
      } catch (e: Exception) {
        Log.e(TAG, "SavedWidget showMinimalWidget failed", e)
      }
    }

    private fun updateAppWidget(
      context: Context,
      appWidgetManager: AppWidgetManager,
      appWidgetId: Int
    ) {
      val views = RemoteViews(context.packageName, R.layout.widget_list)
      val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
      val selectedMeet = prefs.getString(KEY_SELECTED_MEET, "") ?: ""
      val sessionsJson = prefs.getString(KEY_SESSIONS_JSON, "[]") ?: "[]"
      val now = System.currentTimeMillis()
      val sessions = parseSessions(sessionsJson).filter { !it.hasStarted(now) }

      views.setTextViewText(
        R.id.widget_title,
        if (selectedMeet.isBlank()) "MeetCal" else selectedMeet
      )
      views.setViewVisibility(R.id.widget_subtitle, View.GONE)

      deepLinkPendingIntent(context, SAVED_DEEP_LINK, appWidgetId * 100)?.let {
        views.setOnClickPendingIntent(R.id.widget_root, it)
      }

      views.showRows(
        sessions.take(MAX_ROWS).mapIndexed { index, session ->
          rowViews(context, session, appWidgetId * 100 + index + 1)
        }
      )

      appWidgetManager.updateAppWidget(appWidgetId, views)
    }

    private fun rowViews(context: Context, session: WidgetSession, requestCode: Int): RemoteViews =
      RemoteViews(context.packageName, R.layout.widget_row_saved).apply {
        setTextViewText(R.id.platform, session.platform)
        val chipColor = session.platformColor ?: colorOfRowStoredWithoutOne(context, session.platform)
        chipColor?.let { setInt(R.id.platform_chip, "setColorFilter", it) }
        setTextViewText(R.id.title, "Session ${session.sessionNumber} • ${session.startTime}")
        setTextViewText(R.id.subtitle, session.detailLine())
        deepLinkPendingIntent(context, session.url, requestCode)?.let {
          setOnClickPendingIntent(R.id.row, it)
        }
      }

    private fun parseSessions(json: String): List<WidgetSession> {
      return try {
        val array = JSONArray(json)
        val sessions = mutableListOf<WidgetSession>()
        for (i in 0 until array.length()) {
          val obj = array.optJSONObject(i) ?: JSONObject()
          val platform = obj.optString("platform", "")
          val platformColor = parseColor(obj.optString("platformColor", ""))
          val sessionNumber = obj.optInt("session_number", 0)
          val startTime = obj.optString("start_time", "")
          val startAtRaw = obj.optDouble("start_at_ms", Double.NaN)
          val startAtMs = if (startAtRaw.isNaN()) null else startAtRaw.toLong()
          val weightClass = obj.optString("weight_class", "")
          val date = obj.optString("date", "")
          val dayLabel = obj.optString("day_label", "")
          val url = obj.optString("url", "")
          sessions.add(
            WidgetSession(
              platform = platform,
              platformColor = platformColor,
              sessionNumber = sessionNumber,
              startTime = startTime,
              startAtMs = startAtMs,
              weightClass = weightClass,
              date = date,
              dayLabel = dayLabel,
              url = url
            )
          )
        }
        sessions
      } catch (_: Exception) {
        emptyList()
      }
    }

    private fun colorOfRowStoredWithoutOne(context: Context, platform: String): Int? =
      when (platform.trim().split(WHITESPACE).first().lowercase(Locale.ROOT)) {
        "red" -> R.color.platform_red
        "white" -> R.color.platform_white
        "blue" -> R.color.platform_blue
        "stars" -> R.color.platform_stars
        "stripes" -> R.color.platform_stripes
        "rogue" -> R.color.platform_rogue
        "green" -> R.color.platform_green
        "yellow" -> R.color.platform_yellow
        "gold" -> R.color.platform_gold
        "silver" -> R.color.platform_silver
        "bronze" -> R.color.platform_bronze
        "orange" -> R.color.platform_orange
        "purple" -> R.color.platform_purple
        "pink" -> R.color.platform_pink
        "black" -> R.color.platform_black
        "gray" -> R.color.platform_gray
        "grey" -> R.color.platform_gray
        "brown" -> R.color.platform_brown
        "teal" -> R.color.platform_teal
        "navy" -> R.color.platform_navy
        "maroon" -> R.color.platform_maroon
        else -> null
      }?.let(context::getColor)

    private fun parseColor(hex: String): Int? =
      try {
        Color.parseColor(hex)
      } catch (_: Exception) {
        null
      }
  }
}

private data class WidgetSession(
  val platform: String,
  val platformColor: Int?,
  val sessionNumber: Int,
  val startTime: String,
  val startAtMs: Long?,
  val weightClass: String,
  val date: String,
  val dayLabel: String = "",
  val url: String = ""
) {
  fun hasStarted(now: Long): Boolean {
    val start = startAtMs ?: return false
    return start <= now
  }

  fun detailLine(): String {
    return listOf(dayLabel, weightClass).filter { it.isNotBlank() }.joinToString(" • ")
  }
}
