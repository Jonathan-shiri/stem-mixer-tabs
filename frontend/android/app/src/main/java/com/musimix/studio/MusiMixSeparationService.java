package com.musimix.studio;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.res.AssetManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MusiMixSeparationService extends Service {
    public static final String EXTRA_INPUT_PATH = "inputPath";
    public static final String EXTRA_JOB_ID = "jobId";

    public static final String ACTION_PROGRESS = "com.musimix.studio.ACTION_SEPARATION_PROGRESS";
    public static final String ACTION_COMPLETE = "com.musimix.studio.ACTION_SEPARATION_COMPLETE";
    public static final String ACTION_ERROR = "com.musimix.studio.ACTION_SEPARATION_ERROR";

    public static final String EXTRA_STAGE = "stage";
    public static final String EXTRA_PROGRESS = "progress";
    public static final String EXTRA_RESULT_JSON = "resultJson";
    public static final String EXTRA_ERROR = "error";

    private static final String CHANNEL_ID = "musimix_separation";
    private static final int NOTIFICATION_ID = 44100;

    // Verified low-RAM 1.95s (85,995 samples, 84 STFT frames) HTDemucs core
    private static final String MODEL_ASSET_PATH = "models/htdemucs_6s_core.onnx";
    private static final String LOCAL_MODEL_NAME = "htdemucs_6s_core_v2.onnx";
    private static final int TARGET_SR = 44100;
    private static final int SEGMENT_SAMPLES = 85995;
    private static final int HOP_SAMPLES = 64496;
    private static final int OVERLAP_SAMPLES = SEGMENT_SAMPLES - HOP_SAMPLES; // 21499
    private static final int NFFT = 4096;
    private static final int STFT_HOP = 1024;
    private static final int PAD_LEFT = 1536;
    private static final int PAD_RIGHT = 1557;
    private static final int PADDED_LEN = SEGMENT_SAMPLES + PAD_LEFT + PAD_RIGHT; // 89088
    private static final int FREQ_BINS = NFFT / 2; // 2048
    private static final int SPEC_FRAMES = 84;
    private static final int PEAK_BUCKETS = 160;

    private static final String[] ALL_OUT_NAMES = {
        "drums", "bass", "other", "vocals", "guitar", "piano", "palmas", "cajon", "jaleo"
    };

    private static final float[] HANN_WIN = new float[NFFT];
    private static final int[] BIT_REV = new int[NFFT];
    private static final float[] COS_TAB = new float[NFFT / 2];
    private static final float[] SIN_TAB = new float[NFFT / 2];

    static {
        for (int i = 0; i < NFFT; i++) {
            HANN_WIN[i] = (float) (0.5 * (1.0 - Math.cos(2.0 * Math.PI * i / NFFT)));
        }
        for (int i = 0; i < NFFT; i++) {
            int rev = 0;
            int x = i;
            for (int b = 0; b < 12; b++) {
                rev = (rev << 1) | (x & 1);
                x >>= 1;
            }
            BIT_REV[i] = rev;
        }
        for (int i = 0; i < NFFT / 2; i++) {
            double ang = -2.0 * Math.PI * i / NFFT;
            COS_TAB[i] = (float) Math.cos(ang);
            SIN_TAB[i] = (float) Math.sin(ang);
        }
    }

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile OrtEnvironment ortEnv;
    private volatile OrtSession ortSession;

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        final String inputPath = intent.getStringExtra(EXTRA_INPUT_PATH);
        final String jobId = intent.getStringExtra(EXTRA_JOB_ID);
        if (inputPath == null || jobId == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        Notification notif = buildNotification("Preparing on-device Demucs AI...", 30);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, notif);
        }

        executor.execute(() -> runStreamingSeparation(inputPath, jobId, startId));
        return START_NOT_STICKY;
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        closeSession();
        executor.shutdownNow();
        super.onDestroy();
    }

    private synchronized void closeSession() {
        if (ortSession != null) {
            try {
                ortSession.close();
            } catch (Exception ignored) {}
            ortSession = null;
        }
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "MusiMix AI Separation",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Runs 6-stem Demucs separation in the background");
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification(String text, int progress) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
            this,
            0,
            launch,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("MusiMix AI")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(pi)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, Math.max(0, Math.min(100, progress)), false)
            .build();
    }

    private void reportProgress(String stage, int progress) {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm != null) {
            nm.notify(NOTIFICATION_ID, buildNotification(stage, progress));
        }
        Intent b = new Intent(ACTION_PROGRESS);
        b.setPackage(getPackageName());
        b.putExtra(EXTRA_STAGE, stage);
        b.putExtra(EXTRA_PROGRESS, progress);
        sendBroadcast(b);
    }

    private synchronized OrtSession getOrLoadSession() throws Exception {
        if (ortSession != null) {
            return ortSession;
        }
        ortEnv = OrtEnvironment.getEnvironment();
        File modelsDir = new File(getFilesDir(), "models");
        if (!modelsDir.exists()) {
            modelsDir.mkdirs();
        }
        File legacyModel = new File(modelsDir, "htdemucs_6s_core.onnx");
        if (legacyModel.exists()) {
            legacyModel.delete();
        }
        File localModel = new File(modelsDir, LOCAL_MODEL_NAME);
        if (!localModel.exists() || localModel.length() < 10_000_000L) {
            reportProgress("Copying compact Demucs AI model...", 32);
            AssetManager am = getAssets();
            try (InputStream in = am.open(MODEL_ASSET_PATH);
                 FileOutputStream out = new FileOutputStream(localModel)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                }
            }
        }
        reportProgress("Initializing low-RAM ONNX Runtime...", 38);
        OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.BASIC_OPT);
        opts.setCPUArenaAllocator(false);
        opts.setMemoryPatternOptimization(false);
        opts.addConfigEntry("session.set_denormal_as_zero", "1");
        opts.setIntraOpNumThreads(Math.max(2, Math.min(4, Runtime.getRuntime().availableProcessors())));
        opts.setInterOpNumThreads(1);
        ortSession = ortEnv.createSession(localModel.getAbsolutePath(), opts);
        return ortSession;
    }

    private void runStreamingSeparation(String inputPath, String jobId, int startId) {
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        PowerManager.WakeLock wakeLock = pm != null
            ? pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MusiMix:DemucsSeparation")
            : null;
        if (wakeLock != null) {
            wakeLock.acquire(30 * 60 * 1000L);
        }

        File inputFile = new File(inputPath);
        File outDir = new File(new File(getFilesDir(), "musimix_stems"), jobId);
        if (!outDir.exists()) {
            outDir.mkdirs();
        }

        BufferedOutputStream[] outStreams = new BufferedOutputStream[ALL_OUT_NAMES.length];
        File[] outFiles = new File[ALL_OUT_NAMES.length];
        byte[] dummyHeader = new byte[44];

        try (RandomAccessFile raf = new RandomAccessFile(inputFile, "r")) {
            WavLayout wav = parseWavHeader(raf);
            int totalSamples = wav.frames;
            if (totalSamples <= 0) {
                throw new IOException("Empty input WAV audio");
            }

            OrtSession session = getOrLoadSession();

            for (int k = 0; k < ALL_OUT_NAMES.length; k++) {
                outFiles[k] = new File(outDir, ALL_OUT_NAMES[k] + ".wav");
                outStreams[k] = new BufferedOutputStream(new FileOutputStream(outFiles[k]), 65536);
                outStreams[k].write(dummyHeader);
            }

            // Reused tiny fixed buffers (~7 MB Java heap total regardless of song length)
            float[] mixBuf = new float[2 * SEGMENT_SAMPLES];
            float[] magBuf = new float[4 * FREQ_BINS * SPEC_FRAMES];
            float[] fftRe = new float[NFFT];
            float[] fftIm = new float[NFFT];
            float[] paddedL = new float[PADDED_LEN];
            float[] paddedR = new float[PADDED_LEN];
            float[] olaL = new float[PADDED_LEN];
            float[] envBuf = new float[PADDED_LEN];

            float[][] chunkOutL = new float[6][SEGMENT_SAMPLES];
            float[][] chunkOutR = new float[6][SEGMENT_SAMPLES];
            float[][] tailL = new float[6][OVERLAP_SAMPLES];
            float[][] tailR = new float[6][OVERLAP_SAMPLES];
            float[] tailW = new float[OVERLAP_SAMPLES];

            byte[] rawChunkBytes = new byte[SEGMENT_SAMPLES * wav.bytesPerFrame];
            byte[] pcmOutScratch = new byte[4];

            float[][] peaks = new float[ALL_OUT_NAMES.length][PEAK_BUCKETS];
            Biquad1150 palmasHpfL = new Biquad1150(TARGET_SR, 1150.0, 0.7071);
            Biquad1150 palmasHpfR = new Biquad1150(TARGET_SR, 1150.0, 0.7071);

            int numChunks = Math.max(
                1,
                (int) Math.ceil((double) Math.max(1, totalSamples - OVERLAP_SAMPLES) / HOP_SAMPLES)
            );
            long[] mixShape = new long[]{1, 2, SEGMENT_SAMPLES};
            long[] magShape = new long[]{1, 4, FREQ_BINS, SPEC_FRAMES};
            int writtenFrames = 0;

            for (int chunkIdx = 0; chunkIdx < numChunks; chunkIdx++) {
                int start = chunkIdx * HOP_SAMPLES;
                int copyLen = Math.min(SEGMENT_SAMPLES, Math.max(0, totalSamples - start));

                readPcmChunk(raf, wav, start, copyLen, rawChunkBytes, mixBuf);
                computeDemucsSpec(mixBuf, paddedL, paddedR, fftRe, fftIm, magBuf);

                Map<String, OnnxTensor> inputs = new HashMap<>();
                inputs.put("mix", OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(mixBuf), mixShape));
                inputs.put("mag", OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(magBuf), magShape));

                try (OrtSession.Result result = session.run(inputs)) {
                    FloatBuffer xtFb = ((OnnxTensor) result.get("xt").get()).getFloatBuffer();
                    FloatBuffer specFb = ((OnnxTensor) result.get("spec").get()).getFloatBuffer();
                    int planeSize = FREQ_BINS * SPEC_FRAMES;

                    for (int s = 0; s < 6; s++) {
                        int specStemBase = s * 4 * planeSize;
                        reconstructSpecChannel(
                            specFb, specStemBase, specStemBase + planeSize,
                            fftRe, fftIm, olaL, envBuf, chunkOutL[s]
                        );
                        reconstructSpecChannel(
                            specFb, specStemBase + 2 * planeSize, specStemBase + 3 * planeSize,
                            fftRe, fftIm, olaL, envBuf, chunkOutR[s]
                        );
                        int xtBaseL = (s * 2) * SEGMENT_SAMPLES;
                        int xtBaseR = (s * 2 + 1) * SEGMENT_SAMPLES;
                        for (int i = 0; i < copyLen; i++) {
                            chunkOutL[s][i] += xtFb.get(xtBaseL + i);
                            chunkOutR[s][i] += xtFb.get(xtBaseR + i);
                        }
                    }
                } finally {
                    for (OnnxTensor t : inputs.values()) {
                        t.close();
                    }
                }

                int flushCount = (chunkIdx < numChunks - 1) ? HOP_SAMPLES : copyLen;
                float[] sL = new float[6];
                float[] sR = new float[6];

                for (int i = 0; i < flushCount; i++) {
                    boolean inOverlap = chunkIdx > 0 && i < OVERLAP_SAMPLES;
                    float wIn = inOverlap ? chunkWeight(i, chunkIdx, numChunks) : 1.0f;
                    float wTot = inOverlap ? (tailW[i] + wIn) : 1.0f;

                    for (int s = 0; s < 6; s++) {
                        if (inOverlap) {
                            sL[s] = (tailL[s][i] + chunkOutL[s][i] * wIn) / wTot;
                            sR[s] = (tailR[s][i] + chunkOutR[s][i] * wIn) / wTot;
                        } else {
                            sL[s] = chunkOutL[s][i];
                            sR[s] = chunkOutR[s][i];
                        }
                    }

                    int bucket = Math.min(PEAK_BUCKETS - 1, (int) ((long) writtenFrames * PEAK_BUCKETS / totalSamples));
                    for (int s = 0; s < 6; s++) {
                        writeStereoFrame(outStreams[s], pcmOutScratch, sL[s], sR[s]);
                        float pk = Math.max(Math.abs(sL[s]), Math.abs(sR[s]));
                        if (pk > peaks[s][bucket]) peaks[s][bucket] = pk;
                    }

                    float palmL = palmasHpfL.process(sL[0]);
                    float palmR = palmasHpfR.process(sR[0]);
                    float cajL = sL[0] - palmL;
                    float cajR = sR[0] - palmR;
                    float jalL = sL[5] + sL[2];
                    float jalR = sR[5] + sR[2];

                    writeStereoFrame(outStreams[6], pcmOutScratch, palmL, palmR);
                    writeStereoFrame(outStreams[7], pcmOutScratch, cajL, cajR);
                    writeStereoFrame(outStreams[8], pcmOutScratch, jalL, jalR);

                    float pkP = Math.max(Math.abs(palmL), Math.abs(palmR));
                    float pkC = Math.max(Math.abs(cajL), Math.abs(cajR));
                    float pkJ = Math.max(Math.abs(jalL), Math.abs(jalR));
                    if (pkP > peaks[6][bucket]) peaks[6][bucket] = pkP;
                    if (pkC > peaks[7][bucket]) peaks[7][bucket] = pkC;
                    if (pkJ > peaks[8][bucket]) peaks[8][bucket] = pkJ;

                    writtenFrames++;
                }

                if (chunkIdx < numChunks - 1) {
                    for (int j = 0; j < OVERLAP_SAMPLES; j++) {
                        int srcPos = HOP_SAMPLES + j;
                        float wOut = chunkWeight(srcPos, chunkIdx, numChunks);
                        tailW[j] = wOut;
                        for (int s = 0; s < 6; s++) {
                            tailL[s][j] = chunkOutL[s][srcPos] * wOut;
                            tailR[s][j] = chunkOutR[s][srcPos] * wOut;
                        }
                    }
                }

                int pct = 42 + (int) Math.round(45.0 * (chunkIdx + 1) / numChunks);
                reportProgress("Demucs AI · Chunk " + (chunkIdx + 1) + "/" + numChunks, pct);
            }

            JSObject stemFilesJson = new JSObject();
            JSObject peaksJson = new JSObject();
            for (int k = 0; k < ALL_OUT_NAMES.length; k++) {
                outStreams[k].flush();
                outStreams[k].close();
                outStreams[k] = null;
                patchWavHeader(outFiles[k], writtenFrames, TARGET_SR);
                stemFilesJson.put(ALL_OUT_NAMES[k], outFiles[k].getAbsolutePath());

                JSArray arr = new JSArray();
                for (int b = 0; b < PEAK_BUCKETS; b++) {
                    arr.put(Math.min(1.0, Math.round(peaks[k][b] * 1000.0) / 1000.0));
                }
                peaksJson.put(ALL_OUT_NAMES[k], arr);
            }

            JSObject ret = new JSObject();
            ret.put("jobId", jobId);
            ret.put("sampleRate", TARGET_SR);
            ret.put("duration", (double) writtenFrames / TARGET_SR);
            ret.put("stemFiles", stemFilesJson);
            ret.put("peaks", peaksJson);

            Intent done = new Intent(ACTION_COMPLETE);
            done.setPackage(getPackageName());
            done.putExtra(EXTRA_RESULT_JSON, ret.toString());
            sendBroadcast(done);
        } catch (Throwable e) {
            Intent err = new Intent(ACTION_ERROR);
            err.setPackage(getPackageName());
            err.putExtra(EXTRA_ERROR, "Native ONNX Demucs failed: " + e.getMessage());
            sendBroadcast(err);
        } finally {
            for (BufferedOutputStream os : outStreams) {
                if (os != null) {
                    try { os.close(); } catch (IOException ignored) {}
                }
            }
            closeSession();
            if (inputFile.exists()) {
                inputFile.delete();
            }
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
            stopSelf(startId);
        }
    }

    private static void writeStereoFrame(BufferedOutputStream os, byte[] buf, float l, float r) throws IOException {
        float cl = l > 1.0f ? 1.0f : (l < -1.0f ? -1.0f : l);
        float cr = r > 1.0f ? 1.0f : (r < -1.0f ? -1.0f : r);
        int sl = Math.round(cl * 32767.0f);
        int sr = Math.round(cr * 32767.0f);
        buf[0] = (byte) (sl & 0xFF);
        buf[1] = (byte) ((sl >> 8) & 0xFF);
        buf[2] = (byte) (sr & 0xFF);
        buf[3] = (byte) ((sr >> 8) & 0xFF);
        os.write(buf, 0, 4);
    }

    private static void patchWavHeader(File file, int frames, int sampleRate) throws IOException {
        int dataBytes = frames * 4;
        ByteBuffer bb = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);
        bb.put(new byte[]{'R', 'I', 'F', 'F'});
        bb.putInt(36 + dataBytes);
        bb.put(new byte[]{'W', 'A', 'V', 'E'});
        bb.put(new byte[]{'f', 'm', 't', ' '});
        bb.putInt(16);
        bb.putShort((short) 1);
        bb.putShort((short) 2);
        bb.putInt(sampleRate);
        bb.putInt(sampleRate * 4);
        bb.putShort((short) 4);
        bb.putShort((short) 16);
        bb.put(new byte[]{'d', 'a', 't', 'a'});
        bb.putInt(dataBytes);
        try (RandomAccessFile rf = new RandomAccessFile(file, "rw")) {
            rf.seek(0);
            rf.write(bb.array());
        }
    }

    private static final class WavLayout {
        final int dataOffset;
        final int channels;
        final int bytesPerFrame;
        final int frames;

        WavLayout(int dataOffset, int channels, int bytesPerFrame, int frames) {
            this.dataOffset = dataOffset;
            this.channels = channels;
            this.bytesPerFrame = bytesPerFrame;
            this.frames = frames;
        }
    }

    private static WavLayout parseWavHeader(RandomAccessFile raf) throws IOException {
        long fileLen = raf.length();
        if (fileLen < 44) throw new IOException("Invalid WAV length");
        byte[] hdr = new byte[8];
        ByteBuffer bb = ByteBuffer.wrap(hdr).order(ByteOrder.LITTLE_ENDIAN);
        int channels = 2;
        int bitsPerSample = 16;
        long pos = 12;
        int dataOffset = -1;
        int dataSize = 0;

        while (pos + 8 <= fileLen) {
            raf.seek(pos);
            raf.readFully(hdr, 0, 8);
            int chunkId = bb.getInt(0);
            int chunkSize = bb.getInt(4);
            pos += 8;
            if (chunkId == 0x20746d66) {
                byte[] fmt = new byte[Math.min(24, chunkSize)];
                raf.readFully(fmt);
                ByteBuffer fb = ByteBuffer.wrap(fmt).order(ByteOrder.LITTLE_ENDIAN);
                channels = fb.getShort(2) & 0xFFFF;
                bitsPerSample = fb.getShort(14) & 0xFFFF;
            } else if (chunkId == 0x61746164) {
                dataOffset = (int) pos;
                dataSize = (int) Math.min(chunkSize & 0xFFFFFFFFL, fileLen - pos);
                break;
            }
            pos += chunkSize + (chunkSize & 1L);
        }
        if (dataOffset < 0 || bitsPerSample != 16) {
            throw new IOException("Unsupported WAV encoding");
        }
        int bpf = channels * 2;
        return new WavLayout(dataOffset, channels, bpf, dataSize / bpf);
    }

    private static void readPcmChunk(
        RandomAccessFile raf,
        WavLayout wav,
        int startFrame,
        int copyLen,
        byte[] rawScratch,
        float[] mixBuf
    ) throws IOException {
        java.util.Arrays.fill(mixBuf, 0f);
        if (copyLen <= 0) return;
        raf.seek((long) wav.dataOffset + (long) startFrame * wav.bytesPerFrame);
        int totalBytes = copyLen * wav.bytesPerFrame;
        raf.readFully(rawScratch, 0, totalBytes);
        ByteBuffer bb = ByteBuffer.wrap(rawScratch, 0, totalBytes).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < copyLen; i++) {
            int off = i * wav.bytesPerFrame;
            float l = bb.getShort(off) / 32768.0f;
            float r = wav.channels > 1 ? bb.getShort(off + 2) / 32768.0f : l;
            mixBuf[i] = l;
            mixBuf[SEGMENT_SAMPLES + i] = r;
        }
    }

    private static float chunkWeight(int posInChunk, int chunkIdx, int numChunks) {
        if (numChunks == 1) return 1.0f;
        float w = 1.0f;
        if (chunkIdx > 0 && posInChunk < OVERLAP_SAMPLES) {
            w = (float) posInChunk / OVERLAP_SAMPLES;
        } else if (chunkIdx < numChunks - 1 && posInChunk >= SEGMENT_SAMPLES - OVERLAP_SAMPLES) {
            w = (float) (SEGMENT_SAMPLES - 1 - posInChunk) / OVERLAP_SAMPLES;
        }
        return Math.max(0.001f, w);
    }

    private static void reflectPad(float[] src, int srcOffset, float[] dst) {
        for (int i = 0; i < PAD_LEFT; i++) {
            int mirror = PAD_LEFT - i;
            if (mirror >= SEGMENT_SAMPLES) mirror = SEGMENT_SAMPLES - 1;
            dst[i] = src[srcOffset + mirror];
        }
        System.arraycopy(src, srcOffset, dst, PAD_LEFT, SEGMENT_SAMPLES);
        for (int i = 0; i < PAD_RIGHT; i++) {
            int mirror = SEGMENT_SAMPLES - 2 - i;
            if (mirror < 0) mirror = 0;
            dst[PAD_LEFT + SEGMENT_SAMPLES + i] = src[srcOffset + mirror];
        }
    }

    private static void computeDemucsSpec(
        float[] mixBuf,
        float[] paddedL,
        float[] paddedR,
        float[] fftRe,
        float[] fftIm,
        float[] magOut
    ) {
        reflectPad(mixBuf, 0, paddedL);
        reflectPad(mixBuf, SEGMENT_SAMPLES, paddedR);
        float invSqrtN = 1.0f / 64.0f;

        int planeSize = FREQ_BINS * SPEC_FRAMES;
        for (int f = 0; f < SPEC_FRAMES; f++) {
            int base = f * STFT_HOP;

            for (int n = 0; n < NFFT; n++) {
                fftRe[n] = paddedL[base + n] * HANN_WIN[n];
                fftIm[n] = 0f;
            }
            fft4096(fftRe, fftIm, false);
            for (int k = 0; k < FREQ_BINS; k++) {
                int idx = k * SPEC_FRAMES + f;
                magOut[idx] = fftRe[k] * invSqrtN;
                magOut[planeSize + idx] = fftIm[k] * invSqrtN;
            }

            for (int n = 0; n < NFFT; n++) {
                fftRe[n] = paddedR[base + n] * HANN_WIN[n];
                fftIm[n] = 0f;
            }
            fft4096(fftRe, fftIm, false);
            for (int k = 0; k < FREQ_BINS; k++) {
                int idx = k * SPEC_FRAMES + f;
                magOut[2 * planeSize + idx] = fftRe[k] * invSqrtN;
                magOut[3 * planeSize + idx] = fftIm[k] * invSqrtN;
            }
        }
    }

    private static void reconstructSpecChannel(
        FloatBuffer specFb,
        int realOffset,
        int imagOffset,
        float[] fftRe,
        float[] fftIm,
        float[] olaBuf,
        float[] envBuf,
        float[] outDest
    ) {
        java.util.Arrays.fill(olaBuf, 0f);
        java.util.Arrays.fill(envBuf, 0f);
        float sqrtN = 64.0f;

        for (int f = 0; f < SPEC_FRAMES; f++) {
            java.util.Arrays.fill(fftRe, 0f);
            java.util.Arrays.fill(fftIm, 0f);

            fftRe[0] = specFb.get(realOffset + f);
            fftIm[0] = 0f;
            for (int k = 1; k < FREQ_BINS; k++) {
                int binOff = k * SPEC_FRAMES + f;
                float re = specFb.get(realOffset + binOff);
                float im = specFb.get(imagOffset + binOff);
                fftRe[k] = re;
                fftIm[k] = im;
                fftRe[NFFT - k] = re;
                fftIm[NFFT - k] = -im;
            }

            fft4096(fftRe, fftIm, true);
            int base = f * STFT_HOP;
            for (int n = 0; n < NFFT; n++) {
                float w = HANN_WIN[n];
                olaBuf[base + n] += fftRe[n] * sqrtN * w;
                envBuf[base + n] += w * w;
            }
        }

        for (int i = 0; i < SEGMENT_SAMPLES; i++) {
            float env = envBuf[PAD_LEFT + i];
            outDest[i] = env > 1e-8f ? olaBuf[PAD_LEFT + i] / env : 0f;
        }
    }

    private static void fft4096(float[] re, float[] im, boolean inverse) {
        for (int i = 0; i < NFFT; i++) {
            int j = BIT_REV[i];
            if (i < j) {
                float tr = re[i];
                float ti = im[i];
                re[i] = re[j];
                im[i] = im[j];
                re[j] = tr;
                im[j] = ti;
            }
        }
        for (int size = 2; size <= NFFT; size <<= 1) {
            int half = size >> 1;
            int step = NFFT / size;
            for (int start = 0; start < NFFT; start += size) {
                for (int k = 0; k < half; k++) {
                    int tabIdx = k * step;
                    float wr = COS_TAB[tabIdx];
                    float wi = inverse ? -SIN_TAB[tabIdx] : SIN_TAB[tabIdx];
                    int even = start + k;
                    int odd = even + half;
                    float tr = wr * re[odd] - wi * im[odd];
                    float ti = wr * im[odd] + wi * re[odd];
                    re[odd] = re[even] - tr;
                    im[odd] = im[even] - ti;
                    re[even] += tr;
                    im[even] += ti;
                }
            }
        }
        if (inverse) {
            float invN = 1.0f / NFFT;
            for (int i = 0; i < NFFT; i++) {
                re[i] *= invN;
                im[i] *= invN;
            }
        }
    }

    private static final class Biquad1150 {
        private final double nb0, nb1, nb2, na1, na2;
        private double x1, x2, y1, y2;

        Biquad1150(double sr, double cutoffHz, double q) {
            double w0 = (2.0 * Math.PI * cutoffHz) / sr;
            double cosW0 = Math.cos(w0);
            double sinW0 = Math.sin(w0);
            double alpha = sinW0 / (2.0 * q);
            double b0 = (1.0 + cosW0) / 2.0;
            double b1 = -(1.0 + cosW0);
            double b2 = (1.0 + cosW0) / 2.0;
            double a0 = 1.0 + alpha;
            double a1 = -2.0 * cosW0;
            double a2 = 1.0 - alpha;
            nb0 = b0 / a0;
            nb1 = b1 / a0;
            nb2 = b2 / a0;
            na1 = a1 / a0;
            na2 = a2 / a0;
        }

        float process(float x0) {
            double y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
            x2 = x1;
            x1 = x0;
            y2 = y1;
            y1 = y0;
            return (float) y0;
        }
    }
}
