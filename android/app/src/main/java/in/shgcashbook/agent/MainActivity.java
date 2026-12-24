package in.shgcashbook.agent;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.webkit.WebViewAssetLoader;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/** Shows the cash book packed inside the app and gives it a camera, file picker, sharing and a save dialog. */
public class MainActivity extends ComponentActivity {
    private static final String HOST = WebViewAssetLoader.DEFAULT_DOMAIN;
    private static final String START = "https://" + HOST + "/assets/index.html";

    private WebView web;
    private ValueCallback<Uri[]> picking;
    private Uri cameraPhoto;
    private byte[] saving;

    private final ActivityResultLauncher<Intent> picker =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), this::picked);
    private final ActivityResultLauncher<Intent> saver =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), this::chosenPlace);

    @SuppressLint("SetJavaScriptEnabled") // the only pages that can load are the app's own
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        clear(photoFolder());
        clear(shareFolder());

        web = new WebView(this);
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(getColor(R.color.brand));
        frame.addView(web, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(frame);
        // Keep the page clear of the status bar, navigation bar and keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(frame, (v, insets) -> {
            Insets i = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        WebSettings set = web.getSettings();
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG); // never in the released app
        set.setJavaScriptEnabled(true);
        set.setDomStorageEnabled(true);
        set.setAllowFileAccess(false);
        set.setAllowContentAccess(false);
        set.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        set.setGeolocationEnabled(false);

        web.addJavascriptInterface(new Bridge(), "AndroidBridge");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Pickers());
        web.loadUrl(START);
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            ((ViewGroup) web.getParent()).removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    private final class Pages extends WebViewClient {
        private final WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(MainActivity.this))
                .build();

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return assets.shouldInterceptRequest(request.getUrl());
        }

        /** Only the app's own page opens here, so no other site can reach AndroidBridge. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if ("https".equals(url.getScheme()) && HOST.equals(url.getHost())) return false;
            if (request.isForMainFrame() && request.hasGesture()
                    && ("https".equals(url.getScheme()) || "mailto".equals(url.getScheme()))) {
                try {
                    startActivity(new Intent(
                            "mailto".equals(url.getScheme()) ? Intent.ACTION_SENDTO : Intent.ACTION_VIEW, url));
                } catch (ActivityNotFoundException e) {
                    say(R.string.no_app);
                }
            }
            return true;
        }

        /** The page process can be stopped when memory is short. Entries are saved, so start again. */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }
    }

    private final class Pickers extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            finishPicking(null);
            picking = callback;
            cameraPhoto = null;
            try {
                if (params.isCaptureEnabled()) {
                    picker.launch(cameraIntent());
                } else {
                    boolean images = params.getAcceptTypes().length > 0;
                    for (String type : params.getAcceptTypes()) images &= type.startsWith("image/");
                    // Backup files often have no recognised type on Android, so show every file for them.
                    Intent open = new Intent(Intent.ACTION_GET_CONTENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(images ? "image/*" : "*/*")
                            .putExtra(Intent.EXTRA_ALLOW_MULTIPLE,
                                    params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    picker.launch(open);
                }
            } catch (ActivityNotFoundException | IOException e) {
                say(params.isCaptureEnabled() ? R.string.no_camera : R.string.no_app);
                finishPicking(null);
            }
            return true;
        }
    }

    private File photoFolder() {
        return new File(getCacheDir(), "photos");
    }

    private File shareFolder() {
        return new File(getCacheDir(), "shared");
    }

    private void clear(File folder) {
        File[] old = folder.listFiles();
        if (old == null) return;
        for (File f : old) {
            if (!f.delete()) f.deleteOnExit();
        }
    }

    private Intent cameraIntent() throws IOException {
        File folder = photoFolder();
        if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("No room for a photo");
        cameraPhoto = FileProvider.getUriForFile(this, getPackageName() + ".photos",
                File.createTempFile("page", ".jpg", folder));
        Intent take = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                .putExtra(MediaStore.EXTRA_OUTPUT, cameraPhoto)
                .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        take.setClipData(ClipData.newRawUri("", cameraPhoto));
        return take;
    }

    private void picked(ActivityResult result) {
        if (result.getResultCode() != RESULT_OK) {
            finishPicking(null);
            return;
        }
        if (cameraPhoto != null) {
            finishPicking(new Uri[]{cameraPhoto});
            return;
        }
        Intent data = result.getData();
        ClipData many = data == null ? null : data.getClipData();
        if (many != null) {
            Uri[] all = new Uri[many.getItemCount()];
            for (int i = 0; i < all.length; i++) all[i] = many.getItemAt(i).getUri();
            finishPicking(all);
        } else {
            finishPicking(data == null || data.getData() == null ? null : new Uri[]{data.getData()});
        }
    }

    private void finishPicking(Uri[] files) {
        ValueCallback<Uri[]> waiting = picking;
        picking = null;
        if (waiting != null) waiting.onReceiveValue(files);
    }

    private void chosenPlace(ActivityResult result) {
        byte[] content = saving;
        saving = null;
        Uri place = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != RESULT_OK || place == null || content == null) {
            saved(false);
            return;
        }
        new Thread(() -> {
            boolean ok;
            try (OutputStream out = getContentResolver().openOutputStream(place, "wt")) {
                ok = out != null;
                if (ok) out.write(content);
            } catch (IOException | SecurityException e) {
                ok = false;
            }
            boolean done = ok;
            runOnUiThread(() -> saved(done));
        }).start();
    }

    private void saved(boolean ok) {
        if (web != null) web.evaluateJavascript("window.androidSaved && window.androidSaved(" + ok + ")", null);
    }

    private void say(int text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    /** Opens WhatsApp with the file, or WhatsApp Business, or the list of apps that can send it. */
    private void share(File file, String type) {
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".photos", file);
        for (String app : new String[]{"com.whatsapp", "com.whatsapp.w4b", null}) {
            Intent send = new Intent(Intent.ACTION_SEND)
                    .setType(type)
                    .putExtra(Intent.EXTRA_STREAM, uri)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            send.setClipData(ClipData.newRawUri("", uri));
            try {
                startActivity(app == null ? Intent.createChooser(send, getString(R.string.share)) : send.setPackage(app));
                saved(true);
                return;
            } catch (ActivityNotFoundException e) {
                // not on this phone: try the next one
            }
        }
        say(R.string.no_app);
        saved(false);
    }

    /** What the page may ask of the phone: three things, none of which reads anything. */
    private final class Bridge {
        @JavascriptInterface
        public String agentUrl() {
            return BuildConfig.AGENT_URL;
        }

        @JavascriptInterface
        public void shareFile(String name, String type, String base64) {
            byte[] content = Base64.decode(base64, Base64.DEFAULT);
            // Only a plain file name, so that nothing can be written outside the folder
            String plain = name.replaceAll("[^\\p{L}\\p{M}\\p{N}._ -]", "_").replaceAll("^\\.+", "_");
            File file = new File(shareFolder(), plain.isEmpty() ? "file" : plain);
            boolean ok = shareFolder().isDirectory() || shareFolder().mkdirs();
            if (ok) {
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(content);
                } catch (IOException e) {
                    ok = false;
                }
            }
            boolean ready = ok;
            runOnUiThread(() -> {
                if (ready) share(file, type.split(";")[0]);
                else saved(false);
            });
        }

        @JavascriptInterface
        public void saveFile(String name, String type, String base64) {
            byte[] content = Base64.decode(base64, Base64.DEFAULT);
            runOnUiThread(() -> {
                saving = content;
                try {
                    saver.launch(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                            .addCategory(Intent.CATEGORY_OPENABLE)
                            .setType(type.split(";")[0])
                            .putExtra(Intent.EXTRA_TITLE, name));
                } catch (ActivityNotFoundException e) {
                    saving = null;
                    say(R.string.no_app);
                    saved(false);
                }
            });
        }
    }
}
