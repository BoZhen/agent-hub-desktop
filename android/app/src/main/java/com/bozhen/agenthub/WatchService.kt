package com.bozhen.agenthub

import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import org.json.JSONException
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

/**
 * Keeps one connection to the Hub's GET /api/stream and hands what arrives to
 * [Notifier]. A foreground service, so Android keeps it running with the app in
 * the background; its own notification says whether the Hub is reachable.
 * Reconnects with a growing pause (2 s up to 30 s), and every connection starts
 * with a snapshot, so nothing is missed while the phone was offline.
 */
class WatchService : Service() {

    private lateinit var base: String
    private val handler = Handler(Looper.getMainLooper())
    lateinit var notifier: Notifier
        private set
    @Volatile private var running = true
    @Volatile private var stream: EventStream? = null
    private var thread: Thread? = null

    override fun onCreate() {
        super.onCreate()
        val selected = Server.url(this)
        if (selected == null) {
            stopSelf()
            return
        }
        base = selected
        Notifier.createChannels(this)
        notifier = Notifier(this, handler, base)
        current = this
        val first = status("Connecting to the Hub")
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(STATUS_ID, first, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(STATUS_ID, first)
        }
        thread = Thread(::listen, "hub-stream").also { it.start() }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int =
        if (::base.isInitialized) START_STICKY else START_NOT_STICKY

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onDestroy() {
        running = false
        stream?.close()
        thread?.interrupt()
        handler.removeCallbacksAndMessages(null)
        if (current === this) current = null
        super.onDestroy()
    }

    private fun listen() {
        var pause = 2_000L
        var lostAt = 0L
        while (running && base == Server.url(this)) {
            val connection = EventStream(base + "api/stream")
            stream = connection
            try {
                connection.read(
                    onOpen = {
                        pause = 2_000L
                        lostAt = 0L
                        handler.post { setStatus("Connected to ${host()}") }
                    },
                    onEvent = { kind, data -> handler.post { dispatch(kind, data) } },
                )
            } catch (e: Exception) {
                // Fall through to the retry below.
            }
            if (!running) break
            if (lostAt == 0L) lostAt = System.currentTimeMillis()
            val since = DateFormat.getTimeInstance(DateFormat.SHORT).format(Date(lostAt))
            handler.post { setStatus("Cannot reach ${host()} since $since. Retrying.") }
            try {
                Thread.sleep(pause)
            } catch (e: InterruptedException) {
                break
            }
            pause = (pause * 2).coerceAtMost(30_000L)
        }
    }

    private fun dispatch(kind: String, data: String) {
        if (!running || base != Server.url(this)) return
        try {
            val json = JSONObject(data)
            when (kind) {
                "snapshot" -> {
                    notifier.snapshot(json.getJSONArray("sessions"))
                    notifier.notices(json.optJSONArray("notices"))
                }
                "session" -> notifier.update(json)
                "removed" -> notifier.remove(json.getString("session_id"))
                "notice" -> notifier.notice(json)
            }
        } catch (e: JSONException) {
            // An event this version does not understand.
        }
    }

    private fun host(): String = Uri.parse(base).authority ?: "Agent Hub"

    private fun setStatus(text: String) {
        getSystemService(NotificationManager::class.java).notify(STATUS_ID, status(text))
    }

    private fun status(text: String): Notification =
        Notification.Builder(this, Notifier.CHANNEL_CONNECTION)
            .setSmallIcon(R.drawable.ic_stat_hub)
            .setContentTitle("Agent Hub")
            .setContentText(text)
            .setContentIntent(Notifier.openIntent(this, null))
            .setOngoing(true)
            .setShowWhen(false)
            .build()

    companion object {
        private const val STATUS_ID = 9000

        @Volatile var current: WatchService? = null
            private set

        fun start(context: Context) {
            if (Server.url(context) == null) return
            context.startForegroundService(Intent(context, WatchService::class.java))
        }

    }
}
