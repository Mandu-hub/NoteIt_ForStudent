package com.noteit.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcelable;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;

/**
 * NoteIt — 네이티브 껍데기.
 * 화면(필기 엔진/UI)은 assets/www 의 웹 앱이 담당하고,
 * 이 클래스는 (1) 가상 https 주소로 앱 파일 제공, (2) 기기 내부 저장소 읽기/쓰기,
 * (3) 파일 선택기, (4) 내보내기/공유, (5) 백업/복원을 담당한다.
 */
public class MainActivity extends Activity {

    static final String HOST = "noteit.app";
    static final String ORIGIN = "https://" + HOST;

    private static final int REQ_PICK = 4101;
    private static final int REQ_RESTORE = 4102;

    private WebView web;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();

    private File dataDir;
    private String pendingPickCb;
    private String pendingRestoreCb;
    private boolean pageReady = false;
    private JSONArray pendingExternal = null;
    private final Map<String, File> exports = new HashMap<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        installCrashLogger();
        dataDir = new File(getFilesDir(), "data");
        //noinspection ResultOfMethodCallIgnored
        dataDir.mkdirs();

        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#F3F1EC"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setLayerType(View.LAYER_TYPE_HARDWARE, null);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(true);
        s.setCacheMode(WebSettings.LOAD_NO_CACHE);

