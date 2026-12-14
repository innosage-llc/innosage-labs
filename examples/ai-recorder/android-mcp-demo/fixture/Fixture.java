import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.File;
import java.security.SecureRandom;
import javax.imageio.ImageIO;

/** Generates synthetic scenes offline. The answer is randomized and written only into pixels. */
public final class Fixture {
    static void label(Graphics2D g, String s, int x, int y, int size, int color) {
        g.setColor(new Color(color));
        g.setFont(new Font("SansSerif", Font.BOLD, size));
        g.drawString(s, x, y);
    }

    public static void main(String[] args) throws Exception {
        SecureRandom random = new SecureRandom();
        int selected = random.nextInt(2);
        int code = 10000 + random.nextInt(90000);
        for (int scene = 0; scene < 5; scene++) {
            BufferedImage b = new BufferedImage(640, 400, BufferedImage.TYPE_INT_RGB);
            Graphics2D g = b.createGraphics();
            g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            if (scene != 3) {
                g.setColor(new Color(0xf4f7fb)); g.fillRect(0, 0, 640, 400);
                label(g, "Invoice 42", 35, 70, 40, 0x162839);
                for (int j = 0; j < 2; j++) {
                    boolean tapped = scene == 1 && j == selected;
                    int left = 35 + 294 * j;
                    g.setColor(new Color(tapped ? 0x007664 : 0xdfe7f3));
                    g.fillRoundRect(left, 120, 272, 90, 18, 18);
                    label(g, j == 0 ? "Save draft" : "Submit", left + 17, 175, 31, tapped ? 0xffffff : 0x162839);
                    if (tapped) {
                        g.setColor(Color.WHITE); g.fillOval(left + 227, 155, 20, 20);
                        label(g, "Tapped the green button", 36, 285, 29, 0x007664);
                    }
                }
                if (scene == 2) {
                    label(g, "Session expired", 36, 285, 40, 0xa32131);
                    label(g, "Code: " + code, 36, 355, 47, 0xa32131);
                }
                if (scene == 4) label(g, "Back to review", 36, 290, 38, 0x344a65);
            }
            g.dispose();
            ImageIO.write(b, "png", new File(args[0], scene + ".png"));
        }
    }
}
