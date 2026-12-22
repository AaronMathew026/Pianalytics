package io.github.aaronmathew026.pianalytics

/**
 * Reads a MIDI byte stream (running status, real-time bytes and SysEx included, messages split across
 * packets too) and calls [onNote] with (status, data1, data2) for each note on and note off,
 * and for the sustain pedal (controller 64).
 */
class MidiParser(private val onNote: (Int, Int, Int) -> Unit) {
    private var running = 0
    private var sysex = false
    private val data = IntArray(2)
    private var count = 0

    fun feed(msg: ByteArray, offset: Int = 0, length: Int = msg.size) {
        for (i in offset until offset + length) {
            val b = msg[i].toInt() and 0xFF
            when {
                b >= 0xF8 -> {} // clock, active sensing...: they do not interrupt a message
                b == 0xF0 -> { sysex = true; running = 0 }
                b == 0xF7 -> sysex = false
                sysex -> {}
                b >= 0x80 -> { running = if (b < 0xF0) b else 0; count = 0 }
                running != 0 -> {
                    data[count++] = b
                    val kind = running and 0xF0
                    val needed = if (kind == 0xC0 || kind == 0xD0) 1 else 2
                    if (count == needed) {
                        count = 0
                        if (kind == 0x80 || kind == 0x90 || (kind == 0xB0 && data[0] == 64)) onNote(running, data[0], data[1])
                    }
                }
            }
        }
    }
}
