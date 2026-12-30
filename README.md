# Kunst zählt

Studienprojekt „Geotools für SKULPTUR PROJEKTE 2027“ (Institut für Geoinformatik, Universität Münster).

An jeder Skulptur hängt ein QR-Code. Er führt auf eine Infoseite und zählt den Besuch.
Mit Zustimmung der Besucher setzt die Seite ein Cookie mit einer zufälligen Kennung. So lässt sich
auswerten, **in welcher Reihenfolge** Besucher die Skulpturen ansehen und **wann** sie kommen.

## Aufbau

| Teil | Wo | Aufgabe |
| --- | --- | --- |
| Website | GitHub Pages | Infoseiten, Einwilligung, Auswertung |
| Schnittstelle + Datenbank | IONOS-Webhosting (PHP + MySQL, Server in Deutschland) | speichert Stationen und Besuche |
| Anzeige | senseBox Eye (ESP32) | zeigt die Zahl der Scans |
| Wärmebildkamera | senseBox Eye (ESP32) + MLX90640 | zählt Personen, die vor einer Skulptur stehen bleiben, und schickt die Anzahl pro Minute an `api.php` |

Aus beiden Zählungen berechnet `admin.html` die **gemessene Scanquote** (QR-Scans ÷ Personen laut
Wärmebild an derselben Station in denselben Stunden) und rechnet damit die Besucherzahl hoch.

| Datei | Inhalt |
| --- | --- |
| `station.html` | Infoseite einer Skulptur, Aufruf über QR-Code: `station.html?s=3&qr=1` |
| `index.html` | Liste aller Stationen |
| `datenschutz.html` | Datenschutzhinweise (Entwurf) und Widerruf |
| `admin.html` | Auswertung mit Passwort: Übersicht, Zeitverlauf, Routen, einzelne Rundgänge, Fragen, Stationen, QR-Codes |
| `druck.html` | druckbares A4-Schild mit QR-Code |
| `config.js` | Adresse von `api.php` und Einstellungen |
| `server/api.php` | Schnittstelle zwischen Website und MySQL-Datenbank (kommt auf IONOS) |
| `server/konfiguration.beispiel.php` | Vorlage für Datenbank-Zugang und Admin-Passwort |
| `server/.htaccess` | sperrt alles außer `api.php` |
| `esp32/kunstzaehlt_anzeige/` | Arduino-Sketch für das Display |
| `esp32/kunstzaehlt_waerme/` | Arduino-Sketch für die Wärmebildkamera (Erkennung von der Wärmebildgruppe) |

Ausprobieren ohne Datenbank: `admin.html?demo=1` zeigt die Auswertung mit erfundenen Daten.

## Einrichtung bei IONOS

1. **Datenbank anlegen:** IONOS-Kundenbereich → *Hosting* → *Datenbanken* → *Datenbank anlegen*
   → **MySQL** (Version 8). Ein Datenbank-Passwort vergeben. Danach unter *Details* notieren:
   Hostname, Datenbankname, Benutzername.
2. **Konfiguration ausfüllen:** `server/konfiguration.beispiel.php` kopieren, als
   `konfiguration.php` speichern und eintragen:
   - die vier Datenbank-Angaben aus Schritt 1,
   - ein eigenes `admin_passwort` (mind. 8 Zeichen),
   - bei `erlaubte_herkunft` die Adresse der Website (bei GitHub Pages `https://timoms05.github.io`).
3. **Hochladen:** Im IONOS-*Webspace* (Webspace-Explorer oder SFTP) einen Ordner anlegen, z. B.
   `kunst-zaehlt`, und hineinladen: `api.php`, `konfiguration.php`, `.htaccess`.
4. **PHP-Version:** *Hosting* → *PHP-Einstellungen*: mindestens **PHP 8.1**.
5. **Testen:** Im Browser `https://eure-domain.de/kunst-zaehlt/api.php?aktion=anzahl` öffnen.
   Erwartet wird eine Meldung „Tabellen fehlen noch“ oder eine Zahl. Ein Aufruf von
   `…/kunst-zaehlt/konfiguration.php` muss **verboten** (403) sein.
6. **Website verbinden:** In `config.js` bei `apiUrl` die Adresse von `api.php` eintragen.
7. **Erster Login:** `admin.html` öffnen, mit dem Admin-Passwort anmelden. Dabei legt `api.php`
   die Tabellen `kz_stationen` und `kz_besuche` automatisch an (mit einer „Testskulptur“).
8. Stationen anlegen und unter „QR-Codes“ die Schilder drucken.

Die Domain muss per **https** erreichbar sein. Bei IONOS ist ein SSL-Zertifikat normalerweise
enthalten; es muss unter *Domains & SSL* aktiv sein.

Die Website kann statt auf GitHub Pages auch komplett auf IONOS liegen: dann alle Dateien in
denselben Ordner laden und bei `erlaubte_herkunft` die eigene Domain eintragen.

### Automatisches Hochladen von api.php

Ändert sich `server/api.php` auf `main`, lädt GitHub die Datei per SFTP zu IONOS hoch (`.github/workflows/api-hochladen.yml`) und prüft danach, ob `api.php` antwortet.
Dafür braucht niemand den IONOS-Kundenzugang, nur Schreibrechte im Repository.
Einrichtung: einen eigenen SFTP-Benutzer bei IONOS anlegen und die Werte unter
*Settings → Secrets and variables → Actions* eintragen (Liste im Kopf der Workflow-Datei).
`konfiguration.php` wird dabei nie angefasst.