        web.addJavascriptInterface(new Bridge(), "NoteItNative");
        web.setWebViewClient(new LocalClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage m) {
                android.util.Log.d("NoteIt", m.message() + " @" + m.sourceId() + ":" + m.lineNumber());
                return true;
            }
        });

        setContentView(web);
        // 시스템 바 꾸미기는 화면(setContentView)을 붙인 뒤에 해야 한다 (전에 하면 튕김)
        try {
            Window w = getWindow();
            w.setStatusBarColor(Color.parseColor("#F3F1EC"));
            w.setNavigationBarColor(Color.parseColor("#F3F1EC"));
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController c = w.getInsetsController();
                if (c != null) {
                    c.setSystemBarsAppearance(
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS,
                            WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
                }
            } else {
                w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            }
        } catch (Throwable ignored) {
        }
        handleIncoming(getIntent());
        web.loadUrl(ORIGIN + "/index.html");
        showLastCrash();
    }

    // ───────────────────────── 오류 기록 ─────────────────────────

    private void installCrashLogger() {
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try {
                java.io.StringWriter sw = new java.io.StringWriter();
                e.printStackTrace(new java.io.PrintWriter(sw));
                writeCrash("앱 오류 (" + t.getName() + ")\n" + sw);
            } catch (Throwable ignored) {
            }
            if (prev != null) prev.uncaughtException(t, e);
        });
    }

    private void writeCrash(String text) {
        try (FileOutputStream out = new FileOutputStream(new File(getFilesDir(), "crash.txt"))) {
            String head = "Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") / " + Build.MANUFACTURER + " " + Build.MODEL + "\n";
            out.write((head + text).getBytes(StandardCharsets.UTF_8));
        } catch (Throwable ignored) {
        }
    }

    /** 지난번에 튕겼다면 오류 내용을 보여주고 복사할 수 있게 한다 */
    private void showLastCrash() {
        File f = new File(getFilesDir(), "crash.txt");
        if (!f.isFile()) return;
        String text;
        try (FileInputStream in = new FileInputStream(f)) {
            text = new String(readAll(in), StandardCharsets.UTF_8);
        } catch (IOException e) {
            text = "(오류 기록을 읽지 못함)";
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
        if (text.length() > 6000) text = text.substring(0, 6000);
        final String msg = text;
        android.widget.TextView tv = new android.widget.TextView(this);
        tv.setText(msg);
        tv.setTextIsSelectable(true);
        tv.setTextSize(12);
        tv.setPadding(40, 24, 40, 24);
        android.widget.ScrollView sv = new android.widget.ScrollView(this);
        sv.addView(tv);
        new android.app.AlertDialog.Builder(this)
                .setTitle("지난번에 앱이 꺼졌어요")
                .setView(sv)
                .setPositiveButton("오류 내용 복사", (d, w) -> {
                    android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                    if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("NoteIt 오류", msg));
                    android.widget.Toast.makeText(this, "복사했어요. 그대로 붙여넣어 보내 주세요", android.widget.Toast.LENGTH_LONG).show();
                })
                .setNegativeButton("닫기", null)
                .show();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleIncoming(intent);
    }

    @Override
    protected void onPause() {
        super.onPause();
        // 앱이 백그라운드로 갈 때 웹 앱에 즉시 저장하라고 알림
        if (web != null) web.evaluateJavascript("window.NoteIt && NoteIt.flushSave && NoteIt.flushSave()", null);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.NoteIt && NoteIt.onBack) ? NoteIt.onBack() : false", value -> {
            if (!"true".equals(value)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.destroy();
            web = null;
        }
        io.shutdown();
        super.onDestroy();
    }

    // ───────────────────────── 가상 서버 ─────────────────────────

    public class LocalClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;
            String path = u.getPath();
            if (path == null || path.equals("/")) path = "/index.html";
            try {
                if (path.startsWith("/data/")) {
                    File f = safeFile(path.substring(6));
                    if (f == null || !f.isFile()) return notFound();
                    return ok(mimeOf(path), new FileInputStream(f), true);
                }
                InputStream in = getAssets().open("www" + path, AssetManager.ACCESS_STREAMING);
                return ok(mimeOf(path), in, false);
            } catch (Exception e) {
                return notFound();
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, u));
            } catch (Exception ignored) {
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            pageReady = true;
        }

        @Override
        public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
            writeCrash("화면 엔진 종료 (메모리 부족=" + !detail.didCrash() + ")");
            if (web != null) {
                ((android.view.ViewGroup) web.getParent()).removeView(web);
                web.destroy();
                web = null;
            }
            recreate();
            return true;
        }
    }

    private WebResourceResponse ok(String mime, InputStream in, boolean noCache) {
        Map<String, String> h = new HashMap<>();
        h.put("Access-Control-Allow-Origin", ORIGIN);
        h.put("Cache-Control", noCache ? "no-store" : "no-cache");
        String enc = (mime.startsWith("text/") || mime.contains("javascript") || mime.contains("json")) ? "utf-8" : null;
        return new WebResourceResponse(mime, enc, 200, "OK", h, in);
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(),
                new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeOf(String p) {
        String l = p.toLowerCase(Locale.ROOT);
        if (l.endsWith(".html")) return "text/html";
        if (l.endsWith(".js") || l.endsWith(".mjs")) return "text/javascript";
        if (l.endsWith(".css")) return "text/css";
        if (l.endsWith(".json")) return "application/json";
        if (l.endsWith(".svg")) return "image/svg+xml";
        if (l.endsWith(".png")) return "image/png";
        if (l.endsWith(".jpg") || l.endsWith(".jpeg")) return "image/jpeg";
        if (l.endsWith(".webp")) return "image/webp";
        if (l.endsWith(".gif")) return "image/gif";
        if (l.endsWith(".heic")) return "image/heic";
        if (l.endsWith(".pdf")) return "application/pdf";
        if (l.endsWith(".woff2")) return "font/woff2";
        if (l.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }

    /** data 폴더 밖으로 나가는 경로(../)를 막는다. */
    private File safeFile(String rel) {
        if (rel == null) return null;
        try {
            File f = new File(dataDir, rel).getCanonicalFile();
            String root = dataDir.getCanonicalPath();
            if (!f.getPath().equals(root) && !f.getPath().startsWith(root + File.separator)) return null;
            return f;
        } catch (IOException e) {
            return null;
        }
    }

    private void callJs(String cbId, Object payload) {
        final String js = "window.__nativeCb && __nativeCb(" + JSONObject.quote(cbId) + "," +
                (payload == null ? "null" : payload.toString()) + ")";
        ui.post(() -> {
            if (web != null) web.evaluateJavascript(js, null);
        });
    }

    // ───────────────────────── JS 브리지 ─────────────────────────

    public class Bridge {
        @JavascriptInterface
        public String readText(String rel) {
            File f = safeFile(rel);
            if (f == null || !f.isFile()) return null;
            try (FileInputStream in = new FileInputStream(f)) {
                byte[] b = readAll(in);
                return new String(b, StandardCharsets.UTF_8);
            } catch (IOException e) {
                return null;
            }
        }

        /** 원자적 저장: 임시 파일에 다 쓴 뒤 교체 → 저장 중 앱이 꺼져도 노트가 깨지지 않음 */
        @JavascriptInterface
        public boolean writeText(String rel, String content) {
            return writeBytes(rel, content.getBytes(StandardCharsets.UTF_8));
        }

        @JavascriptInterface
        public boolean writeBase64(String rel, String b64) {
            try {
                return writeBytes(rel, Base64.decode(b64, Base64.DEFAULT));
            } catch (IllegalArgumentException e) {
                return false;
            }
        }

        @JavascriptInterface
        public String list(String relDir) {
            JSONArray arr = new JSONArray();
            File d = safeFile(relDir);
            if (d != null && d.isDirectory()) {
                File[] fs = d.listFiles();
                if (fs != null) for (File f : fs) arr.put(f.getName());
            }
            return arr.toString();
        }

        @JavascriptInterface
        public boolean remove(String rel) {
            File f = safeFile(rel);
            if (f == null || f.equals(dataDir)) return false;
            return deleteRecursive(f);
        }

        @JavascriptInterface
        public boolean copy(String fromRel, String toRel) {
            File a = safeFile(fromRel), b = safeFile(toRel);
            if (a == null || b == null || !a.isFile()) return false;
            try (FileInputStream in = new FileInputStream(a)) {
                return writeBytes(toRel, readAll(in));
            } catch (IOException e) {
                return false;
            }
        }

        @JavascriptInterface
        public String storageInfo() {
            try {
                JSONObject o = new JSONObject();
                o.put("used", dirSize(dataDir));
                o.put("free", dataDir.getUsableSpace());
                return o.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public String takeExternal() {
            if (pendingExternal == null) return "[]";
            String s = pendingExternal.toString();
            pendingExternal = null;
            return s;
        }

        /** kind: image | pdf | any */
        @JavascriptInterface
        public void pick(String kind, boolean multiple, String cbId) {
            ui.post(() -> {
                pendingPickCb = cbId;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                if ("image".equals(kind)) {
                    i.setType("image/*");
                } else if ("pdf".equals(kind)) {
                    i.setType("application/pdf");
                } else {
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/pdf", "image/*"});
                }
                i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
                try {
                    startActivityForResult(i, REQ_PICK);
                } catch (Exception e) {
                    callJs(cbId, "[]");
                }
            });
        }

        // 큰 파일(PDF 내보내기 등)은 조각으로 나눠 전달받는다
        @JavascriptInterface
        public String beginExport(String name) {
            String token = UUID.randomUUID().toString();
            File dir = new File(getCacheDir(), "export");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            File f = new File(dir, token);
            //noinspection ResultOfMethodCallIgnored
            f.delete();
            exports.put(token, f);
            return token;
        }

        @JavascriptInterface
        public boolean appendExport(String token, String b64) {
            File f = exports.get(token);
            if (f == null) return false;
            try (FileOutputStream out = new FileOutputStream(f, true)) {
                out.write(Base64.decode(b64, Base64.DEFAULT));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** 다운로드/NoteIt 폴더에 저장 (share=true면 저장 후 공유 창) */
        @JavascriptInterface
        public void finishExport(String token, String name, String mime, boolean share, String cbId) {
            final File f = exports.remove(token);
            io.execute(() -> {
                JSONObject r = new JSONObject();
                try {
                    if (f == null || !f.isFile()) throw new IOException("no data");
                    Uri uri = saveToDownloads(f, name, mime);
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                    r.put("ok", true);
                    r.put("where", "다운로드/NoteIt/" + name);
                    if (share) {
                        ui.post(() -> {
                            Intent send = new Intent(Intent.ACTION_SEND);
                            send.setType(mime);
                            send.putExtra(Intent.EXTRA_STREAM, uri);
                            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            try {
                                startActivity(Intent.createChooser(send, "공유하기"));
                            } catch (Exception ignored) {
                            }
                        });
                    }
                } catch (Exception e) {
                    try {
                        r.put("ok", false);
                        r.put("error", String.valueOf(e.getMessage()));
                    } catch (Exception ignored) {
                    }
                }
                callJs(cbId, r);
            });
        }

        /** 모든 노트를 zip 하나로 백업 → 다운로드/NoteIt */
        @JavascriptInterface
        public void backup(String cbId) {
            io.execute(() -> {
                JSONObject r = new JSONObject();
                try {
                    File tmp = new File(getCacheDir(), "backup.zip");
                    try (ZipOutputStream zo = new ZipOutputStream(new FileOutputStream(tmp))) {
                        zipDir(dataDir, "", zo);
                    }
                    String name = "NoteIt-백업-" + new SimpleDateFormat("yyyyMMdd-HHmm", Locale.KOREA).format(new Date()) + ".zip";
                    saveToDownloads(tmp, name, "application/zip");
                    //noinspection ResultOfMethodCallIgnored
                    tmp.delete();
                    r.put("ok", true);
                    r.put("where", "다운로드/NoteIt/" + name);
                } catch (Exception e) {
                    try {
                        r.put("ok", false);
                        r.put("error", String.valueOf(e.getMessage()));
                    } catch (Exception ignored) {
                    }
                }
                callJs(cbId, r);
            });
        }

        @JavascriptInterface
        public void restore(String cbId) {
            ui.post(() -> {
                pendingRestoreCb = cbId;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/zip", "application/x-zip-compressed", "application/octet-stream"});
                try {
                    startActivityForResult(i, REQ_RESTORE);
                } catch (Exception e) {
                    callJs(cbId, "{\"ok\":false}");
                }
            });
        }

        @JavascriptInterface
        public void setFullscreen(boolean on) {
            ui.post(() -> applyFullscreen(on));
        }

        @JavascriptInterface
        public void keepScreenOn(boolean on) {
            ui.post(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void setBarColor(String hex) {
            ui.post(() -> {
                try {
                    int c = Color.parseColor(hex);
                    getWindow().setStatusBarColor(c);
                    getWindow().setNavigationBarColor(c);
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public String version() {
            return "1.0.0";
        }
    }

    // ───────────────────────── 결과 처리 ─────────────────────────

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_PICK) {
            final String cb = pendingPickCb;
            pendingPickCb = null;
            if (cb == null) return;
            final List<Uri> uris = new ArrayList<>();
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    for (int i = 0; i < clip.getItemCount(); i++) uris.add(clip.getItemAt(i).getUri());
                } else if (data.getData() != null) {
                    uris.add(data.getData());
                }
            }
            io.execute(() -> callJs(cb, importUris(uris)));
        } else if (requestCode == REQ_RESTORE) {
            final String cb = pendingRestoreCb;
            pendingRestoreCb = null;
            if (cb == null) return;
            final Uri uri = (resultCode == RESULT_OK && data != null) ? data.getData() : null;
            io.execute(() -> {
                JSONObject r = new JSONObject();
                try {
                    if (uri == null) throw new IOException("cancel");
                    int n = unzipInto(uri);
                    r.put("ok", n > 0);
                    r.put("files", n);
                } catch (Exception e) {
                    try {
                        r.put("ok", false);
                        r.put("error", String.valueOf(e.getMessage()));
                    } catch (Exception ignored) {
                    }
                }
                callJs(cb, r);
            });
        }
    }

    private void handleIncoming(Intent intent) {
        if (intent == null) return;
        final List<Uri> uris = new ArrayList<>();
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            uris.add(intent.getData());
        } else if (Intent.ACTION_SEND.equals(action)) {
            Parcelable p = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (p instanceof Uri) uris.add((Uri) p);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Parcelable> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) for (Parcelable p : list) if (p instanceof Uri) uris.add((Uri) p);
        }
        if (uris.isEmpty()) return;
        io.execute(() -> {
            JSONArray arr = importUris(uris);
            ui.post(() -> {
                if (pageReady && web != null) {
                    web.evaluateJavascript("window.NoteIt && NoteIt.onExternalFiles(" + arr + ")", null);
                } else {
                    pendingExternal = arr;
                }
            });
        });
    }

    /** 선택한 파일들을 앱 내부(blobs)로 복사 — 원본이 지워져도 노트는 유지된다 */
    private JSONArray importUris(List<Uri> uris) {
        JSONArray arr = new JSONArray();
        ContentResolver cr = getContentResolver();
        File blobs = new File(dataDir, "blobs");
        //noinspection ResultOfMethodCallIgnored
        blobs.mkdirs();
        for (Uri uri : uris) {
            try {
                String mime = cr.getType(uri);
                String name = displayName(uri);
                if (mime == null) mime = mimeOf(name == null ? "" : name);
                String ext = mime.equals("application/pdf") ? ".pdf"
                        : mime.equals("image/png") ? ".png"
                        : mime.equals("image/webp") ? ".webp"
                        : mime.equals("image/gif") ? ".gif"
                        : mime.startsWith("image/") ? ".jpg" : ".bin";
                String id = UUID.randomUUID().toString().replace("-", "") + ext;
                File out = new File(blobs, id);
                try (InputStream in = cr.openInputStream(uri); OutputStream os = new FileOutputStream(out)) {
                    if (in == null) continue;
                    byte[] buf = new byte[1 << 16];
                    int n;
                    while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
                }
                JSONObject o = new JSONObject();
                o.put("path", "blobs/" + id);
                o.put("name", name == null ? id : name);
                o.put("mime", mime);
                o.put("size", out.length());
                arr.put(o);
            } catch (Exception ignored) {
            }
        }
        return arr;
    }

    private String displayName(Uri uri) {
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Exception ignored) {
        }
        return uri.getLastPathSegment();
    }

    private Uri saveToDownloads(File src, String name, String mime) throws IOException {
        ContentResolver cr = getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/NoteIt");
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IOException("저장 위치를 만들 수 없습니다");
        try (OutputStream os = cr.openOutputStream(uri); InputStream in = new FileInputStream(src)) {
            if (os == null) throw new IOException("저장 실패");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) os.write(buf, 0, n);
        }
        v.clear();
        v.put(MediaStore.MediaColumns.IS_PENDING, 0);
        cr.update(uri, v, null, null);
        return uri;
    }

    private void applyFullscreen(boolean on) {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController c = w.getInsetsController();
            if (c == null) return;
            if (on) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                c.show(WindowInsets.Type.systemBars());
            }
        } else {
            int flags = on ? (View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY)
                    : (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            w.getDecorView().setSystemUiVisibility(flags);
        }
    }

    // ───────────────────────── 파일 유틸 ─────────────────────────

    private boolean writeBytes(String rel, byte[] bytes) {
        File f = safeFile(rel);
        if (f == null) return false;
        File parent = f.getParentFile();
        if (parent != null) //noinspection ResultOfMethodCallIgnored
            parent.mkdirs();
        File tmp = new File(f.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(bytes);
            out.getFD().sync();
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            tmp.delete();
            return false;
        }
        if (f.exists()) {
            File bak = new File(f.getPath() + ".bak");
            //noinspection ResultOfMethodCallIgnored
            bak.delete();
            //noinspection ResultOfMethodCallIgnored
            f.renameTo(bak);
        }
        boolean ok = tmp.renameTo(f);
        if (ok) //noinspection ResultOfMethodCallIgnored
            new File(f.getPath() + ".bak").delete();
        return ok;
    }

    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[1 << 16];
        int n;
        while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
        return bo.toByteArray();
    }

    private static boolean deleteRecursive(File f) {
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursive(k);
        }
        return f.delete() || !f.exists();
    }

    private static long dirSize(File f) {
        if (f.isFile()) return f.length();
        long s = 0;
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) s += dirSize(k);
        return s;
    }

    private static void zipDir(File dir, String prefix, ZipOutputStream zo) throws IOException {
        File[] kids = dir.listFiles();
        if (kids == null) return;
        byte[] buf = new byte[1 << 16];
        for (File k : kids) {
            String name = prefix + k.getName();
            if (k.isDirectory()) {
                zipDir(k, name + "/", zo);
            } else if (!name.endsWith(".tmp")) {
                zo.putNextEntry(new ZipEntry(name));
                try (FileInputStream in = new FileInputStream(k)) {
                    int n;
                    while ((n = in.read(buf)) > 0) zo.write(buf, 0, n);
                }
                zo.closeEntry();
            }
        }
    }

    /** 백업 zip 복원. 기존 노트는 지우지 않고 합친다. index.json 은 index-restored.json 으로 받아 웹 앱이 병합. */
    private int unzipInto(Uri uri) throws IOException {
        int count = 0;
        byte[] buf = new byte[1 << 16];
        try (InputStream raw = getContentResolver().openInputStream(uri);
             ZipInputStream zi = new ZipInputStream(raw)) {
            ZipEntry e;
            while ((e = zi.getNextEntry()) != null) {
                if (e.isDirectory()) continue;
                String name = e.getName();
                if (name.equals("index.json")) name = "index-restored.json";
                File out = safeFile(name);
                if (out == null) continue; // zip-slip 방지
                File parent = out.getParentFile();
                if (parent != null) //noinspection ResultOfMethodCallIgnored
                    parent.mkdirs();
                try (FileOutputStream os = new FileOutputStream(out)) {
                    int n;
                    while ((n = zi.read(buf)) > 0) os.write(buf, 0, n);
                }
                count++;
            }
        }
        return count;
    }
}
