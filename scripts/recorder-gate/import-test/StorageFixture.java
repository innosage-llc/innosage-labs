package co.innosage.labs.importfixture;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import android.content.SharedPreferences;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ProxySelector;
import java.net.SocketAddress;
import java.net.URI;
import java.net.URL;
import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.io.File;
import java.io.FileInputStream;

import java.security.MessageDigest;
import android.os.FileObserver;

// Installed only on the gate emulator. The OS verifies this test APK's signature
// against the app. It needs no permissions or product-side test switches.
public class StorageFixture extends Instrumentation {
  private FileObserver stagedWrites;
  private FileObserver publishedLabels;

  private void observeStaging(File directory, File library, SharedPreferences counts) {
    publishedLabels = new FileObserver(library.getPath(), FileObserver.CREATE | FileObserver.DELETE) {
      @Override public void onEvent(int event, String name) {
        if (name == null || !name.endsWith(".m4a.name")) return;
        if (event == FileObserver.CREATE) counts.edit().putBoolean("publishedLabel", true).commit();
        if (event == FileObserver.DELETE) counts.edit().putBoolean("removedLabel", true).commit();
      }
    };
    publishedLabels.startWatching();
    stagedWrites = new FileObserver(directory.getPath(), FileObserver.CREATE | FileObserver.CLOSE_WRITE) {
      @Override public void onEvent(int event, String name) {
        if (name == null) return;
        if (event == FileObserver.CREATE && name.endsWith(".m4a.pending")) {
          String id = name.substring(0, name.length() - ".pending".length());
          if (new File(library, id).mkdir()) counts.edit().putString("collision", id).commit();
        }
        if (event != FileObserver.CLOSE_WRITE) return;
        if (name.endsWith(".name")) counts.edit().putBoolean("labelStaged", true).commit();
        if (name != null && name.endsWith(".pending")) counts.edit().putBoolean("audioStaged", true).commit();
      }
    };
    stagedWrites.startWatching();
  }

