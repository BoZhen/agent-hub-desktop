package com.bozhen.agenthub

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/**
 * One connection to the Hub's GET /api/stream. Server-sent events are a plain
 * HTTP response read line by line: "event: <kind>", "data: <json>", a blank line
 * to end each event, and ":" comment lines the Hub sends every 20 s.
 */
class EventStream(private val url: String) {
    @Volatile private var conn: HttpURLConnection? = null

    /**
     * Reads until the connection ends; throws on a network error. Silence longer
     * than the read timeout means the connection is dead, since the Hub sends a
     * comment line every 20 s.
     */
    fun read(onOpen: () -> Unit, onEvent: (kind: String, data: String) -> Unit) {
        val c = URL(url).openConnection() as HttpURLConnection
        conn = c
        try {
            c.instanceFollowRedirects = false
            c.connectTimeout = 10_000
            c.readTimeout = 60_000
            c.setRequestProperty("Accept", "text/event-stream")
            if (c.responseCode != 200) throw IOException("The Hub answered ${c.responseCode}")
            onOpen()
            c.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
                var kind = "message"
                val data = StringBuilder()
                while (true) {
                    val line = reader.readLine() ?: break
                    when {
                        line.isEmpty() -> {
                            if (data.isNotEmpty()) onEvent(kind, data.toString())
                            kind = "message"
                            data.setLength(0)
                        }
                        line.startsWith(":") -> {}
                        line.startsWith("event:") -> kind = line.substring(6).trim()
                        line.startsWith("data:") -> {
                            if (data.isNotEmpty()) data.append('\n')
                            data.append(line.substring(5).removePrefix(" "))
                        }
                    }
                }
            }
        } finally {
            c.disconnect()
            conn = null
        }
    }

    /** Ends a read in progress from another thread. */
    fun close() {
        conn?.disconnect()
    }
}
