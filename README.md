# GIFT FACEMARK – Face Attendance (ESP32-CAM + OLED + phone)

![GIFT Vision](assets/logo.png)

```
ESP32-CAM  ──/capture──▶  Phone browser (face-api.js recognition + attendance)
   ▲                              │
   └────── POST /display ◀────────┘      →  OLED: PRESENT / ALREADY PRESENT / NOT REGISTERED
```

## 1. Publish the website (GitHub Pages)
1. Create a new GitHub repository named `gift-facemark` and upload **everything in this folder** (keep `.nojekyll`).
2. Repo → **Settings → Pages → Build and deployment → Source: Deploy from a branch → `main` / `(root)` → Save**.
3. After ~1 minute the site is live at `https://<your-username>.github.io/gift-facemark/`.

## 2. Flash the firmware
1. Arduino IDE → install **esp32 by Espressif** (core **2.0.17** recommended), then libraries **Adafruit SSD1306** and **Adafruit GFX Library**.
2. Open `firmware/GIFT_FACEMARK/GIFT_FACEMARK.ino`. Edit the 3 settings at the top: `WIFI_SSID`, `WIFI_PASS`, `SITE_URL`.
3. Tools → Board **AI Thinker ESP32-CAM**, PSRAM **Enabled**, Partition **Default 4MB with spiffs**.
4. Wiring for flashing: TXD→U0R, RXD→U0T, GND→GND, 5V→5V, **GPIO0→GND while uploading**. Upload, then remove GPIO0–GND and press RESET.
5. OLED wiring is unchanged: VCC 3.3V, GND, SDA GPIO13, SCL GPIO14.

## 3. Use it
1. Turn on your phone **hotspot** (same name/password as in the firmware) and keep mobile data ON.
2. Power the ESP32-CAM. The OLED shows `http://192.168.x.x`.
3. Open that address in your phone browser (Chrome). The board loads the GIFT FACEMARK site for you – no mixed-content blocking.
4. **Register** students (6 automatic samples each), then go to **Live → Start**.
5. Results appear on the phone and on the OLED. Export CSV from **Records**.

If the hotspot cannot be joined within 20 s the board creates its own WiFi `GIFT-FACEMARK` (password `12345678`), address `http://192.168.4.1`.
In that mode the phone needs another internet path (mobile data) for the first load of the face models.

## Accuracy notes
- Detector: SSD MobileNet v1, 68-point landmarks, 128-D descriptors; match = average of the 2 closest samples, default distance ≤ **0.50**, must beat the next-best student by **0.04**, and must be confirmed in **3 consecutive frames**.
- Registration needs a clear, front-facing, well-lit face; refuses duplicates of an existing student.
- Good light on the face, camera at eye level, 0.5–1.5 m distance.
- A printed photo/phone screen can fool any 2D face system – supervise the device.

## Data & backup
Data is stored in the phone browser (per web address). A different board IP counts as a different site, so use **Settings → Export backup** regularly.

## Optional: offline face models
Add the four face-api model sets (`ssd_mobilenetv1`, `face_landmark_68`, `face_recognition`) into a `models/` folder in the repo; the app tries `models/` first, then the CDN.
