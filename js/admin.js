// =====================================================================
// admin.js – Auswertung für das Projektteam
// ---------------------------------------------------------------------
// Anmeldung mit dem Admin-Passwort aus server/konfiguration.php (IONOS).
// Das Passwort bleibt nur im Arbeitsspeicher dieser Seite: Nach dem
// Neuladen oder Abmelden muss es neu eingegeben werden.
//
// Mit admin.html?demo=1 läuft alles mit erfundenen Daten, ohne Anmeldung.
// =====================================================================

(() => {
  const $ = (id) => document.getElementById(id);
  const { el, zahl } = Diagramm;
  const cfg = KZ.cfg;

  const demo = new URLSearchParams(location.search).get("demo") === "1";
  let passwort = "";   // nur im Arbeitsspeicher, nie im Browser gespeichert

  const PAUSE_MS = (cfg.routenPauseMinuten || 30) * 60000;  // gleiche Station kurz hintereinander = 1 Besuch
  const TOUR_PAUSE_MS = 6 * 3600000;                         // länger als 6 h dazwischen = neuer Rundgang

  let stationen = [];   // {id, name, text, aktiv}
  let besuche = [];     // {id, station_id, t, besucher_id, sprache, tag, stunde, wtag}
  let waerme = [];      // Wärmebildkamera pro Station und Stunde: {station_id, t, personen, verweil, minuten, qualitaet, tag, stunde}
  let fragen = [];      // Umfrage: {id, text, typ, antworten, aktiv} in der eingestellten Reihenfolge
  let antworten = [];   // Umfrage: {frage_id, station_id, tag, antwort, anzahl}
  let bearbeiteFrage = 0;
  let bearbeiteId = 0;
  let gewaehlterBesucher = null;
  let fotoNeu = null;          // zugeschnittenes Foto als Data-URL, wartet aufs Speichern
  let fotoEntfernen = false;   // vorhandenes Foto beim Speichern löschen

  const FOTO_BREITE = 900, FOTO_HOEHE = 1200;   // Hochformat 3:4

  // Karte: Wege mit weniger Personen werden ausgeblendet, damit niemand einzeln erkennbar ist
  const KARTE_MINDESTENS = cfg.karteMindestPersonen || 3;
  let stroeme = null;          // Karte im Reiter "Karte" (wird erst beim ersten Öffnen angelegt)
  let ortWahl = null;          // kleine Karte im Stationsformular
  let ortNeu = null;           // gewählter Standort [lat, lon] oder null
  let kartenTage = [];         // Tage für den Schieberegler
  let abspielen = null;        // Zeitgeber für "Abspielen"


  // ===================================================================
  // Zeit in Münster (Europe/Berlin), unabhängig vom Gerät
  // ===================================================================

  const zerleger = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", hourCycle: "h23", weekday: "short",
  });
  const WOCHENTAGE = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  function zerlege(ms) {
    const t = {};
    for (const teil of zerleger.formatToParts(new Date(ms))) t[teil.type] = teil.value;
    return { tag: t.year + "-" + t.month + "-" + t.day, stunde: parseInt(t.hour, 10), wtag: WOCHENTAGE.indexOf(t.weekday) };
  }

  function uhrzeit(ms, mitDatum) {
    return new Date(ms).toLocaleString("de-DE", Object.assign(
      { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" },
      mitDatum ? { day: "2-digit", month: "2-digit", year: "numeric" } : {}));
  }

  function heute() { return zerlege(Date.now()).tag; }

  // "2027-06-10" + n Tage
  function tagPlus(tag, n) {
    const d = new Date(tag + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function median(liste) {
    if (!liste.length) return undefined;
    const s = [...liste].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  function prozent(teil, ganz) {
    return ganz ? Math.round(teil / ganz * 100) + " %" : "–";
  }


  // ===================================================================
  // Anmelden, Daten laden
  // ===================================================================

  function zeigeLogin(text, fehler) {
    $("login").classList.remove("versteckt");
    $("app").classList.add("versteckt");
    $("l-meldung").textContent = text || "";
    $("l-meldung").className = "meldung " + (fehler ? "fehler" : "");
  }

  function zeigeApp() {
    $("login").classList.add("versteckt");
    $("app").classList.remove("versteckt");
    zeichneAlles();
  }

  async function start() {
    if (demo) {
      $("demo-hinweis").classList.remove("versteckt");
      $("kopfinfo").textContent = "Demo-Modus";
      erzeugeDemoDaten();
      zeigeApp();
      return;
    }
    if (!KZ.konfiguriert) { zeigeLogin("In config.js fehlt die Adresse von api.php (apiUrl).", true); return; }
    zeigeLogin();
  }

  async function anmelden() {
    $("l-meldung").textContent = "Melde an und lade Daten …";
    $("l-meldung").className = "meldung";
    passwort = $("l-pass").value;
    try {
      await ladeDaten();
    } catch (e) {
      passwort = "";
      zeigeLogin(e.message, true);
      return;
    }
    $("l-pass").value = "";
    $("kopfinfo").textContent = "angemeldet";
    $("abmelden").classList.remove("versteckt");
    zeigeApp();
  }

  // Holt alle Stationen und Besuche aus der Datenbank (nur mit Passwort)
  async function ladeDaten() {
    $("f-info").textContent = "lade …";
    const d = await KZ.senden({ aktion: "daten", passwort });
    stationen = d.stationen;
    // Besuche kommen kompakt als Listen: [id, station_id, zeit in ms, besucher_id, sprache]
    besuche = d.besuche.map((b) => aufbereiten(b[0], b[1], b[2], b[3], b[4]));
    // Wärmebild: [station_id, Stundenbeginn in ms, Personen, Verweildauer, Messminuten, Qualität]
    waerme = (d.waerme || []).map((w) => waermeEintrag(w[0], w[1], w[2], w[3], w[4], w[5]));
    fragen = d.fragen || [];
    // Antworten: [frage_id, station_id, Tag, Antwort, Anzahl]
    antworten = (d.antworten || []).map((a) => ({ frage_id: a[0], station_id: a[1], tag: a[2], antwort: a[3], anzahl: a[4] }));
  }

  function waermeEintrag(stationId, t, personen, verweil, minuten, qualitaet) {
    return Object.assign({ station_id: stationId, t, personen, verweil, minuten, qualitaet }, zerlege(t));
  }

  function aufbereiten(id, stationId, t, besucherId, sprache) {
    return Object.assign({ id, station_id: stationId, t, besucher_id: besucherId, sprache }, zerlege(t));
  }


  // ===================================================================
  // Filter und Hilfen
  // ===================================================================

  function gefiltert() {
    const von = $("von").value, bis = $("bis").value;
    return besuche.filter((b) => (!von || b.tag >= von) && (!bis || b.tag <= bis));
  }

  function gefiltertWaerme() {
    const von = $("von").value, bis = $("bis").value;
    return waerme.filter((w) => (!von || w.tag >= von) && (!bis || w.tag <= bis));
  }

  // Wärmebild und QR-Scans vergleichen: nur Station + Stunde, in der die Kamera gemessen hat.
  // Ergebnis pro Station und insgesamt, dazu beide Reihen nach Uhrzeit.
  function vergleicheWaerme(liste, wliste) {
    const schluessel = (x) => x.station_id + "|" + x.tag + "|" + x.stunde;
    const gemessen = new Set(wliste.map(schluessel));
    const proStation = new Map();
    const eintrag = (id) => {
      if (!proStation.has(id)) proStation.set(id, { personen: 0, scans: 0, verweilSumme: 0, mitVerweil: 0, minuten: 0 });
      return proStation.get(id);
    };
    const nachStunde = { personen: new Array(24).fill(0), scans: new Array(24).fill(0) };
    for (const w of wliste) {
      const e = eintrag(w.station_id);
      e.personen += w.personen;
      e.minuten += w.minuten;
      if (w.verweil !== null && w.personen) { e.verweilSumme += w.verweil * w.personen; e.mitVerweil += w.personen; }
      nachStunde.personen[w.stunde] += w.personen;
    }
    for (const b of liste) {
      if (!gemessen.has(schluessel(b))) continue;
      eintrag(b.station_id).scans++;
      nachStunde.scans[b.stunde]++;
    }
    let personen = 0, scans = 0;
    for (const e of proStation.values()) { personen += e.personen; scans += e.scans; }
    return { proStation, personen, scans, quote: personen ? scans / personen : null, nachStunde };
  }

  function stationsName(id) {
    const s = stationen.find((x) => x.id === id);
    return s ? s.name : "Station " + id;
  }

  // Stationen, die aktiv sind oder in den Daten vorkommen
  function relevanteStationen(liste) {
    const ids = new Set(liste.map((b) => b.station_id));
    return stationen.filter((s) => s.aktiv || ids.has(s.id));
  }

  // Pro Besucher (mit Cookie) die Schritte in zeitlicher Reihenfolge.
  // Gleiche Station kurz hintereinander zählt nur einmal.
  function berechneRundgaenge(liste) {
    const proBesucher = new Map();
    for (const b of liste) {
      if (!b.besucher_id) continue;
      if (!proBesucher.has(b.besucher_id)) proBesucher.set(b.besucher_id, []);
      proBesucher.get(b.besucher_id).push(b);
    }
    const rundgaenge = [];
    for (const [id, eigene] of proBesucher) {
      eigene.sort((a, b) => a.t - b.t);
      const schritte = [];
      for (const b of eigene) {
        const letzter = schritte[schritte.length - 1];
        if (letzter && letzter.station_id === b.station_id && b.t - letzter.t < PAUSE_MS) continue;
        schritte.push(b);
      }
      rundgaenge.push({
        id, schritte,
        tage: new Set(eigene.map((b) => b.tag)).size,
        stationen: new Set(schritte.map((s) => s.station_id)).size,
        zuletzt: eigene[eigene.length - 1].t,
      });
    }
    return rundgaenge;
  }


  // ===================================================================
  // Zeichnen
  // ===================================================================

  function zeichneAlles() {
    const liste = gefiltert();
    const rundgaenge = berechneRundgaenge(liste);
    const vergleich = vergleicheWaerme(liste, gefiltertWaerme());
    $("f-info").textContent = zahl(liste.length) + " von " + zahl(besuche.length) + " Scans im Zeitraum";
    zeichneUebersicht(liste, rundgaenge, vergleich);
    zeichneZeitverlauf(liste, vergleich);
    zeichneRouten(liste, rundgaenge);
    if (stroeme) { stelleTageEin(liste); zeichneKarte(); }
    zeichneEinzelne(rundgaenge);
    zeichneFragen();
    zeichneStationen();
    zeichneQrCodes();
  }

  function kachel(ziel, wert, name, titel) {
    const k = el("div", "karte kachel");
    k.appendChild(el("div", "wert", wert));
    k.appendChild(el("div", "name", name));
    if (titel) k.title = titel;
    ziel.appendChild(k);
  }

  // ---------- Übersicht ----------
  function zeichneUebersicht(liste, rundgaenge, vergleich) {
    const k = $("kacheln");
    k.innerHTML = "";
    const mitId = liste.filter((b) => b.besucher_id).length;
    const qMin = cfg.scanquoteMinProzent || 8, qMax = cfg.scanquoteMaxProzent || 12;

    kachel(k, zahl(liste.length), "Scans im Zeitraum");
    kachel(k, zahl(liste.filter((b) => b.tag === heute()).length), "Scans heute");
    kachel(k, zahl(rundgaenge.length), "Besucher mit Cookie", "verschiedene pseudonyme Kennungen");
    kachel(k, prozent(mitId, liste.length), "Zustimmung zum Cookie", "Anteil der Scans mit Kennung");
    if (vergleich.quote) {
      // Gemessene Scanquote: QR-Scans ÷ Personen laut Wärmebild (gleiche Station, gleiche Stunden)
      kachel(k, prozent(vergleich.scans, vergleich.personen), "Scanquote (gemessen)",
        zahl(vergleich.scans) + " Scans bei " + zahl(vergleich.personen) + " Personen laut Wärmebildkamera");
      kachel(k, "ca. " + zahl(Math.round(liste.length / vergleich.quote)), "hochgerechnete Besucher",
        "alle Scans im Zeitraum ÷ gemessene Scanquote (angenommen: an allen Stationen gleich)");
    } else {
      kachel(k, zahl(Math.round(liste.length * 100 / qMax)) + "–" + zahl(Math.round(liste.length * 100 / qMin)),
        "hochgerechnete Besucher", "geschätzte Scanquote " + qMin + "–" + qMax + " % (noch keine Wärmebild-Daten)");
    }
    zeichneWaermeTabelle(vergleich);

    const proStation = new Map();
    for (const b of liste) proStation.set(b.station_id, (proStation.get(b.station_id) || 0) + 1);
    Diagramm.balkenListe($("ue-stationen"),
      relevanteStationen(liste).map((s) => [s.id + " · " + s.name, proStation.get(s.id) || 0])
        .sort((a, b) => b[1] - a[1]));

    const proSprache = new Map();
    for (const b of liste) proSprache.set(b.sprache, (proSprache.get(b.sprache) || 0) + 1);
    Diagramm.balkenListe($("ue-sprachen"),
      [...proSprache].map(([c, n]) => [c === "--" ? "unbekannt" : c, n]).sort((a, b) => b[1] - a[1]));  }

  // Tabelle: pro Station mit Kamera Personen, Scans in derselben Zeit, Scanquote, Verweildauer
  function zeichneWaermeTabelle(vergleich) {
    const ziel = $("ue-waerme");
    ziel.innerHTML = "";
    if (!vergleich.proStation.size) {
      ziel.appendChild(el("div", "leer", "Noch keine Daten der Wärmebildkamera im Zeitraum."));
      return;
    }
    const tabelle = el("table", "liste");
    const kopf = el("tr");
    for (const [text, klasse] of [["Station", ""], ["Personen (Wärmebild)", "zahl"], ["QR-Scans gleiche Zeit", "zahl"],
      ["Scanquote", "zahl"], ["Ø Verweildauer", "zahl nur-breit"], ["Messzeit", "zahl nur-breit"]]) {
      kopf.appendChild(el("th", klasse, text));
    }
    const thead = el("thead");
    thead.appendChild(kopf);
    tabelle.appendChild(thead);
    const tbody = el("tbody");
    for (const [id, e] of [...vergleich.proStation].sort((a, b) => a[0] - b[0])) {
      const tr = el("tr");
      tr.appendChild(el("td", "", id + " · " + stationsName(id)));
      tr.appendChild(el("td", "zahl", zahl(e.personen)));
      tr.appendChild(el("td", "zahl", zahl(e.scans)));
      tr.appendChild(el("td", "zahl", prozent(e.scans, e.personen)));
      tr.appendChild(el("td", "zahl nur-breit", e.mitVerweil ? Math.round(e.verweilSumme / e.mitVerweil) + " s" : "–"));
      const stunden = e.minuten / 60;
      tr.appendChild(el("td", "zahl nur-breit", stunden >= 1 ? zahl(Math.round(stunden)) + " h" : Math.round(e.minuten) + " Min."));
      tbody.appendChild(tr);
    }
    tabelle.appendChild(tbody);
    ziel.appendChild(tabelle);
  }

  // ---------- Zeitverlauf ----------
  function zeichneZeitverlauf(liste, vergleich) {
    if (vergleich.personen || vergleich.scans) {
      Diagramm.vergleichProStunde($("z-waerme-vergleich"), vergleich.nachStunde.personen, vergleich.nachStunde.scans);
    } else {
      $("z-waerme-vergleich").innerHTML = "";
      $("z-waerme-vergleich").appendChild(el("div", "leer", "Noch keine Daten der Wärmebildkamera im Zeitraum."));
    }
    // Scans pro Tag, auch Tage ohne Scans
    const proTag = new Map();
    for (const b of liste) {
      const e = proTag.get(b.tag) || { mit: 0, ohne: 0 };
      if (b.besucher_id) e.mit++; else e.ohne++;
      proTag.set(b.tag, e);
    }
    const tage = [];
    if (liste.length) {
      const sortiert = [...proTag.keys()].sort();
      let tag = $("von").value || sortiert[0];
      const ende = $("bis").value || sortiert[sortiert.length - 1];
      for (let i = 0; tag <= ende && i < 400; i++, tag = tagPlus(tag, 1)) {
        const e = proTag.get(tag) || { mit: 0, ohne: 0 };
        tage.push({ tag, mit: e.mit, ohne: e.ohne });
      }
    }
    Diagramm.saeulenProTag($("z-tage"), tage);

    const matrix = Array.from({ length: 7 }, () => new Array(24).fill(0));
    const stunden = new Array(24).fill(0);
    for (const b of liste) { matrix[b.wtag][b.stunde]++; stunden[b.stunde]++; }
    Diagramm.waermekarte($("z-waerme"), matrix);
    Diagramm.saeulenProStunde($("z-stunden"), stunden);
  }

  // ---------- Routen ----------
  function zeichneRouten(liste, rundgaenge) {
    const k = $("r-kacheln");
    k.innerHTML = "";

    // Dauer der Rundgänge (ein Rundgang endet nach mehr als 6 h Pause)
    const gesamtdauern = [];
    for (const r of rundgaenge) {
      let tourStart = r.schritte[0].t;
      for (let i = 1; i < r.schritte.length; i++) {
        const a = r.schritte[i - 1], b = r.schritte[i];
        if (b.t - a.t > TOUR_PAUSE_MS) {                 // neuer Tag/neuer Rundgang
          if (a.t > tourStart) gesamtdauern.push((a.t - tourStart) / 60000);
          tourStart = b.t;
        }
      }
      const letzter = r.schritte[r.schritte.length - 1].t;
      if (letzter > tourStart) gesamtdauern.push((letzter - tourStart) / 60000);
    }

    const mitMehreren = rundgaenge.filter((r) => r.stationen >= 2).length;
    kachel(k, zahl(rundgaenge.length), "Besucher mit Rundgang");
    kachel(k, rundgaenge.length ? (rundgaenge.reduce((s, r) => s + r.stationen, 0) / rundgaenge.length).toFixed(1).replace(".", ",") : "–",
      "Ø Stationen pro Besucher");
    kachel(k, prozent(mitMehreren, rundgaenge.length), "sehen 2+ Stationen");
    const md = median(gesamtdauern);
    kachel(k, md !== undefined ? Math.round(md) + " Min." : "–", "Dauer eines Rundgangs (Median)",
      "von der ersten bis zur letzten Station, nur Rundgänge mit 2+ Stationen");
    kachel(k, zahl(rundgaenge.filter((r) => r.tage >= 2).length), "Wiederkehrer", "an mindestens 2 Tagen da");

    // Häufigste Rundgänge (komplette Reihenfolge)
    const folgen = new Map();
    for (const r of rundgaenge) {
      const schluessel = r.schritte.map((s) => s.station_id).join(" → ");
      folgen.set(schluessel, (folgen.get(schluessel) || 0) + 1);
    }
    const top = [...folgen].sort((a, b) => b[1] - a[1]).slice(0, 12);
    const topZiel = $("r-top");
    Diagramm.balkenListe(topZiel, top.map(([folge, n]) => [folge, n]));
    // Namen als Tooltip
    [...topZiel.querySelectorAll(".zeile")].forEach((zeile, i) => {
      zeile.title = top[i][0].split(" → ").map((id) => stationsName(Number(id))).join(" → ");
    });
    if (top.length) {
      topZiel.appendChild(el("p", "klein", "Zahlen = Stationsnummern. Mit der Maus über eine Zeile fahren zeigt die Namen."));
    }

    // Einstieg und Ausstieg
    const start = new Map(), ende = new Map();
    for (const r of rundgaenge) {
      const a = r.schritte[0].station_id, z = r.schritte[r.schritte.length - 1].station_id;
      start.set(a, (start.get(a) || 0) + 1);
      ende.set(z, (ende.get(z) || 0) + 1);
    }
    const alsListe = (m) => [...m].map(([id, n]) => [id + " · " + stationsName(id), n]).sort((a, b) => b[1] - a[1]);
    Diagramm.balkenListe($("r-start"), alsListe(start));
    Diagramm.balkenListe($("r-ende"), alsListe(ende));

    // Verteilung: wie viele verschiedene Stationen
    const verteilung = new Map();
    for (const r of rundgaenge) verteilung.set(r.stationen, (verteilung.get(r.stationen) || 0) + 1);
    Diagramm.balkenListe($("r-anzahl"),
      [...verteilung].sort((a, b) => a[0] - b[0]).map(([n, anz]) => [n + (n === 1 ? " Station" : " Stationen"), anz]));
  }

  // ---------- Karte: Besucherströme ----------
  const hatOrt = (s) => typeof s.lat === "number" && typeof s.lon === "number";

  // Wird beim ersten Öffnen des Reiters aufgerufen (vorher ist die Karte unsichtbar und hat keine Größe)
  function oeffneKarte() {
    if (!Karte.verfuegbar()) {
      $("k-info").textContent = "Die Kartenbibliothek konnte nicht geladen werden (Internetverbindung?).";
      return;
    }
    const erstesMal = !stroeme;
    if (erstesMal) stroeme = Karte.stroemeKarte($("k-karte"));
    stroeme.groesse();
    if (erstesMal) {
      stelleTageEin(gefiltert());
      zeichneKarte();
      stroeme.einpassen(stationen.filter(hatOrt).map((s) => ({ ort: [s.lat, s.lon] })));
    }
  }

  // Schieberegler: 0 = alle Tage im Zeitraum, danach jeder einzelne Tag
  function stelleTageEin(liste) {
    stoppeAbspielen();
    kartenTage = [];
    if (liste.length) {
      const sortiert = liste.map((b) => b.tag).sort();
      let tag = $("von").value || sortiert[0];
      const ende = $("bis").value || sortiert[sortiert.length - 1];
      for (let i = 0; tag <= ende && i < 400; i++, tag = tagPlus(tag, 1)) kartenTage.push(tag);
    }
    $("k-tag").max = String(kartenTage.length);
    $("k-tag").value = "0";
  }

  function gewaehlterTag() {
    const i = Number($("k-tag").value);
    return i > 0 ? kartenTage[i - 1] : null;
  }

  function zeichneKarte() {
    if (!stroeme) return;
    const tag = gewaehlterTag();
    $("k-tag-text").textContent = tag
      ? new Date(tag + "T12:00:00Z").toLocaleDateString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" })
      : "alle Tage im Zeitraum";

    const liste = gefiltert().filter((b) => !tag || b.tag === tag);
    const rundgaenge = berechneRundgaenge(liste);

    // Scans, Start und Ende pro Station
    const scans = new Map(), start = new Map(), ende = new Map();
    const plus = (m, id) => m.set(id, (m.get(id) || 0) + 1);
    for (const b of liste) plus(scans, b.station_id);
    for (const r of rundgaenge) {
      plus(start, r.schritte[0].station_id);
      plus(ende, r.schritte[r.schritte.length - 1].station_id);
    }

    // Direkte Wege von Station zu Station (nicht über eine lange Pause hinweg)
    const wege = new Map();
    for (const r of rundgaenge) {
      for (let i = 1; i < r.schritte.length; i++) {
        const a = r.schritte[i - 1], b = r.schritte[i];
        if (a.station_id === b.station_id || b.t - a.t > TOUR_PAUSE_MS) continue;
        plus(wege, a.station_id + ">" + b.station_id);
      }
    }

    // Personen laut Wärmebildkamera (nur Stationen mit Kamera)
    const personen = new Map();
    for (const w of gefiltertWaerme()) {
      if (!tag || w.tag === tag) personen.set(w.station_id, (personen.get(w.station_id) || 0) + w.personen);
    }

    const mitOrt = relevanteStationen(liste).filter(hatOrt);
    const ohneOrt = relevanteStationen(liste).filter((s) => !hatOrt(s));
    const ids = new Set(mitOrt.map((s) => s.id));
    const alleWege = [...wege].map(([k, anzahl]) => {
      const [von, nach] = k.split(">").map(Number);
      return { von, nach, anzahl };
    }).filter((w) => ids.has(w.von) && ids.has(w.nach));
    const gezeigt = alleWege.filter((w) => w.anzahl >= KARTE_MINDESTENS);

    stroeme.zeichne({
      punkte: mitOrt.map((s) => ({
        id: s.id, name: s.name, ort: [s.lat, s.lon],
        scans: scans.get(s.id) || 0, start: start.get(s.id) || 0, ende: ende.get(s.id) || 0,
        personen: personen.has(s.id) ? personen.get(s.id) : null,
      })),
      wege: gezeigt,
    });

    const info = [];
    info.push(gezeigt.length + (gezeigt.length === 1 ? " Weg" : " Wege") + " mit "
      + gezeigt.reduce((s, w) => s + w.anzahl, 0) + " Personen angezeigt");
    const versteckt = alleWege.length - gezeigt.length;
    if (versteckt) info.push(versteckt + (versteckt === 1 ? " Weg" : " Wege") + " mit weniger als "
      + KARTE_MINDESTENS + " Personen ausgeblendet (Datenschutz)");
    if (ohneOrt.length) info.push("ohne Standort: " + ohneOrt.map((s) => s.id + " · " + s.name).join(", ")
      + " (im Reiter „Stationen“ unter „Ändern“ festlegen)");
    $("k-info").textContent = info.join(" · ");
  }

  function stoppeAbspielen() {
    if (abspielen) clearInterval(abspielen);
    abspielen = null;
    $("k-abspielen").textContent = "▶ Abspielen";
  }

  // Geht Tag für Tag durch den Zeitraum
  function schalteAbspielen() {
    if (abspielen) { stoppeAbspielen(); return; }
    if (!kartenTage.length) return;
    if (Number($("k-tag").value) >= kartenTage.length) $("k-tag").value = "0";
    $("k-abspielen").textContent = "⏸ Anhalten";
    const weiter = () => {
      const i = Number($("k-tag").value) + 1;
      if (i > kartenTage.length) { stoppeAbspielen(); return; }
      $("k-tag").value = String(i);
      zeichneKarte();
    };
    weiter();
    abspielen = setInterval(weiter, 1200);
  }

  // ---------- Einzelne Rundgänge ----------
  function zeichneEinzelne(rundgaenge) {
    const tbody = $("e-liste");
    tbody.innerHTML = "";
    const sortiert = [...rundgaenge].sort((a, b) => b.zuletzt - a.zuletzt).slice(0, 300);
    if (!sortiert.length) {
      const tr = el("tr");
      const td = el("td", "leer", "Keine Besucher mit Cookie im Zeitraum.");
      td.colSpan = 3;
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    for (const r of sortiert) {
      const tr = el("tr");
      tr.style.cursor = "pointer";
      if (r.id === gewaehlterBesucher) tr.style.background = "var(--blau-hell)";
      tr.appendChild(el("td", "", "#" + r.id.slice(0, 6)));
      tr.appendChild(el("td", "", r.schritte.map((s) => s.station_id).join(" → ")));
      tr.appendChild(el("td", "nur-breit klein", uhrzeit(r.zuletzt, true)));
      tr.onclick = () => { gewaehlterBesucher = r.id; zeichneEinzelne(rundgaenge); };
      tbody.appendChild(tr);
    }

    const r = rundgaenge.find((x) => x.id === gewaehlterBesucher);
    const leiste = $("e-zeitleiste");
    leiste.innerHTML = "";
    if (!r) {
      $("e-titel").textContent = "Rundgang";
      $("e-unter").textContent = "Links einen Besucher auswählen.";
      return;
    }
    $("e-titel").textContent = "Rundgang von #" + r.id.slice(0, 6);
    $("e-unter").textContent = r.schritte.length + " Besuche an " + r.stationen + " Stationen, an "
      + r.tage + (r.tage === 1 ? " Tag" : " Tagen");
    r.schritte.forEach((s, i) => {
      const li = el("li");
      if (i > 0) {
        const vorher = r.schritte[i - 1];
        const min = Math.round((s.t - vorher.t) / 60000);
        li.appendChild(el("div", "abstand", s.tag !== vorher.tag ? "an einem anderen Tag"
          : min < 60 ? "+" + min + " Min." : "+" + Math.floor(min / 60) + " h " + (min % 60) + " Min."));
      }
      li.appendChild(el("div", "", s.station_id + " · " + stationsName(s.station_id)));
      li.appendChild(el("div", "wann", uhrzeit(s.t, true) + " Uhr"));
      leiste.appendChild(li);
    });
  }

  // ---------- Fragen an Besucher ----------
  function gefiltertAntworten() {
    const von = $("von").value, bis = $("bis").value;
    return antworten.filter((a) => (!von || a.tag >= von) && (!bis || a.tag <= bis));
  }

  const summe = (liste) => liste.reduce((s, a) => s + a.anzahl, 0);
  const antwortText = (frage, wert) => frage.typ === "stationen" ? stationsName(Number(wert)) : wert;

  function zeichneFragen() {
    const tbody = $("u-liste");
    tbody.innerHTML = "";
    if (!fragen.length) {
      const tr = el("tr"), td = el("td", "leer", "Noch keine Fragen angelegt.");
      td.colSpan = 5;
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
    fragen.forEach((f, i) => {
      const tr = el("tr");
      const platz = el("td");
      const pfeile = el("div", "pfeile");
      for (const [zeichen, richtung, name] of [["↑", -1, "nach oben"], ["↓", 1, "nach unten"]]) {
        const knopf = el("button", "knopf leise klein-knopf", zeichen);
        knopf.title = name;
        knopf.setAttribute("aria-label", "„" + f.text + "“ " + name);
        knopf.disabled = !fragen[i + richtung];
        knopf.onclick = () => verschiebeFrage(i, i + richtung);
        pfeile.appendChild(knopf);
      }
      platz.appendChild(pfeile);
      tr.appendChild(platz);

      const text = el("td");
      text.appendChild(el("div", "", f.text));
      text.appendChild(el("div", "klein", f.typ === "stationen" ? "Liste der Skulpturen" : f.antworten.join(" · ")));
      tr.appendChild(text);

      const status = el("td", "nur-breit");
      status.appendChild(el("span", f.aktiv ? "etikett" : "etikett grau", f.aktiv ? "sichtbar" : "ausgeblendet"));
      tr.appendChild(status);
      tr.appendChild(el("td", "zahl nur-breit", zahl(summe(antworten.filter((a) => a.frage_id === f.id)))));

      const td = el("td");
      const aktionen = el("div", "aktionen");
      const aendern = el("button", "knopf leise klein-knopf", "Ändern");
      aendern.onclick = () => oeffneFrage(f);
      const umschalten = el("button", "knopf leise klein-knopf", f.aktiv ? "Ausblenden" : "Anzeigen");
      umschalten.onclick = () => aendereFragen(() => { f.aktiv = !f.aktiv; },
        { aktion: "frage_aktiv", id: f.id, aktiv: !f.aktiv }, f.aktiv ? "Frage ausgeblendet." : "Frage ist jetzt sichtbar.");
      aktionen.append(aendern, umschalten);
      td.appendChild(aktionen);
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
    zeichneErgebnisse();
  }

  function zeichneErgebnisse() {
    const ziel = $("u-ergebnisse");
    ziel.innerHTML = "";
    const liste = gefiltertAntworten();
    for (const f of fragen) {
      const eigene = liste.filter((a) => a.frage_id === f.id);
      if (!f.aktiv && !eigene.length) continue;
      const gesamt = summe(eigene);
      const anzahl = new Map();
      // Bei eigenen Antworten auch die ohne Stimmen zeigen, in der eingestellten Reihenfolge
      if (f.typ === "auswahl") for (const a of f.antworten) anzahl.set(a, 0);
      for (const a of eigene) anzahl.set(a.antwort, (anzahl.get(a.antwort) || 0) + a.anzahl);
      let zeilen = [...anzahl];
      if (f.typ === "stationen") zeilen.sort((a, b) => b[1] - a[1]);

      const karte = el("div", "karte");
      karte.appendChild(el("h2", "", f.text));
      karte.appendChild(el("p", "klein unter", zahl(gesamt) + (gesamt === 1 ? " Antwort" : " Antworten") + (f.aktiv ? "" : " · ausgeblendet")));
      const balken = el("div");
      karte.appendChild(balken);
      Diagramm.balkenListe(balken, gesamt ? zeilen.map(([wert, n]) => [antwortText(f, wert) + " (" + prozent(n, gesamt).replace(" ", "\u00a0") + ")", n]) : []);
      ziel.appendChild(karte);
    }
  }

  function fragenMeldung(text, art) {
    $("u-meldung").textContent = text;
    $("u-meldung").className = "meldung " + (art || "");
  }

  // Änderung speichern: im Demo-Modus nur auf der Seite, sonst über api.php und danach neu laden
  async function aendereFragen(demoAenderung, anfrage, erfolg) {
    if (demo) {
      demoAenderung();
    } else {
      try {
        await KZ.senden(Object.assign({ passwort }, anfrage));
        await ladeDaten();
      } catch (e) {
        fragenMeldung("Fehler: " + e.message, "fehler");
        return false;
      }
    }
    fragenMeldung(erfolg, "ok");
    zeichneAlles();
    return true;
  }

  function verschiebeFrage(von, nach) {
    const neu = [...fragen];
    neu.splice(nach, 0, neu.splice(von, 1)[0]);
    aendereFragen(() => { fragen = neu; }, { aktion: "fragen_reihenfolge", ids: neu.map((f) => f.id) }, "Reihenfolge gespeichert.");
  }

  function oeffneFrage(frage) {
    bearbeiteFrage = frage ? frage.id : 0;
    const beantwortet = Boolean(frage) && antworten.some((a) => a.frage_id === frage.id);
    $("u-titel").textContent = frage ? "Frage ändern" : "Neue Frage";
    $("u-text").value = frage ? frage.text : "";
    $("u-typ").value = frage ? frage.typ : "auswahl";
    $("u-typ").disabled = beantwortet;   // alte Antworten passen sonst nicht mehr zur Frage
    $("u-antworten").value = frage ? frage.antworten.join("\n") : "";
    $("u-warnung").classList.toggle("versteckt", !beantwortet);
    zeigeAntwortFeld();
    fragenMeldung("");
    $("u-formular").classList.remove("versteckt");
    $("u-text").focus();
  }

  function zeigeAntwortFeld() {
    $("u-antworten-feld").classList.toggle("versteckt", $("u-typ").value !== "auswahl");
  }

  async function speichereFrage() {
    const text = $("u-text").value.trim(), typ = $("u-typ").value;
    const gesehen = new Set();
    const liste = typ !== "auswahl" ? [] : $("u-antworten").value.split("\n").map((a) => a.trim().replace(/\s+/g, " "))
      .filter((a) => a && !gesehen.has(a.toLowerCase()) && gesehen.add(a.toLowerCase()));
    if (!text) { fragenMeldung("Bitte eine Frage eingeben.", "fehler"); return; }
    if (typ === "auswahl" && (liste.length < 2 || liste.length > 10)) {
      fragenMeldung("Bitte 2 bis 10 verschiedene Antworten eingeben, jede in einer eigenen Zeile.", "fehler");
      return;
    }
    const zuLang = liste.find((a) => a.length > 60);
    if (zuLang) { fragenMeldung("Diese Antwort ist zu lang (höchstens 60 Zeichen): " + zuLang, "fehler"); return; }

    const id = bearbeiteFrage;
    const ok = await aendereFragen(() => {
      const f = fragen.find((x) => x.id === id);
      if (f) Object.assign(f, { text, typ, antworten: liste });
      else fragen.push({ id: Math.max(0, ...fragen.map((x) => x.id)) + 1, text, typ, antworten: liste, aktiv: true });
    }, { aktion: "frage_speichern", id, text, typ, antworten: liste }, id ? "Frage gespeichert." : "Frage angelegt.");
    if (ok) $("u-formular").classList.add("versteckt");
  }

  // ---------- Stationen verwalten ----------
  function zeichneStationen() {
    const tbody = $("s-liste");
    tbody.innerHTML = "";
    const proStation = new Map();
    for (const b of besuche) proStation.set(b.station_id, (proStation.get(b.station_id) || 0) + 1);

    for (const s of stationen) {
      const tr = el("tr");
      tr.appendChild(el("td", "", String(s.id)));
      tr.appendChild(el("td", "", s.name));
      const status = el("td", "nur-breit");
      status.appendChild(el("span", s.aktiv ? "etikett" : "etikett grau", s.aktiv ? "aktiv" : "archiviert"));
      if (s.bild || s.bildDemo) {
        status.appendChild(document.createTextNode(" "));
        status.appendChild(el("span", "etikett grau", "Foto"));
      }
      if (hatOrt(s)) {
        status.appendChild(document.createTextNode(" "));
        status.appendChild(el("span", "etikett grau", "Ort"));
      }
      tr.appendChild(status);
      tr.appendChild(el("td", "zahl nur-breit", zahl(proStation.get(s.id) || 0)));

      const td = el("td");
      const aktionen = el("div", "aktionen");
      const ansehen = el("a", "knopf leise klein-knopf", "Ansehen");
      ansehen.href = KZ.stationsUrl(s.id, false);
      ansehen.target = "_blank";
      const aendern = el("button", "knopf leise klein-knopf", "Ändern");
      aendern.onclick = () => oeffneFormular(s);
      const umschalten = el("button", s.aktiv ? "knopf gefahr klein-knopf" : "knopf leise klein-knopf",
        s.aktiv ? "Archivieren" : "Aktivieren");
      umschalten.onclick = () => schalteAktiv(s);
      aktionen.append(ansehen, aendern, umschalten);
      td.appendChild(aktionen);
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
  }

  function stationsMeldung(text, art) {
    $("s-meldung").textContent = text;
    $("s-meldung").className = "meldung " + (art || "");
  }

  function oeffneFormular(station) {
    bearbeiteId = station ? station.id : 0;
    $("s-titel").textContent = station ? "Station " + station.id + " ändern" : "Neue Station";
    $("s-name").value = station ? station.name : "";
    $("s-text").value = station ? station.text : "";
    $("s-foto").value = "";
    fotoNeu = null;
    fotoEntfernen = false;
    const vorhanden = station && (station.bildDemo || (station.bild ? KZ.bildUrl(station.id, station.bild) : null));
    zeigeFotoVorschau(vorhanden || null);
    $("s-formular").classList.remove("versteckt");
    zeigeOrt(station && hatOrt(station) ? [station.lat, station.lon] : null);
    $("s-name").focus();
  }

  // ---------- Standort im Formular ----------
  function zeigeOrt(ort) {
    ortNeu = ort;
    if (!Karte.verfuegbar()) {
      $("s-ort-text").textContent = "Die Kartenbibliothek konnte nicht geladen werden (Internetverbindung?).";
      return;
    }
    if (!ortWahl) ortWahl = Karte.ortWaehler($("s-karte"), ortGewaehlt);
    ortWahl.zeige(ort);
    schreibeOrt();
  }

  function ortGewaehlt(ort) {
    ortNeu = ort;
    schreibeOrt();
  }

  function schreibeOrt() {
    $("s-ort-text").textContent = ortNeu
      ? "Standort: " + ortNeu[0].toFixed(5).replace(".", ",") + " N, " + ortNeu[1].toFixed(5).replace(".", ",")
        + " O · zum Ändern woanders auf die Karte klicken."
      : "Auf die Karte klicken, um den Standort der Skulptur zu setzen.";
    $("s-ort-weg").classList.toggle("versteckt", !ortNeu);
  }

  function zeigeFotoVorschau(adresse) {
    const bild = $("s-foto-vorschau");
    bild.classList.toggle("versteckt", !adresse);
    $("s-foto-weg").classList.toggle("versteckt", !adresse);
    if (adresse) bild.src = adresse; else bild.removeAttribute("src");
  }

  // Liest ein Foto ein, schneidet es mittig auf 3:4 zu und verkleinert es auf höchstens 900 × 1200.
  // Ergebnis ist ein neues JPEG: Dabei gehen auch Zusatzdaten wie der GPS-Standort verloren.
  async function fotoZuschneiden(datei) {
    const adresse = URL.createObjectURL(datei);
    try {
      const bild = await new Promise((ok, fehler) => {
        const b = new Image();
        b.onload = () => ok(b);
        b.onerror = () => fehler(new Error("Dieses Bildformat kann der Browser nicht lesen. Bitte als JPEG speichern."));
        b.src = adresse;
      });
      const ziel = FOTO_BREITE / FOTO_HOEHE;
      let sx = 0, sy = 0, sb = bild.naturalWidth, sh = bild.naturalHeight;
      if (sb / sh > ziel) { const neu = sh * ziel; sx = (sb - neu) / 2; sb = neu; }   // zu breit: links/rechts abschneiden
      else { const neu = sb / ziel; sy = (sh - neu) / 2; sh = neu; }                  // zu hoch: oben/unten abschneiden
      const breite = Math.max(1, Math.round(Math.min(FOTO_BREITE, sb)));
      const hoehe = Math.round(breite / ziel);
      const leinwand = document.createElement("canvas");
      leinwand.width = breite;
      leinwand.height = hoehe;
      leinwand.getContext("2d").drawImage(bild, sx, sy, sb, sh, 0, 0, breite, hoehe);
      return leinwand.toDataURL("image/jpeg", 0.85);
    } finally {
      URL.revokeObjectURL(adresse);
    }
  }

  async function fotoGewaehlt() {
    const datei = $("s-foto").files[0];
    if (!datei) return;
    stationsMeldung("Foto wird vorbereitet …");
    try {
      fotoNeu = await fotoZuschneiden(datei);
      fotoEntfernen = false;
      zeigeFotoVorschau(fotoNeu);
      stationsMeldung("Foto bereit. Es wird mit „Speichern“ hochgeladen.");
    } catch (e) {
      fotoNeu = null;
      $("s-foto").value = "";
      stationsMeldung(e.message, "fehler");
    }
  }

  function fotoWeg() {
    fotoNeu = null;
    fotoEntfernen = true;
    $("s-foto").value = "";
    zeigeFotoVorschau(null);
  }

  async function speichereStation() {
    const name = $("s-name").value.trim();
    const text = $("s-text").value.trim();
    if (!name) { stationsMeldung("Bitte einen Namen eingeben.", "fehler"); return; }
    const neu = !bearbeiteId;
    const lat = ortNeu ? ortNeu[0] : null, lon = ortNeu ? ortNeu[1] : null;

    if (demo) {
      let s = stationen.find((x) => x.id === bearbeiteId);
      if (s) Object.assign(s, { name, text, lat, lon });
      else stationen.push(s = { id: Math.max(0, ...stationen.map((x) => x.id)) + 1, name, text, aktiv: true, lat, lon });
      if (fotoNeu) s.bildDemo = fotoNeu;
      else if (fotoEntfernen) delete s.bildDemo;
    } else {
      let id = bearbeiteId;
      try {
        const antwort = await KZ.senden({ aktion: "station_speichern", passwort, id: bearbeiteId, name, text, lat, lon });
        id = antwort.id;
      } catch (e) {
        stationsMeldung("Speichern fehlgeschlagen: " + e.message, "fehler");
        return;
      }
      // Foto erst nach der Station speichern: Eine neue Station hat vorher noch keine Nummer
      let fotoFehler = "";
      try {
        if (fotoNeu) {
          stationsMeldung("Foto wird hochgeladen …");
          await KZ.senden({ aktion: "bild_speichern", passwort, id, bild: fotoNeu.split(",")[1] });
        } else if (fotoEntfernen) {
          await KZ.senden({ aktion: "bild_loeschen", passwort, id });
        }
      } catch (e) {
        fotoFehler = e.message;
      }
      try { await ladeDaten(); } catch (e) { /* Liste wird beim nächsten Laden aktualisiert */ }
      if (fotoFehler) {
        $("s-formular").classList.add("versteckt");
        stationsMeldung("Station gespeichert, aber das Foto nicht: " + fotoFehler, "fehler");
        zeichneAlles();
        return;
      }
    }
    fotoNeu = null;
    fotoEntfernen = false;
    $("s-formular").classList.add("versteckt");
    stationsMeldung(neu ? "Station angelegt." : "Station gespeichert.", "ok");
    zeichneAlles();
  }

  // Stationen werden nicht gelöscht, sondern archiviert: Ihre Besuche bleiben in der Auswertung.
  async function schalteAktiv(s) {
    if (s.aktiv && !confirm("Station „" + s.name + "“ archivieren? Ihr QR-Code zählt dann nicht mehr, die bisherigen Besuche bleiben erhalten.")) return;
    const jetztAktiv = !s.aktiv;
    if (demo) {
      s.aktiv = jetztAktiv;
    } else {
      try {
        await KZ.senden({ aktion: "station_aktiv", passwort, id: s.id, aktiv: jetztAktiv });
        await ladeDaten();
      } catch (e) {
        stationsMeldung("Fehler: " + e.message, "fehler");
        return;
      }
    }
    stationsMeldung(jetztAktiv ? "Station ist aktiv." : "Station archiviert.", "ok");
    zeichneAlles();
  }

  // ---------- Export als CSV (für Excel, Python, R …) ----------
  // Trennzeichen ";" und Komma als Dezimalzeichen: So öffnet ein deutsches Excel die Datei direkt.
  // In Python: pandas.read_csv(datei, sep=";", decimal=",")

  function csvFeld(wert) {
    if (wert === null || wert === undefined) return "";
    let text = typeof wert === "number" ? String(wert).replace(".", ",") : String(wert);
    if (/^[=+\-@]/.test(text) && typeof wert !== "number") text = "'" + text;   // keine Formeln in Excel
    return /[;"\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  function ladeCsv(dateiname, kopf, zeilen) {
    const text = "﻿" + [kopf, ...zeilen].map((z) => z.map(csvFeld).join(";")).join("\r\n") + "\r\n";
    const adresse = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const link = el("a");
    link.href = adresse;
    link.download = dateiname;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(adresse), 1000);
  }

  function zeitraumImNamen() {
    const von = $("von").value, bis = $("bis").value;
    return von || bis ? "_" + (von || "anfang") + "_bis_" + (bis || heute()) : "_bis_" + heute();
  }

  const uhrzeitSek = (ms) => new Date(ms).toLocaleTimeString("de-DE",
    { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", second: "2-digit" });

  // Alle Scans im Zeitraum. Statt der Cookie-Kennung steht eine laufende Nummer (B0001 …):
  // Rundgänge bleiben auswertbar, die echte Kennung verlässt die Datenbank nicht.
  function exportiereScans() {
    const liste = gefiltert();
    const nummern = new Map();
    const besucher = (id) => {
      if (!id) return "";
      if (!nummern.has(id)) nummern.set(id, "B" + String(nummern.size + 1).padStart(4, "0"));
      return nummern.get(id);
    };
    ladeCsv("kunst-zaehlt_scans" + zeitraumImNamen() + ".csv",
      ["Datum", "Uhrzeit", "Station_Nr", "Station", "Besucher", "Sprache"],
      liste.map((b) => [b.tag, uhrzeitSek(b.t), b.station_id, stationsName(b.station_id),
        besucher(b.besucher_id), b.sprache === "--" ? "" : b.sprache]));
  }

  // Wärmebild pro Station und Stunde, daneben die QR-Scans derselben Station in derselben Stunde
  function exportiereWaerme() {
    const wliste = gefiltertWaerme();
    if (!wliste.length) { $("f-info").textContent = "Keine Daten der Wärmebildkamera im Zeitraum."; return; }
    const scans = new Map();
    for (const b of gefiltert()) {
      const k = b.station_id + "|" + b.tag + "|" + b.stunde;
      scans.set(k, (scans.get(k) || 0) + 1);
    }
    ladeCsv("kunst-zaehlt_waermebild" + zeitraumImNamen() + ".csv",
      ["Datum", "Stunde", "Station_Nr", "Station", "Personen_Waermebild", "QR_Scans", "Verweildauer_s",
        "Messminuten", "Qualitaet"],
      [...wliste].sort((a, b) => a.t - b.t || a.station_id - b.station_id).map((w) => [
        w.tag, w.stunde, w.station_id, stationsName(w.station_id), w.personen,
        scans.get(w.station_id + "|" + w.tag + "|" + w.stunde) || 0, w.verweil, w.minuten, w.qualitaet]));
  }

  // Umfrage: Anzahl pro Tag, Station, Frage und Antwort
  function exportiereAntworten() {
    const liste = gefiltertAntworten();
    if (!liste.length) { fragenMeldung("Keine Antworten im Zeitraum."); return; }
    const frage = new Map(fragen.map((f) => [f.id, f]));
    ladeCsv("kunst-zaehlt_antworten" + zeitraumImNamen() + ".csv",
      ["Datum", "Station_Nr", "Station", "Frage", "Antwort", "Anzahl"],
      liste.filter((a) => frage.has(a.frage_id)).map((a) => [a.tag, a.station_id, stationsName(a.station_id),
        frage.get(a.frage_id).text, antwortText(frage.get(a.frage_id), a.antwort), a.anzahl]));
  }

  // ---------- QR-Codes ----------
  function qrSvg(text) {
    const qr = qrcode(0, "M");   // Größe automatisch, 15 % Fehlerkorrektur
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  }

  function zeichneQrCodes() {
    const raster = $("q-raster");
    raster.innerHTML = "";
    if (typeof qrcode !== "function") {
      raster.appendChild(el("p", "leer", "QR-Bibliothek konnte nicht geladen werden (Internetverbindung?)."));
      return;
    }
    for (const s of stationen.filter((x) => x.aktiv)) {
      const url = KZ.stationsUrl(s.id, true);
      const karte = el("div", "karte");
      karte.appendChild(el("h3", "", s.id + " · " + s.name));
      const bild = el("div", "qr");
      bild.innerHTML = qrSvg(url);   // SVG aus der QR-Bibliothek, enthält nur unsere URL
      karte.appendChild(bild);
      karte.appendChild(el("div", "klein url", url));
      const druck = el("a", "knopf klein-knopf", "Schild drucken");
      druck.href = "druck.html?s=" + s.id + (demo ? "&demo=1&name=" + encodeURIComponent(s.name) : "");
      druck.target = "_blank";
      druck.style.marginTop = "10px";
      karte.appendChild(druck);
      raster.appendChild(karte);
    }
  }


  // ===================================================================
  // Demo-Daten (erfunden, nur zum Ausprobieren)
  // ===================================================================

  function erzeugeDemoDaten() {
    // fester Startwert: bei jedem Laden dieselben "Zufallszahlen"
    let saat = 20270610;
    const zufall = () => {
      saat |= 0; saat = (saat + 0x6d2b79f5) | 0;
      let t = Math.imul(saat ^ (saat >>> 15), 1 | saat);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const waehle = (gewichte) => {
      let r = zufall() * gewichte.reduce((a, b) => a + b, 0);
      for (let i = 0; i < gewichte.length; i++) { r -= gewichte[i]; if (r < 0) return i; }
      return gewichte.length - 1;
    };
    const demoId = () => "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () => Math.floor(zufall() * 16).toString(16));

    // Ungefähre Orte in Münster, nur für die Demo-Karte
    stationen = [
      { id: 1, name: "Skulptur am Aasee", text: "Demo-Text.", aktiv: true, lat: 51.95640, lon: 7.61260 },
      { id: 2, name: "Werk im Schlossgarten", text: "Demo-Text.", aktiv: true, lat: 51.96530, lon: 7.60970 },
      { id: 3, name: "Installation am Dom", text: "Demo-Text.", aktiv: true, lat: 51.96300, lon: 7.62580 },
      { id: 4, name: "Skulptur an der Promenade", text: "Demo-Text.", aktiv: true, lat: 51.95720, lon: 7.63190 },
      { id: 5, name: "Arbeit am Hafen", text: "Demo-Text.", aktiv: true, lat: 51.95100, lon: 7.64220 },
      { id: 6, name: "Werk am Prinzipalmarkt", text: "Demo-Text.", aktiv: true, lat: 51.96180, lon: 7.62850 },
    ];
    const sprachen = ["de", "en", "nl", "fr", "--"];
    const sprachGewicht = [70, 12, 10, 4, 4];

    besuche = [];
    let nr = 1;
    const wiederkehrer = [];
    const startTag = tagPlus(heute(), -20);

    for (let d = 0; d <= 20; d++) {
      const tag = tagPlus(startTag, d);
      const wtag = new Date(tag + "T12:00:00Z").getUTCDay();   // 0 = Sonntag
      const anzahl = 25 + (wtag === 0 || wtag === 6 ? 30 : 0) + Math.floor(zufall() * 15);

      for (let v = 0; v < anzahl; v++) {
        const zustimmung = zufall() < 0.62;
        let kennung = zustimmung ? demoId() : null;
        if (zustimmung && wiederkehrer.length && zufall() < 0.08) kennung = wiederkehrer[Math.floor(zufall() * wiederkehrer.length)];
        else if (zustimmung && zufall() < 0.1) wiederkehrer.push(kennung);
        const sprache = sprachen[waehle(sprachGewicht)];

        // Startzeit: 10–19 Uhr, nachmittags mehr
        const stunde = 10 + waehle([3, 5, 6, 7, 9, 10, 9, 7, 4]);
        let t = Date.parse(tag + "T" + String(stunde - 2).padStart(2, "0") + ":00:00Z") + Math.floor(zufall() * 3600000);

        // Rundgang: meist zur Nachbarstation weiter
        let station = 1 + waehle([30, 18, 14, 12, 14, 12]);
        const besucht = new Set();
        const laenge = 1 + waehle([30, 28, 20, 12, 7, 3]);
        for (let s = 0; s < laenge; s++) {
          besucht.add(station);
          besuche.push(aufbereiten(nr++, station, t, kennung, sprache));
          if (!zustimmung && zufall() < 0.6) break;   // ohne Cookie sieht man die Route ohnehin nicht
          t += (8 + Math.floor(zufall() * 30)) * 60000;
          const nachbar = station < 6 ? station + 1 : 1;
          if (zufall() < 0.6 && !besucht.has(nachbar)) station = nachbar;
          else {
            const frei = [1, 2, 3, 4, 5, 6].filter((x) => !besucht.has(x));
            if (!frei.length) break;
            station = frei[Math.floor(zufall() * frei.length)];
          }
        }
      }
    }
    besuche.sort((a, b) => a.t - b.t);

    // Wärmebildkamera an Station 1 und 2, jeweils 9–19 Uhr: etwa 8–13 Personen pro Scan
    const scansProStunde = new Map();
    for (const b of besuche) {
      const k = b.station_id + "|" + b.tag + "|" + b.stunde;
      scansProStunde.set(k, (scansProStunde.get(k) || 0) + 1);
    }
    waerme = [];
    for (let d = 0; d <= 20; d++) {
      const tag = tagPlus(startTag, d);
      const versatz = zerlege(Date.parse(tag + "T12:00:00Z")).stunde - 12;   // Winter-/Sommerzeit
      for (const station of [1, 2]) {
        for (let stunde = 9; stunde <= 18; stunde++) {
          const scans = scansProStunde.get(station + "|" + tag + "|" + stunde) || 0;
          const personen = Math.round(scans * (8 + zufall() * 5) + zufall() * 4);
          const t = Date.parse(tag + "T00:00:00Z") + (stunde - versatz) * 3600000;
          waerme.push(waermeEintrag(station, t, personen, Math.round(200 + zufall() * 600) / 10, 60,
            Math.round((0.95 + zufall() * 0.05) * 100) / 100));
        }
      }
    }

    // Umfrage: etwa jeder dritte Scan führt zu Antworten
    fragen = [
      { id: 1, text: "Mit wie vielen Personen sind Sie unterwegs?", typ: "auswahl",
        antworten: ["Allein", "Zu zweit", "3–4 Personen", "5 oder mehr"], aktiv: true },
      { id: 2, text: "Welche ist Ihre Lieblingsskulptur?", typ: "stationen", antworten: [], aktiv: true },
    ];
    const gezaehlt = new Map();
    const stimme = (b, frageId, antwort) => {
      const k = [b.tag, b.station_id, frageId, antwort].join("|");
      if (!gezaehlt.has(k)) gezaehlt.set(k, { frage_id: frageId, station_id: b.station_id, tag: b.tag, antwort, anzahl: 0 });
      gezaehlt.get(k).anzahl++;
    };
    for (const b of besuche) {
      if (zufall() > 0.3) continue;
      stimme(b, 1, fragen[0].antworten[waehle([22, 41, 27, 10])]);
      if (zufall() < 0.8) stimme(b, 2, String(1 + waehle([32, 14, 18, 10, 9, 17])));
    }
    antworten = [...gezaehlt.values()];
  }


  // ===================================================================
  // Bedienung
  // ===================================================================

  document.querySelectorAll("#reiter button").forEach((knopf) => {
    knopf.onclick = () => {
      document.querySelectorAll("#reiter button").forEach((b) => b.classList.toggle("aktiv", b === knopf));
      document.querySelectorAll("[data-bereich]").forEach((b) =>
        b.classList.toggle("versteckt", b.dataset.bereich !== knopf.dataset.reiter));
      // Zeitraum-Filter ist bei Stationen und QR-Codes unnötig
      $("filter").classList.toggle("versteckt", ["stationen", "qr"].includes(knopf.dataset.reiter));
      if (knopf.dataset.reiter === "karte") oeffneKarte(); else stoppeAbspielen();
    };
  });

  $("k-tag").oninput = () => { stoppeAbspielen(); zeichneKarte(); };
  $("k-abspielen").onclick = schalteAbspielen;
  $("s-ort-weg").onclick = () => { if (ortWahl) ortWahl.leeren(); };

  $("von").onchange = zeichneAlles;
  $("bis").onchange = zeichneAlles;
  $("f-alles").onclick = () => { $("von").value = ""; $("bis").value = ""; zeichneAlles(); };
  $("f-export-scans").onclick = exportiereScans;
  $("f-export-waerme").onclick = exportiereWaerme;
  $("f-neu").onclick = async () => {
    if (!demo) {
      try { await ladeDaten(); } catch (e) { $("f-info").textContent = "Fehler: " + e.message; return; }
    }
    zeichneAlles();
  };

  $("l-los").onclick = anmelden;
  $("l-pass").addEventListener("keydown", (e) => { if (e.key === "Enter") anmelden(); });
  $("abmelden").onclick = () => {
    passwort = "";
    location.href = "admin.html";
  };

  $("u-neu").onclick = () => oeffneFrage(null);
  $("u-abbrechen").onclick = () => $("u-formular").classList.add("versteckt");
  $("u-speichern").onclick = speichereFrage;
  $("u-typ").onchange = zeigeAntwortFeld;
  $("u-export").onclick = exportiereAntworten;

  $("s-neu").onclick = () => oeffneFormular(null);
  $("s-abbrechen").onclick = () => $("s-formular").classList.add("versteckt");
  $("s-speichern").onclick = speichereStation;
  $("s-foto").onchange = fotoGewaehlt;
  $("s-foto-weg").onclick = fotoWeg;

  start();
})();
