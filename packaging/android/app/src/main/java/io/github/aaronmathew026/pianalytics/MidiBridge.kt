package io.github.aaronmathew026.pianalytics

import android.content.Context
import android.content.pm.PackageManager
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.WebView
import org.json.JSONArray
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * USB (and Bluetooth) MIDI for the page, as window.PianalyticsAndroid: the server in the page lists the
 * pianos with midiInputs(), opens one with openMidi(name), and gets every note through
 * window.__pianalyticsMidi(status, data1, data2).
 */
class MidiBridge(context: Context, private val web: WebView) {
    private val manager: MidiManager? =
        if (context.packageManager.hasSystemFeature(PackageManager.FEATURE_MIDI)) context.getSystemService(MidiManager::class.java) else null
    private val main = Handler(Looper.getMainLooper())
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

    @JavascriptInterface
    fun closeMidi() {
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
            main.post { web.evaluateJavascript("window.__pianalyticsMidi&&window.__pianalyticsMidi($status,$d1,$d2)", null) }
        }

        override fun onSend(msg: ByteArray, offset: Int, length: Int, timestamp: Long) = parser.feed(msg, offset, length)
    }
}
