<?php
// =====================================================================
// Kunst zählt – Schnittstelle zur MySQL-Datenbank (für IONOS-Webhosting)
// ---------------------------------------------------------------------
// Diese Datei kommt zusammen mit "konfiguration.php" und ".htaccess"
// in einen Ordner auf dem IONOS-Webspace, z. B. /kunst-zaehlt/.
// Die Tabellen legt das Skript beim ersten Admin-Login selbst an.
//
// GET (öffentlich):
//   api.php?aktion=stationen       -> aktive Stationen [{id, name, lat, lon}] (Standort oder null)
//   api.php?aktion=station&id=3    -> eine Station {id, name, text, bild} oder null
//                                     (bild = Versionsnummer des Fotos oder null)
//   api.php?aktion=bild&id=3       -> das Foto der Station (JPEG)
//   api.php?aktion=fragen          -> aktive Umfrage-Fragen [{id, text, antworten: [{wert, text}]}]
//   api.php?aktion=anzahl          -> Gesamtzahl der Scans als reine Zahl (ESP32)
//   api.php?aktion=anzahl&station=2 -> nur die Scans von Station 2
//
// POST (JSON im Text):
//   {aktion:"besuch", station_id, besucher_id, sprache}             (öffentlich)
//   {aktion:"antwort", frage_id, antwort, station_id}               (öffentlich, ohne Kennung)
//   {aktion:"waerme", token, station_id, personen, verweil_s, qualitaet, minuten}
//                                     (senseBox mit Wärmebildkamera, token = sensor_token
//                                      aus konfiguration.php; meist einmal pro Minute)
//   {aktion:"anmelden", passwort}                                   (Admin)
//   {aktion:"daten", passwort}            -> alle Stationen, Besuche, Wärmebild-Zählungen,
//                                     Fragen und Antworten
//   {aktion:"station_speichern", passwort, id, name, text, lat, lon}  (id 0 = neu,
//                                     lat/lon = Standort für die Karte oder null)
//   {aktion:"station_aktiv", passwort, id, aktiv}
//   {aktion:"bild_speichern", passwort, id, bild}   (bild = JPEG als Base64)
//   {aktion:"bild_loeschen", passwort, id}
//   {aktion:"frage_speichern", passwort, id, text, typ, antworten}  (id 0 = neu,
//                                     typ = "auswahl" oder "stationen")
//   {aktion:"frage_aktiv", passwort, id, aktiv}
//   {aktion:"fragen_reihenfolge", passwort, ids}
//
// Fehler kommen als {"fehler": "..."} zurück.
// =====================================================================

declare(strict_types=1);

$konfig = require __DIR__ . '/konfiguration.php';

// ---------- Zugriff von der Website erlauben (CORS) ----------
// Nur die eingetragenen Adressen (z. B. GitHub Pages) dürfen Antworten lesen.
$herkunft = $_SERVER['HTTP_ORIGIN'] ?? '';
if ($herkunft !== '' && in_array($herkunft, $konfig['erlaubte_herkunft'], true)) {
    header('Access-Control-Allow-Origin: ' . $herkunft);
    header('Vary: Origin');
    header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
    header('Access-Control-Allow-Headers: Content-Type');
}
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') {
    http_response_code(204);
    exit;
}
header('Cache-Control: no-store');

const UUID_MUSTER = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/';
const BILD_MAX_BYTES = 2 * 1024 * 1024;   // Fotos werden in admin.html schon verkleinert (ca. 200 KB)

// Fehler, deren Text der Nutzer sehen darf (z. B. "Passwort falsch.")
class KzFehler extends Exception {}


