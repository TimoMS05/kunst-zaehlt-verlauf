// =====================================================================
// karte.js – Karten (Leaflet + OpenStreetMap)
// ---------------------------------------------------------------------
// 1. ortWaehler:   kleine Karte im Stationsformular, ein Klick setzt den Ort
// 2. stroemeKarte: Besucherströme – Kreise an den Stationen (Anzahl Scans)
//                  und gebogene Pfeile zwischen den Stationen (Anzahl Personen)
// 3. skulpturenKarte: Karte für Besucher auf der Seite einer Skulptur
//
// Die Pfeile laufen als Luftlinie, nicht entlang echter Fußwege.
// Im Admin-Bereich kommen die Kartenbilder von OpenStreetMap. Die Besucherkarte
// nutzt dagegen den Ausschnitt im Ordner "karte" auf der eigenen Website, damit
// keine IP-Adressen von Besuchern an andere Server gehen.
// =====================================================================

const Karte = (() => {
  const MUENSTER = [51.9607, 7.6261];
  const KACHELN = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  const QUELLE = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';

  const FARBE_KREIS = "#1d4e89";
  const FARBE_PFEIL = "#d9822b";
  const FARBE_HIER = "#b8560f";   // dunkleres Orange: weiße Zahl bleibt gut lesbar

  function verfuegbar() { return typeof L !== "undefined"; }

  function neueKarte(ziel) {
    const karte = L.map(ziel, { zoomSnap: 0.5 }).setView(MUENSTER, 14);
    L.tileLayer(KACHELN, { maxZoom: 19, attribution: QUELLE }).addTo(karte);
    return karte;
  }

  // Text sicher als HTML (für Tooltips mit Stationsnamen)
  function html(text) {
    const d = document.createElement("div");
    d.textContent = text;
    return d.innerHTML;
  }

  const zahl = (n) => n.toLocaleString("de-DE");


  // ===================================================================
  // 1. Ort im Stationsformular wählen
  // ===================================================================

  // beiAenderung(ort) wird mit [lat, lon] oder null aufgerufen
  function ortWaehler(ziel, beiAenderung) {
    const karte = neueKarte(ziel);
    let punkt = null;

    function setze(ort) {
      if (punkt) { punkt.remove(); punkt = null; }
      if (ort) {
        punkt = L.circleMarker(ort, { radius: 9, color: "#fff", weight: 3, fillColor: FARBE_KREIS, fillOpacity: 1 }).addTo(karte);
      }
    }

    karte.on("click", (e) => {
      // 6 Nachkommastellen reichen (ca. 10 cm)
      const ort = [Math.round(e.latlng.lat * 1e6) / 1e6, Math.round(e.latlng.lng * 1e6) / 1e6];
      setze(ort);
      beiAenderung(ort);
    });

    return {
      // Karte zeigen (nachdem das Formular sichtbar ist) und vorhandenen Ort markieren
      zeige(ort) {
        karte.invalidateSize();
        setze(ort);
        karte.setView(ort || MUENSTER, ort ? 16 : 14);
      },
      leeren() { setze(null); beiAenderung(null); },
    };
  }


  // ===================================================================
  // 2. Besucherströme
  // ===================================================================

  // Gebogener Pfeil von a nach b in Bildschirm-Punkten.
  // Die Biegung geht immer nach rechts: So liegen Hin- und Rückweg nebeneinander.
  function pfeilPunkte(a, b, abstandA, abstandB, breite) {
    const dx = b.x - a.x, dy = b.y - a.y;
    const laenge = Math.hypot(dx, dy);
    if (laenge < abstandA + abstandB + 12) return null;   // Stationen liegen auf dem Bildschirm zu dicht
    const ux = dx / laenge, uy = dy / laenge;
    const nx = -uy, ny = ux;

    const start = L.point(a.x + ux * abstandA, a.y + uy * abstandA);
    const spitze = L.point(b.x - ux * abstandB, b.y - uy * abstandB);
    const bogen = laenge * 0.18;
    const kontrolle = L.point((start.x + spitze.x) / 2 + nx * bogen, (start.y + spitze.y) / 2 + ny * bogen);

    // Quadratische Bézierkurve
    const kurve = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, s = 1 - t;
      kurve.push(L.point(s * s * start.x + 2 * s * t * kontrolle.x + t * t * spitze.x,
                         s * s * start.y + 2 * s * t * kontrolle.y + t * t * spitze.y));
    }

    // Pfeilspitze in Richtung des Kurvenendes
    const rx = spitze.x - kontrolle.x, ry = spitze.y - kontrolle.y;
    const rl = Math.hypot(rx, ry) || 1;
    const fx = rx / rl, fy = ry / rl;
    const spitzeLaenge = breite * 1.5 + 8, spitzeBreite = breite * 1.4 + 8;
    const basis = L.point(spitze.x - fx * spitzeLaenge, spitze.y - fy * spitzeLaenge);
    const kopf = [
      spitze,
      L.point(basis.x - fy * spitzeBreite / 2, basis.y + fx * spitzeBreite / 2),
      L.point(basis.x + fy * spitzeBreite / 2, basis.y - fx * spitzeBreite / 2),
    ];

    // Linie endet kurz hinter der Basis der Spitze
    const linie = kurve.filter((p) => p.distanceTo(spitze) > spitzeLaenge * 0.8);
    linie.push(L.point(spitze.x - fx * spitzeLaenge * 0.8, spitze.y - fy * spitzeLaenge * 0.8));
    return { linie, kopf };
  }

  // daten = { punkte: [{id, name, ort:[lat,lon], scans, start, ende, personen (Wärmebild) oder null}],
  //           wege:   [{von, nach, anzahl}] }   (von/nach = Stations-Nummern)
  function stroemeKarte(ziel) {
    const karte = neueKarte(ziel);
    const ebene = L.layerGroup().addTo(karte);
    let letzte = null;

    // Pfeile hängen von Bildschirm-Abständen ab: nach dem Zoomen neu zeichnen
    karte.on("zoomend", () => { if (letzte) zeichne(letzte); });

    function zeichne(daten) {
      letzte = daten;
      ebene.clearLayers();
      const punkte = new Map(daten.punkte.map((p) => [p.id, p]));
      const maxScans = Math.max(1, ...daten.punkte.map((p) => p.scans));
      const maxWeg = Math.max(1, ...daten.wege.map((w) => w.anzahl));
      const radius = (p) => 7 + 25 * Math.sqrt(p.scans / maxScans);
      const zuPunkt = (ort) => karte.latLngToLayerPoint(ort);
      const zuOrt = (p) => karte.layerPointToLatLng(p);

      // Erst die Pfeile, dünne zuerst: Dicke liegen oben
      for (const w of [...daten.wege].sort((a, b) => a.anzahl - b.anzahl)) {
        const a = punkte.get(w.von), b = punkte.get(w.nach);
        if (!a || !b) continue;
        const breite = 2 + 12 * (w.anzahl / maxWeg);
        const form = pfeilPunkte(zuPunkt(a.ort), zuPunkt(b.ort), radius(a) + 3, radius(b) + 4, breite);
        if (!form) continue;
        const text = "<b>" + html(a.name) + " → " + html(b.name) + "</b><br>" + zahl(w.anzahl)
          + (w.anzahl === 1 ? " Person" : " Personen");
        L.polyline(form.linie.map(zuOrt), { color: FARBE_PFEIL, weight: breite, opacity: 0.8, lineCap: "butt" })
          .bindTooltip(text, { sticky: true }).addTo(ebene);
        L.polygon(form.kopf.map(zuOrt), { color: FARBE_PFEIL, weight: 1, fillColor: FARBE_PFEIL, fillOpacity: 0.9, opacity: 0.9 })
          .bindTooltip(text, { sticky: true }).addTo(ebene);
      }

      // Dann die Kreise mit Nummer
      for (const p of daten.punkte) {
        L.circleMarker(p.ort, { radius: radius(p), color: "#fff", weight: 2, fillColor: FARBE_KREIS, fillOpacity: 0.85 })
          .bindTooltip(String(p.id), { permanent: true, direction: "center", className: "karte-nr" })
          .bindPopup("<b>" + html(p.id + " · " + p.name) + "</b><br>"
            + zahl(p.scans) + " Scans<br>"
            + (p.personen !== null && p.personen !== undefined ? zahl(p.personen) + " Personen laut Wärmebildkamera<br>" : "")
            + "Rundgang beginnt hier: " + zahl(p.start) + "<br>"
            + "Rundgang endet hier: " + zahl(p.ende))
          .addTo(ebene);
      }
    }

    return {
      zeichne,
      // Ausschnitt so wählen, dass alle Stationen zu sehen sind
      einpassen(punkte) {
        karte.invalidateSize();
        if (punkte.length > 1) karte.fitBounds(L.latLngBounds(punkte.map((p) => p.ort)), { padding: [50, 50], maxZoom: 16 });
        else karte.setView(punkte.length ? punkte[0].ort : MUENSTER, punkte.length ? 16 : 14);
      },
      groesse() { karte.invalidateSize(); },
    };
  }


  // ===================================================================
  // 3. Karte für Besucher
  // ===================================================================

  // Ausschnitt im Ordner "karte" (rund um Münster), Kacheln 11/… bis 15/…
  const AUSSCHNITT = [[51.91, 7.52], [52.01, 7.72]];

  function eigeneKarte(ziel) {
    const karte = L.map(ziel, { minZoom: 12, maxZoom: 18, scrollWheelZoom: false });   // Mausrad soll die Seite scrollen
    karte.attributionControl.setPrefix(false);
    protomapsL.leafletLayer({
      url: "karte/{z}/{x}/{y}.mvt", flavor: "light", lang: "de", maxDataZoom: 15,
      bounds: AUSSCHNITT, attribution: QUELLE,
    }).addTo(karte);
    return karte;
  }

  // Zoomstufe, bei der die Skulptur in der Mitte steht und die drei nächsten noch zu sehen sind
  function passenderZoom(karte, eigene, andere) {
    if (!andere.length) return 16;
    const nah = andere.map((s) => ({ s, m: karte.distance([eigene.lat, eigene.lon], [s.lat, s.lon]) }))
      .sort((a, b) => a.m - b.m).slice(0, 3).map((x) => x.s);
    const dLat = Math.max(...nah.map((s) => Math.abs(s.lat - eigene.lat)), 0.0005);
    const dLon = Math.max(...nah.map((s) => Math.abs(s.lon - eigene.lon)), 0.0005);
    const rahmen = L.latLngBounds([eigene.lat - dLat, eigene.lon - dLon], [eigene.lat + dLat, eigene.lon + dLon]);
    return Math.max(14, Math.min(16, karte.getBoundsZoom(rahmen, false, L.point(40, 40))));
  }

  const entfernung = (m) => m < 1000 ? "ca. " + Math.max(10, Math.round(m / 10) * 10) + " m"
    : "ca. " + (m / 1000).toFixed(1).replace(".", ",") + " km";

  // orte = [{id, name, lat, lon}], eigeneId = Skulptur der aktuellen Seite, adresse(id) = Link zur Seite
  function skulpturenKarte(ziel, orte, eigeneId, adresse) {
    const karte = eigeneKarte(ziel);
    const eigene = orte.find((s) => s.id === eigeneId);

    // Ausschnitt: die Skulptur dieser Seite in der Mitte. Hat sie keinen Standort, alle anderen zeigen.
    if (eigene) karte.setView([eigene.lat, eigene.lon], passenderZoom(karte, eigene, orte.filter((s) => s !== eigene)));
    else karte.fitBounds(L.latLngBounds(orte.map((s) => [s.lat, s.lon])), { padding: [36, 36], maxZoom: 16 });

    // Die eigene Skulptur zuletzt, damit sie oben liegt
    for (const s of [...orte].sort((a, b) => (a.id === eigeneId) - (b.id === eigeneId))) {
      const hier = s.id === eigeneId;
      const weit = eigene && !hier ? karte.distance([eigene.lat, eigene.lon], [s.lat, s.lon]) : null;
      L.circleMarker([s.lat, s.lon], { radius: hier ? 17 : 14, color: "#fff", weight: 3,
                                       fillColor: hier ? FARBE_HIER : FARBE_KREIS, fillOpacity: 1 })
        .bindTooltip(String(s.id), { permanent: true, direction: "center", className: "karte-nr" })
        .bindPopup("<b>" + html(s.name) + "</b><br>" + (hier ? "Diese Skulptur"
          : (weit !== null ? entfernung(weit) + " Luftlinie<br>" : "")
            + '<a href="' + html(adresse(s.id)) + '">Skulptur ansehen</a>'))
        .addTo(karte);
    }
  }

  return { verfuegbar, ortWaehler, stroemeKarte, skulpturenKarte };
})();
