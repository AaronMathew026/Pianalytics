package io.github.aaronmathew026.pianalytics

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.AssetManager
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.view.WindowManager
import android.webkit.ConsoleMessage
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import java.io.ByteArrayInputStream
import java.io.IOException

/**
 * The whole app is one WebView. The page (the web app, Python and the server, from assets/www) is served
 * from https://appassets.androidplatform.net, so it is a secure origin with IndexedDB, Web Audio and
 * WebAssembly. Python answers the page's API calls inside the page; nothing goes over the network except the
 * update check (see [Updater]).
 */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var midi: MidiBridge
    private lateinit var updater: Updater
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
        fileCallback = null
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON) // practising: the screen stays on
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        val loader = WebViewAssetLoader.Builder()
            .setDomain(HOST)
            .addPathHandler("/", PageFiles(assets))
            .build()

        web = WebView(this)
        web.setBackgroundColor(0xFF0F1115.toInt())
        setContentView(web)
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
        }
        web.webViewClient = object : WebViewClientCompat() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.host == HOST) return false
                try { // links out of the app open in the browser
                    startActivity(Intent(Intent.ACTION_VIEW, request.url))
                } catch (_: ActivityNotFoundException) {
                }
                return true
            }
        }
        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                // MIDI files come with many types (audio/midi, audio/x-midi, application/octet-stream...): offer
                // every file; the app checks what it gets
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (params.acceptTypes.any { it.startsWith("image/") }) "image/*" else "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                }
                return try {
                    pickFile.launch(Intent.createChooser(intent, if (intent.type == "image/*") "Choose a picture" else "Choose MIDI files"))
                    true
                } catch (_: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }

            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                Log.println(if (m.messageLevel() == ConsoleMessage.MessageLevel.ERROR) Log.ERROR else Log.DEBUG, "Pianalytics",
                    "${m.message()} (${m.sourceId()}:${m.lineNumber()})")
                return true
            }
        }
        midi = MidiBridge(this, web)
        web.addJavascriptInterface(midi, "PianalyticsAndroid")

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // an open dialog closes first; the page says whether there was one
                web.evaluateJavascript("!!(window.pianalyticsBack && window.pianalyticsBack())") { closed ->
                    if (closed == "true") return@evaluateJavascript
                    if (web.canGoBack()) web.goBack() else finish()
                }
            }
        })

        updater = Updater(this) // looks for a new version in onResume, which follows: also each time the app comes back
        web.addJavascriptInterface(updater, "PianalyticsUpdates")

        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) web.loadUrl("https://$HOST/")
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        updater.onResume()
    }

    override fun onPause() {
        web.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        midi.release()
        web.destroy()
        super.onDestroy()
    }

    /** Serves assets/www at the root of the page's origin ("/" is index.html). */
    private class PageFiles(private val assets: AssetManager) : WebViewAssetLoader.PathHandler {
        override fun handle(path: String): WebResourceResponse {
            val file = if (path.isEmpty() || path.endsWith("/")) path + "index.html" else path
            if (file.split('/').any { it == ".." }) return notFound()
            return try {
                val type = TYPES[file.substringAfterLast('.', "")] ?: "application/octet-stream"
                val text = type.startsWith("text/") || type.endsWith("json") || type.endsWith("javascript")
                WebResourceResponse(type, if (text) "utf-8" else null, assets.open("www/$file")).apply {
                    responseHeaders = mapOf("Cache-Control" to "no-cache")
                }
            } catch (_: IOException) {
                notFound()
            }
        }

        private fun notFound() = WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
    }

    companion object {
        const val HOST = "appassets.androidplatform.net"
        val TYPES = mapOf(
            "html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
            "json" to "application/json", "wasm" to "application/wasm", "zip" to "application/zip",
            "whl" to "application/zip", "svg" to "image/svg+xml", "png" to "image/png", "woff" to "font/woff",
            "woff2" to "font/woff2", "ogg" to "audio/ogg", "mp3" to "audio/mpeg", "m4a" to "audio/mp4",
            "wav" to "audio/wav", "mid" to "audio/midi",
        )
    }
}
