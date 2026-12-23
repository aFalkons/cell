package it.cellagent.shell;

import android.annotation.SuppressLint;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

/**
 * Registrazione per la dettatura: microfono → WAV 16 kHz mono PCM16, il formato che whisper.cpp
 * vuole sul Mac. Si registra in nativo perché il microfono della WebView (getUserMedia) funziona solo
 * su origini "sicure", e la pagina arriva dall'hub in http sulla rete di casa.
 */
final class Recorder {
    static final int RATE = 16000;
    private static final int MAX_BYTES = RATE * 2 * 60 * 5; // al massimo 5 minuti

    private AudioRecord rec;
    private Thread thread;
    private volatile boolean running;
    private volatile float level;
    private final ByteArrayOutputStream pcm = new ByteArrayOutputStream();

    boolean isRecording() {
        return running;
    }

    float level() {
        return level;
    }

    @SuppressLint("MissingPermission") // il permesso lo controlla Bridge prima di chiamare start()
    synchronized void start() {
        if (running) return;
        int min = AudioRecord.getMinBufferSize(RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
        rec = new AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, RATE, AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT, Math.max(min, RATE));
        if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
            rec.release();
            rec = null;
            throw new IllegalStateException("microfono non disponibile");
        }
        pcm.reset();
        level = 0;
        running = true;
        rec.startRecording();
        thread = new Thread(() -> {
            byte[] buf = new byte[3200]; // 100 ms
            while (running) {
                int n = rec.read(buf, 0, buf.length);
                if (n <= 0) continue;
                synchronized (pcm) {
                    if (pcm.size() + n <= MAX_BYTES) pcm.write(buf, 0, n);
                }
                // livello (RMS) per l'indicatore nell'interfaccia
                long sum = 0;
                for (int i = 0; i + 1 < n; i += 2) {
                    short s = (short) ((buf[i] & 0xff) | (buf[i + 1] << 8));
                    sum += (long) s * s;
                }
                level = (float) Math.min(1.0, Math.sqrt(sum / (n / 2.0)) / 6000.0);
            }
        }, "cell-recorder");
        thread.start();
    }

    /** Ferma e restituisce il WAV in base64 (stringa vuota se non c'era niente). */
    synchronized String stop() {
        halt();
        byte[] data;
        synchronized (pcm) {
            data = pcm.toByteArray();
            pcm.reset();
        }
        if (data.length == 0) return "";
        return Base64.encodeToString(wav(data), Base64.NO_WRAP);
    }

    synchronized void cancel() {
        halt();
        synchronized (pcm) {
            pcm.reset();
        }
    }

    private void halt() {
        if (!running) return;
        running = false;
        try {
            if (thread != null) thread.join(500);
        } catch (InterruptedException ignored) {
        }
        if (rec != null) {
            try {
                rec.stop();
            } catch (Exception ignored) {
            }
            rec.release();
            rec = null;
        }
        level = 0;
    }

    private static byte[] wav(byte[] pcm) {
        ByteBuffer b = ByteBuffer.allocate(44 + pcm.length).order(ByteOrder.LITTLE_ENDIAN);
        b.put("RIFF".getBytes()).putInt(36 + pcm.length).put("WAVE".getBytes());
        b.put("fmt ".getBytes()).putInt(16).putShort((short) 1).putShort((short) 1)
                .putInt(RATE).putInt(RATE * 2).putShort((short) 2).putShort((short) 16);
        b.put("data".getBytes()).putInt(pcm.length).put(pcm);
        return b.array();
    }
}
