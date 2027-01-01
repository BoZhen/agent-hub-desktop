package com.bozhen.agenthub

import android.net.Uri
import android.os.Bundle

/**
 * A page on the Hub's host opened in a window of its own: a session's terminal, or
 * the full workspace. Back walks its history, then returns to the phone page.
 */
class ViewerActivity : WebActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val url = intent?.dataString
        if (url == null || !Server.isHub(this, Uri.parse(url), companions = true)) {
            finish()
            return
        }
        setContentView(web)
        web.loadUrl(url)
    }

    override fun keepsInside(uri: Uri) = Server.isHub(this, uri, companions = true)

    override fun onMainFrameFinished() {
        web.evaluateJavascript(EDGE_COLORS_JS, null)
    }

    /** Declining the login of the first page closes the window instead of showing an error page. */
    override fun onAuthCancelled() {
        if (!web.canGoBack()) finish()
    }

    @Deprecated("Kept for the framework Activity; there is no AndroidX here.")
    override fun onBackPressed() {
        if (web.canGoBack()) web.goBack() else finish()
    }

    private companion object {
        /**
         * The system bars take the background behind the middle of the page's top and
         * bottom rows (white for a page with none), and follow a theme switch: the web
         * file manager's theme menu changes data-theme on <html>.
         */
        const val EDGE_COLORS_JS = """
(function(){
  function bgAt(y){
    var e=document.elementFromPoint(innerWidth/2,y);
    while(e){var c=getComputedStyle(e).backgroundColor;
      if(c&&c!=='transparent'&&!/rgba\(.*,\s*0\)$/.test(c))return c;
      e=e.parentElement;}
    return 'rgb(255, 255, 255)';}
  function send(){try{AgentHubAndroid.setBarColors(bgAt(1),bgAt(innerHeight-2));}catch(e){}}
  if(!window.__ccaBars){
    window.__ccaBars=send;
    new MutationObserver(function(){setTimeout(send,60);setTimeout(send,400);})
      .observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  }
  send();
})();"""
    }
}
