package com.bozhen.agenthub

import android.content.Context
import android.net.Uri
import java.net.URI

/** No server is selected until the user connects to one on this device. */
object Server {
    private const val PREFS = "server"
    private const val KEY_URL = "url"

    fun url(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(KEY_URL, null)?.let(::normalize)

    fun save(context: Context, url: String) {
        val base = requireNotNull(normalize(url))
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_URL, base).apply()
    }

    fun page(base: String, sessionId: String? = null): String =
        base + "m" + (sessionId?.let { "#/s/" + Uri.encode(it) } ?: "")

    /** Only accept a Hub root or its phone page. Never store credentials or query strings. */
    fun normalize(input: String): String? {
        val raw = input.trim()
        if (raw.isEmpty() || raw.length > 512 || raw.any { it.isWhitespace() || it.isISOControl() }) return null
        val uri = runCatching { URI(if ("://" in raw) raw else "http://$raw") }.getOrNull() ?: return null
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        if (scheme != "http" && scheme != "https") return null
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null ||
            uri.rawPath !in listOf("", "/", "/m", "/m/") || uri.rawAuthority.endsWith(":") ||
            '%' in host || uri.port != -1 && uri.port !in 1..65535) return null
        val port = if (uri.port == -1) "" else ":${uri.port}"
        return "$scheme://$host$port/"
    }

    fun isHub(context: Context, uri: Uri, companions: Boolean = false): Boolean {
        val base = url(context)?.let(Uri::parse) ?: return false
        if (uri.userInfo != null || uri.scheme != base.scheme || !uri.host.equals(base.host, ignoreCase = true)) return false
        return port(uri) == port(base) || (companions && port(uri) in 7700..7701)
    }

    private fun port(uri: Uri): Int = when {
        uri.port != -1 -> uri.port
        uri.scheme == "https" -> 443
        else -> 80
    }
}
