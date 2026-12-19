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
import android.widget.Toast
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import kotlin.concurrent.thread

/**
 * Keeps the app up to date from GitHub releases. When the app opens (at most every few hours) it asks GitHub
 * for the latest release; if it is newer it downloads `Pianalytics-<version>-android.apk`, checks it against
 * the release's SHA256SUMS.txt when the file is listed there, and checks that it is this app, a later version,
 * signed with the same key as the installed copy. Then it offers to install it. Android always shows its own
 * confirmation before installing an app from outside a store, and asks once to allow Pianalytics to install
 * updates ("Install unknown apps"). Your pieces and progress are kept: the update installs over this copy.
 *
 * Only the release's tag, asset names and download URLs are read; the requests carry no identifiers.
 */
class Updater(private val activity: Activity) {
    private val prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
    private var waitingForPermission: File? = null
    private var offered = false

    @Volatile
    private var running = false

    /** On start: check in the background if the last check was long enough ago, or offer an update already here. */
    fun checkSoon() {
        if (BuildConfig.DEBUG || running) return
        if (System.currentTimeMillis() - prefs.getLong(KEY_CHECKED, 0) < CHECK_EVERY_MS) {
            readyApk()?.let { offer(it.first, it.second) }
            return
        }
        running = true
        thread(name = "pianalytics-updater", isDaemon = true) {
            try {
                val found = check()
                if (found != null) activity.runOnUiThread { offer(found.first, found.second) }
            } catch (e: Exception) {
                Log.w(TAG, "update check failed: $e")
            } finally {
                running = false
            }
        }
    }

    /** Back from "Install unknown apps": install if it was allowed. */
    fun onResume() {
        val apk = waitingForPermission ?: return
        if (canInstall()) {
            waitingForPermission = null
            install(apk)
        }
    }

    // -- checking and downloading (worker thread) -----------------------------------------------------------
    private fun check(): Pair<String, File>? {
        val release = JSONObject(String(get(LATEST_URL, "application/vnd.github+json"), Charsets.UTF_8))
        val version = release.optString("tag_name").removePrefix("v")
        prefs.edit().putLong(KEY_CHECKED, System.currentTimeMillis()).apply()
        if (!UpdateRules.isNewer(version, BuildConfig.VERSION_NAME)) return null
        val assets = release.optJSONArray("assets") ?: return null
        val urls = (0 until assets.length()).associate { i ->
            assets.getJSONObject(i).let { it.optString("name") to it.optString("browser_download_url") }
        }
        val name = UpdateRules.apkName(version)
        val url = urls[name] ?: return null // not published yet (the APK is signed and added after the release)
        val expected = urls["SHA256SUMS.txt"]?.let { UpdateRules.sums(String(get(it), Charsets.UTF_8))[name] }

        val dir = File(activity.cacheDir, "updates").apply { mkdirs() }
        dir.listFiles()?.filter { it.name != name }?.forEach { it.delete() }
        val target = File(dir, name)
        if (!(target.exists() && sha256(target).let { expected == null || it == expected })) {
            val part = File(dir, "$name.part")
            download(url, part)
            if (expected != null && sha256(part) != expected) {
                part.delete()
                Log.w(TAG, "the downloaded APK does not match SHA256SUMS.txt")
                return null
            }
            part.renameTo(target)
        }
        if (!isOurUpdate(target)) {
            target.delete()
            return null
        }
        prefs.edit().putString(KEY_READY, target.path).putString(KEY_READY_VERSION, version).apply()
        return version to target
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
        if (offered || activity.isFinishing || activity.isDestroyed) return
        offered = true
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
        const val LATEST_URL = "https://api.github.com/repos/AaronMathew026/Pianalytics/releases/latest"
        const val ACTION_INSTALL_STATUS = "io.github.aaronmathew026.pianalytics.INSTALL_STATUS"
        private const val CHECK_EVERY_MS = 6L * 3600 * 1000
        private const val KEY_CHECKED = "checked_at"
        private const val KEY_READY = "ready_apk"
        private const val KEY_READY_VERSION = "ready_version"

        private fun connect(url: String, accept: String?): HttpURLConnection =
            (URL(url).openConnection() as HttpURLConnection).apply {
                connectTimeout = 20_000
                readTimeout = 60_000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "Pianalytics-updater")
                accept?.let { setRequestProperty("Accept", it) }
            }

        private fun get(url: String, accept: String? = null): ByteArray {
            val c = connect(url, accept)
            try {
                if (c.responseCode != 200) throw java.io.IOException("HTTP ${c.responseCode} for $url")
                return c.inputStream.use { it.readBytes() }
            } finally {
                c.disconnect()
            }
        }

        private fun download(url: String, dest: File) {
            val c = connect(url, null)
            try {
                if (c.responseCode != 200) throw java.io.IOException("HTTP ${c.responseCode} downloading the update")
                c.inputStream.use { input -> dest.outputStream().use { input.copyTo(it) } }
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
