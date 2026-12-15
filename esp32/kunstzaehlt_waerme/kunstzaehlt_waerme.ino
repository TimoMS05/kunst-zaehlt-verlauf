// =====================================================================
// Kunst zählt – Personenzählung mit Wärmebildkamera
// ---------------------------------------------------------------------
// senseBox MCU Eye (ESP32-S3) + MLX90640 (32 × 24 Temperaturpunkte)
//
// Die Erkennung stammt von der Wärmebildgruppe (Hanna und Jason):
// Warme Flächen im Bild werden zu "Blobs" zusammengefasst und von Bild
// zu Bild verfolgt. Bleibt ein Blob mindestens 3 Sekunden, zählt er als
// eine Person, die vor der Skulptur stehen geblieben ist.
//
// Neu in dieser Fassung: Die senseBox verbindet sich mit einem WLAN und
// schickt einmal pro Minute die Zählung an dieselbe api.php wie die
// QR-Codes (aktion "waerme"). Ein eigener Server auf dem Laptop ist nicht
// mehr nötig. Die Auswertung zeigt die Zahlen in admin.html neben den
// QR-Scans und berechnet daraus die echte Scanquote.
//
// Datenschutz: Es wird kein Wärmebild gespeichert oder verschickt.
// Die Verfolgung läuft nur im Arbeitsspeicher; übertragen werden nur
// Anzahlen pro Minute (Personen, mittlere Verweildauer, Messqualität).
//
// Einrichtung:
//   1. zugangsdaten.beispiel.h kopieren, als zugangsdaten.h speichern,
//      WLAN, API_URL und SENSOR_TOKEN eintragen (SENSOR_TOKEN = Wert von
//      sensor_token in konfiguration.php auf dem Server).
//   2. Unten STATION_ID auf die Nummer der Station setzen.
//   3. Arduino IDE: Board "senseBox MCU Eye", Bibliothek
//      "Adafruit MLX90640" installieren, hochladen.
// Serial Monitor: 115200 baud
// =====================================================================

#include <Wire.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <algorithm>
#include <Adafruit_MLX90640.h>

#if __has_include("zugangsdaten.h")
#include "zugangsdaten.h"
#else
#error "zugangsdaten.h fehlt: zugangsdaten.beispiel.h kopieren und ausfüllen"
#endif

// ===== EINSTELLUNGEN =====
const int STATION_ID = 2;                     // Station, an der die Kamera steht (2 = Giant Pool Balls)
const uint32_t SENDE_INTERVALL_MS = 60000;    // einmal pro Minute senden

// Erkennungsbereich im 32x24 Sensorbild. Zum Start ganzes Bild verwenden.
const int ROI_X0 = 0, ROI_X1 = 31;
const int ROI_Y0 = 0, ROI_Y1 = 23;
// Startwerte der Wärmebildgruppe:
// Pixel muss mindestens max(25 °C, Hintergrund + 2 °C) erreichen.
// Vor Ort anhand der Szene neu einstellen.
const float MIN_SURFACE_TEMP_C = 25.0f;
const float TEMP_ABOVE_BACKGROUND_C = 2.0f;
const int MIN_BLOB_PIXELS = 2;
const int MAX_BLOB_PIXELS = 200;
const uint32_t MIN_DWELL_MS = 3000;       // kürzer als 3 s = nur vorbeigegangen, zählt nicht
const uint32_t TRACK_GAP_MS = 2500;       // Track nach 2,5 s ohne Blob beenden
const float TRACK_RADIUS_PIXELS = 6.0f;   // maximale Bewegung zwischen zwei Bildern
// =========================

static const int W = 32, H = 24, PIXELS = W * H;
static const int MAX_BLOBS = 12, MAX_TRACKS = 12;
Adafruit_MLX90640 mlx;
float frame[PIXELS];
float backgroundSamples[PIXELS];
bool hotMask[PIXELS];
bool visited[PIXELS];
int floodQueue[PIXELS];

struct Blob { float x, y; int area; };
struct Track { bool active; float x, y; uint32_t firstMs, lastMs; };
Track tracks[MAX_TRACKS] = {};

// Zähler seit dem letzten erfolgreichen Senden
uint32_t completedVisits = 0;
uint64_t dwellSecondsSum = 0;
uint32_t framesAttempted = 0, framesOk = 0;
uint16_t offeneMinuten = 1;     // so viele Minuten stecken in den Zählern (wächst, wenn Senden scheitert)

uint32_t letztesSenden = 0;
uint32_t lastDebugMs = 0;


// ===================================================================
// Erkennung (unverändert von der Wärmebildgruppe übernommen)
// ===================================================================

