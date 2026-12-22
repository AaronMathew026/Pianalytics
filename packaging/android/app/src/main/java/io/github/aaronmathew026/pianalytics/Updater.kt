package io.github.aaronmathew026.pianalytics

import android.app.Activity
import android.app.AlertDialog
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.webkit.JavascriptInterface
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException
import kotlin.concurrent.thread

/**
 * Keeps the app up to date from GitHub releases. When the app is opened or comes back into view (at most every few
 * hours), or when the person asks in Settings, it reads the latest release's SHA256SUMS.txt, which lists every file of
 * the release. (Its address is an ordinary web address: GitHub's API allows only 60 requests an hour for everyone
 * behind one internet address, which on a mobile network is a crowd.) If a newer `Pianalytics-<version>-android.apk` is listed, it is
 * downloaded, checked against its checksum, and checked to be this app, a later version, signed with the same key as
 * the installed copy. Then it is offered. Android always shows its own confirmation before installing an app from
 * outside a store, and asks once to allow Pianalytics to install updates ("Install unknown apps"). Your pieces and
 * progress are kept: the update installs over this copy.
 *
 * The page sees it all as `window.PianalyticsUpdates` (see web/src/updates.ts): [status], [check] and [install].
 * The requests carry no identifiers.
 */
class Updater(private val activity: Activity) {
    private val prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private var waitingForPermission: File? = null
    private var offered: String? = null
    private val running = AtomicBoolean(false)

    // what the page is told; written by the worker, read by the page's thread
    @Volatile private var state = "idle"
    @Volatile private var latest: String? = null
    @Volatile private var error: String? = null
    @Volatile private var progress: Double? = null

    /** The app is in view: look for a new version if it is time to, or offer the one already here. */
    fun checkSoon() {
        if (BuildConfig.DEBUG) return
        val ready = readyApk()
        if (ready != null) {
            latest = ready.first
            state = "ready"
            offer(ready.first, ready.second)
        }
        if (UpdateRules.due(System.currentTimeMillis(), prefs.getLong(KEY_CHECKED, 0), prefs.getLong(KEY_TRIED, 0))) start(offer = true)
    }

    // -- for the page (called on its own thread) --------------------------------------------------------------
    @JavascriptInterface
    fun status(): String = JSONObject().apply {
        put("state", state)
        put("current", BuildConfig.VERSION_NAME)
        put("latest", latest ?: JSONObject.NULL)
        put("error", error ?: JSONObject.NULL)
        put("progress", progress ?: JSONObject.NULL)
        put("can_install", true)
        put("auto", true)
        val at = prefs.getLong(KEY_CHECKED, 0)
        put("checked_at", if (at > 0) at / 1000 else JSONObject.NULL)
        put("release_page", RELEASES_PAGE)
    }.toString()

    @JavascriptInterface
    fun check() = start(offer = false)

    @JavascriptInterface
    fun install() {
        activity.runOnUiThread { readyApk()?.let { install(it.second) } ?: start(offer = false) }
    }

    private fun start(offer: Boolean) {
        if (!running.compareAndSet(false, true)) return
        error = null
        if (state != "ready") state = "checking"
        prefs.edit().putLong(KEY_TRIED, System.currentTimeMillis()).apply()
        thread(name = "pianalytics-updater", isDaemon = true) {
            try {
                val found = look()
                // only now: a check or a download that failed is tried again soon
                prefs.edit().putLong(KEY_CHECKED, System.currentTimeMillis()).apply()
                state = if (found == null) "up_to_date" else "ready"
                if (offer && found != null) activity.runOnUiThread { offer(found.first, found.second) }
            } catch (e: Exception) {
                Log.w(TAG, "update check failed: $e")
                error = when (e) {
                    is UpdateProblem -> e.message
                    is SSLException -> "a secure connection to GitHub could not be made"
                    is IOException -> "GitHub could not be reached. Is this device online?"
                    else -> e.message ?: e.javaClass.simpleName
                }
                state = if (readyApk() != null) "ready" else "error"
            } finally {
                progress = null
                running.set(false)
            }
        }
    }

