package io.github.aaronmathew026.pianalytics

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateRulesTest {
    @Test
    fun versions() {
        assertEquals(listOf(2, 10, 1), UpdateRules.parseVersion("v2.10.1"))
        assertNull(UpdateRules.parseVersion("2.3.0-beta"))
        assertTrue(UpdateRules.isNewer("2.10.0", "2.9.9"))
        assertTrue(UpdateRules.isNewer("v2.3.1", "2.3"))
        assertFalse(UpdateRules.isNewer("2.3.0", "2.3"))
        assertFalse(UpdateRules.isNewer("junk", "1.0"))
    }

    @Test
    fun sumsAndNames() {
        val a = "a".repeat(64)
        val sums = UpdateRules.sums("$a  Pianalytics-2.3.0-android.apk\n${"B".repeat(64)} *x.exe\nnoise")
        assertEquals(mapOf("Pianalytics-2.3.0-android.apk" to a, "x.exe" to "b".repeat(64)), sums)
        assertEquals("Pianalytics-2.3.0-android.apk", UpdateRules.apkName("2.3.0"))
    }

    @Test
    fun theNewestApkInTheListIsFound() {
        fun list(vararg names: String) = names.associateWith { "a".repeat(64) }
        assertEquals("3.10.0", UpdateRules.latestApk(list("Pianalytics-3.9.0-android.apk", "Pianalytics-3.10.0-android.apk", "Pianalytics-4.0.0-windows-x64-setup.exe")))
        assertNull(UpdateRules.latestApk(list("Pianalytics-4.0.0-windows-x64-setup.exe"))) // the APK is added later
    }

    @Test
    fun whenToLookAgain() {
        val hour = 3600_000L
        val now = 1000 * hour
        assertTrue(UpdateRules.due(now, 0, 0))
        assertFalse(UpdateRules.due(now, now - 5 * hour, now - 5 * hour)) // a good check, not long ago
        assertTrue(UpdateRules.due(now, now - 7 * hour, now - 7 * hour))
        assertFalse(UpdateRules.due(now, now - 7 * hour, now - 60_000)) // failed a minute ago
        assertTrue(UpdateRules.due(now, now - 7 * hour, now - 3 * 60_000)) // failed a while ago
        assertTrue(UpdateRules.due(now, now + hour, now + hour)) // the clock was set back
    }
}