float findThreshold() {
  int n = 0;
  for (int y = ROI_Y0; y <= ROI_Y1; ++y)
    for (int x = ROI_X0; x <= ROI_X1; ++x)
      backgroundSamples[n++] = frame[y * W + x];
  std::sort(backgroundSamples, backgroundSamples + n);
  float background = backgroundSamples[n / 4]; // 25. Perzentil als grobe Szenenbaseline
  float threshold = background + TEMP_ABOVE_BACKGROUND_C;
  if (threshold < MIN_SURFACE_TEMP_C) threshold = MIN_SURFACE_TEMP_C;
  return threshold;
}

int findBlobs(float threshold, Blob *blobs) {
  for (int i = 0; i < PIXELS; ++i) {
    float t = frame[i];
    int x = i % W, y = i / W;
    hotMask[i] = x >= ROI_X0 && x <= ROI_X1 && y >= ROI_Y0 && y <= ROI_Y1 && t >= threshold;
    visited[i] = false;
  }
  int found = 0;
  for (int y = ROI_Y0; y <= ROI_Y1; ++y) {
    for (int x = ROI_X0; x <= ROI_X1; ++x) {
      int start = y * W + x;
      if (!hotMask[start] || visited[start]) continue;
      int head = 0, tail = 0, area = 0, sumX = 0, sumY = 0;
      floodQueue[tail++] = start;
      visited[start] = true;
      while (head < tail) {
        int idx = floodQueue[head++];
        int px = idx % W, py = idx / W;
        ++area; sumX += px; sumY += py;
        for (int dy = -1; dy <= 1; ++dy) for (int dx = -1; dx <= 1; ++dx) {
          if (!dx && !dy) continue;
          int nx = px + dx, ny = py + dy;
          if (nx < ROI_X0 || nx > ROI_X1 || ny < ROI_Y0 || ny > ROI_Y1) continue;
          int ni = ny * W + nx;
          if (hotMask[ni] && !visited[ni]) { visited[ni] = true; floodQueue[tail++] = ni; }
        }
      }
      if (area >= MIN_BLOB_PIXELS && area <= MAX_BLOB_PIXELS && found < MAX_BLOBS) {
        blobs[found++] = { (float)sumX / area, (float)sumY / area, area };
      }
    }
  }
  return found;
}

void finishTrack(int i) {
  uint32_t duration = tracks[i].lastMs - tracks[i].firstMs;
  if (duration >= MIN_DWELL_MS) {
    ++completedVisits;
    dwellSecondsSum += duration / 1000;
    Serial.printf("Besuch abgeschlossen: ca. %lu s\n", (unsigned long)(duration / 1000));
  }
  tracks[i].active = false;
}

void updateTracks(const Blob *blobs, int blobCount, uint32_t nowMs) {
  bool matched[MAX_TRACKS] = {};
  for (int i = 0; i < MAX_TRACKS; ++i) {
    if (tracks[i].active && (uint32_t)(nowMs - tracks[i].lastMs) > TRACK_GAP_MS) finishTrack(i);
  }
  for (int b = 0; b < blobCount; ++b) {
    int best = -1;
    float bestDistance = TRACK_RADIUS_PIXELS;
    for (int i = 0; i < MAX_TRACKS; ++i) {
      if (!tracks[i].active || matched[i]) continue;
      float dx = blobs[b].x - tracks[i].x, dy = blobs[b].y - tracks[i].y;
      float distance = sqrtf(dx * dx + dy * dy);
      if (distance < bestDistance) { bestDistance = distance; best = i; }
    }
    if (best < 0) {
      for (int i = 0; i < MAX_TRACKS; ++i) if (!tracks[i].active) { best = i; break; }
      if (best < 0) continue;
      tracks[best] = { true, blobs[b].x, blobs[b].y, nowMs, nowMs };
    } else {
      tracks[best].x = blobs[b].x;
      tracks[best].y = blobs[b].y;
      tracks[best].lastMs = nowMs;
    }
    matched[best] = true;
  }
}


// ===================================================================
// WLAN und Senden an api.php
// ===================================================================

void blinken(uint8_t r, uint8_t g, uint8_t b) {
  rgbLedWrite(RGBLED_PIN, r, g, b);
  delay(120);
  rgbLedWrite(RGBLED_PIN, 0, 0, 0);
}

// Verbindet mit dem WLAN (wartet höchstens 15 Sekunden)
bool verbindeWlan() {
  if (WiFi.status() == WL_CONNECTED) return true;
  Serial.printf("Verbinde mit %s ", WLAN_NAME);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WLAN_NAME, WLAN_PASSWORT);
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();
  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("Verbunden, IP: %s\n", WiFi.localIP().toString().c_str());
    return true;
  }
  Serial.println("WLAN nicht erreichbar (Name/Passwort? Der ESP32 kann nur 2,4 GHz.)");
  return false;
}

