package com.musimix.studio;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "MusiMixNative")
public class MusiMixOnnxPlugin extends Plugin {
    private static final String MODEL_ASSET_PATH = "models/htdemucs_6s_core.onnx";
    private static final String PREFS_NAME = "musimix_prefs";
    private static final String KEY_SERVER_URL = "server_url";

    private static volatile MusiMixOnnxPlugin activeInstance;
    private static volatile PluginCall activeSeparationCall;

    private static final Object SHARE_LOCK = new Object();
    private static volatile String pendingSharedUrl;
    private static volatile File pendingSharedAudioFile;
    private static volatile String pendingSharedFileName;
    private static volatile String pendingSharedMimeType;

    private BroadcastReceiver serviceReceiver;

    @Override
    public void load() {
        activeInstance = this;
        IntentFilter filter = new IntentFilter();
        filter.addAction(MusiMixSeparationService.ACTION_PROGRESS);
        filter.addAction(MusiMixSeparationService.ACTION_COMPLETE);
        filter.addAction(MusiMixSeparationService.ACTION_ERROR);

        serviceReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null) return;
                String action = intent.getAction();
                if (MusiMixSeparationService.ACTION_PROGRESS.equals(action)) {
                    String stage = intent.getStringExtra(MusiMixSeparationService.EXTRA_STAGE);
                    int progress = intent.getIntExtra(MusiMixSeparationService.EXTRA_PROGRESS, 0);
                    JSObject data = new JSObject();
                    data.put("stage", stage != null ? stage : "Separating stems...");
                    data.put("progress", progress);
                    notifyListeners("musimixProgress", data);
                } else if (MusiMixSeparationService.ACTION_COMPLETE.equals(action)) {
                    PluginCall call = activeSeparationCall;
                    activeSeparationCall = null;
                    if (call != null) {
                        try {
                            String json = intent.getStringExtra(MusiMixSeparationService.EXTRA_RESULT_JSON);
                            call.resolve(new JSObject(json != null ? json : "{}"));
                        } catch (Exception e) {
                            call.reject("Invalid AI result payload: " + e.getMessage());
                        }
                    }
                } else if (MusiMixSeparationService.ACTION_ERROR.equals(action)) {
                    PluginCall call = activeSeparationCall;
                    activeSeparationCall = null;
                    if (call != null) {
                        String msg = intent.getStringExtra(MusiMixSeparationService.EXTRA_ERROR);
                        call.reject(msg != null ? msg : "Background AI separation failed");
                    }
                }
            }
        };

        ContextCompat.registerReceiver(
            getContext(),
            serviceReceiver,
            filter,
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
    }

    @Override
    protected void handleOnDestroy() {
        if (serviceReceiver != null) {
            try {
                getContext().unregisterReceiver(serviceReceiver);
            } catch (Exception ignored) {}
            serviceReceiver = null;
        }
        activeInstance = null;
        super.handleOnDestroy();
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
            JSObject ret = new JSObject();
            ret.put("hasShare", true);
            ret.put("kind", "audio");
            ret.put("filePath", audioFile.getAbsolutePath());
            ret.put("fileName", fileName != null ? fileName : "shared_audio.mp3");
            ret.put("mimeType", mimeType != null ? mimeType : "audio/mpeg");
            call.resolve(ret);
            return;
        }
        JSObject ret = new JSObject();
        ret.put("hasShare", false);
        call.resolve(ret);
    }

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
        boolean hasAsset;
        try (InputStream ignored = getContext().getAssets().open(MODEL_ASSET_PATH)) {
            hasAsset = true;
        } catch (IOException e) {
            hasAsset = false;
        }
        JSObject ret = new JSObject();
        ret.put("available", true);
        ret.put("modelLoaded", hasAsset);
        call.resolve(ret);
    }

    @PluginMethod
    public void beginAudioUpload(PluginCall call) {
        String jobId = call.getString("jobId", "offline");
        int totalFrames = call.getInt("totalFrames", 0);
        int sampleRate = call.getInt("sampleRate", 44100);
        File file = new File(getContext().getCacheDir(), "input_" + jobId + ".wav");
        int dataBytes = Math.max(0, totalFrames) * 4;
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
        try (FileOutputStream fos = new FileOutputStream(file, false)) {
            fos.write(bb.array());
            JSObject ret = new JSObject();
            ret.put("path", file.getAbsolutePath());
            call.resolve(ret);
        } catch (IOException e) {
            call.reject("Failed creating input WAV file: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void appendAudioChunk(PluginCall call) {
        String jobId = call.getString("jobId", "offline");
        String b64 = call.getString("base64");
        if (b64 == null || b64.isEmpty()) {
            call.resolve();
            return;
        }
        File file = new File(getContext().getCacheDir(), "input_" + jobId + ".wav");
        try (FileOutputStream fos = new FileOutputStream(file, true)) {
            byte[] chunk = Base64.decode(b64, Base64.DEFAULT);
            fos.write(chunk);
            call.resolve();
        } catch (IOException e) {
            call.reject("Failed appending WAV chunk: " + e.getMessage(), e);
        }
    }

    @PluginMethod
    public void separateAudioFile(PluginCall call) {
        String inputPath = call.getString("inputPath");
        String jobId = call.getString("jobId", "offline-native");
        if (inputPath == null || inputPath.isEmpty()) {
            call.reject("Missing inputPath");
            return;
        }
        if (activeSeparationCall != null) {
            call.reject("Another separation is already running in the background");
            return;
        }
        activeSeparationCall = call;
        Intent svc = new Intent(getContext(), MusiMixSeparationService.class);
        svc.putExtra(MusiMixSeparationService.EXTRA_INPUT_PATH, inputPath);
        svc.putExtra(MusiMixSeparationService.EXTRA_JOB_ID, jobId);
        ContextCompat.startForegroundService(getContext(), svc);
    }

    @PluginMethod
    public void deleteNativeJob(PluginCall call) {
        String jobId = call.getString("jobId");
        if (jobId != null && !jobId.isEmpty()) {
            File dir = new File(new File(getContext().getFilesDir(), "musimix_stems"), jobId);
            deleteRecursive(dir);
            File inputTmp = new File(getContext().getCacheDir(), "input_" + jobId + ".wav");
            if (inputTmp.exists()) inputTmp.delete();
        }
        call.resolve();
    }

    @PluginMethod
    public void deleteCacheFile(PluginCall call) {
        String filePath = call.getString("filePath");
        if (filePath != null && !filePath.isEmpty()) {
            File f = new File(filePath);
            if (f.exists() && f.getAbsolutePath().startsWith(getContext().getCacheDir().getAbsolutePath())) {
                f.delete();
            }
        }
        call.resolve();
    }

    private static void deleteRecursive(File f) {
        if (f == null || !f.exists()) return;
        File[] children = f.listFiles();
        if (children != null) {
            for (File c : children) {
                deleteRecursive(c);
            }
        }
        f.delete();
    }
}
