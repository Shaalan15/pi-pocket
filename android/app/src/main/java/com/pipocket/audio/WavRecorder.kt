package com.pipocket.audio

import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch

/**
 * Tap-start / tap-stop microphone capture per the app task: 16 kHz mono PCM16 kept in memory,
 * closed as a canonical 44-byte RIFF WAV before upload. The DESIGN.md server cap is 10 MB;
 * we stop earlier ([MAX_PCM_BYTES], header negligible) so the upload never trips it.
 *
 * Callers own the [CoroutineScope]; RECORD_AUDIO permission must already be granted.
 */
class WavRecorder(private val scope: CoroutineScope) {

    private var job: Job? = null
    private var record: AudioRecord? = null
    private val pcm = ByteArrayOutputStream()
    private var stoppedByCap = false

    /** Set by [stop] when the in-memory buffer hit the cap (kept recording is trimmed). */
    var lastStoppedByCap = false
        private set

    val isRecording: Boolean
        get() = job != null

    @SuppressLint("MissingPermission") // lint cannot see the caller-side permission gate
    suspend fun start(): Boolean {
        if (job?.isActive == true) return false
        val minBuffer = AudioRecord.getMinBufferSize(SAMPLE_RATE, CHANNEL, ENCODING)
        if (minBuffer <= 0) return false // device lacks the capability
        val newRecord = try {
            @Suppress("DEPRECATION") // the (int,int,int,int) ctor is the API-23-safe form
            AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE, CHANNEL, ENCODING, minBuffer * 4)
        } catch (e: SecurityException) {
            return false
        }
        if (newRecord.state != AudioRecord.STATE_INITIALIZED) {
            newRecord.release()
            return false
        }
        synchronized(pcm) { pcm.reset() }
        stoppedByCap = false
        record = newRecord
        newRecord.startRecording()
        job = scope.launch(Dispatchers.IO) { // blocking read() below must stay off the main thread
            val buffer = ByteArray(4096)
            try {
                while (isActive) { // cooperative stop: read() below is blocking
                    val read = newRecord.read(buffer, 0, buffer.size)
                    if (read < 0) break // read error: stop with whatever we captured
                    if (read > 0) {
                        synchronized(pcm) { pcm.write(buffer, 0, read) }
                        if (synchronized(pcm) { pcm.size() } > MAX_PCM_BYTES) {
                            stoppedByCap = true
                            break
                        }
                    }
                }
            } finally {
                stopQuietly(newRecord)
                record = null
            }
        }
        return true
    }

    /** Stop capture; returns WAV bytes (trimmed if the cap was hit), or null if nothing was captured. */
    suspend fun stop(): ByteArray? {
        val running = job ?: return null
        running.cancel()
        running.join()
        job = null
        lastStoppedByCap = stoppedByCap
        val pcmBytes = synchronized(pcm) {
            val bytes = pcm.toByteArray()
            pcm.reset()
            bytes
        }
        if (pcmBytes.isEmpty()) return null
        return waver(pcmBytes)
    }

    /** Discard the recording in flight (UI cancel path). */
    suspend fun cancel() {
        val running = job ?: return
        running.cancel()
        running.join()
        job = null
        synchronized(pcm) { pcm.reset() }
    }

    private fun stopQuietly(record: AudioRecord) {
        runCatching { record.stop() } // IllegalStateException if already stopped by the OS
        runCatching { record.release() }
    }

    private fun waver(pcmBytes: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(44 + pcmBytes.size)
        out.writeAscii("RIFF")
        out.writeInt32LE(36 + pcmBytes.size)
        out.writeAscii("WAVE")
        out.writeAscii("fmt ")
        out.writeInt32LE(16) // fmt chunk size
        out.writeInt16LE(1) // PCM
        out.writeInt16LE(1) // channels
        out.writeInt32LE(SAMPLE_RATE)
        out.writeInt32LE(SAMPLE_RATE * 2) // byte rate = sampleRate * channels * bytesPerSample
        out.writeInt16LE(2) // block align
        out.writeInt16LE(16) // bits per sample
        out.writeAscii("data")
        out.writeInt32LE(pcmBytes.size)
        out.write(pcmBytes, 0, pcmBytes.size)
        return out.toByteArray()
    }

    companion object {
        const val SAMPLE_RATE = 16000
        private const val CHANNEL = AudioFormat.CHANNEL_IN_MONO
        private const val ENCODING = AudioFormat.ENCODING_PCM_16BIT
        private const val MAX_PCM_BYTES = 9_500_000
    }
}

private fun ByteArrayOutputStream.writeAscii(text: String) = write(text.toByteArray(Charsets.US_ASCII))
private fun ByteArrayOutputStream.writeInt32LE(value: Int) {
    write(value and 0xFF)
    write((value shr 8) and 0xFF)
    write((value shr 16) and 0xFF)
    write((value shr 24) and 0xFF)
}
private fun ByteArrayOutputStream.writeInt16LE(value: Int) {
    write(value and 0xFF)
    write((value shr 8) and 0xFF)
}
