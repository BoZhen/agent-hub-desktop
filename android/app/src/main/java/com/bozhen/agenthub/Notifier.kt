package com.bozhen.agenthub

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Handler
import android.os.PowerManager
import org.json.JSONArray
import org.json.JSONObject

/**
 * Turns the session states of GET /api/stream into notifications, one per session.
 *
 * A session needs the user when it waits for an approval or when its finished turn
 * is unseen (services/attention.py on the Hub). Each such state has a key. Its
 * notification goes up after a delay, so whatever the user handles at the desk
 * (an approval answered within 10 s, a terminal typed into after the turn, which
 * the Hub counts as seeing it) never reaches the phone. A key the user dismissed or
 * answered is not shown again. Runs on the main thread.
 */
class Notifier(private val context: Context, private val handler: Handler, private val base: String) {

    private val manager = context.getSystemService(NotificationManager::class.java)
    private val prefs = context.getSharedPreferences("notifier", Context.MODE_PRIVATE)
    private val states = HashMap<String, JSONObject>()
    private val shown = HashMap<String, String>()     // session -> key of the notification on screen
    private val handled = HashMap<String, String>()   // session -> key the user dismissed or answered
    private val timers = HashMap<String, Pair<String, Runnable>>()

    init {
        // On the first run, notices from before the install are history, not news.
        if (!prefs.contains(KEY_LAST_NOTICE)) prefs.edit().putLong(KEY_LAST_NOTICE, System.currentTimeMillis()).apply()
    }

    fun snapshot(sessions: JSONArray) {
        val ids = HashSet<String>()
        for (i in 0 until sessions.length()) {
            val state = sessions.getJSONObject(i)
            ids += state.getString("session_id")
            update(state)
        }
        for (sid in states.keys - ids) remove(sid)
    }

    fun update(state: JSONObject) {
        val sid = state.getString("session_id")
        states[sid] = state
        evaluate(sid)
    }

    fun remove(sid: String) {
        states.remove(sid)
        evaluate(sid)
    }

    /** Whether a notification's key still describes the session; its buttons act only then. */
    fun isCurrent(sid: String, key: String): Boolean = keyOf(states[sid]) == key

    /** The user dismissed or answered this state: take it down and do not show it again. */
    fun markHandled(sid: String, key: String) {
        handled[sid] = key
        if (shown[sid] == key) {
            shown.remove(sid)
            manager.cancel(sid, ID)
        }
    }

    /** A button's request failed: show why, on the same notification. */
    fun failed(sid: String, key: String, message: String) {
        val state = states[sid] ?: return
        if (keyOf(state) != key) return
        manager.notify(sid, ID, build(sid, key, state, "Not sent: $message"))
        shown[sid] = key
    }

    private fun keyOf(state: JSONObject?): String? {
        if (state == null) return null
        val pending = state.optJSONObject("pending")
        return when {
            pending != null -> "approval:" + text(pending, "tool") + "|" + text(pending, "detail")
            state.optBoolean("unseen") -> "turn:" + text(state, "turn_ended_at")
            else -> null
        }
    }

    private fun evaluate(sid: String) {
        val key = keyOf(states[sid])
        val onScreen = shown[sid]
        if (onScreen != null && onScreen != key) {
            // Whatever it showed is over; an outdated approval must not stay tappable.
            shown.remove(sid)
            manager.cancel(sid, ID)
        }
        if (key == null) {
            cancelTimer(sid)
            handled.remove(sid)
            return
        }
        if (shown[sid] == key || handled[sid] == key || timers[sid]?.first == key) return
        cancelTimer(sid)
        val delay = if (key.startsWith("approval:")) APPROVAL_DELAY_MS else TURN_DELAY_MS
        val run = Runnable {
            timers.remove(sid)
            post(sid, key)
        }
        timers[sid] = key to run
        holdWakeLock(delay + 5_000)
        handler.postDelayed(run, delay)
    }

    private fun post(sid: String, key: String) {
        val state = states[sid] ?: return
        if (keyOf(state) != key) return
        if (base != Server.url(context)) return
        if (AppVisibility.visible) {
            // The phone page is on screen and lists this session already.
            handled[sid] = key
            return
        }
        manager.notify(sid, ID, build(sid, key, state, null))
        shown[sid] = key
    }

    private fun cancelTimer(sid: String) {
        timers.remove(sid)?.let { handler.removeCallbacks(it.second) }
    }

