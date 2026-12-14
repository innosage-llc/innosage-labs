package co.innosage.labs.importfixture;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.security.MessageDigest;
import java.util.Arrays;

// Installed only on the gate emulator. The OS verifies this test APK's signature
// against the app. It needs no permissions or product-side test switches.
public class StorageFixture extends Instrumentation {
  public void onCreate(Bundle args) {
    super.onCreate(args);
    Bundle result = new Bundle();
    try {
      File dir = new File(getTargetContext().getFilesDir(), "recordings");
      byte[] sentinel = "Library Import storage fixture".getBytes("UTF-8");
      switch (args.getString("mode", "")) {
        case "block":
          if (dir.isDirectory() && dir.list().length == 0 && !dir.delete()) throw new Exception("Fixture directory busy");
          if (!dir.createNewFile()) throw new Exception("Expected fresh Library");
          try (FileOutputStream out = new FileOutputStream(dir)) { out.write(sentinel); }
          break;
        case "unblock":
          if (!dir.isFile() || dir.length() != sentinel.length ||
              !Arrays.equals(java.nio.file.Files.readAllBytes(dir.toPath()), sentinel) || !dir.delete())
            throw new Exception("Unexpected fixture state");
          break;
        case "movieProof":
        case "inspect":
          File[] files = dir.listFiles();
          if (files != null) {
            result.putString("count", Integer.toString(files.length));
            long proofBytes = 0;
            for (File file : files) {
              if (!file.getName().endsWith(".m4a")) continue;
              File timing = new File(dir, file.getName() + ".subtitle-offset-ms");
              if (timing.isFile()) {
                String name = new String(java.nio.file.Files.readAllBytes(new File(dir, file.getName() + ".name").toPath()), "UTF-8");
                if (file.length() == 0) throw new Exception("Empty movie derivative");
                result.putString(name.split("[.]")[0], new String(java.nio.file.Files.readAllBytes(timing.toPath()), "UTF-8"));
                // Only four small, named gate fixtures. Never return the rest
                // of the Library, and bound the test-only Binder response.
                if ("movieProof".equals(args.getString("mode")) &&
                    name.matches("Labs146Movie[.]mov|Labs146(Head|Tail|Apple)[.]mp4")) {
                  proofBytes += file.length();
                  if (proofBytes > 256 * 1024) throw new Exception("Unexpected fixture size");
                  result.putString("raw" + name.split("[.]")[0], android.util.Base64.encodeToString(
                      java.nio.file.Files.readAllBytes(file.toPath()), android.util.Base64.NO_WRAP));
                }
                continue;
              }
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
