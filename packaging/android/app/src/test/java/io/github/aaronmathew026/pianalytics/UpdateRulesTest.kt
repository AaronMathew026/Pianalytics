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
}