    private fun build(sid: String, key: String, state: JSONObject, error: String?): Notification {
        val name = text(state, "name").ifEmpty { sid.take(8) }
        val pending = state.optJSONObject("pending")
        val channel = if (pending != null) CHANNEL_APPROVALS else CHANNEL_TURNS
        val builder = Notification.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_hub)
            .setContentTitle(name)
            .setContentIntent(openIntent(context, sid))
            .setDeleteIntent(actionIntent(ActionReceiver.DISMISS, sid, key))
            .setAutoCancel(true)
            .setShowWhen(true)
        if (pending != null) {
            val tool = text(pending, "tool")
            val detail = text(pending, "detail")
            val body = if (detail.isNotEmpty()) "$tool: $detail" else "$tool needs approval"
            builder.setContentText(error ?: "Waiting for approval: $tool")
                .setStyle(Notification.BigTextStyle().bigText(if (error != null) "$error\n\n$body" else body))
                .setCategory(Notification.CATEGORY_REMINDER)
                .addAction(action("Approve", ActionReceiver.APPROVE, sid, key))
            if (text(pending, "always_label").isNotEmpty()) {
                builder.addAction(action("Always", ActionReceiver.ALWAYS, sid, key))
            }
            builder.addAction(action("Deny", ActionReceiver.DENY, sid, key))
        } else {
            val message = text(state, "last_message").ifEmpty { "Finished its turn." }
            builder.setContentText(error ?: firstLine(message))
                .setStyle(Notification.BigTextStyle().bigText(if (error != null) "$error\n\n$message" else message))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .addAction(replyAction(name, sid, key))
        }
        return builder.build()
    }

    private fun action(title: String, action: String, sid: String, key: String): Notification.Action =
        Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_stat_hub), title, actionIntent(action, sid, key)).build()

    private fun replyAction(name: String, sid: String, key: String): Notification.Action {
        val input = RemoteInput.Builder(ActionReceiver.EXTRA_TEXT).setLabel("Reply to $name").build()
        // RemoteInput writes the typed text into the intent, so it has to be mutable.
        val intent = PendingIntent.getBroadcast(
            context, (sid + ActionReceiver.REPLY).hashCode(), receiverIntent(ActionReceiver.REPLY, sid, key),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
        )
        return Notification.Action.Builder(Icon.createWithResource(context, R.drawable.ic_stat_hub), "Reply", intent)
            .addRemoteInput(input)
            .build()
    }

    private fun actionIntent(action: String, sid: String, key: String): PendingIntent =
        PendingIntent.getBroadcast(
            context, (sid + action).hashCode(), receiverIntent(action, sid, key),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun receiverIntent(action: String, sid: String, key: String): Intent =
        Intent(context, ActionReceiver::class.java)
            .setAction(action)
            .putExtra(ActionReceiver.EXTRA_SERVER, base)
            .putExtra(ActionReceiver.EXTRA_SESSION, sid)
            .putExtra(ActionReceiver.EXTRA_KEY, key)

    // ── Notices (POST /api/notify) ───────────────────────────────

    /** Notices from a snapshot: only those newer than the last one shown. */
    fun notices(list: JSONArray?) {
        if (list == null) return
        for (i in 0 until list.length()) notice(list.getJSONObject(i))
    }

    fun notice(notice: JSONObject) {
        val id = notice.optLong("id")
        if (id <= prefs.getLong(KEY_LAST_NOTICE, 0L)) return
        prefs.edit().putLong(KEY_LAST_NOTICE, id).apply()
        val message = text(notice, "message")
        val notification = Notification.Builder(context, CHANNEL_NOTICES)
            .setSmallIcon(R.drawable.ic_stat_hub)
            .setContentTitle(text(notice, "title").ifEmpty { "Agent Hub" })
            .setContentText(message)
            .setStyle(Notification.BigTextStyle().bigText(message))
            .setContentIntent(openIntent(context, null))
            .setAutoCancel(true)
            .setWhen(id)
            .setShowWhen(true)
            .build()
        manager.notify("notice", (id % Int.MAX_VALUE).toInt(), notification)
    }

    private fun holdWakeLock(ms: Long) {
        // A partial wake lock, so the delayed post is not held back by a sleeping CPU.
        val lock = wakeLock ?: context.getSystemService(PowerManager::class.java)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AgentHub:notify")
            .also { it.setReferenceCounted(false); wakeLock = it }
        lock.acquire(ms)
    }

    private var wakeLock: PowerManager.WakeLock? = null

    companion object {
        const val CHANNEL_APPROVALS = "approvals"
        const val CHANNEL_TURNS = "turns"
        const val CHANNEL_NOTICES = "notices"
        const val CHANNEL_CONNECTION = "connection"
        const val EXTRA_SESSION = "session"

        private const val ID = 1
        private const val KEY_LAST_NOTICE = "last_notice"
        // The old Telegram rule for approvals; a finished turn waits a little longer,
        // so the Hub's 10 s check for terminal input can mark it seen first.
        private const val APPROVAL_DELAY_MS = 10_000L
        private const val TURN_DELAY_MS = 15_000L

        fun createChannels(context: Context) {
            val manager = context.getSystemService(NotificationManager::class.java)
            fun channel(id: String, name: String, importance: Int, description: String) =
                NotificationChannel(id, name, importance).apply { this.description = description }
            manager.createNotificationChannels(listOf(
                channel(CHANNEL_APPROVALS, "Approvals", NotificationManager.IMPORTANCE_HIGH,
                    "A session waits for you to approve a tool"),
                channel(CHANNEL_TURNS, "Finished turns", NotificationManager.IMPORTANCE_DEFAULT,
                    "A session finished its turn and waits for your reply"),
                channel(CHANNEL_NOTICES, "Notices", NotificationManager.IMPORTANCE_DEFAULT,
                    "Messages that scripts send to the Hub"),
                channel(CHANNEL_CONNECTION, "Connection", NotificationManager.IMPORTANCE_MIN,
                    "Shows whether the app is connected to the Hub"),
            ))
        }

        /** Opens the app, on the session's page when one is given. */
        fun openIntent(context: Context, sid: String?): PendingIntent {
            val intent = Intent(context, MainActivity::class.java)
                .setData(Uri.parse("agenthub://session/" + Uri.encode(sid ?: "")))
                .putExtra(EXTRA_SESSION, sid)
            return PendingIntent.getActivity(
                context, (sid ?: "").hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        /** A string field, "" when missing or JSON null (optString would give "null"). */
        fun text(obj: JSONObject, name: String): String = if (obj.isNull(name)) "" else obj.optString(name)

        fun firstLine(message: String): String =
            message.lineSequence().map { it.trim() }.firstOrNull { it.isNotEmpty() && !it.startsWith("#") && !it.startsWith("```") }
                ?.replace(Regex("[`*_]"), "") ?: message.trim()
    }
}