// ---------- Hauptteil ----------
try {
    $db = new PDO(
        'mysql:host=' . $konfig['db_host'] . ';dbname=' . $konfig['db_name'] . ';charset=utf8mb4',
        $konfig['db_benutzer'],
        $konfig['db_passwort'],
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_EMULATE_PREPARES => false]
    );
    $db->exec("SET time_zone = '+00:00'");   // alle Zeiten in UTC

    if ($_SERVER['REQUEST_METHOD'] === 'GET') {
        $aktion = $_GET['aktion'] ?? '';
        if ($aktion === 'stationen') {
            $zeilen = $db->query('SELECT id, name, lat, lon FROM kz_stationen WHERE aktiv = 1 ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
            antworte(array_map(fn($z) => [
                'id' => (int)$z['id'], 'name' => $z['name'],
                'lat' => $z['lat'] === null ? null : (float)$z['lat'],
                'lon' => $z['lon'] === null ? null : (float)$z['lon'],
            ], $zeilen));
        }
        if ($aktion === 'station') {
            $abfrage = $db->prepare('SELECT id, name, text FROM kz_stationen WHERE aktiv = 1 AND id = ?');
            $abfrage->execute([(int)($_GET['id'] ?? 0)]);
            $z = $abfrage->fetch(PDO::FETCH_ASSOC);
            antworte($z ? ['id' => (int)$z['id'], 'name' => $z['name'], 'text' => $z['text'],
                           'bild' => bildVersion($db, (int)$z['id'])] : null);
        }
        if ($aktion === 'fragen') {
            antworte(fragenOeffentlich($db));
        }
        if ($aktion === 'bild') {
            $abfrage = $db->prepare('SELECT typ, daten FROM kz_bilder WHERE station_id = ?');
            $abfrage->execute([(int)($_GET['id'] ?? 0)]);
            $z = $abfrage->fetch(PDO::FETCH_ASSOC);
            if (!$z) {
                http_response_code(404);
                header('Content-Type: text/plain; charset=utf-8');
                echo 'Kein Foto';
                exit;
            }
            // Darf zwischengespeichert werden: Bei einem neuen Foto ändert sich die Adresse (&v=...)
            header('Content-Type: ' . $z['typ']);
            header('Cache-Control: public, max-age=604800');
            header('X-Content-Type-Options: nosniff');
            echo $z['daten'];
            exit;
        }
        if ($aktion === 'anzahl') {
            header('Content-Type: text/plain; charset=utf-8');
            $station = (int)($_GET['station'] ?? 0);
            if ($station > 0) {
                $abfrage = $db->prepare('SELECT COUNT(*) FROM kz_besuche WHERE station_id = ?');
                $abfrage->execute([$station]);
                echo (int)$abfrage->fetchColumn();
            } else {
                echo (int)$db->query('SELECT COUNT(*) FROM kz_besuche')->fetchColumn();
            }
            exit;
        }
        antworte(['fehler' => 'Unbekannte Aktion']);
    }

    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $d = json_decode((string)file_get_contents('php://input'), true);
        if (!is_array($d)) antworte(['fehler' => 'Ungültige Anfrage']);

        switch ($d['aktion'] ?? '') {
            case 'besuch':
                antworte(besuchEintragen($db, $d));
            case 'antwort':
                antworte(antwortEintragen($db, $d));
            case 'waerme':
                antworte(waermeEintragen($konfig, $db, $d));
            case 'anmelden':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                antworte(['ok' => true]);
            case 'daten':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                antworte(['stationen' => stationenLesen($db), 'besuche' => besucheLesen($db),
                          'waerme' => waermeLesen($db),
                          'fragen' => fragenLesen($db, false), 'antworten' => antwortenLesen($db)]);
            case 'station_speichern':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                antworte(stationSpeichern($db, $d));
            case 'station_aktiv':
                pruefePasswort($konfig, $d);
                $id = (int)($d['id'] ?? 0);
                pruefeStationVorhanden($db, $id);
                $abfrage = $db->prepare('UPDATE kz_stationen SET aktiv = ? WHERE id = ?');
                $abfrage->execute([!empty($d['aktiv']) ? 1 : 0, $id]);
                antworte(['ok' => true]);
            case 'bild_speichern':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                antworte(bildSpeichern($db, $d));
            case 'bild_loeschen':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                $id = (int)($d['id'] ?? 0);
                pruefeStationVorhanden($db, $id);
                $abfrage = $db->prepare('DELETE FROM kz_bilder WHERE station_id = ?');
                $abfrage->execute([$id]);
                antworte(['ok' => true]);
            case 'frage_speichern':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                antworte(frageSpeichern($db, $d));
            case 'frage_aktiv':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                $id = (int)($d['id'] ?? 0);
                frageHolen($db, $id);
                $abfrage = $db->prepare('UPDATE kz_fragen SET aktiv = ? WHERE id = ?');
                $abfrage->execute([!empty($d['aktiv']) ? 1 : 0, $id]);
                antworte(['ok' => true]);
            case 'fragen_reihenfolge':
                pruefePasswort($konfig, $d);
                tabellenAnlegen($db);
                antworte(fragenSortieren($db, $d));
        }
        antworte(['fehler' => 'Unbekannte Aktion']);
    }

    antworte(['fehler' => 'Nur GET und POST']);
} catch (Throwable $fehler) {
    // Technische Details nur ins Server-Log, nicht an Besucher
    error_log('kunst-zaehlt: ' . $fehler->getMessage());
    $meldung = $fehler instanceof KzFehler ? $fehler->getMessage() : 'Serverfehler (Details im Fehlerprotokoll)';
    if ($fehler instanceof PDOException) {
        // Verständliche Hinweise ohne technische Details (MySQL-Fehlernummern)
        $nummer = preg_match('/\[(\d{4})\]|\b(1044|1045|1049|2002|2005)\b/', $fehler->getMessage(), $t) ? (int)($t[1] ?: $t[2]) : 0;
        if (str_contains($fehler->getMessage(), "doesn't exist")) {
            $meldung = 'Tabellen fehlen noch: bitte einmal in admin.html anmelden.';
        } elseif ($nummer === 1045) {
            $meldung = 'Keine Verbindung zur Datenbank: Benutzername oder db_passwort in konfiguration.php falsch.';
        } elseif ($nummer === 1049 || $nummer === 1044) {
            $meldung = 'Keine Verbindung zur Datenbank: db_name in konfiguration.php falsch.';
        } elseif ($nummer === 2002 || $nummer === 2005) {
            $meldung = 'Keine Verbindung zur Datenbank: db_host nicht erreichbar (Datenbank evtl. noch in Einrichtung).';
        }
    }
    antworte(['fehler' => $meldung]);
}


