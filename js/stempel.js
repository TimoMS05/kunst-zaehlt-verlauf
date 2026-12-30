// =====================================================================
// stempel.js – Stempelkarte für Besucher
// ---------------------------------------------------------------------
// Wer die Stempelkarte startet, bekommt beim Scannen eines QR-Codes einen
// Stempel für diese Skulptur. Sind alle da, gibt es eine Animation.
//
// Die Karte steht nur im Speicher des Browsers (localStorage "kz_stempel",
// Stationsnummer -> Tag). Sie wird nie an einen Server gesendet und hat
// nichts mit dem Cookie kz_id oder der Zählung der Scans zu tun.
// =====================================================================

const Stempel = (() => {
  const SCHLUESSEL = "kz_stempel";
  const TINTEN = ["#b3261e", "#1d4e89", "#2e7d32", "#b8560f", "#6a3d9a", "#00707a", "#8a2c5b", "#4a5a1f"];
  const ruhig = window.matchMedia("(prefers-reduced-motion: reduce)").matches;   // Animationen im Handy abgeschaltet
  let nummer = 0;           // für eindeutige IDs in den SVGs
  let vorfuehrung = null;   // Vorführung ohne Speichern (index.html?stempel=demo)

  // ---------- Speicher ----------
  // null = Karte nicht gestartet, sonst { "2": "2027-06-12", ... }
  function lesen() {
    if (vorfuehrung) return vorfuehrung;
    try {
      const d = JSON.parse(localStorage.getItem(SCHLUESSEL));
      if (!d || typeof d !== "object" || Array.isArray(d)) return null;
      return Object.fromEntries(Object.entries(d).filter(([id, tag]) => /^\d+$/.test(id) && /^\d{4}-\d\d-\d\d$/.test(tag)));
    } catch (e) { return null; }
  }

  // false, wenn der Browser nichts speichern darf (z. B. manche privaten Fenster)
  function schreiben(karte) {
    if (vorfuehrung) { vorfuehrung = karte; return true; }
    try { localStorage.setItem(SCHLUESSEL, JSON.stringify(karte)); return true; } catch (e) { return false; }
  }

  function loeschen() {
    if (vorfuehrung) { vorfuehrung = null; return; }   // echte Karte nicht anfassen
    try { localStorage.removeItem(SCHLUESSEL); } catch (e) { /* dann war auch nichts gespeichert */ }
  }

  function heute() {
    const d = new Date();
    return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  }

  // ---------- Zeichnen ----------
  function el(tag, klasse, text) {
    const e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function knopf(text, klasse, aktion) {
    const k = el("button", klasse, text);
    k.type = "button";
    k.onclick = aktion;
    return k;
  }

  // Rundstempel als SVG. Enthält nur Zahlen, keine Texte aus der Datenbank.
  function bild(id, tag) {
    const n = ++nummer, farbe = TINTEN[id % TINTEN.length], drehung = (id * 47) % 31 - 15;
    const datum = tag.slice(8, 10) + "." + tag.slice(5, 7) + "." + tag.slice(2, 4);
    const huelle = el("div", "stempel-bild");
    huelle.style.setProperty("--drehung", drehung + "deg");
    huelle.innerHTML = '<svg viewBox="0 0 120 120" aria-hidden="true" style="color:' + farbe + '">'
      + '<defs><filter id="st-rau' + n + '"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="' + id + '"/>'
      + '<feDisplacementMap in="SourceGraphic" scale="2.2"/></filter>'
      + '<path id="st-oben' + n + '" d="M 17 60 A 43 43 0 0 1 103 60"/>'
      + '<path id="st-unten' + n + '" d="M 11 60 A 49 49 0 0 0 109 60"/></defs>'
      + '<g filter="url(#st-rau' + n + ')" fill="none" stroke="currentColor">'
      + '<circle cx="60" cy="60" r="57" stroke-width="3.5"/><circle cx="60" cy="60" r="37" stroke-width="1.6"/>'
      + '<g fill="currentColor" stroke="none" font-family="system-ui, sans-serif" font-weight="700" text-anchor="middle">'
      + '<text font-size="10.5" letter-spacing="1"><textPath href="#st-oben' + n + '" startOffset="50%">SKULPTUR PROJEKTE</textPath></text>'
      + '<text font-size="10.5" letter-spacing="1.6"><textPath href="#st-unten' + n + '" startOffset="50%">MÜNSTER 2027</textPath></text>'
      + '<text x="60" y="68" font-size="34" font-weight="800">' + Number(id) + '</text>'
      + '<text x="60" y="83" font-size="10.5">' + datum + '</text>'
      + '</g></g></svg>';
    return huelle;
  }

  // Ein Platz auf der Karte: mit Stempel oder als leerer Kreis
  function platz(ort, tag) {
    const p = el("a", "stempel-platz" + (tag ? " voll" : ""));
    p.href = KZ.stationsUrl(ort.id, false);
    p.setAttribute("aria-label", ort.name + (tag ? ": Stempel gesammelt" : ": noch kein Stempel"));
    if (tag) p.appendChild(bild(ort.id, tag));
    else p.appendChild(el("div", "stempel-leer", String(ort.id)));
    p.appendChild(el("div", "stempel-name", ort.name));
    return p;
  }

  const gesammelt = (orte, karte) => orte.filter((o) => karte[o.id]).length;

  // optionen = { ziel, orte: [{id, name}], stationId oder null, gescannt, stand (Element) oder null, demo }
  // Das Promise ist fertig, wenn keine Schluss-Animation (mehr) zu sehen ist.
  function starten(optionen) {
    const { ziel, orte, stationId = null, gescannt = false, stand = null, demo = false } = optionen;
    if (!orte.length) return Promise.resolve();
    if (demo) vorfuehrung = Object.fromEntries(orte.map((o) => [o.id, heute()]));

    // Stempel für die gescannte Skulptur. true = neu dazugekommen
    function stempeln() {
      const karte = lesen();
      if (!karte || !gescannt || karte[stationId] || !orte.some((o) => o.id === stationId)) return false;
      return schreiben(Object.assign({}, karte, { [stationId]: heute() }));
    }

    function zeichne(neu) {
      const karte = lesen();
      const n = karte ? gesammelt(orte, karte) : 0, alle = n === orte.length;
      ziel.replaceChildren();
      ziel.appendChild(el("h2", "", "Ihre Stempelkarte"));

      if (karte) {
        ziel.appendChild(el("p", "", alle ? "Geschafft! Sie haben alle " + n + " Stempel gesammelt."
          : n + " von " + orte.length + (orte.length === 1 ? " Stempel" : " Stempeln") + " gesammelt."));
        const balken = el("div", "stempel-balken");
        const fuellung = el("div");
        fuellung.style.width = Math.round(n / orte.length * 100) + "%";
        balken.appendChild(fuellung);
        ziel.appendChild(balken);
      } else {
        ziel.appendChild(el("p", "", "Sammeln Sie an jeder Skulptur einen Stempel: einfach vor Ort den QR-Code scannen. "
          + "Wer alle " + orte.length + " hat, erlebt eine kleine Überraschung."));
      }

      const raster = el("div", "stempel-raster");
      for (const o of orte) {
        const p = platz(o, karte && karte[o.id]);
        if (neu && o.id === stationId) p.classList.add("wartet");
        raster.appendChild(p);
      }
      ziel.appendChild(raster);

      if (!karte) {
        ziel.appendChild(knopf("Stempelkarte starten", "knopf", () => {
          if (!schreiben({})) { hinweis("Ihr Browser erlaubt hier kein Speichern, zum Beispiel in einem privaten Fenster."); return; }
          ablauf();
        }));
        ziel.appendChild(el("p", "klein", "Die Karte wird nur auf Ihrem Gerät gespeichert. Wir bekommen sie nicht zu sehen."));
      } else {
        if (stationId !== null && !karte[stationId]) hinweis("Den Stempel für diese Skulptur bekommen Sie, wenn Sie den QR-Code vor Ort scannen.");
        const unten = el("div", "stempel-unten");
        if (alle) unten.appendChild(knopf("Noch einmal feiern", "knopf", () => feiern(orte, lesen())));
        unten.appendChild(knopf("Stempelkarte löschen", "textknopf", () => {
          if (!confirm("Stempelkarte mit allen Stempeln von diesem Gerät löschen?")) return;
          loeschen();
          zeichne(false);
        }));
        ziel.appendChild(unten);
      }
      ziel.classList.remove("versteckt");
      if (neu) aufdruecken();

      if (stand) {
        stand.classList.toggle("versteckt", !karte);
        stand.classList.toggle("neu", neu);
        stand.textContent = (neu ? "Neuer Stempel! " : "Stempel: ") + n + " von " + orte.length;
        stand.onclick = () => ziel.scrollIntoView({ behavior: ruhig ? "auto" : "smooth", block: "center" });
      }
    }

    function hinweis(text) {
      let p = ziel.querySelector(".stempel-hinweis");
      if (!p) { p = el("p", "klein stempel-hinweis"); ziel.querySelector(".stempel-raster").after(p); }
      p.textContent = text;
    }

    // Der neue Stempel wird erst aufgedrückt, wenn man die Karte auch sieht
    function aufdruecken() {
      const neuer = ziel.querySelector(".wartet");
      if (!neuer) return;
      const waechter = new IntersectionObserver((e) => {
        if (!e.some((x) => x.isIntersecting)) return;
        waechter.disconnect();
        setTimeout(() => neuer.classList.replace("wartet", "druck"), 250);
      }, { threshold: 0.6 });
      waechter.observe(neuer);
    }

    function ablauf() {
      const neu = stempeln();
      zeichne(neu);
      const karte = lesen();
      return neu && gesammelt(orte, karte) === orte.length ? feiern(orte, karte) : Promise.resolve();
    }

    const fertig = ablauf();
    return demo ? feiern(orte, lesen()) : fertig;
  }

  // ---------- Schluss-Animation ----------
  function feiern(orte, karte) {
    return new Promise((fertig) => {
      const vorher = document.activeElement;
      const feier = el("div", "feier");
      feier.setAttribute("role", "dialog");
      feier.setAttribute("aria-modal", "true");
      feier.setAttribute("aria-labelledby", "feier-titel");
      const leinwand = el("canvas");
      leinwand.setAttribute("aria-hidden", "true");
      const innen = el("div", "feier-innen");
      const titel = el("h2", "", "Alle Skulpturen entdeckt!");
      titel.id = "feier-titel";
      const reihe = el("div", "feier-stempel");
      orte.slice(0, 12).forEach((o, i) => {
        const b = bild(o.id, karte[o.id]);
        b.style.animationDelay = (0.5 + i * 0.28) + "s";
        reihe.appendChild(b);
      });
      const text = el("p", "", "Sie haben " + (orte.length === 1 ? "den Stempel" : "alle " + orte.length + " Stempel")
        + " gesammelt. Vielen Dank für Ihren Besuch!");

      let stopp = () => {};
      function zu() {
        stopp();
        document.removeEventListener("keydown", taste);
        document.body.style.overflow = "";
        feier.remove();
        if (vorher && vorher.focus) vorher.focus({ preventScroll: true });
        fertig();
      }
      const taste = (e) => { if (e.key === "Escape") zu(); };
      const schliessen = knopf("Schließen", "knopf", zu);
      innen.append(titel, reihe, text, schliessen);
      feier.append(leinwand, innen);
      document.body.appendChild(feier);
      document.body.style.overflow = "hidden";
      document.addEventListener("keydown", taste);
      schliessen.focus({ preventScroll: true });
      if (!ruhig) stopp = konfetti(leinwand);
    });
  }

  // Konfetti und springende Billardkugeln (nach den Giant Pool Balls am Aasee).
  // Gibt eine Funktion zurück, die alles anhält.
  function konfetti(leinwand) {
    const stift = leinwand.getContext("2d");
    const dichte = Math.min(window.devicePixelRatio || 1, 2);
    let b = 0, h = 0, laeuft = true, letzte = performance.now();
    const beginn = letzte;
    function groesse() {
      b = leinwand.clientWidth; h = leinwand.clientHeight;
      leinwand.width = b * dichte; leinwand.height = h * dichte;
      stift.setTransform(dichte, 0, 0, dichte, 0, 0);
    }
    groesse();
    window.addEventListener("resize", groesse);

    const z = (von, bis) => von + Math.random() * (bis - von);
    const farben = ["#e53935", "#fbc02d", "#1e88e5", "#43a047", "#fb8c00", "#8e24aa", "#ffffff"];
    const teile = [];
    // Zwei Salven aus den unteren Ecken, danach leichter Regen von oben
    const salve = (links) => {
      for (let i = 0; i < 55; i++) {
        const w = z(0.95, 1.45), kraft = z(0.75, 1.35) * Math.sqrt(h) * 34;
        teile.push({ x: links ? 0 : b, y: h, vx: Math.cos(w) * kraft * (links ? 1 : -1), vy: -Math.sin(w) * kraft,
                     g: z(5, 10), dreh: z(0, 6), vd: z(-9, 9), farbe: farben[i % farben.length] });
      }
    };
    salve(true); salve(false);
    const spaeter = setTimeout(() => { if (laeuft) { salve(true); salve(false); } }, 1500);

    const kugelFarben = ["#fbc02d", "#1e88e5", "#e53935", "#6a1b9a", "#fb8c00", "#2e7d32", "#7b1f1f", "#212121"];
    const kugeln = kugelFarben.map((farbe, i) => {
      const r = Math.min(b, 700) * z(0.045, 0.065);
      return { r, farbe, nr: i + 1, x: b * (i + 0.5) / 8, y: -r - z(0, h * 0.9), vx: z(-60, 60), vy: 0, dreh: 0 };
    });

    function bild(jetzt) {
      if (!laeuft) return;
      const dt = Math.min((jetzt - letzte) / 1000, 0.04), zeit = (jetzt - beginn) / 1000;
      letzte = jetzt;
      stift.clearRect(0, 0, b, h);

      if (zeit < 6 && Math.random() < dt * 22) {
        teile.push({ x: z(0, b), y: -10, vx: z(-30, 30), vy: z(60, 140), g: z(5, 10), dreh: z(0, 6), vd: z(-6, 6),
                     farbe: farben[Math.floor(z(0, farben.length))] });
      }
      for (let i = teile.length - 1; i >= 0; i--) {
        const t = teile[i];
        t.vy += 620 * dt;
        t.vx *= 1 - 1.1 * dt;
        if (t.vy > 170) t.vy = 170;                    // Papier fällt langsam
        t.x += (t.vx + Math.sin(zeit * 3 + t.dreh) * 22) * dt;
        t.y += t.vy * dt;
        t.dreh += t.vd * dt;
        if (t.y > h + 20) { teile.splice(i, 1); continue; }
        stift.save();
        stift.translate(t.x, t.y);
        stift.rotate(t.dreh);
        stift.scale(1, Math.cos(t.dreh * 2));          // flattert
        stift.fillStyle = t.farbe;
        stift.fillRect(-t.g / 2, -t.g / 3, t.g, t.g * 0.66);
        stift.restore();
      }

      for (const k of kugeln) {
        k.vy += 1100 * dt;
        k.x += k.vx * dt; k.y += k.vy * dt; k.dreh += k.vx / k.r * dt;
        if (k.y > h - k.r) { k.y = h - k.r; k.vy *= -0.72; if (Math.abs(k.vy) < 45) k.vy = 0; k.vx *= 0.985; }
        if (k.x < k.r) { k.x = k.r; k.vx = Math.abs(k.vx); }
        if (k.x > b - k.r) { k.x = b - k.r; k.vx = -Math.abs(k.vx); }
      }
      // Kugeln stoßen sich gegenseitig ab
      for (let i = 0; i < kugeln.length; i++) for (let j = i + 1; j < kugeln.length; j++) {
        const p = kugeln[i], q = kugeln[j], dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1, min = p.r + q.r;
        if (d >= min) continue;
        const nx = dx / d, ny = dy / d, weg = (min - d) / 2;
        p.x -= nx * weg; p.y -= ny * weg; q.x += nx * weg; q.y += ny * weg;
        const v = (q.vx - p.vx) * nx + (q.vy - p.vy) * ny;
        if (v < 0) { p.vx += v * nx * 0.9; p.vy += v * ny * 0.9; q.vx -= v * nx * 0.9; q.vy -= v * ny * 0.9; }
      }
      for (const k of kugeln) {
        stift.save();
        stift.translate(k.x, k.y);
        const licht = stift.createRadialGradient(-k.r * 0.4, -k.r * 0.45, k.r * 0.1, 0, 0, k.r);
        licht.addColorStop(0, "#ffffff"); licht.addColorStop(0.25, k.farbe); licht.addColorStop(1, k.farbe);
        stift.fillStyle = licht;
        stift.beginPath(); stift.arc(0, 0, k.r, 0, 7); stift.fill();
        stift.rotate(k.dreh);
        stift.fillStyle = "#fff";
        stift.beginPath(); stift.arc(0, 0, k.r * 0.48, 0, 7); stift.fill();
        stift.fillStyle = "#1f2933";
        stift.font = "700 " + Math.round(k.r * 0.62) + "px system-ui, sans-serif";
        stift.textAlign = "center"; stift.textBaseline = "middle";
        stift.fillText(String(k.nr), 0, k.r * 0.04);
        stift.restore();
      }

      if (zeit < 14) requestAnimationFrame(bild);      // danach steht das Bild still und braucht keinen Strom
    }
    requestAnimationFrame(bild);
    return () => { laeuft = false; clearTimeout(spaeter); window.removeEventListener("resize", groesse); };
  }

  return { starten };
})();
