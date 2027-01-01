package com.bozhen.agenthub

import android.Manifest
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/**
 * The Hub's phone page (/m). On top of the shared WebView setup it handles the
 * Back key, opens the session a notification points at, colors the system bars
 * like the page, shows a connection screen when the Hub cannot be reached, and
 * keeps WatchService running.
 */
class MainActivity : WebActivity() {

    private lateinit var panel: View
    private lateinit var panelTitle: TextView
    private lateinit var panelText: TextView
    private lateinit var address: EditText
    private lateinit var connectButton: Button
    private var checkId = 0
    private var loadFailed = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        panel = buildPanel()
        setContentView(FrameLayout(this).apply {
            addView(web, MATCH_PARENT, MATCH_PARENT)
            addView(panel, MATCH_PARENT, MATCH_PARENT)
        })
        val base = Server.url(this)
        if (base == null || intent?.action == ACTION_SERVER_ADDRESS) {
            showAddressPanel()
        } else {
            openHub(base, sessionOf(intent))
        }
    }

    private fun openHub(base: String, sid: String? = null) {
        loadFailed = false
        web.loadUrl(Server.page(base, sid))
        WatchService.start(this)
        askForNotifications()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_SERVER_ADDRESS || Server.url(this) == null) {
            showAddressPanel()
            return
        }
        sessionOf(intent)?.let {
            hidePanel()
            openSession(it)
        }
    }

    private fun sessionOf(intent: Intent?): String? =
        intent?.getStringExtra(Notifier.EXTRA_SESSION)?.takeIf { it.isNotEmpty() }

    /** Shows a session on the page already loaded, or loads the page on it. */
    private fun openSession(sid: String) {
        val base = Server.url(this) ?: return showAddressPanel()
        val js = "window.AgentHubMobile ? (AgentHubMobile.openSession(${JSONObject.quote(sid)}), true) : false"
        web.evaluateJavascript(js) { opened -> if (opened != "true" && base == Server.url(this)) web.loadUrl(Server.page(base, sid)) }
    }

    /** Only the phone page stays here; the terminal and the workspace open in a window of their own. */
    override fun keepsInside(uri: Uri) = Server.isHub(this, uri) && uri.path == "/m"

    override fun onMainFrameStarted() {
        loadFailed = false
    }

    override fun onMainFrameFinished() {
        web.evaluateJavascript(BAR_COLORS_JS, null)
    }

    override fun onMainFrameError(description: String) {
        loadFailed = true
        showPanel(
            getString(R.string.unreachable),
            getString(R.string.connection_help, description),
        )
    }

    /** Back closes a dialog or leaves a session; on the session list the app goes to the background. */
    @Deprecated("Kept for the framework Activity; there is no AndroidX here.")
    override fun onBackPressed() {
        if (panel.visibility == View.VISIBLE) {
            cancelCheck()
            val saved = Server.url(this)
            when {
                saved == null || loadFailed -> moveTaskToBack(true)
                web.url == null -> {
                    hidePanel()
                    openHub(saved)
                }
                else -> hidePanel()
            }
            return
        }
        web.evaluateJavascript(BACK_JS) { handled ->
            if (handled != "true") moveTaskToBack(true)
        }
    }

    // ── Permissions ──────────────────────────────────────────────

    private fun askForNotifications() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
    }

    // ── Connection screen ────────────────────────────────────────

    private fun showAddressPanel() = showPanel(
        getString(R.string.shortcut_server),
        getString(R.string.enter_server),
    )

    private fun cancelCheck() {
        checkId++
        connectButton.isEnabled = true
        address.isEnabled = true
        connectButton.setText(R.string.connect)
    }

    private fun showPanel(title: String, text: String) {
        cancelCheck()
        panelTitle.text = title
        panelText.text = text
        address.setText(Server.url(this).orEmpty())
        address.error = null
        panel.visibility = View.VISIBLE
    }

    private fun hidePanel() {
        cancelCheck()
        panel.visibility = View.GONE
        (getSystemService(INPUT_METHOD_SERVICE) as InputMethodManager)
            .hideSoftInputFromWindow(address.windowToken, 0)
    }

    private fun connect() {
        if (!connectButton.isEnabled) return
        val base = Server.normalize(address.text.toString())
        if (base == null) {
            address.error = getString(R.string.bad_address)
            return
        }
        val attempt = ++checkId
        address.error = null
        address.isEnabled = false
        connectButton.isEnabled = false
        connectButton.setText(R.string.connecting)
        Thread({
            val valid = Hub.verify(base)
            runOnUiThread {
                if (isFinishing || isDestroyed || checkId != attempt) return@runOnUiThread
                cancelCheck()
                if (!valid) {
                    panelTitle.setText(R.string.verify_failed)
                    panelText.setText(R.string.verify_help)
                    return@runOnUiThread
                }
                val previous = Server.url(this)
                if (previous != null && previous != base) {
                    stopService(Intent(this, WatchService::class.java))
                    getSystemService(NotificationManager::class.java).cancelAll()
                    clearLoginState()
                    web.clearHistory()
                }
                Server.save(this, base)
                hidePanel()
                openHub(base)
            }
        }, "check-hub").start()
    }

    private fun buildPanel(): View {
        val column = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(28), dp(28), dp(28), dp(28))
            setBackgroundColor(getColor(R.color.bg))
            isClickable = true   // keep touches from reaching the page underneath
        }
        panelTitle = TextView(this).apply {
            textSize = 20f
            setTextColor(Color.parseColor("#E6EDF5"))
        }
        panelText = TextView(this).apply {
            textSize = 14f
            setTextColor(Color.parseColor("#AFBDCB"))
            setPadding(0, dp(8), 0, dp(20))
        }
        address = EditText(this).apply {
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            imeOptions = EditorInfo.IME_ACTION_GO
            hint = "http://hub.example:7800"
            setTextColor(Color.parseColor("#E6EDF5"))
            setHintTextColor(Color.parseColor("#8C9CB0"))
            importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO
            setOnEditorActionListener { _, action, _ ->
                if (action == EditorInfo.IME_ACTION_GO) { connect(); true } else false
            }
        }
        connectButton = Button(this).apply {
            setText(R.string.connect)
            setOnClickListener { connect() }
        }
        column.addView(panelTitle, MATCH_PARENT, WRAP_CONTENT)
        column.addView(panelText, MATCH_PARENT, WRAP_CONTENT)
        column.addView(address, MATCH_PARENT, WRAP_CONTENT)
        column.addView(connectButton, MATCH_PARENT, WRAP_CONTENT)
        return ScrollView(this).apply {
            isFillViewport = true
            visibility = View.GONE
            addView(column, MATCH_PARENT, WRAP_CONTENT)
        }
    }

    private companion object {
        const val ACTION_SERVER_ADDRESS = "com.bozhen.agenthub.SERVER_ADDRESS"
        const val REQUEST_NOTIFICATIONS = 1

        /** The page's own Back: closes a dialog or leaves a session; false on the list. */
        const val BACK_JS = "(function(){try{return !!(window.AgentHubMobile && AgentHubMobile.back());}catch(e){return false;}})()"

        /**
         * The bar of the view on screen colors the status bar; the reply dock (or the
         * page background on the list) colors the navigation bar. Follows theme
         * switches (data-theme on <html>) and moves between the list and a session.
         */
        const val BAR_COLORS_JS = """
(function(){
  if(window.__ahBars){window.__ahBars();return;}
  function bg(e){return e?getComputedStyle(e).backgroundColor:'';}
  function send(){try{
    var v=document.querySelector('.m-view:not([hidden])');
    var top=v&&v.querySelector('.m-bar');
    var bottom=(v&&v.querySelector('.m-dock'))||document.body;
    AgentHubAndroid.setBarColors(bg(top)||bg(document.body),bg(bottom));
  }catch(e){}}
  window.__ahBars=send;
  new MutationObserver(function(){setTimeout(send,60);setTimeout(send,400);})
    .observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  window.addEventListener('hashchange',function(){setTimeout(send,60);});
  send();
})();"""
    }
}