// =====================================================================
// Funktionen
// =====================================================================

function antworte($daten): never
{
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($daten, JSON_UNESCAPED_UNICODE);
    exit;
}

function pruefePasswort(array $konfig, array $d): void
{
    $richtig = (string)$konfig['admin_passwort'];
    if (strlen($richtig) < 8 || $richtig === 'HIER-EIN-EIGENES-PASSWORT') {
        throw new KzFehler('Bitte in konfiguration.php ein eigenes Admin-Passwort (mind. 8 Zeichen) eintragen.');
    }
    if (!is_string($d['passwort'] ?? null) || !hash_equals($richtig, $d['passwort'])) {
        sleep(1);   // bremst das Ausprobieren von Passwörtern
        throw new KzFehler('Passwort falsch.');
    }
}

// Legt die Tabellen an, falls es sie noch nicht gibt (beim Admin-Login)
function tabellenAnlegen(PDO $db): void
{
    $db->exec("CREATE TABLE IF NOT EXISTS kz_stationen (
        id       INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name     VARCHAR(80)  NOT NULL,
        text     TEXT         NOT NULL,
        aktiv    TINYINT(1)   NOT NULL DEFAULT 1,
        erstellt TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    // Standort für die Karte (nachträglich ergänzt, daher ALTER statt CREATE)
    $db->exec("ALTER TABLE kz_stationen
        ADD COLUMN IF NOT EXISTS lat DECIMAL(9,6) NULL AFTER text,
        ADD COLUMN IF NOT EXISTS lon DECIMAL(9,6) NULL AFTER lat");

    $db->exec("CREATE TABLE IF NOT EXISTS kz_besuche (
        id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        station_id  INT UNSIGNED    NOT NULL,
        zeit        DATETIME        NOT NULL COMMENT 'UTC, vom Server gesetzt',
        besucher_id CHAR(36)        NULL     COMMENT 'nur mit Einwilligung (Cookie)',
        sprache     CHAR(2)         NOT NULL DEFAULT '--',
        INDEX besucher_zeit (besucher_id, zeit),
        INDEX zeit (zeit),
        CONSTRAINT besuch_station FOREIGN KEY (station_id) REFERENCES kz_stationen (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    // Ein Foto pro Station, direkt in der Datenbank (kein Ordner mit Schreibrechten nötig)
    $db->exec("CREATE TABLE IF NOT EXISTS kz_bilder (
        station_id INT UNSIGNED NOT NULL PRIMARY KEY,
        typ        VARCHAR(20)  NOT NULL,
        daten      MEDIUMBLOB   NOT NULL,
        geaendert  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT bild_station FOREIGN KEY (station_id) REFERENCES kz_stationen (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    // Zählungen der Wärmebildkamera: nur Anzahlen, keine Bilder
    $db->exec("CREATE TABLE IF NOT EXISTS kz_waerme (
        id         BIGINT UNSIGNED   NOT NULL AUTO_INCREMENT PRIMARY KEY,
        station_id INT UNSIGNED      NOT NULL,
        zeit       DATETIME          NOT NULL COMMENT 'UTC, Ende des Messzeitraums, vom Server gesetzt',
        minuten    SMALLINT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'Länge des Messzeitraums',
        personen   INT UNSIGNED      NOT NULL COMMENT 'Personen, die mind. 3 s stehen blieben',
        verweil_s  FLOAT             NULL     COMMENT 'mittlere Verweildauer in Sekunden',
        qualitaet  FLOAT             NULL     COMMENT 'Anteil fehlerfrei gelesener Wärmebilder (0-1)',
        INDEX station_zeit (station_id, zeit),
        CONSTRAINT waerme_station FOREIGN KEY (station_id) REFERENCES kz_stationen (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    if ((int)$db->query('SELECT COUNT(*) FROM kz_stationen')->fetchColumn() === 0) {
        $db->exec("INSERT INTO kz_stationen (name, text) VALUES ('Testskulptur', 'Hier steht später der Infotext zur Skulptur.')");
    }

    // Umfrage: Fragen, im Admin-Panel änderbar
    $db->exec("CREATE TABLE IF NOT EXISTS kz_fragen (
        id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        text        VARCHAR(160) NOT NULL,
        typ         VARCHAR(12)  NOT NULL COMMENT 'auswahl = eigene Antworten, stationen = Liste der Skulpturen',
        antworten   TEXT         NOT NULL COMMENT 'JSON-Liste, nur bei typ auswahl',
        reihenfolge INT          NOT NULL DEFAULT 0,
        aktiv       TINYINT(1)   NOT NULL DEFAULT 1
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    // Antworten: bewusst ohne Kennung und nur mit dem Tag (keine Uhrzeit),
    // damit sie sich nicht einem Besuch in kz_besuche zuordnen lassen
    $db->exec("CREATE TABLE IF NOT EXISTS kz_antworten (
        id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        frage_id   INT UNSIGNED    NOT NULL,
        station_id INT UNSIGNED    NOT NULL COMMENT 'Station, an der geantwortet wurde',
        tag        DATE            NOT NULL COMMENT 'Kalendertag in Münster',
        antwort    VARCHAR(60)     CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL COMMENT 'Text oder Stationsnummer',
        INDEX frage_tag (frage_id, tag),
        CONSTRAINT antwort_frage FOREIGN KEY (frage_id) REFERENCES kz_fragen (id),
        CONSTRAINT antwort_station FOREIGN KEY (station_id) REFERENCES kz_stationen (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci");

    if ((int)$db->query('SELECT COUNT(*) FROM kz_fragen')->fetchColumn() === 0) {
        $neu = $db->prepare('INSERT INTO kz_fragen (text, typ, antworten, reihenfolge) VALUES (?, ?, ?, ?)');
        $neu->execute(['Mit wie vielen Personen sind Sie unterwegs?', 'auswahl',
                       json_encode(['Allein', 'Zu zweit', '3–4 Personen', '5 oder mehr'], JSON_UNESCAPED_UNICODE), 1]);
        $neu->execute(['Welche ist Ihre Lieblingsskulptur?', 'stationen', '[]', 2]);
    }
}

function besuchEintragen(PDO $db, array $d): array
{
    $stationId = (int)($d['station_id'] ?? 0);
    $pruefen = $db->prepare('SELECT COUNT(*) FROM kz_stationen WHERE id = ? AND aktiv = 1');
    $pruefen->execute([$stationId]);
    if ((int)$pruefen->fetchColumn() === 0) throw new KzFehler('Station unbekannt');

    // Nur erlaubte Werte speichern. Die Zeit setzt immer der Server (UTC).
    $besucher = (is_string($d['besucher_id'] ?? null) && preg_match(UUID_MUSTER, $d['besucher_id'])) ? $d['besucher_id'] : null;
    $sprache = (is_string($d['sprache'] ?? null) && preg_match('/^[a-z]{2}$/', $d['sprache'])) ? $d['sprache'] : '--';

    $eintragen = $db->prepare('INSERT INTO kz_besuche (station_id, zeit, besucher_id, sprache) VALUES (?, UTC_TIMESTAMP(), ?, ?)');
    $eintragen->execute([$stationId, $besucher, $sprache]);
    return ['ok' => true];
}

// Zählung der Wärmebildkamera speichern (senseBox, meist einmal pro Minute)
function waermeEintragen(array $konfig, PDO $db, array $d): array
{
    $richtig = (string)($konfig['sensor_token'] ?? '');
    if (strlen($richtig) < 16) throw new KzFehler('In konfiguration.php fehlt sensor_token (mind. 16 Zeichen).');
    if (!is_string($d['token'] ?? null) || !hash_equals($richtig, $d['token'])) {
        sleep(1);
        throw new KzFehler('Sensor-Token falsch.');
    }

    $stationId = (int)($d['station_id'] ?? 0);
    pruefeStationVorhanden($db, $stationId);

    $personen = $d['personen'] ?? null;
    $minuten = $d['minuten'] ?? 1;
    $verweil = $d['verweil_s'] ?? null;
    $qualitaet = $d['qualitaet'] ?? null;
    $istZahl = fn($w) => is_int($w) || is_float($w);
    if (!is_int($personen) || $personen < 0 || $personen > 10000) throw new KzFehler('personen ungültig.');
    if (!is_int($minuten) || $minuten < 1 || $minuten > 1440) throw new KzFehler('minuten ungültig.');
    if ($verweil !== null && (!$istZahl($verweil) || $verweil < 0 || $verweil > 86400)) throw new KzFehler('verweil_s ungültig.');
    if ($qualitaet !== null && (!$istZahl($qualitaet) || $qualitaet < 0 || $qualitaet > 1)) throw new KzFehler('qualitaet ungültig.');

    $eintragen = $db->prepare('INSERT INTO kz_waerme (station_id, zeit, minuten, personen, verweil_s, qualitaet)
                               VALUES (?, UTC_TIMESTAMP(), ?, ?, ?, ?)');
    $eintragen->execute([$stationId, $minuten, $personen,
                         $verweil === null ? null : (float)$verweil, $qualitaet === null ? null : (float)$qualitaet]);
    return ['ok' => true];
}

// Wärmebild-Zählungen pro Station und Stunde zusammengefasst:
// [station_id, Stundenbeginn in ms, Personen, mittlere Verweildauer oder null, Messminuten, Qualität oder null]
function waermeLesen(PDO $db): array
{
    // "zeit" ist das Ende einer Messminute: 30 s abziehen, damit z. B. 14:00:02 noch zur Stunde 13 zählt
    $abfrage = $db->query("SELECT station_id,
            UNIX_TIMESTAMP(DATE_FORMAT(zeit - INTERVAL 30 SECOND, '%Y-%m-%d %H:00:00')) AS sek,
            SUM(personen) AS personen,
            SUM(personen * verweil_s) / NULLIF(SUM(IF(verweil_s IS NULL, 0, personen)), 0) AS verweil,
            SUM(minuten) AS minuten,
            AVG(qualitaet) AS qualitaet
        FROM kz_waerme GROUP BY station_id, sek ORDER BY sek");
    $liste = [];
    while ($z = $abfrage->fetch(PDO::FETCH_ASSOC)) {
        $liste[] = [(int)$z['station_id'], (int)$z['sek'] * 1000, (int)$z['personen'],
                    $z['verweil'] === null ? null : round((float)$z['verweil'], 1), (int)$z['minuten'],
                    $z['qualitaet'] === null ? null : round((float)$z['qualitaet'], 2)];
    }
    return $liste;
}

function stationenLesen(PDO $db): array
{
    $zeilen = $db->query('SELECT s.id, s.name, s.text, s.aktiv, s.lat, s.lon, UNIX_TIMESTAMP(b.geaendert) AS bild
                          FROM kz_stationen s LEFT JOIN kz_bilder b ON b.station_id = s.id
                          ORDER BY s.id')->fetchAll(PDO::FETCH_ASSOC);
    return array_map(fn($z) => [
        'id' => (int)$z['id'], 'name' => $z['name'], 'text' => $z['text'], 'aktiv' => (bool)$z['aktiv'],
        'bild' => $z['bild'] === null ? null : (int)$z['bild'],
        'lat' => $z['lat'] === null ? null : (float)$z['lat'],
        'lon' => $z['lon'] === null ? null : (float)$z['lon'],
    ], $zeilen);
}

// Versionsnummer des Fotos (Zeitpunkt der letzten Änderung) oder null, wenn es keins gibt
function bildVersion(PDO $db, int $stationId): ?int
{
    try {
        $abfrage = $db->prepare('SELECT UNIX_TIMESTAMP(geaendert) FROM kz_bilder WHERE station_id = ?');
        $abfrage->execute([$stationId]);
        $wert = $abfrage->fetchColumn();
        return $wert === false || $wert === null ? null : (int)$wert;
    } catch (PDOException $e) {
        return null;   // Tabelle gibt es noch nicht (vor dem ersten Admin-Login): dann eben ohne Foto
    }
}

function bildSpeichern(PDO $db, array $d): array
{
    $id = (int)($d['id'] ?? 0);
    pruefeStationVorhanden($db, $id);

    $roh = is_string($d['bild'] ?? null) ? base64_decode($d['bild'], true) : false;
    if ($roh === false || $roh === '') throw new KzFehler('Das Foto fehlt oder ist beschädigt.');
    if (strlen($roh) > BILD_MAX_BYTES) throw new KzFehler('Das Foto ist zu groß (höchstens 2 MB).');

    // Nur echte Bilddateien annehmen
    $info = @getimagesizefromstring($roh);
    $typ = is_array($info) ? (string)($info['mime'] ?? '') : '';
    if (!in_array($typ, ['image/jpeg', 'image/png', 'image/webp'], true)) {
        throw new KzFehler('Nur JPEG-, PNG- oder WebP-Fotos sind erlaubt.');
    }

    $abfrage = $db->prepare('INSERT INTO kz_bilder (station_id, typ, daten, geaendert) VALUES (?, ?, ?, UTC_TIMESTAMP())
                             ON DUPLICATE KEY UPDATE typ = VALUES(typ), daten = VALUES(daten), geaendert = UTC_TIMESTAMP()');
    $abfrage->bindValue(1, $id, PDO::PARAM_INT);
    $abfrage->bindValue(2, $typ);
    $abfrage->bindValue(3, $roh, PDO::PARAM_LOB);
    $abfrage->execute();
    return ['ok' => true, 'bild' => bildVersion($db, $id)];
}

// Kompakt als Listen: [id, station_id, zeit in ms, besucher_id oder null, sprache]
function besucheLesen(PDO $db): array
{
    // Die Verbindung steht auf UTC (siehe oben), daher rechnet UNIX_TIMESTAMP richtig
    $abfrage = $db->query('SELECT id, station_id, UNIX_TIMESTAMP(zeit) AS sek, besucher_id, sprache FROM kz_besuche ORDER BY id');
    $liste = [];
    while ($z = $abfrage->fetch(PDO::FETCH_NUM)) {
        $liste[] = [(int)$z[0], (int)$z[1], (int)$z[2] * 1000, $z[3], $z[4]];
    }
    return $liste;
}

function pruefeStationVorhanden(PDO $db, int $id): void
{
    $abfrage = $db->prepare('SELECT COUNT(*) FROM kz_stationen WHERE id = ?');
    $abfrage->execute([$id]);
    if ((int)$abfrage->fetchColumn() === 0) throw new KzFehler('Station nicht gefunden.');
}

function stationSpeichern(PDO $db, array $d): array
{
    $name = mb_substr(trim((string)($d['name'] ?? '')), 0, 80);
    $text = mb_substr(trim((string)($d['text'] ?? '')), 0, 3000);
    if ($name === '') throw new KzFehler('Bitte einen Namen eingeben.');

    // Ältere Fassungen von admin.js schicken keinen Standort: dann bleibt der alte erhalten
    $mitOrt = array_key_exists('lat', $d) || array_key_exists('lon', $d);
    [$lat, $lon] = $mitOrt ? leseOrt($d) : [null, null];

    $id = (int)($d['id'] ?? 0);
    if ($id > 0) {
        pruefeStationVorhanden($db, $id);
        if ($mitOrt) {
            $abfrage = $db->prepare('UPDATE kz_stationen SET name = ?, text = ?, lat = ?, lon = ? WHERE id = ?');
            $abfrage->execute([$name, $text, $lat, $lon, $id]);
        } else {
            $abfrage = $db->prepare('UPDATE kz_stationen SET name = ?, text = ? WHERE id = ?');
            $abfrage->execute([$name, $text, $id]);
        }
        return ['id' => $id];
    }
    $abfrage = $db->prepare('INSERT INTO kz_stationen (name, text, lat, lon) VALUES (?, ?, ?, ?)');
    $abfrage->execute([$name, $text, $lat, $lon]);
    return ['id' => (int)$db->lastInsertId()];
}

// Standort prüfen: beide Werte als Zahl im gültigen Bereich, oder beide leer (= kein Ort)
function leseOrt(array $d): array
{
    $lat = $d['lat'] ?? null;
    $lon = $d['lon'] ?? null;
    if ($lat === null && $lon === null) return [null, null];
    if (!is_int($lat) && !is_float($lat) || !is_int($lon) && !is_float($lon)
        || $lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) {
        throw new KzFehler('Der Standort ist ungültig.');
    }
    // Als Text mit 6 Nachkommastellen (ca. 10 cm genau), passend zu DECIMAL(9,6)
    return [number_format((float)$lat, 6, '.', ''), number_format((float)$lon, 6, '.', '')];
}


// ---------- Umfrage ----------

// Alle Fragen in der eingestellten Reihenfolge
function fragenLesen(PDO $db, bool $nurAktive): array
{
    $zeilen = $db->query('SELECT id, text, typ, antworten, aktiv FROM kz_fragen'
        . ($nurAktive ? ' WHERE aktiv = 1' : '') . ' ORDER BY reihenfolge, id')->fetchAll(PDO::FETCH_ASSOC);
    return array_map(fn($z) => [
        'id' => (int)$z['id'], 'text' => $z['text'], 'typ' => $z['typ'],
        'antworten' => json_decode($z['antworten'], true) ?: [], 'aktiv' => (bool)$z['aktiv'],
    ], $zeilen);
}

// Für die Besucherseite: aktive Fragen mit fertigen Antwortmöglichkeiten.
// "wert" wird gespeichert, "text" angezeigt.
function fragenOeffentlich(PDO $db): array
{
    try {
        $fragen = fragenLesen($db, true);
    } catch (PDOException $e) {
        return [];   // Tabelle gibt es noch nicht (vor dem ersten Admin-Login): dann eben keine Fragen
    }
    $stationen = $db->query('SELECT id, name FROM kz_stationen WHERE aktiv = 1 ORDER BY id')->fetchAll(PDO::FETCH_ASSOC);
    $liste = [];
    foreach ($fragen as $f) {
        $antworten = $f['typ'] === 'stationen'
            ? array_map(fn($z) => ['wert' => (string)$z['id'], 'text' => $z['name']], $stationen)
            : array_map(fn($a) => ['wert' => $a, 'text' => $a], $f['antworten']);
        if ($antworten) $liste[] = ['id' => $f['id'], 'text' => $f['text'], 'antworten' => $antworten];
    }
    return $liste;
}

function antwortEintragen(PDO $db, array $d): array
{
    $frageId = (int)($d['frage_id'] ?? 0);
    $stationId = (int)($d['station_id'] ?? 0);
    $antwort = $d['antwort'] ?? null;

    $pruefen = $db->prepare('SELECT COUNT(*) FROM kz_stationen WHERE id = ? AND aktiv = 1');
    $pruefen->execute([$stationId]);
    if ((int)$pruefen->fetchColumn() === 0) throw new KzFehler('Station unbekannt');

    // Nur Antworten annehmen, die gerade wirklich zur Auswahl stehen (kein freier Text)
    foreach (fragenOeffentlich($db) as $f) {
        if ($f['id'] !== $frageId || !in_array($antwort, array_column($f['antworten'], 'wert'), true)) continue;
        $tag = (new DateTimeImmutable('now', new DateTimeZone('Europe/Berlin')))->format('Y-m-d');
        $eintragen = $db->prepare('INSERT INTO kz_antworten (frage_id, station_id, tag, antwort) VALUES (?, ?, ?, ?)');
        $eintragen->execute([$frageId, $stationId, $tag, $antwort]);
        return ['ok' => true];
    }
    throw new KzFehler('Frage oder Antwort unbekannt');
}

// Zusammengefasst: [frage_id, station_id, Tag "2027-06-10", antwort, Anzahl]
function antwortenLesen(PDO $db): array
{
    $zeilen = $db->query('SELECT frage_id, station_id, tag, antwort, COUNT(*) AS anzahl
                          FROM kz_antworten GROUP BY frage_id, station_id, tag, antwort
                          ORDER BY tag, frage_id')->fetchAll(PDO::FETCH_NUM);
    return array_map(fn($z) => [(int)$z[0], (int)$z[1], (string)$z[2], (string)$z[3], (int)$z[4]], $zeilen);
}

function frageHolen(PDO $db, int $id): array
{
    $abfrage = $db->prepare('SELECT id, typ FROM kz_fragen WHERE id = ?');
    $abfrage->execute([$id]);
    $z = $abfrage->fetch(PDO::FETCH_ASSOC);
    if (!$z) throw new KzFehler('Frage nicht gefunden.');
    return $z;
}

function frageSpeichern(PDO $db, array $d): array
{
    $saeubern = fn($w, int $max) => is_string($w) ? mb_substr(trim((string)preg_replace('/\s+/u', ' ', $w)), 0, $max) : '';
    $text = $saeubern($d['text'] ?? '', 160);
    if ($text === '') throw new KzFehler('Bitte eine Frage eingeben.');

    $typ = $d['typ'] ?? '';
    if (!in_array($typ, ['auswahl', 'stationen'], true)) throw new KzFehler('Art der Antwort ungültig.');

    $antworten = [];
    if ($typ === 'auswahl') {
        foreach (is_array($d['antworten'] ?? null) ? $d['antworten'] : [] as $a) {
            $a = $saeubern($a, 60);
            if ($a !== '') $antworten[mb_strtolower($a)] ??= $a;   // doppelte Antworten nur einmal
        }
        $antworten = array_values($antworten);
        if (count($antworten) < 2 || count($antworten) > 10) throw new KzFehler('Bitte 2 bis 10 verschiedene Antworten eingeben.');
    }
    $json = json_encode($antworten, JSON_UNESCAPED_UNICODE);

    $id = (int)($d['id'] ?? 0);
    if ($id > 0) {
        $alt = frageHolen($db, $id);
        if ($alt['typ'] !== $typ) {
            $abfrage = $db->prepare('SELECT COUNT(*) FROM kz_antworten WHERE frage_id = ?');
            $abfrage->execute([$id]);
            if ((int)$abfrage->fetchColumn() > 0) {
                throw new KzFehler('Zu dieser Frage gibt es schon Antworten. Für eine andere Antwortart bitte eine neue Frage anlegen.');
            }
        }
        $abfrage = $db->prepare('UPDATE kz_fragen SET text = ?, typ = ?, antworten = ? WHERE id = ?');
        $abfrage->execute([$text, $typ, $json, $id]);
        return ['id' => $id];
    }
    $platz = (int)$db->query('SELECT COALESCE(MAX(reihenfolge), 0) + 1 FROM kz_fragen')->fetchColumn();
    $abfrage = $db->prepare('INSERT INTO kz_fragen (text, typ, antworten, reihenfolge) VALUES (?, ?, ?, ?)');
    $abfrage->execute([$text, $typ, $json, $platz]);
    return ['id' => (int)$db->lastInsertId()];
}

// Neue Reihenfolge: Liste aller Frage-Nummern von oben nach unten
function fragenSortieren(PDO $db, array $d): array
{
    $ids = is_array($d['ids'] ?? null) ? array_values($d['ids']) : [];
    $abfrage = $db->prepare('UPDATE kz_fragen SET reihenfolge = ? WHERE id = ?');
    $db->beginTransaction();
    foreach ($ids as $platz => $id) $abfrage->execute([$platz + 1, (int)$id]);
    $db->commit();
    return ['ok' => true];
}
