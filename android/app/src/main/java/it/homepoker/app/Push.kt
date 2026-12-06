package it.homepoker.app

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

/** Notifiche immediate con Firebase. Se l'app è stata compilata senza google-services.json, tutto resta spento. */
object Push {
    private fun prefs(c: Context) = c.getSharedPreferences("homepoker_push", Context.MODE_PRIVATE)
    fun token(c: Context): String = prefs(c).getString("fcm", "") ?: ""
    fun setToken(c: Context, t: String) = prefs(c).edit().putString("fcm", t).apply()
    fun available(c: Context): Boolean = try { FirebaseApp.getApps(c).isNotEmpty() || FirebaseApp.initializeApp(c) != null } catch (e: Exception) { false }
    /** chiede il gettone a Firebase (all'avvio dell'app) */
    fun refresh(c: Context) {
        if (!available(c)) return
        try { FirebaseMessaging.getInstance().token.addOnSuccessListener { t -> if (!t.isNullOrEmpty()) setToken(c, t) } } catch (_: Exception) {}
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) { Push.setToken(applicationContext, token) }
    override fun onMessageReceived(m: RemoteMessage) {
        val d = m.data
        val title = d["title"] ?: m.notification?.title ?: "Home Poker"
        val body = d["body"] ?: m.notification?.body ?: ""
        val url = d["url"].orEmpty()
        val tag = d["tag"].orEmpty()
        Notifier.push(applicationContext, title, body, url, tag)
        // anche il widget si aggiorna subito
        if (Store.token(applicationContext) != null) Refresh.now(applicationContext)
    }
}
