package com.musimix.studio;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import ai.onnxruntime.OnnxTensor;
import ai.onnxruntime.OrtEnvironment;
import ai.onnxruntime.OrtSession;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "MusiMixNative")
public class MusiMixOnnxPlugin extends Plugin {
    private static final String MODEL_ASSET_PATH = "models/htdemucs_6s_core.onnx";
    private static final int TARGET_SR = 44100;
    private static final int SEGMENT_SAMPLES = 343980;
    private static final int HOP_SAMPLES = 257985; // 25% overlap across 7.8s Demucs chunks
    private static final int OVERLAP_SAMPLES = SEGMENT_SAMPLES - HOP_SAMPLES;
    private static final int NFFT = 4096;
    private static final int STFT_HOP = 1024;
    private static final int PAD_LEFT = 1536;
    private static final int PAD_RIGHT = 1620;
    private static final int PADDED_LEN = SEGMENT_SAMPLES + PAD_LEFT + PAD_RIGHT; // 347136
    private static final int FREQ_BINS = NFFT / 2; // 2048
    private static final int SPEC_FRAMES = 336;
    private static final String[] DEMUCS_SOURCES = {
        "drums", "bass", "other", "vocals", "guitar", "piano"
    };

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private volatile OrtEnvironment ortEnv;
    private volatile OrtSession ortSession;

    private static volatile MusiMixOnnxPlugin activeInstance;
    private static final Object SHARE_LOCK = new Object();
    private static volatile String pendingSharedUrl;
    private static volatile File pendingSharedAudioFile;
    private static volatile String pendingSharedFileName;
    private static volatile String pendingSharedMimeType;

    @Override
    public void load() {
        activeInstance = this;
    }

