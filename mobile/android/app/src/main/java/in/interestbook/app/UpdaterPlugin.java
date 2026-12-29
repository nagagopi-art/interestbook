package in.interestbook.app;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Downloads a new version and opens Android's install screen, only when the user asks for it.
 * Android itself refuses an APK that is not signed with the same key as this app.
 * The Play Store build does not have the install permission, so there the app never offers this.
 */
@CapacitorPlugin(name = "Updater")
public class UpdaterPlugin extends Plugin {

    private static final AtomicBoolean busy = new AtomicBoolean();

    @PluginMethod
    public void info(PluginCall call) {
        try {
            PackageInfo app = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), PackageManager.GET_PERMISSIONS);
            boolean canInstall = app.requestedPermissions != null && Arrays.asList(app.requestedPermissions).contains(Manifest.permission.REQUEST_INSTALL_PACKAGES);
            call.resolve(new JSObject().put("code", PackageInfoCompat.getLongVersionCode(app)).put("canInstall", canInstall));
        } catch (PackageManager.NameNotFoundException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void update(PluginCall call) {
        String url = call.getString("url", "");
        if (!busy.compareAndSet(false, true)) {
            call.reject("busy");
            return;
        }
        new Thread(() -> {
            try {
                File apk = download(url);
                PackageInfo found = getContext().getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (found == null || !found.packageName.equals(getContext().getPackageName())) throw new IOException("Not a complete app file");
                Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent install = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().runOnUiThread(() -> {
                    try {
                        getActivity().startActivity(install);
                        call.resolve();
                    } catch (RuntimeException e) {
                        call.reject(e.getMessage());
                    }
                });
            } catch (IOException | RuntimeException e) {
                call.reject(String.valueOf(e.getMessage()));
            } finally {
                busy.set(false);
            }
        }).start();
    }

    private File download(String url) throws IOException {
        File apk = new File(getContext().getCacheDir(), "update.apk");
        HttpURLConnection http = (HttpURLConnection) new URL(url).openConnection();
        http.setConnectTimeout(60000);
        http.setReadTimeout(60000);
        try {
            if (http.getResponseCode() != 200) throw new IOException("Server answered " + http.getResponseCode());
            long size = http.getContentLengthLong(), done = 0;
            int shown = -1;
            try (InputStream in = http.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                byte[] part = new byte[32768];
                for (int n; (n = in.read(part)) > 0; ) {
                    out.write(part, 0, n);
                    done += n;
                    int percent = size > 0 ? (int) (done * 100 / size) : 0;
                    if (percent != shown) notifyListeners("progress", new JSObject().put("percent", shown = percent));
                }
            }
            if (size > 0 && done != size) throw new IOException("The download stopped early");
            return apk;
        } finally {
            http.disconnect();
        }
    }
}
