package io.github.aaronmathew026.pianalytics

import android.content.Context
import android.content.pm.PackageManager
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebView
import org.json.JSONArray
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * USB (and Bluetooth) MIDI for the page, as window.PianalyticsAndroid: the server in the page lists the
 * pianos with midiInputs(), opens one with openMidi(name), and gets every note through
 * window.__pianalyticsMidi(status, data1, data2, heard).
 *
 * The sound of the piano must not wait for the page, which may be busy with Python or drawing. When the page's sound
 * is ready it calls connectLive(), and gets a message port that it hands to its audio thread. From then on every note
 * goes there first (heard = true). Until the audio thread has answered on that port, the page passes the notes on.
 */
class MidiBridge(context: Context, private val web: WebView) {
    private val manager: MidiManager? =
        if (context.packageManager.hasSystemFeature(PackageManager.FEATURE_MIDI)) context.getSystemService(MidiManager::class.java) else null
    /** Async: a note does not queue behind the frame being drawn. */
    private val main = if (Build.VERSION.SDK_INT >= 28) Handler.createAsync(Looper.getMainLooper()) else Handler(Looper.getMainLooper())
    private var live: WebMessagePort? = null // these three only on the main thread
    private var liveAnswers = false
    private var gone = false
    private var device: MidiDevice? = null
    private var port: MidiOutputPort? = null

    private class Port(val name: String, val info: MidiDeviceInfo, val number: Int)

    private fun ports(): List<Port> {
        val m = manager ?: return emptyList()
        val out = mutableListOf<Port>()
        @Suppress("DEPRECATION") // getDevicesForTransport needs API 33
        for (info in m.devices) {
            val props = info.properties
            val base = props.getString(MidiDeviceInfo.PROPERTY_NAME)
                ?: listOfNotNull(props.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER), props.getString(MidiDeviceInfo.PROPERTY_PRODUCT))
                    .joinToString(" ").ifBlank { "MIDI device ${info.id}" }
            for (p in info.ports) {
                if (p.type != MidiDeviceInfo.PortInfo.TYPE_OUTPUT) continue // a device's output is what it sends us
                out += Port(if (info.outputPortCount > 1) "$base ${p.portNumber + 1}" else base, info, p.portNumber)
            }
        }
        return out
    }

    @JavascriptInterface
    fun midiInputs(): String = JSONArray(ports().map { it.name }).toString()

    /** Opens the named input; returns "" or what went wrong. */
    @JavascriptInterface
    fun openMidi(name: String): String {
        closeMidi()
        val m = manager ?: return "this device has no MIDI support"
        val p = ports().firstOrNull { it.name == name } ?: return "the MIDI device is no longer connected"
        val opened = CountDownLatch(1)
        var dev: MidiDevice? = null
        m.openDevice(p.info, { d ->
            dev = d
            opened.countDown()
        }, main)
        if (!opened.await(5, TimeUnit.SECONDS) || dev == null) return "could not open the MIDI device"
        val out = dev!!.openOutputPort(p.number)
        if (out == null) {
            dev!!.close()
            return "could not open the MIDI port"
        }
        out.connect(Parser())
        synchronized(this) {
            device = dev
            port = out
        }
        return ""
    }

    /** The page's sound is ready: give it a port for its audio thread. */
    @JavascriptInterface
    fun connectLive() {
        main.post {
            if (gone) return@post
            live?.close()
            liveAnswers = false
            val (mine, theirs) = web.createWebMessageChannel()
            live = mine
            mine.setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                    if (live === mine && message.data == "pong") liveAnswers = true
                }
            })
            web.postWebMessage(WebMessage("pianalytics-midi", arrayOf(theirs)), Uri.parse("https://${MainActivity.HOST}"))
            mine.postMessage(WebMessage("ping"))
        }
    }

    /** To the audio thread directly; false if there is no way there (yet). */
    private fun sound(status: Int, d1: Int, d2: Int): Boolean {
        val port = live
        if (port == null || !liveAnswers) return false
        return try {
            port.postMessage(WebMessage("$status,$d1,$d2"))
            true
        } catch (_: IllegalStateException) { // the page was reloaded, and its port went with it
            liveAnswers = false
            false
        }
    }

    /** The activity is going away. */
    fun release() {
        gone = true
        closeMidi()
        live?.close()
        live = null
    }

    @JavascriptInterface
    fun closeMidi() {
        main.post { // no key is left sounding
            if (!gone && !sound(0xB0, 123, 0)) web.evaluateJavascript("window.__pianalyticsLive&&window.__pianalyticsLive(176,123,0)", null)
        }
        synchronized(this) {
            try {
                port?.close()
                device?.close()
            } catch (_: Exception) {
            }
            port = null
            device = null
        }
    }

    /** Hands the port's bytes to [MidiParser] and every note on or off to the page. */
    private inner class Parser : MidiReceiver() {
        private val parser = MidiParser { status, d1, d2 ->
            main.post {
                if (gone) return@post
                val heard = sound(status, d1, d2)
                web.evaluateJavascript("window.__pianalyticsMidi&&window.__pianalyticsMidi($status,$d1,$d2,$heard)", null)
            }
        }

        override fun onSend(msg: ByteArray, offset: Int, length: Int, timestamp: Long) = parser.feed(msg, offset, length)
    }
}