    /** Back from "Install unknown apps": install if it was allowed. */
    fun onResume() {
        val apk = waitingForPermission
        if (apk != null) {
            waitingForPermission = null
            if (canInstall()) return install(apk)
        }
        checkSoon()
    }

    // -- checking and downloading (worker thread) -----------------------------------------------------------
    private class UpdateProblem(message: String) : Exception(message)

    /** The newer version and its verified APK; null if this is the latest. */
    private fun look(): Pair<String, File>? {
        val sums = UpdateRules.sums(String(get(SUMS_URL), Charsets.UTF_8))
        if (sums.isEmpty()) throw UpdateProblem("the latest release has no list of files yet")
        val version = UpdateRules.latestApk(sums) ?: return null // not there yet
        latest = version
        if (!UpdateRules.isNewer(version, BuildConfig.VERSION_NAME)) {
            File(activity.cacheDir, "updates").listFiles()?.forEach { it.delete() }
            return null
        }
        val name = UpdateRules.apkName(version)
        val expected = sums.getValue(name)
        val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.filter { it.name != name }?.forEach { it.delete() }
        val target = File(dir, name)
        if (!target.exists() || sha256(target) != expected) {
            if (state != "ready") state = "downloading"
            val part = File(dir, "$name.part")
            download("https://github.com/$REPO/releases/download/v$version/$name", part)
            if (sha256(part) != expected) {
                part.delete()
                throw UpdateProblem("the download does not match its checksum")
            }
            target.delete()
            if (!part.renameTo(target)) throw UpdateProblem("the update could not be stored. Is there enough space?")
        }
        if (!isOurUpdate(target)) {
            target.delete()
            throw UpdateProblem("version $version is signed with another key, so Android cannot install it over this copy")
        }
        prefs.edit().putString(KEY_READY, target.path).putString(KEY_READY_VERSION, version).apply()
        return version to target
    }

    private fun download(url: String, dest: File) {
        val c = connect(url)
        try {
            if (c.responseCode != 200) throw UpdateProblem("GitHub answered with an error (${c.responseCode})")
            val size = c.contentLengthLong
            c.inputStream.use { input ->
                dest.outputStream().use { out ->
                    val buf = ByteArray(1 shl 16)
                    var got = 0L
                    while (true) {
                        val n = input.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        got += n
                        if (size > 0) progress = got.toDouble() / size
                    }
                }
            }
        } finally {
            c.disconnect()
        }
    }

    private fun readyApk(): Pair<String, File>? {
        val path = prefs.getString(KEY_READY, null) ?: return null
        val version = prefs.getString(KEY_READY_VERSION, null) ?: return null
        val file = File(path)
        return if (file.exists() && UpdateRules.isNewer(version, BuildConfig.VERSION_NAME)) version to file else null
    }

    /** This app's package, a higher version code, and signed by the same certificate as the installed copy. */
    private fun isOurUpdate(apk: File): Boolean {
        val pm = activity.packageManager
        @Suppress("DEPRECATION")
        val flags = PackageManager.GET_SIGNATURES or (if (Build.VERSION.SDK_INT >= 28) PackageManager.GET_SIGNING_CERTIFICATES else 0)
        val archive = pm.getPackageArchiveInfo(apk.path, flags) ?: return false.also { Log.w(TAG, "not an APK") }
        val installed = pm.getPackageInfo(activity.packageName, flags)
        if (archive.packageName != activity.packageName || versionCode(archive) <= versionCode(installed)) return false
        val theirs = signers(archive)
        val ours = signers(installed)
        if (theirs.isNotEmpty() && ours.isNotEmpty() && theirs.intersect(ours).isEmpty()) {
            Log.w(TAG, "the update is signed with a different key: not offering it")
            return false
        }
        return true
    }

    // -- installing (main thread, then a worker for the bytes) ----------------------------------------------
    private fun offer(version: String, apk: File) {
        if (offered == version || activity.isFinishing || activity.isDestroyed) return
        offered = version // once for each version while the app is open; Settings and the notice in the page stay
        AlertDialog.Builder(activity)
            .setTitle("Update ready")
            .setMessage("Pianalytics $version is downloaded. Install it now? Your pieces and progress are kept.")
            .setPositiveButton("Install") { _, _ -> install(apk) }
            .setNegativeButton("Later", null)
            .show()
    }