    @SuppressWarnings("deprecation")
    public static void handleIncomingIntent(Context ctx, Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
            return;
        }
        String type = intent.getType();
        if (type != null && type.startsWith("text/")) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            if (text != null && !text.trim().isEmpty()) {
                Matcher m = Pattern.compile("(https?://\\S+|spotify:\\S+)").matcher(text);
                String extracted = m.find() ? m.group(1) : text.trim();
                synchronized (SHARE_LOCK) {
                    pendingSharedUrl = extracted;
                    pendingSharedAudioFile = null;
                    pendingSharedFileName = null;
                    pendingSharedMimeType = null;
                }
                notifyShareReady();
            }
            return;
        }
        Uri streamUri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (streamUri != null) {
            try {
                String fileName = queryDisplayName(ctx, streamUri);
                if (fileName == null || fileName.trim().isEmpty()) {
                    fileName = "shared_audio.mp3";
                }
                File tmp = new File(ctx.getCacheDir(), "musimix_shared_" + System.currentTimeMillis() + ".bin");
                try (InputStream in = ctx.getContentResolver().openInputStream(streamUri);
                     FileOutputStream out = new FileOutputStream(tmp)) {
                    if (in == null) return;
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                    }
                }
                synchronized (SHARE_LOCK) {
                    if (pendingSharedAudioFile != null && pendingSharedAudioFile.exists()) {
                        pendingSharedAudioFile.delete();
                    }
                    pendingSharedUrl = null;
                    pendingSharedAudioFile = tmp;
                    pendingSharedFileName = fileName;
                    pendingSharedMimeType = type != null ? type : "audio/*";
                }
                notifyShareReady();
            } catch (Exception ignored) {
                // Ignore unreadable external share streams safely
            }
        }
    }

    private static String queryDisplayName(Context ctx, Uri uri) {
        try (Cursor c = ctx.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                return c.getString(0);
            }
        } catch (Exception ignored) {
            // fallback below
        }
        return uri.getLastPathSegment();
    }

    private static void notifyShareReady() {
        MusiMixOnnxPlugin inst = activeInstance;
        if (inst != null) {
            JSObject ev = new JSObject();
            ev.put("ready", true);
            inst.notifyListeners("musimixShare", ev);
        }
    }

    @PluginMethod
    public void consumePendingShare(PluginCall call) {
        final String url;
        final File audioFile;
        final String fileName;
        final String mimeType;
        synchronized (SHARE_LOCK) {
            url = pendingSharedUrl;
            audioFile = pendingSharedAudioFile;
            fileName = pendingSharedFileName;
            mimeType = pendingSharedMimeType;
            pendingSharedUrl = null;
            pendingSharedAudioFile = null;
            pendingSharedFileName = null;
            pendingSharedMimeType = null;
        }
        if (url != null) {
            JSObject ret = new JSObject();
            ret.put("hasShare", true);
            ret.put("kind", "url");
            ret.put("url", url);
            call.resolve(ret);
            return;
        }
        if (audioFile != null && audioFile.exists()) {
            executor.execute(() -> {
                try (FileInputStream in = new FileInputStream(audioFile);
                     ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        baos.write(buf, 0, n);
                    }
                    JSObject ret = new JSObject();
                    ret.put("hasShare", true);
                    ret.put("kind", "audio");
                    ret.put("fileName", fileName != null ? fileName : "shared_audio.mp3");
                    ret.put("mimeType", mimeType != null ? mimeType : "audio/mpeg");
                    ret.put("base64", Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
                    call.resolve(ret);
                } catch (Exception e) {
                    call.reject("Failed to read shared audio: " + e.getMessage(), e);
                } finally {
                    audioFile.delete();
                }
            });
            return;
        }
        JSObject ret = new JSObject();
        ret.put("hasShare", false);
        call.resolve(ret);
    }

    // Precomputed FFT & Hann tables (initialized once)
    private static final float[] HANN_WIN = new float[NFFT];
    private static final int[] BIT_REV = new int[NFFT];
    private static final float[] COS_TAB = new float[NFFT / 2];
    private static final float[] SIN_TAB = new float[NFFT / 2];

    static {
        for (int i = 0; i < NFFT; i++) {
            HANN_WIN[i] = (float) (0.5 * (1.0 - Math.cos(2.0 * Math.PI * i / NFFT)));
        }
        int logN = 12; // 2^12 = 4096
        for (int i = 0; i < NFFT; i++) {
            int rev = 0;
            int x = i;
            for (int b = 0; b < logN; b++) {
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

    private boolean assetExists() {
        try (InputStream ignored = getContext().getAssets().open(MODEL_ASSET_PATH)) {
            return true;
        } catch (IOException e) {
            return false;
        }
    }

    private synchronized OrtSession getOrLoadSession() throws Exception {
        if (ortSession != null) {
            return ortSession;
        }
        ortEnv = OrtEnvironment.getEnvironment();
        File modelsDir = new File(getContext().getFilesDir(), "models");
        if (!modelsDir.exists()) {
            modelsDir.mkdirs();
        }
        File localModel = new File(modelsDir, "htdemucs_6s_core.onnx");
        if (!localModel.exists() || localModel.length() < 10_000_000L) {
            emitProgress("Copying Demucs 6-stem AI model to device storage...", 32);
            AssetManager am = getContext().getAssets();
            try (InputStream in = am.open(MODEL_ASSET_PATH);
                 FileOutputStream out = new FileOutputStream(localModel)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                }
            }
        }
        emitProgress("Initializing on-device ONNX Runtime...", 38);
        OrtSession.SessionOptions opts = new OrtSession.SessionOptions();
        opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
        int cores = Math.max(2, Math.min(6, Runtime.getRuntime().availableProcessors()));
        opts.setIntraOpNumThreads(cores);
        ortSession = ortEnv.createSession(localModel.getAbsolutePath(), opts);
        return ortSession;
    }

    private void emitProgress(String stage, int progress) {
        JSObject data = new JSObject();
        data.put("stage", stage);
        data.put("progress", progress);
        notifyListeners("musimixProgress", data);
    }

    private static final String PREFS_NAME = "musimix_prefs";
    private static final String KEY_SERVER_URL = "server_url";

    @PluginMethod
    public void getSavedServerUrl(PluginCall call) {
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        JSObject ret = new JSObject();
        ret.put("url", prefs.getString(KEY_SERVER_URL, ""));
        call.resolve(ret);
    }

    @PluginMethod
    public void setSavedServerUrl(PluginCall call) {
        String url = call.getString("url", "");
        if (url == null) url = "";
        url = url.trim().replaceAll("/+$", "");
        SharedPreferences prefs = getContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit().putString(KEY_SERVER_URL, url).apply();
        JSObject ret = new JSObject();
        ret.put("url", url);
        call.resolve(ret);
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject ret = new JSObject();
        boolean hasAsset = assetExists();
        ret.put("available", true);
        ret.put("modelLoaded", hasAsset);
        call.resolve(ret);
    }

    @PluginMethod
    public void separateAudio(PluginCall call) {
        final String audioBase64 = call.getString("audioBase64");
        final String jobId = call.getString("jobId", "offline-native");
        if (audioBase64 == null || audioBase64.isEmpty()) {
            call.reject("Missing audioBase64 payload");
            return;
        }

        executor.execute(() -> {
            try {
                byte[] wavBytes = Base64.decode(audioBase64, Base64.DEFAULT);
                StereoPcm pcm = parseWavStereo(wavBytes);
                int totalSamples = pcm.left.length;

                OrtSession session = getOrLoadSession();

                float[][] outLeft = new float[6][totalSamples];
                float[][] outRight = new float[6][totalSamples];
                float[] weightSum = new float[totalSamples];

                float[] mixBuf = new float[2 * SEGMENT_SAMPLES];
                float[] magBuf = new float[4 * FREQ_BINS * SPEC_FRAMES];
                float[] fftRe = new float[NFFT];
                float[] fftIm = new float[NFFT];
                float[] paddedL = new float[PADDED_LEN];
                float[] paddedR = new float[PADDED_LEN];
                float[] olaL = new float[PADDED_LEN];
                float[] olaR = new float[PADDED_LEN];
                float[] envL = new float[PADDED_LEN];

                int numChunks = Math.max(1, (int) Math.ceil((double) Math.max(1, totalSamples - OVERLAP_SAMPLES) / HOP_SAMPLES));
                long[] mixShape = new long[]{1, 2, SEGMENT_SAMPLES};
                long[] magShape = new long[]{1, 4, FREQ_BINS, SPEC_FRAMES};

                for (int chunkIdx = 0; chunkIdx < numChunks; chunkIdx++) {
                    int start = chunkIdx * HOP_SAMPLES;
                    int copyLen = Math.min(SEGMENT_SAMPLES, Math.max(0, totalSamples - start));

                    java.util.Arrays.fill(mixBuf, 0f);
                    for (int i = 0; i < copyLen; i++) {
                        mixBuf[i] = pcm.left[start + i];
                        mixBuf[SEGMENT_SAMPLES + i] = pcm.right[start + i];
                    }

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
                            float[] chunkStemL = reconstructSpecChannel(
                                specFb,
                                specStemBase,
                                specStemBase + planeSize,
                                fftRe,
                                fftIm,
                                olaL,
                                envL
                            );
                            float[] chunkStemR = reconstructSpecChannel(
                                specFb,
                                specStemBase + 2 * planeSize,
                                specStemBase + 3 * planeSize,
                                fftRe,
                                fftIm,
                                olaR,
                                envL
                            );
                            int xtBaseL = (s * 2) * SEGMENT_SAMPLES;
                            int xtBaseR = (s * 2 + 1) * SEGMENT_SAMPLES;

                            for (int i = 0; i < copyLen; i++) {
                                float w = chunkWeight(i, chunkIdx, numChunks);
                                outLeft[s][start + i] += (xtFb.get(xtBaseL + i) + chunkStemL[i]) * w;
                                outRight[s][start + i] += (xtFb.get(xtBaseR + i) + chunkStemR[i]) * w;
                            }
                        }
                        for (int i = 0; i < copyLen; i++) {
                            weightSum[start + i] += chunkWeight(i, chunkIdx, numChunks);
                        }
                    } finally {
                        for (OnnxTensor t : inputs.values()) {
                            t.close();
                        }
                    }

                    int pct = 42 + (int) Math.round(38.0 * (chunkIdx + 1) / numChunks);
                    emitProgress("On-device Demucs chunk " + (chunkIdx + 1) + "/" + numChunks + "...", pct);
                }

                // Normalize overlap-add weights and serialize all 6 stems as Base64 WAV
                JSObject stemPaths = new JSObject();
                for (int s = 0; s < 6; s++) {
                    for (int i = 0; i < totalSamples; i++) {
                        float w = weightSum[i] > 1e-6f ? weightSum[i] : 1f;
                        outLeft[s][i] /= w;
                        outRight[s][i] /= w;
                    }
                    byte[] stemWav = encodeStereoWav16(outLeft[s], outRight[s], TARGET_SR);
                    stemPaths.put(DEMUCS_SOURCES[s], Base64.encodeToString(stemWav, Base64.NO_WRAP));
                }

                JSObject ret = new JSObject();
                ret.put("jobId", jobId);
                ret.put("sampleRate", TARGET_SR);
                ret.put("duration", (double) totalSamples / TARGET_SR);
                ret.put("stemPaths", stemPaths);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("Native ONNX Demucs failed: " + e.getMessage(), e);
            }
        });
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
        float invSqrtN = 1.0f / 64.0f; // 1 / sqrt(4096) matching PyTorch normalized=True

        int planeSize = FREQ_BINS * SPEC_FRAMES;
        for (int f = 0; f < SPEC_FRAMES; f++) {
            int base = f * STFT_HOP;

            // Left channel FFT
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

            // Right channel FFT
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

    private static float[] reconstructSpecChannel(
        FloatBuffer specFb,
        int realOffset,
        int imagOffset,
        float[] fftRe,
        float[] fftIm,
        float[] olaBuf,
        float[] envBuf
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

        float[] out = new float[SEGMENT_SAMPLES];
        for (int i = 0; i < SEGMENT_SAMPLES; i++) {
            float env = envBuf[PAD_LEFT + i];
            out[i] = env > 1e-8f ? olaBuf[PAD_LEFT + i] / env : 0f;
        }
        return out;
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

    private static final class StereoPcm {
        final float[] left;
        final float[] right;

        StereoPcm(float[] l, float[] r) {
            this.left = l;
            this.right = r;
        }
    }

    private static StereoPcm parseWavStereo(byte[] wav) throws IOException {
        if (wav.length < 44) throw new IOException("Invalid WAV length");
        ByteBuffer bb = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
        int channels = 2;
        int bitsPerSample = 16;
        int pos = 12;
        int dataOffset = -1;
        int dataSize = 0;

        while (pos + 8 <= wav.length) {
            int chunkId = bb.getInt(pos);
            int chunkSize = bb.getInt(pos + 4);
            pos += 8;
            if (chunkId == 0x20746d66) { // "fmt "
                channels = bb.getShort(pos + 2) & 0xFFFF;
                bitsPerSample = bb.getShort(pos + 14) & 0xFFFF;
            } else if (chunkId == 0x61746164) { // "data"
                dataOffset = pos;
                dataSize = Math.min(chunkSize, wav.length - pos);
                break;
            }
            pos += chunkSize + (chunkSize & 1);
        }

        if (dataOffset < 0 || bitsPerSample != 16) {
            throw new IOException("Unsupported WAV encoding");
        }
        int bytesPerFrame = channels * 2;
        int frames = dataSize / bytesPerFrame;
        float[] left = new float[frames];
        float[] right = new float[frames];
        for (int i = 0; i < frames; i++) {
            int off = dataOffset + i * bytesPerFrame;
            left[i] = bb.getShort(off) / 32768.0f;
            right[i] = channels > 1 ? bb.getShort(off + 2) / 32768.0f : left[i];
        }
        return new StereoPcm(left, right);
    }

    private static byte[] encodeStereoWav16(float[] left, float[] right, int sampleRate) throws IOException {
        int frames = left.length;
        int dataBytes = frames * 4;
        ByteBuffer bb = ByteBuffer.allocate(44 + dataBytes).order(ByteOrder.LITTLE_ENDIAN);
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
        for (int i = 0; i < frames; i++) {
            float l = Math.max(-1.0f, Math.min(1.0f, left[i]));
            float r = Math.max(-1.0f, Math.min(1.0f, right[i]));
            bb.putShort((short) Math.round(l * 32767.0f));
            bb.putShort((short) Math.round(r * 32767.0f));
        }
        return bb.array();
    }
}
