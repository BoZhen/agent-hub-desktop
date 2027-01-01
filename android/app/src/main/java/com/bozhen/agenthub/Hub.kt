package com.bozhen.agenthub

import android.net.Uri
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** Calls to the Hub's API from notification buttons. Blocking: call them off the main thread. */
object Hub {
    class Result(val ok: Boolean, val message: String)

    fun sessionPath(sessionId: String, action: String): String =
        "api/sessions/" + Uri.encode(sessionId) + "/" + action

    /** Verify a user-entered server before changing the saved address. */
    fun verify(base: String): Boolean {
        val connection = try {
            URL(base + "openapi.json").openConnection() as HttpURLConnection
        } catch (_: IOException) {
            return false
        }
        return try {
            connection.instanceFollowRedirects = false
            connection.connectTimeout = 8_000
            connection.readTimeout = 8_000
            connection.useCaches = false
            connection.setRequestProperty("Accept", "application/json")
            if (connection.responseCode != 200) return false
            val text = StringBuilder()
            connection.inputStream.bufferedReader(Charsets.UTF_8).use { input ->
                val buffer = CharArray(8192)
                while (true) {
                    val n = input.read(buffer)
                    if (n == -1) break
                    if (text.length + n > 2 * 1024 * 1024) return false
                    text.append(buffer, 0, n)
                }
            }
            val doc = JSONObject(text.toString())
            val paths = doc.getJSONObject("paths")
            doc.getJSONObject("info").optString("title") == "Agent Hub" &&
                paths.getJSONObject("/api/sessions").has("get") &&
                paths.getJSONObject("/api/stream").has("get")
        } catch (_: Exception) {
            false
        } finally {
            connection.disconnect()
        }
    }

    fun post(base: String, path: String, body: JSONObject = JSONObject()): Result {
        val conn = try {
            URL(base + path).openConnection() as HttpURLConnection
        } catch (e: IOException) {
            return Result(false, "Bad Hub address")
        }
        return try {
            conn.instanceFollowRedirects = false
            conn.requestMethod = "POST"
            conn.connectTimeout = 8_000
            conn.readTimeout = 15_000
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json")
            conn.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            if (code in 200..299) Result(true, "") else Result(false, detail(conn) ?: "The Hub answered $code")
        } catch (e: IOException) {
            Result(false, "Cannot reach the Hub")
        } finally {
            conn.disconnect()
        }
    }

    /** The Hub's error text: FastAPI puts it in "detail". */
    private fun detail(conn: HttpURLConnection): String? = try {
        val text = conn.errorStream?.bufferedReader()?.use { it.readText() }
        text?.let { JSONObject(it).optString("detail") }?.ifEmpty { null }
    } catch (e: Exception) {
        null
    }
}