    private fun canInstall() = activity.packageManager.canRequestPackageInstalls()

    private fun install(apk: File) {
        if (!canInstall()) {
            waitingForPermission = apk
            Toast.makeText(activity, "Allow Pianalytics to install updates, then come back", Toast.LENGTH_LONG).show()
            activity.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${activity.packageName}")))
            return
        }
        val context = activity.applicationContext
        thread(name = "pianalytics-update-install", isDaemon = true) {
            try {
                val installer = context.packageManager.packageInstaller
                val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                    setAppPackageName(context.packageName)
                    if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
                val id = installer.createSession(params)
                installer.openSession(id).use { session ->
                    apk.inputStream().use { input ->
                        session.openWrite("base.apk", 0, apk.length()).use { out ->
                            input.copyTo(out)
                            session.fsync(out)
                        }
                    }
                    val status = Intent(context, InstallStatusReceiver::class.java).setAction(ACTION_INSTALL_STATUS)
                    val mutable = if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0
                    val pending = PendingIntent.getBroadcast(context, id, status, PendingIntent.FLAG_UPDATE_CURRENT or mutable)
                    session.commit(pending.intentSender)
                }
            } catch (e: Exception) {
                Log.w(TAG, "could not start the install: $e")
                activity.runOnUiThread { Toast.makeText(activity, "The update could not be installed", Toast.LENGTH_LONG).show() }
            }
        }
    }

    /** The installer's answers: show Android's confirmation, or say why it failed. */
    class InstallStatusReceiver : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            when (val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                    val confirm = if (Build.VERSION.SDK_INT >= 33) intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                    else @Suppress("DEPRECATION") intent.getParcelableExtra(Intent.EXTRA_INTENT)
                    confirm?.let { context.startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                }
                PackageInstaller.STATUS_SUCCESS -> Log.i(TAG, "update installed")
                else -> {
                    val why = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                    Log.w(TAG, "update failed: $status $why")
                    if (status != PackageInstaller.STATUS_FAILURE_ABORTED) Toast.makeText(context, "The update could not be installed", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    companion object {
        private const val TAG = "PianalyticsUpdate"
        private const val REPO = "AaronMathew026/Pianalytics"
        private const val RELEASES_PAGE = "https://github.com/$REPO/releases/latest"
        private const val SUMS_URL = "$RELEASES_PAGE/download/SHA256SUMS.txt"
        const val ACTION_INSTALL_STATUS = "io.github.aaronmathew026.pianalytics.INSTALL_STATUS"
        // a new name: 3.1 and earlier noted a check as done even when its download had failed
        private const val KEY_CHECKED = "done_at"
        private const val KEY_TRIED = "tried_at"
        private const val KEY_READY = "ready_apk"
        private const val KEY_READY_VERSION = "ready_version"

        private fun connect(url: String): HttpURLConnection =
            (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20_000
                readTimeout = 60_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "Pianalytics-updater")
                setRequestProperty("Cache-Control", "no-cache")
                useCaches = false
            }

        private fun get(url: String): ByteArray {
            val c = connect(url)
            try {
                if (c.responseCode != 200) throw UpdateProblem("GitHub answered with an error (${c.responseCode})")
                return c.inputStream.use { it.readBytes() }
            } finally {
                c.disconnect()
            }
        }

        private fun sha256(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buf = ByteArray(1 shl 16)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }

        @Suppress("DEPRECATION")
        private fun versionCode(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

        @Suppress("DEPRECATION")
        private fun signers(info: PackageInfo): Set<String> {
            val sigs = if (Build.VERSION.SDK_INT >= 28 && info.signingInfo != null) {
                val s = info.signingInfo!!
                if (s.hasMultipleSigners()) s.apkContentsSigners else s.signingCertificateHistory
            } else info.signatures
            return sigs.orEmpty().map { sig ->
                MessageDigest.getInstance("SHA-256").digest(sig.toByteArray()).joinToString("") { "%02x".format(it) }
            }.toSet()
        }
    }
}