  // The app's HttpURLConnection and OkHttp transports use the process proxy
  // selector. Count HTTP(S) attempts before DNS and route them only to loopback.
  private void observeRequests(SharedPreferences counts, String okHttpClass) throws Exception {
    Proxy closed = new Proxy(Proxy.Type.HTTP, new InetSocketAddress("127.0.0.1", 9));
    ProxySelector.setDefault(new ProxySelector() {
      @Override public List<Proxy> select(URI uri) {
        if ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme())) {
          synchronized (counts) {
            String key = "library-control.invalid".equals(uri.getHost()) ? "controls" : "requests";
            counts.edit().putInt(key, counts.getInt(key, 0) + 1).commit();
            if ("api.openai.com".equalsIgnoreCase(uri.getHost()))
              android.util.Log.i("LibraryImportControl", "observed OpenAI verification host");
          }
          return Collections.singletonList(closed);
        }
        return Collections.singletonList(Proxy.NO_PROXY);
      }
      @Override public void connectFailed(URI uri, SocketAddress address, IOException failure) {}
    });
    int before = counts.getInt("controls", 0);
    java.net.HttpURLConnection probe = (java.net.HttpURLConnection)
        new URL("https://library-control.invalid/").openConnection();
    probe.setConnectTimeout(1000);
    try {
      probe.connect();
      throw new IllegalStateException("loopback rejection control unexpectedly connected");
    } catch (IOException expected) {
      if (counts.getInt("controls", 0) <= before) throw new IOException("proxy selector did not observe control", expected);
    } finally { probe.disconnect(); }
    // Expo fetch creates its OkHttp client lazily. Verify the client shipped in this
    // exact minified APK captured our selector. Its mapped class name comes from R8.
    Class<?> clientType = getTargetContext().getClassLoader().loadClass(okHttpClass);
    Object client = clientType.getConstructor().newInstance();
    int controls = counts.getInt("controls", 0);
    for (java.lang.reflect.Field field : clientType.getDeclaredFields()) {
      if (field.getType() != ProxySelector.class) continue;
      field.setAccessible(true);
      ProxySelector clientSelector = (ProxySelector) field.get(client);
      if (clientSelector != ProxySelector.getDefault()) throw new IOException("OkHttp bypassed observer");
      if (!clientSelector.select(URI.create("https://library-control.invalid/")).equals(Collections.singletonList(closed)))
        throw new IOException("OkHttp control escaped loopback");
    }
    if (counts.getInt("controls", 0) != controls + 1) throw new IOException("missing OkHttp control");
    if (!counts.edit().putInt("launches", counts.getInt("launches", 0) + 1).commit())
      throw new IOException("could not save launch observation");
  }

  public void onCreate(Bundle args) {
    super.onCreate(args);
    Bundle result = new Bundle();
    try {
      File dir = new File(getTargetContext().getFilesDir(), "recordings");
      File stage = new File(getTargetContext().getFilesDir(), ".recorder-imports");
      SharedPreferences counts = getTargetContext().getSharedPreferences("library_import_gate", 0);
      switch (args.getString("mode", "")) {
        case "observe":
          new Thread(() -> {
            try {
              observeRequests(counts, args.getString("okHttpClass"));
              if (counts.getBoolean("blockPromotion", false)) observeStaging(stage, dir, counts);
              android.util.Log.i("LibraryImportControl", "ready " + args.getString("run") + " pid=" + android.os.Process.myPid());
            } catch (Exception failure) {
              android.util.Log.e("LibraryImportControl", "probe failed", failure);
              finish(Activity.RESULT_CANCELED, new Bundle());
            }
          }, "library-http-control").start();
          // The shell starts MainActivity in this instrumented process.
          return;
        case "network":
          result.putString("launches", Integer.toString(counts.getInt("launches", 0)));
          result.putString("requests", Integer.toString(counts.getInt("requests", 0)));
          break;
        case "block":
          if (!dir.isDirectory() && !dir.mkdir()) throw new IOException("fixture directory unavailable");
          if (dir.list().length != 0 || (!stage.isDirectory() && !stage.mkdir()) || stage.list().length != 0)
            throw new IOException("expected an empty fixture Library and staging directory");
          // Reserve the final audio pathname as a fixture-owned empty directory
          // after staging starts. The sidecar publishes, then link(audio) gets EEXIST.
          counts.edit().putBoolean("blockPromotion", true).commit();
          break;
        case "unblock":
          String collision = counts.getString("collision", "");
          if (!collision.matches("Import-[0-9]+-[a-f0-9-]+\\.m4a")) throw new IOException("missing test collision");
          File reservation = new File(dir, collision);
          if (!counts.getBoolean("publishedLabel", false) || !counts.getBoolean("removedLabel", false) ||
              !counts.getBoolean("labelStaged", false) || !counts.getBoolean("audioStaged", false) ||
              !reservation.isDirectory() || !reservation.delete() || dir.list().length != 0 || stage.list().length != 0)
            throw new IOException("failed audio publication did not roll back the published sidecar and staged pair");
          counts.edit().remove("blockPromotion").commit();
          break;
        case "inspect":
          File[] files = dir.listFiles();
          if (files != null) {
            result.putString("count", Integer.toString(files.length));
            for (File file : files) {
              if (!file.getName().endsWith(".m4a")) continue;
              MessageDigest hash = MessageDigest.getInstance("SHA-256");
              try (FileInputStream in = new FileInputStream(file)) {
                byte[] block = new byte[8192];
                int n;
                while ((n = in.read(block)) != -1) hash.update(block, 0, n);
              }
              StringBuilder hex = new StringBuilder();
              for (byte b : hash.digest()) hex.append(String.format("%02x", b));
              result.putString("id", file.getName());
              result.putString("digest", hex.toString());
            }
          } else { result.putString("count", "0"); }
          break;
        default: throw new Exception("Unknown mode");
      }
      finish(Activity.RESULT_OK, result);
    } catch (Exception ex) {
      result.putString("failure", ex.toString());
      finish(Activity.RESULT_CANCELED, result);
    }
  }
}