### Daten exportieren

Im Admin-Panel laden „Scans als CSV“ und „Wärmebild als CSV“ die Daten des gewählten Zeitraums
herunter (Trennzeichen `;`, Dezimalkomma, öffnet direkt in Excel; in Python:
`pandas.read_csv(datei, sep=";", decimal=",")`). Statt der Cookie-Kennung steht eine laufende
Besuchernummer (B0001 …). CSV-Dateien nicht ins Repository legen (stehen in der `.gitignore`).

### Fragen an Besucher

Nach dem Datenschutz-Hinweis bietet `station.html` kurze, freiwillige Fragen an (pro Gerät an jeder
Skulptur einmal in 30 Tagen, nach „Nein, danke“ gar nicht mehr). Unten auf der Seite führt der Kasten „Fragen zu Ihrem Besuch“ jederzeit dorthin. Im Admin-Panel unter „Fragen“ lassen sie sich anlegen, ändern, sortieren und
ausblenden; dort stehen auch die Ergebnisse. Es gibt zwei Arten: eigene Antworten zum Antippen oder die
Liste aller aktiven Stationen. Die Tabellen `kz_fragen` und `kz_antworten` legt `api.php` beim nächsten
Admin-Login an, mit zwei Beispielfragen. Antworten werden ohne Kennung und ohne Uhrzeit gespeichert.

### Stempelkarte

Besucher können auf der Startseite oder einer Skulptur-Seite eine Stempelkarte starten. Danach gibt jeder Scan
eines QR-Codes (`qr=1`) einen Stempel, einmal pro Skulptur. Wer alle aktiven Stationen hat, sieht eine Animation. Die Karte
steht nur im Browser des Besuchers (`localStorage`, `kz_stempel`), der Server erfährt davon nichts.
Vorführen ohne Scannen: `index.html?stempel=demo` (speichert nichts).

### Karte für Besucher

Auf jeder Skulptur-Seite steht zwischen Stempelkarte und Fragen eine Karte: die aktuelle Skulptur in der Mitte, dazu alle aktiven
Stationen, die einen Standort haben (Admin-Panel → „Stationen“ → „Ändern“). Ein Tipp auf einen Punkt führt zur
Seite der anderen Skulptur, das zählt nicht als Scan.

Alles liegt auf der eigenen Website, es gehen keine IP-Adressen an Kartendienste: Leaflet 1.9.4 in `js/leaflet/`,
protomaps-leaflet 5.1.0 in `js/protomaps/` und der Kartenausschnitt in `karte/` (OpenStreetMap-Daten vom 30.12.2026,
ODbL, aufbereitet von Protomaps). Der Ausschnitt reicht von 51,91 bis 52,01 N und 7,52 bis 7,72 O. Außerhalb davon
bleibt der Hintergrund leer.

### ESP32-Anzeige

1. In `esp32/kunstzaehlt_anzeige/` die Datei `zugangsdaten.beispiel.h` kopieren, als `zugangsdaten.h`
   speichern, WLAN und die Adresse von `api.php` eintragen. Diese Datei wird nicht hochgeladen (`.gitignore`).
2. Arduino IDE: Board „senseBox MCU Eye“, Bibliotheken *Adafruit SSD1306* und *Adafruit GFX*, hochladen.

### Wärmebildkamera

1. In `konfiguration.php` auf IONOS eine Zeile `'sensor_token' => '…',` ergänzen: ein zufälliger
   Wert mit mindestens 16 Zeichen.
2. In `esp32/kunstzaehlt_waerme/` die Datei `zugangsdaten.beispiel.h` als `zugangsdaten.h` speichern,
   WLAN, Adresse von `api.php` und denselben Wert bei `SENSOR_TOKEN` eintragen.
3. Im Sketch `STATION_ID` auf die Station setzen, an der die Kamera steht.
4. Arduino IDE: Board „senseBox MCU Eye“, Bibliothek *Adafruit MLX90640*, hochladen.
   Im Serial Monitor (115200 Baud) erscheint jede Minute „Gesendet: … -> gespeichert“.

## Datenschutz

- Ohne Zustimmung wird nur der Aufruf gezählt (Station, Zeit, Sprachkürzel), **ohne** Kennung.
- Mit Zustimmung kommt eine zufällige Kennung aus dem Cookie `kz_id` dazu (30 Tage gültig).
- In der Datenbank stehen keine IP-Adressen. Ohne Admin-Passwort kann niemand Besuche lesen.
- Antworten auf die Fragen werden ohne Kennung und nur mit dem Tag gespeichert, nicht mit Besuchen verknüpft.
- Die Wärmebildkamera speichert und sendet keine Bilder, nur Anzahlen pro Minute.
- Daten liegen bei IONOS in Deutschland. Den Auftragsverarbeitungsvertrag (AVV) im IONOS-Kundenbereich prüfen.
- Vor dem echten Betrieb: Datenschutzhinweise und Einwilligungstext mit dem Datenschutzbeauftragten
  der Universität abstimmen, Platzhalter in `datenschutz.html` ausfüllen.
- Nach der Studie die Kennungen entfernen (z. B. in phpMyAdmin bei IONOS):
  `UPDATE kz_besuche SET besucher_id = NULL;`
