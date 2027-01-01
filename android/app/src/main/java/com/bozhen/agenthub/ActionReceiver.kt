package com.bozhen.agenthub

import android.app.NotificationManager
import android.app.RemoteInput
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import org.json.JSONObject

/**
 * Buttons on session notifications: Approve, Always, Deny, an inline Reply, and
 * the swipe that dismisses one. Each calls the Hub's API for the session.
 */
class ActionReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val base = Server.url(context) ?: return
        if (intent.getStringExtra(EXTRA_SERVER) != base) return
        val sid = intent.getStringExtra(EXTRA_SESSION) ?: return
        val key = intent.getStringExtra(EXTRA_KEY) ?: return
        val action = intent.action ?: return
        val notifier = WatchService.current?.notifier

        if (action == DISMISS) {
            notifier?.markHandled(sid, key)
            // Swiping a finished turn away counts as having seen it.
            if (key.startsWith("turn:")) call(context, base, sid, key) { Hub.post(base, Hub.sessionPath(sid, "seen")) }
            return
        }
        // A button on an outdated notification must not reach a session that has
        // moved on: Approve would type "y" into its prompt, Deny would interrupt it.
        if (notifier == null || !notifier.isCurrent(sid, key)) {
            notifier?.markHandled(sid, key)
            context.getSystemService(NotificationManager::class.java).cancel(sid, 1)
            return
        }
        when (action) {
            APPROVE -> call(context, base, sid, key) { Hub.post(base, Hub.sessionPath(sid, "approve")) }
            ALWAYS -> call(context, base, sid, key) { Hub.post(base, Hub.sessionPath(sid, "approve?always=true")) }
            DENY -> call(context, base, sid, key) { Hub.post(base, Hub.sessionPath(sid, "interrupt")) }
            REPLY -> {
                val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(EXTRA_TEXT)?.toString()?.trim()
                if (text.isNullOrEmpty()) return
                call(context, base, sid, key) { Hub.post(base, Hub.sessionPath(sid, "send"), JSONObject().put("text", text)) }
            }
        }
    }

    /** Runs the request off the main thread, then takes the notification down or shows why it failed. */
    private fun call(context: Context, base: String, sid: String, key: String, request: () -> Hub.Result) {
        val pending = goAsync()
        val app = context.applicationContext
        Thread {
            val result = request()
            Handler(Looper.getMainLooper()).post {
                if (Server.url(app) != base) { pending.finish(); return@post }
                val notifier = WatchService.current?.notifier
                if (result.ok) {
                    notifier?.markHandled(sid, key)
                    app.getSystemService(NotificationManager::class.java).cancel(sid, 1)
                } else {
                    notifier?.failed(sid, key, result.message)
                }
                pending.finish()
            }
        }.start()
    }

    companion object {
        const val APPROVE = "com.bozhen.agenthub.APPROVE"
        const val ALWAYS = "com.bozhen.agenthub.ALWAYS"
        const val DENY = "com.bozhen.agenthub.DENY"
        const val REPLY = "com.bozhen.agenthub.REPLY"
        const val DISMISS = "com.bozhen.agenthub.DISMISS"
        const val EXTRA_SERVER = "hub_server"
        const val EXTRA_SESSION = "session"
        const val EXTRA_KEY = "key"
        const val EXTRA_TEXT = "text"
    }
}
