package __PACKAGE_NAME__.widget

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri

internal fun deepLinkPendingIntent(
  context: Context,
  url: String?,
  requestCode: Int
): PendingIntent? {
  if (url.isNullOrBlank()) return null
  return try {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
      setPackage(context.packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    PendingIntent.getActivity(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  } catch (_: Exception) {
    null
  }
}
