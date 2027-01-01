package com.bozhen.agenthub

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.text.InputType
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsetsController
import android.webkit.CookieManager
import android.webkit.HttpAuthHandler
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.WebViewDatabase
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.Toast
import java.net.URLDecoder

/**
 * The file name in a Content-Disposition header (RFC 6266). `filename*=UTF-8''…`
 * wins over `filename="…"`. URLUtil.guessFileName is not enough on its own: it
 * gives up when anything follows `filename="…"`, as the web file manager's
 * `attachment; filename="a.md"; filename*=UTF-8''a.md` does, and then names
 * the download after the URL path ("file.md").
 */
internal fun dispositionFileName(header: String): String? {
    Regex("""filename\*\s*=\s*([\w-]+)'[^']*'([^;]+)""", RegexOption.IGNORE_CASE).find(header)?.let { m ->
        runCatching { URLDecoder.decode(m.groupValues[2].trim().replace("+", "%2B"), m.groupValues[1]) }
            .getOrNull()?.let { return it }
    }
    Regex("""filename\s*=\s*"([^"]*)"""", RegexOption.IGNORE_CASE).find(header)?.let { return it.groupValues[1] }
    Regex("""filename\s*=\s*([^;\s]+)""", RegexOption.IGNORE_CASE).find(header)?.let { return it.groupValues[1] }
    return null
}

/** getComputedStyle reports colors as "rgb(r, g, b)" or "rgba(r, g, b, a)"; null if transparent. */
internal fun parseCssColor(css: String): Int? {
    val parts = Regex("""[\d.]+""").findAll(css).map { it.value.toFloat() }.toList()
    if (parts.size < 3) return null
    if (parts.size >= 4 && parts[3] == 0f) return null
    return Color.rgb(parts[0].toInt(), parts[1].toInt(), parts[2].toInt())
}

/**
 * WebView setup shared by the Hub window and the pages it opens.
 *
 * A bare WebView does nothing for `<input type="file">`, downloads, or links that
 * open a new window, and it takes the whole app down when its renderer dies. This
 * class supplies those four pieces.
 */
abstract class WebActivity : Activity() {

    protected lateinit var web: WebView
    private var webLost = false   // destroyed after its renderer died; the activity is being recreated
    private var pendingFiles: ValueCallback<Array<Uri>>? = null

    /** Whether a top-level navigation to [uri] stays in this window. */
    protected abstract fun keepsInside(uri: Uri): Boolean

    protected open fun onMainFrameStarted() {}
    protected open fun onMainFrameFinished() {}
    protected open fun onMainFrameError(description: String) {}

    /** The login dialog was dismissed; the page underneath is an empty 401. */
    protected open fun onAuthCancelled() {}

    /** A response the app makes itself, or null to load the request from the network. Background thread. */
    protected open fun interceptRequest(request: WebResourceRequest): WebResourceResponse? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Debug builds can be inspected from chrome://inspect over adb.
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
        web = createWebView()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebView(): WebView = WebView(this).apply {
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true          // themes, drafts and tabs live in localStorage
        settings.textZoom = 100                    // the system font scale would break the layout
        settings.setSupportMultipleWindows(true)   // so target=_blank reaches onCreateWindow
        settings.javaScriptCanOpenWindowsAutomatically = true
        settings.userAgentString = settings.userAgentString + " AgentHubAndroid/" + BuildConfig.VERSION_NAME
        setBackgroundColor(getColor(R.color.bg))
        CookieManager.getInstance().setAcceptCookie(true)
        webViewClient = PageClient()
        webChromeClient = ChromeClient()
        addJavascriptInterface(BarColorBridge(), "AgentHubAndroid")
        setDownloadListener { url, userAgent, disposition, mime, _ -> download(url, userAgent, disposition, mime) }
    }

    override fun onResume() {
        super.onResume()
        AppVisibility.resumed++
        if (!webLost) web.onResume()
    }

    override fun onPause() {
        AppVisibility.resumed--
        if (!webLost) web.onPause()
        CookieManager.getInstance().flush()
        super.onPause()
    }

    override fun onDestroy() {
        if (!webLost) {
            (web.parent as? ViewGroup)?.removeView(web)
            web.destroy()
        }
        super.onDestroy()
    }

    /** Pages on the Hub's host open in the app; anything else goes to the system. */
    protected fun openPage(uri: Uri) {
        if (uri.scheme != "http" && uri.scheme != "https") return openOutside(uri)
        if (Server.isHub(this, uri, companions = true)) {
            startActivity(Intent(this, ViewerActivity::class.java).setData(uri))
        } else {
            openOutside(uri)
        }
    }

    private fun openOutside(uri: Uri) {
        if (uri.scheme !in setOf("http", "https", "mailto", "tel")) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (e: ActivityNotFoundException) {
            toast("No app can open $uri")
        }
    }

    protected fun clearLoginState() {
        authTried.clear()
        authByHost.clear()
        WebViewDatabase.getInstance(this).clearHttpAuthUsernamePassword()
        CookieManager.getInstance().removeAllCookies(null)
    }

    /**
     * HTTP Basic Auth, which the web file manager requires. A browser shows its own
     * login box; a WebView cancels the request unless the app answers it. Saved
     * credentials are tried once; if the server refuses them, the dialog comes back.
     */
    private fun answerAuth(handler: HttpAuthHandler, host: String, realm: String) {
        val base = Server.url(this)
        if (base == null || !host.equals(Uri.parse(base).host, ignoreCase = true)) {
            handler.cancel()
            return
        }
        val db = WebViewDatabase.getInstance(this)
        val key = "$host|$realm"
        val saved = db.getHttpAuthUsernamePassword(host, realm)
        val user = saved?.getOrNull(0)
        val pass = saved?.getOrNull(1)
        if (user != null && pass != null && key !in authTried && handler.useHttpAuthUsernamePassword()) {
            authTried += key
            authByHost[host] = user to pass
            handler.proceed(user, pass)
            return
        }
        val userField = EditText(this).apply {
            hint = "User name"
            isSingleLine = true
            setText(user ?: "")
        }
        val passField = EditText(this).apply {
            hint = "Password"
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        val remember = CheckBox(this).apply { setText(R.string.remember_login); isChecked = false }
        val form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), 0)
            addView(userField)
            addView(passField)
            addView(remember)
        }
        AlertDialog.Builder(this)
            .setTitle("Sign in to $host")
            .setMessage(if (key in authTried) "The saved login was refused ($realm)." else realm)
            .setView(form)
            .setPositiveButton("Sign in") { _, _ ->
                val u = userField.text.toString()
                val p = passField.text.toString()
                if (remember.isChecked) db.setHttpAuthUsernamePassword(host, realm, u, p)
                authTried += key
                authByHost[host] = u to p
                handler.proceed(u, p)
            }
            .setNegativeButton("Cancel") { _, _ -> handler.cancel(); onAuthCancelled() }
            .setOnCancelListener { handler.cancel(); onAuthCancelled() }
            .show()
        if (user != null) passField.requestFocus()
    }

    private fun download(url: String, userAgent: String, disposition: String?, mime: String?) {
        val uri = Uri.parse(url)
        if (!Server.isHub(this, uri, companions = true)) {
            toast("This link cannot be downloaded")
            return
        }
        val name = (disposition?.let(::dispositionFileName) ?: URLUtil.guessFileName(url, disposition, mime))
            .replace('/', '_').replace('\\', '_').trim().ifEmpty { "download" }
        val request = DownloadManager.Request(uri)
            .setTitle(name)
            .setMimeType(mime)
            .addRequestHeader("User-Agent", userAgent)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        CookieManager.getInstance().getCookie(url)?.let { request.addRequestHeader("Cookie", it) }
        // DownloadManager runs outside the WebView and does not share its login.
        authByHost[uri.host]?.let { (user, pass) ->
            val token = Base64.encodeToString("$user:$pass".toByteArray(), Base64.NO_WRAP)
            request.addRequestHeader("Authorization", "Basic $token")
        }
        try {
            (getSystemService(DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
            toast("Downloading $name to Downloads")
        } catch (e: Exception) {
            toast("Download failed: ${e.message}")
        }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != REQUEST_FILES) {
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val callback = pendingFiles ?: return
        pendingFiles = null
        callback.onReceiveValue(if (resultCode == RESULT_OK) pickedUris(data) else null)
    }

    private fun pickedUris(data: Intent?): Array<Uri>? {
        if (data == null) return null
        val clip = data.clipData
        if (clip != null && clip.itemCount > 0) return Array(clip.itemCount) { clip.getItemAt(it).uri }
        return data.data?.let { arrayOf(it) }
    }

    /** Status and navigation bar colors, with dark icons on light colors. */
    @Suppress("DEPRECATION")
    protected fun applyBarColors(top: Int, bottom: Int) {
        window.statusBarColor = top
        window.navigationBarColor = bottom
        val lightTop = Color.luminance(top) > 0.5f
        val lightBottom = Color.luminance(bottom) > 0.5f
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS or
                WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
            val value = (if (lightTop) WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS else 0) or
                (if (lightBottom) WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS else 0)
            window.insetsController?.setSystemBarsAppearance(value, mask)
        } else {
            var flags = window.decorView.systemUiVisibility and
                (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR).inv()
            if (lightTop) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
            if (lightBottom) flags = flags or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            window.decorView.systemUiVisibility = flags
        }
    }

    protected fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    protected fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    /** The renderer died (often killed for memory while in the background): start over. */
    private fun recoverFromRendererLoss(view: WebView): Boolean {
        (view.parent as? ViewGroup)?.removeView(view)
        view.destroy()
        if (view === web) {
            webLost = true
            recreate()
        }
        return true
    }

    /**
     * Lets the page report the colors next to the system bars, including after a
     * theme switch. It is reachable only from pages on the Hub's host, the only
     * ones these WebViews keep, and it can do nothing but color the bars.
     */
    private inner class BarColorBridge {
        @JavascriptInterface
        fun setBarColors(top: String, bottom: String) {
            val topColor = parseCssColor(top) ?: return
            val bottomColor = parseCssColor(bottom) ?: topColor
            runOnUiThread { applyBarColors(topColor, bottomColor) }
        }
    }

    private inner class PageClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            if (uri.scheme != "http" && uri.scheme != "https") {
                openOutside(uri)
                return true
            }
            if (!request.isForMainFrame || keepsInside(uri)) return false
            openPage(uri)
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) = onMainFrameStarted()

        override fun onPageFinished(view: WebView, url: String?) {
            authTried.clear()
            onMainFrameFinished()
        }

        override fun onReceivedHttpAuthRequest(view: WebView, handler: HttpAuthHandler, host: String, realm: String) =
            answerAuth(handler, host, realm)

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            interceptRequest(request)

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) onMainFrameError(error.description.toString())
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
            if (request.isForMainFrame && response.statusCode != 401) {
                onMainFrameError("HTTP " + response.statusCode)
            }
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail) =
            recoverFromRendererLoss(view)
    }

    private inner class ChromeClient : WebChromeClient() {
        override fun onShowFileChooser(
            view: WebView,
            callback: ValueCallback<Array<Uri>>,
            params: FileChooserParams,
        ): Boolean {
            pendingFiles?.onReceiveValue(null)
            pendingFiles = callback
            // Ask for any file. The page's accept list mixes MIME types with extensions
            // such as .py, and FileChooserParams.createIntent keeps only the first entry.
            val pick = Intent(Intent.ACTION_GET_CONTENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*")
            if (params.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
            return try {
                startActivityForResult(pick, REQUEST_FILES)
                true
            } catch (e: ActivityNotFoundException) {
                pendingFiles = null
                false
            }
        }

        /**
         * target=_blank and window.open land here. The new window gets a throwaway
         * WebView whose only job is to report the URL it is asked to load.
         */
        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
            val probe = WebView(this@WebActivity)
            probe.webViewClient = object : WebViewClient() {
                private var taken = false

                private fun take(uri: Uri?) {
                    if (taken || uri == null || uri.toString() == "about:blank") return
                    taken = true
                    openPage(uri)
                    // Not probe.post: a view never attached to a window holds posted
                    // work until it is attached, so the probe would never be destroyed.
                    mainHandler.post { probe.destroy() }
                }

                override fun shouldOverrideUrlLoading(v: WebView, request: WebResourceRequest): Boolean {
                    take(request.url)
                    return true
                }

                override fun onPageStarted(v: WebView, url: String?, favicon: Bitmap?) {
                    if (url != null && url != "about:blank") {
                        v.stopLoading()
                        take(Uri.parse(url))
                    }
                }

                override fun onRenderProcessGone(v: WebView, detail: RenderProcessGoneDetail) =
                    recoverFromRendererLoss(v)
            }
            (resultMsg.obj as WebView.WebViewTransport).webView = probe
            resultMsg.sendToTarget()
            return true
        }
    }

    private val authTried = mutableSetOf<String>()
    private val mainHandler = Handler(Looper.getMainLooper())

    private companion object {
        const val REQUEST_FILES = 1

        /** Logins in use this run, by host, for downloads; shared by all windows. */
        val authByHost = mutableMapOf<String, Pair<String, String>>()
    }
}
