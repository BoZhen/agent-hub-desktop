package com.bozhen.agenthub

import android.app.Application
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Looper
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], qualifiers = "en-rUS")
class ServerTest {
    private val app: Application get() = RuntimeEnvironment.getApplication()

    @Before fun reset() {
        app.getSharedPreferences("server", Context.MODE_PRIVATE).edit().clear().commit()
    }

    @Test fun acceptsRootAndPhoneURLs() {
        assertEquals("http://hub.example:7800/", Server.normalize(" Hub.Example:7800 "))
        assertEquals("http://hub-demo:7800/", Server.normalize("http://hub-demo:7800/m/"))
        assertEquals("https://hub.example/", Server.normalize("https://hub.example/m"))
        assertEquals("http://hub.example:7800/m#/s/test%2F1", Server.page("http://hub.example:7800/", "test/1"))
    }

    @Test fun rejectsCredentialsInvalidAddressesAndExtraPaths() {
        for (text in listOf("", " ", "file:///tmp", "http://", "ws://host", "http://a:b@host",
                          "https://host:0", "host:66000", "host:", "host:abc", "other path",
                          "host/path", "host?key=example", "host/m#session", "host\\path")) {
            assertNull(text, Server.normalize(text))
        }
    }

    @Test fun noDefaultAfterFreshInstallOrReboot() {
        assertNull(Server.url(app))
        for (action in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) {
            BootReceiver().onReceive(app, Intent(action))
            assertNull(shadowOf(app).nextStartedService)
        }
    }

    @Test fun configuredHubAndCompanionsMatchOnlyTheirOrigins() {
        assertFalse(Server.isHub(app, Uri.parse("http://hub.example:7800/m")))
        Server.save(app, "hub.example:7800/m")
        assertEquals("http://hub.example:7800/", Server.url(app))
        assertTrue(Server.isHub(app, Uri.parse("http://hub.example:7800/m")))
        for (port in listOf(7700,7701)) {
            val uri = Uri.parse("http://hub.example:$port/")
            assertFalse(Server.isHub(app, uri))
            assertTrue(Server.isHub(app, uri, companions = true))
        }
        for (bad in listOf("https://hub.example:7800", "http://hub.example:8080",
                           "http://other.example:7800", "http://user@hub.example:7800")) {
            assertFalse(Server.isHub(app, Uri.parse(bad), companions = true))
        }
        BootReceiver().onReceive(app, Intent(Intent.ACTION_BOOT_COMPLETED))
        assertEquals(WatchService::class.java.name, shadowOf(app).nextStartedService.component?.className)
    }

    private fun walk(view: View): Sequence<View> = sequence {
        yield(view)
        if (view is ViewGroup) {
            for (n in 0 until view.childCount) yieldAll(walk(view.getChildAt(n)))
        }
    }

    @Test fun firstLaunchWaitsForExplicitInput() {
        val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        val views = walk(controller.get().window.decorView)
        val field = views.filterIsInstance<EditText>().first()
        val web = views.filterIsInstance<WebView>().first()
        assertTrue(field.isShown)
        assertTrue(field.text.isEmpty())
        assertNull(shadowOf(web).lastLoadedUrl)
        field.setText("http://user@hub.example")
        views.filterIsInstance<Button>().first { it.text == "Connect" }.performClick()
        assertNotNull(field.error)
        assertNull(Server.url(app))
        assertNull(shadowOf(app).nextStartedService)
        assertNull(shadowOf(web).lastLoadedUrl)
        controller.pause().stop().destroy()
    }

    @Test fun shortcutOpensEditorWithoutOpeningThePreviousServer() {
        Server.save(app, "hub.example:7800")
        val intent = Intent(app,MainActivity::class.java).setAction("com.bozhen.agenthub.SERVER_ADDRESS")
        val controller = Robolectric.buildActivity(MainActivity::class.java, intent).setup()
        val views = walk(controller.get().window.decorView)
        val field = views.filterIsInstance<EditText>().first()
        assertTrue(field.isShown)
        assertEquals("http://hub.example:7800/", field.text.toString())
        assertNull(shadowOf(views.filterIsInstance<WebView>().first()).lastLoadedUrl)
        controller.pause().stop().destroy()
    }

    @Test fun connectionChecksHubBeforeSavingOrStartingNotifications() {
        val server = ServerSocket(0, 2, InetAddress.getByName("127.0.0.1"))
        val worker = thread(isDaemon = true) {
            for (valid in listOf(false,true)) {
                server.accept().use { socket ->
                    val reader = socket.getInputStream().bufferedReader()
                    check(reader.readLine().startsWith("GET /openapi.json "))
                    while (!reader.readLine().isNullOrEmpty()) { /* skip headers */ }
                    val json = if (valid) """{"info":{"title":"Agent Hub"},"paths":{"/api/sessions":{"get":{}},"/api/stream":{"get":{}}}}""" else "{}"
                    val header = "HTTP/1.1 200 OK\r\nContent-Length: ${json.length}\r\nConnection: close\r\n\r\n"
                    socket.getOutputStream().write((header + json).toByteArray())
                }
            }
        }
        try {
            val controller = Robolectric.buildActivity(MainActivity::class.java).setup()
            val views = walk(controller.get().window.decorView)
            val field = views.filterIsInstance<EditText>().first()
            val web = views.filterIsInstance<WebView>().first()
            val connect = views.filterIsInstance<Button>().first { it.text == "Connect" }
            val base = "http://127.0.0.1:${server.localPort}/"
            field.setText(base+"m")
            fun submit() {
                connect.performClick()
                for (n in 0..200) {
                    Thread.sleep(15)
                    shadowOf(Looper.getMainLooper()).idle()
                    if (connect.isEnabled) return
                }
                fail("connection callback timed out")
            }
            submit()
            assertTrue(field.isShown)
            assertNull(Server.url(app))
            assertNull(shadowOf(app).nextStartedService)
            submit()
            assertEquals(base,Server.url(app))
            assertEquals(base+"m",shadowOf(web).lastLoadedUrl)
            assertEquals(WatchService::class.java.name, shadowOf(app).nextStartedService.component?.className)
            controller.pause().stop().destroy()
        } finally {
            server.close()
            worker.join(1000)
        }
    }
}
