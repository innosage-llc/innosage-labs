package co.innosage.recorderprobe;

import android.system.ErrnoException;
import android.system.Os;
import java.io.File;
import java.io.IOException;

public final class ImportFiles {
  private ImportFiles() {}

  public static void publish(File documents, String id) throws IOException, ErrnoException {
    if (!id.matches("Import-[0-9]+-[a-f0-9-]+\\.m4a")) throw new IOException("Invalid recording ID");
    File library = new File(documents, "recordings");
    File stage = new File(documents, ".recorder-imports");
    File audio = new File(stage, id + ".pending");
    File stagedLabel = new File(stage, id + ".name");
    File label = new File(library, id + ".name");
    File target = new File(library, id);
    if (!audio.isFile() || !stagedLabel.isFile()) throw new IOException("Incomplete staged recording");
    // createNewFile uses O_EXCL. Android's application sandbox permits creating
    // a file and renaming within private storage, including on API 24.
    if (!label.createNewFile()) throw new IOException("Recording ID already reserved");
    try {
      if (target.exists()) throw new IOException("Recording ID already exists");
      Os.rename(stagedLabel.getPath(), label.getPath());
      // Both directories belong to Recorder on the same filesystem. This final
      // rename commits the audio and consumes its staging name in one operation.
      Os.rename(audio.getPath(), target.getPath());
    } catch (IOException | ErrnoException error) {
      Os.remove(label.getPath());
      throw error;
    }
  }
}
