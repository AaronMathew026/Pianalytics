package io.github.aaronmathew026.pianalytics

import org.junit.Assert.assertEquals
import org.junit.Test

class MidiParserTest {
    private fun parse(vararg packets: IntArray): List<Triple<Int, Int, Int>> {
        val out = mutableListOf<Triple<Int, Int, Int>>()
        val p = MidiParser { s, a, b -> out += Triple(s, a, b) }
        for (bytes in packets) p.feed(ByteArray(bytes.size) { bytes[it].toByte() })
        return out
    }

    @Test
    fun notesOnAndOff() {
        assertEquals(listOf(Triple(0x90, 60, 100), Triple(0x80, 60, 64)), parse(intArrayOf(0x90, 60, 100, 0x80, 60, 64)))
    }

    @Test
    fun runningStatusAndVelocityZero() {
        // one status byte, then three notes: the last is a note on with velocity 0 (a note off)
        assertEquals(listOf(Triple(0x90, 60, 90), Triple(0x90, 64, 80), Triple(0x90, 60, 0)), parse(intArrayOf(0x90, 60, 90, 64, 80, 60, 0)))
    }

    @Test
    fun realTimeBytesSysexAndOtherMessagesAreSkipped() {
        val got = parse(
            intArrayOf(0xF8, 0x90, 0xFE, 62, 0xF8, 70), // clock and active sensing inside a note on
            intArrayOf(0xF0, 0x7E, 0x7F, 0x06, 0x01, 0xF7), // SysEx
            intArrayOf(0xB0, 1, 90, 0xC0, 5, 0xE0, 0, 64), // modulation wheel, program change, pitch bend
            intArrayOf(0x91, 50, 40), // note on, channel 2
        )
        assertEquals(listOf(Triple(0x90, 62, 70), Triple(0x91, 50, 40)), got)
    }

    @Test
    fun theSustainPedalIsPassedOn() {
        assertEquals(listOf(Triple(0xB0, 64, 127), Triple(0x90, 60, 80), Triple(0xB0, 64, 0)), parse(intArrayOf(0xB0, 64, 127, 0x90, 60, 80, 0xB0, 64, 0)))
    }

    @Test
    fun aMessageSplitAcrossPackets() {
        assertEquals(listOf(Triple(0x90, 67, 99)), parse(intArrayOf(0x90), intArrayOf(67), intArrayOf(99)))
    }
}
