package io.github.aaronmathew026.pianalytics

/** The pure parts of the updater (no Android types), so they run in JVM unit tests. */
object UpdateRules {
    /** "v2.10.1" -> [2, 10, 1]; null if it is not a plain dotted version. */
    fun parseVersion(text: String?): List<Int>? {
        val m = Regex("""v?(\d+(?:\.\d+){0,3})""").matchEntire(text?.trim() ?: return null) ?: return null
        return m.groupValues[1].split('.').map { it.toInt() }
    }

    fun isNewer(candidate: String?, current: String?): Boolean {
        val a = parseVersion(candidate) ?: return false
        val b = parseVersion(current) ?: return false
        for (i in 0 until maxOf(a.size, b.size)) {
            val x = a.getOrElse(i) { 0 }
            val y = b.getOrElse(i) { 0 }
            if (x != y) return x > y
        }
        return false
    }

    /** The release asset this app installs. */
    fun apkName(version: String) = "Pianalytics-$version-android.apk"

    /** SHA256SUMS.txt ("<hash>  <name>" per line) as name -> lower-case hash. */
    fun sums(text: String): Map<String, String> = text.lineSequence().mapNotNull { line ->
        Regex("""([0-9a-fA-F]{64})\s+\*?(\S.*)""").matchEntire(line.trim())?.let { it.groupValues[2].trim() to it.groupValues[1].lowercase() }
    }.toMap()
}