// Schickt die Zählung an api.php. Rückgabe: true, wenn der Server sie gespeichert hat.
bool sendeZaehlung() {
  if (!verbindeWlan()) return false;

  float qualitaet = framesAttempted ? (float)framesOk / framesAttempted : 0.0f;
  String body = String("{\"aktion\":\"waerme\",\"token\":\"") + SENSOR_TOKEN +
                "\",\"station_id\":" + String(STATION_ID) +
                ",\"personen\":" + String(completedVisits) +
                ",\"minuten\":" + String(offeneMinuten) +
                ",\"qualitaet\":" + String(qualitaet, 2);
  if (completedVisits > 0) {
    body += ",\"verweil_s\":" + String((float)dwellSecondsSum / completedVisits, 1);
  }
  body += "}";

  WiFiClientSecure client;
  // Vereinfachung fürs Studienprojekt: Das Zertifikat des Servers wird nicht geprüft.
  client.setInsecure();
  HTTPClient http;
  if (!http.begin(client, API_URL)) return false;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.setTimeout(10000);
  http.addHeader("Content-Type", "application/json");
  int code = http.POST(body);
  String antwort = code > 0 ? http.getString() : http.errorToString(code);
  http.end();

  bool ok = code == 200 && antwort.indexOf("\"ok\":true") >= 0;
  Serial.printf("Gesendet: %lu Personen in %u Min., Qualität %.0f %% -> %s\n",
                (unsigned long)completedVisits, offeneMinuten, qualitaet * 100.0f,
                ok ? "gespeichert" : antwort.substring(0, 120).c_str());
  return ok;
}


// ===================================================================
// Ablauf
// ===================================================================

void setup() {
  Serial.begin(115200);
  delay(1200);
  Serial.println("Kunst zählt - Personenzählung mit Wärmebildkamera");
  Serial.println("Es wird kein Bild gespeichert oder gesendet, nur Anzahlen pro Minute.");

  if (strlen(API_URL) == 0 || strlen(SENSOR_TOKEN) < 16) {
    Serial.println("FEHLER: API_URL oder SENSOR_TOKEN fehlt in zugangsdaten.h");
    while (true) { blinken(255, 0, 0); delay(1000); }
  }

  Wire.begin();
  Wire.setClock(400000);
  if (!mlx.begin(MLX90640_I2CADDR_DEFAULT, &Wire)) {
    Serial.println("FEHLER: MLX90640 nicht gefunden.");
    while (true) { blinken(255, 0, 0); delay(1000); }
  }
  mlx.setMode(MLX90640_CHESS);
  mlx.setResolution(MLX90640_ADC_18BIT);
  mlx.setRefreshRate(MLX90640_2_HZ);
  Serial.println("MLX90640 gefunden.");

  verbindeWlan();
  letztesSenden = millis();
}

void loop() {
  // Einmal pro Minute senden. Klappt es nicht, wird weitergezählt und
  // beim nächsten Mal alles zusammen geschickt (Feld "minuten").
  if (millis() - letztesSenden >= SENDE_INTERVALL_MS) {
    letztesSenden = millis();
    if (sendeZaehlung()) {
      blinken(0, 80, 0);
      completedVisits = 0;
      dwellSecondsSum = 0;
      framesAttempted = 0;
      framesOk = 0;
      offeneMinuten = 1;
    } else {
      blinken(80, 0, 0);
      if (offeneMinuten < 1440) offeneMinuten++;
    }
  }

  ++framesAttempted;
  if (mlx.getFrame(frame) != 0) {
    Serial.println("Frame-Lesefehler.");
    delay(250);
    return;
  }
  ++framesOk;
  float threshold = findThreshold();
  Blob blobs[MAX_BLOBS];
  int blobCount = findBlobs(threshold, blobs);
  updateTracks(blobs, blobCount, millis());

  if (millis() - lastDebugMs >= 5000) {
    lastDebugMs = millis();
    float frameMin = frame[0], frameMax = frame[0];
    int hotPixels = 0, activeTrackCount = 0;
    for (int i = 0; i < PIXELS; ++i) {
      if (frame[i] < frameMin) frameMin = frame[i];
      if (frame[i] > frameMax) frameMax = frame[i];
      if (hotMask[i]) ++hotPixels;
    }
    for (int i = 0; i < MAX_TRACKS; ++i) if (tracks[i].active) ++activeTrackCount;
    Serial.printf("Bild %.1f..%.1f C | Schwelle %.1f C | warme Pixel %d | Blobs %d | aktive Tracks %d | Personen seit letztem Senden %lu\n",
                  frameMin, frameMax, threshold, hotPixels, blobCount, activeTrackCount,
                  (unsigned long)completedVisits);
  }
  delay(100);
}
