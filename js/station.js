// =====================================================================
// station.js – Infoseite einer Skulptur
// ---------------------------------------------------------------------
// Aufruf über den QR-Code:  station.html?s=3&qr=1
//  1. Station aus der Datenbank laden und anzeigen.
//  2. Nur bei "qr=1" wird ein Besuch gemeldet.
//  3. Ist noch keine Entscheidung zum Cookie gefallen, erscheint der
//     Einwilligungs-Hinweis. Gemeldet wird nach der Entscheidung:
//       - "Zustimmen": mit pseudonymer Besucher-Kennung (für den Verlauf)
//       - "Ablehnen":  ohne Kennung (nur Zählung)
//     Wer gar nichts anklickt, wird beim Verlassen ohne Kennung gezählt.
//  4. Danach kommen die freiwilligen Fragen aus dem Admin-Panel, an jeder
//     Skulptur einmal in 30 Tagen. Die Antworten werden ohne Kennung gespeichert.
//  5. Stempelkarte (js/stempel.js): Stempel gibt es nur nach einem Scan.
//  6. Karte mit allen Skulpturen, die aktuelle in der Mitte.
// =====================================================================

(async () => {
  const $ = (id) => document.getElementById(id);
  const parameter = new URLSearchParams(location.search);
  const stationId = parseInt(parameter.get("s"), 10);
  const vonQr = parameter.get("qr") === "1";

  // "qr=1" sofort aus der Adresse entfernen: Neuladen zählt nicht noch einmal
  if (vonQr) history.replaceState(null, "", location.pathname + "?s=" + stationId);

  // ---------- Station laden ----------
  let station = null;
  if (!KZ.konfiguriert) {
    $("name").textContent = "Noch nicht eingerichtet";
    $("text").textContent = "In config.js fehlt die Adresse von api.php (apiUrl).";
  } else if (!Number.isInteger(stationId)) {
    $("name").textContent = "Station nicht gefunden";
  } else {
    try {
      station = await KZ.lesen({ aktion: "station", id: stationId });
    } catch (e) {
      $("name").textContent = "Keine Verbindung";
      $("text").textContent = "Bitte später noch einmal versuchen.";
    }
    if (station) {
      document.title = station.name + " – Skulptur Projekte 2027";
      $("oben").textContent = "Skulptur Projekte 2027 · Station " + station.id;
      $("name").textContent = station.name;
      $("text").textContent = station.text;   // textContent: kein HTML möglich, sicher
      if (station.bild) {
        const foto = $("foto");
        foto.alt = "Foto: " + station.name;
        foto.onerror = () => foto.classList.add("versteckt");   // Foto nicht ladbar: einfach weglassen
        foto.src = KZ.bildUrl(station.id, station.bild);
        foto.classList.remove("versteckt");
      }
    } else if ($("name").textContent === "Lade …") {
      $("name").textContent = "Station nicht gefunden";
    }
  }

  // ---------- Besuch melden (höchstens einmal pro Seitenaufruf) ----------
  let gemeldet = !(vonQr && station);

  function melden(keepalive) {
    if (gemeldet) return;
    gemeldet = true;
    KZ.besuchMelden(station.id, keepalive).catch(() => { /* offline: dann eben nicht */ });
  }

  function hinweisSchliessen() {
    $("einwilligung").classList.add("versteckt");
    document.body.style.paddingBottom = "";
  }

  $("ew-ja").onclick = () => { KZ.willigeEin(); hinweisSchliessen(); melden(false); umfrageAnbieten(); };
  $("ew-nein").onclick = () => { KZ.lehneAb(); hinweisSchliessen(); melden(false); umfrageAnbieten(); };

  // ---------- Stempelkarte ----------
  // Alle aktiven Stationen, einmal laden für Stempelkarte und Karte
  const alleStationen = station ? KZ.lesen({ aktion: "stationen" }).catch(() => []) : Promise.resolve([]);

  // Fertig, wenn keine Schluss-Animation (mehr) läuft: Erst danach kommen die Fragen
  const stempelFertig = alleStationen.then((orte) => Stempel.starten({
    ziel: $("stempelkarte"), stand: $("stempel-stand"), orte, stationId, gescannt: vonQr,
  })).catch(() => { /* dann eben ohne Stempelkarte */ });

  // ---------- Umfrage ----------
  let fragen = null;   // [{id, text, antworten: [{wert, text}]}], wird erst bei Bedarf geladen

  function umfrageKnoepfe(liste, nebeneinander) {
    const ziel = $("uf-knoepfe");
    ziel.className = nebeneinander ? "knoepfe" : "antworten";
    ziel.replaceChildren(...liste.map(([text, klasse, aktion]) => {
      const knopf = document.createElement("button");
      knopf.type = "button";
      knopf.className = klasse;
      knopf.textContent = text;
      knopf.onclick = aktion;
      return knopf;
    }));
  }

  function umfrageInhalt(stand, titel, text) {
    $("uf-stand").textContent = stand;
    $("uf-stand").classList.toggle("versteckt", !stand);
    $("uf-titel").textContent = titel;
    $("uf-text").textContent = text;
    $("uf-text").classList.toggle("versteckt", !text);
    $("umfrage").classList.remove("versteckt");
    $("umfrage").scrollTop = 0;
  }

  function umfrageSchliessen() {
    $("umfrage").classList.add("versteckt");
  }

  // Lädt die Fragen einmal pro Seitenaufruf. Ergebnis: true, wenn es welche gibt.
  let laden = null;
  function fragenLaden() {
    if (!laden) {
      laden = station ? KZ.lesen({ aktion: "fragen" }).then((liste) => {
        fragen = Array.isArray(liste) ? liste : [];
        return fragen.length > 0;
      }).catch(() => false) : Promise.resolve(false);   // Fehler: dann eben ohne Fragen
    }
    return laden;
  }

  // Bietet die Fragen nach der Cookie-Entscheidung an: an jeder Skulptur einmal,
  // aber nicht mehr, wenn jemand einmal "Nein, danke" gewählt hat
  async function umfrageAnbieten() {
    await stempelFertig;
    if (await fragenLaden() && KZ.umfrageStand(station.id) === null) umfrageStarten();
  }

  // Kasten unten auf der Seite: bleibt immer stehen, nach dem Beantworten nur noch mit einem Dank
  async function zeigeKasten() {
    if (!await fragenLaden()) return;
    const fertig = KZ.umfrageStand(station.id) === "ja";
    $("fk-text").textContent = fertig ? "Vielen Dank, Sie haben die Fragen bei dieser Skulptur schon beantwortet."
      : "„" + fragen[0].text + "“ " + (fragen.length === 1 ? "Ein Tipp genügt."
        : "Das ist eine von " + fragen.length + " kurzen Fragen.")
        + " Freiwillig, ohne Namen und ohne Kennung.";
    $("fk-knopf").classList.toggle("versteckt", fertig);
    $("fragen-kasten").classList.remove("versteckt");
  }

  function umfrageStarten() {
    const n = fragen.length;
    umfrageInhalt("", "Möchten Sie uns " + (n === 1 ? "eine kurze Frage" : n + " kurze Fragen") + " beantworten?",
      "Das ist freiwillig. Ihre Antworten speichern wir ohne Namen und ohne Kennung.");
    umfrageKnoepfe([
      ["Nein, danke", "knopf leise", () => { KZ.umfrageMerken("nein"); umfrageSchliessen(); }],
      ["Ja, gern", "knopf", () => zeigeFrage(0)],
    ], true);
  }

  function zeigeFrage(nr) {
    if (nr >= fragen.length) { umfrageEnde(); return; }
    const frage = fragen[nr];
    const weiter = () => {
      KZ.umfrageMerken(station.id);                 // ab der ersten Antwort hier nicht noch einmal fragen
      zeigeKasten();
      zeigeFrage(nr + 1);
    };
    umfrageInhalt(fragen.length > 1 ? "Frage " + (nr + 1) + " von " + fragen.length : "", frage.text, "");
    umfrageKnoepfe([
      ...frage.antworten.map((a) => [a.text, "knopf leise", () => {
        KZ.antwortMelden(frage.id, a.wert, station.id).catch(() => { /* offline: dann eben nicht */ });
        weiter();
      }]),
      ["Überspringen", "textknopf", weiter],
    ], false);
    $("uf-titel").focus({ preventScroll: true });   // Vorleseprogramme lesen die neue Frage vor
  }

  function umfrageEnde() {
    umfrageInhalt("", "Vielen Dank!", "Viel Freude bei den Skulpturen.");
    umfrageKnoepfe([["Schließen", "knopf", umfrageSchliessen]], false);
  }

  $("fk-knopf").onclick = () => zeigeFrage(0);
  zeigeKasten();

  // ---------- Karte mit allen Skulpturen ----------
  async function kartenKasten() {
    if (!station) return;
    const orte = (await alleStationen).filter((s) => typeof s.lat === "number" && typeof s.lon === "number");
    if (!orte.length) return;
    $("karten-kasten").classList.remove("versteckt");

    // Erst laden, wenn die Karte beim Scrollen in die Nähe kommt: spart Datenvolumen
    const waechter = new IntersectionObserver((eintraege) => {
      if (!eintraege.some((e) => e.isIntersecting)) return;
      waechter.disconnect();
      karteLaden(orte);
    }, { rootMargin: "300px" });
    waechter.observe($("kk-karte"));
  }

  function dateiLaden(tag, eigenschaften) {
    return new Promise((ok, fehler) => {
      const e = Object.assign(document.createElement(tag), eigenschaften);
      e.onload = ok;
      e.onerror = () => { e.remove(); fehler(new Error("nicht geladen")); };
      document.head.appendChild(e);
    });
  }

  async function karteLaden(orte) {
    const hilfe = $("kk-hilfe");
    try {
      await Promise.all([
        dateiLaden("link", { rel: "stylesheet", href: "js/leaflet/leaflet.css" }),
        dateiLaden("script", { src: "js/leaflet/leaflet.js" }),
        dateiLaden("script", { src: "js/protomaps/protomaps-leaflet.js" }),
      ]);
      await dateiLaden("script", { src: "js/karte.js?v=20270102" });
    } catch (e) {
      $("kk-karte").classList.add("versteckt");
      hilfe.textContent = "Die Karte konnte nicht geladen werden. Bitte die Seite neu laden.";
      hilfe.classList.remove("versteckt");
      return;
    }
    Karte.skulpturenKarte($("kk-karte"), orte, station.id, (id) => KZ.stationsUrl(id, false));
    const eigeneDabei = orte.some((s) => s.id === station.id), andereDabei = orte.some((s) => s.id !== station.id);
    hilfe.textContent = (eigeneDabei ? "Orange: diese Skulptur. " : "")
      + (andereDabei ? "Tippen Sie auf einen blauen Punkt, um eine andere Skulptur zu öffnen." : "");
    hilfe.classList.remove("versteckt");
  }

  kartenKasten();

  if (KZ.einwilligung() === null) {
    if (station) {
      $("einwilligung").classList.remove("versteckt");
      // Platz schaffen, damit man auch hinter dem Hinweis bis ganz nach unten scrollen kann
      document.body.style.paddingBottom = $("einwilligung").offsetHeight + "px";
    }
  } else {
    if (KZ.einwilligung() === "ja") KZ.willigeEin();   // Laufzeit des Cookies verlängern
    melden(false);
    umfrageAnbieten();
  }

  // Seite wird verlassen, ohne dass entschieden wurde -> nur zählen, ohne Kennung
  const beimVerlassen = () => melden(true);
  window.addEventListener("pagehide", beimVerlassen);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") beimVerlassen();
  });
})();
