/* Vélo + Train : services extérieurs (adresses, trajets à vélo) et enchaînement du calcul.
   Adresses : Photon (Komoot). Vélo : serveur OSRM de FOSSGIS, une demande par seconde au plus. Données OpenStreetMap. */
(function (racine, fabrique) {
  if (typeof module === "object" && module.exports) module.exports = fabrique(require("./moteur.js"));
  else racine.VeloServices = fabrique(racine.VeloTrain);
})(typeof self !== "undefined" ? self : this, function (V) {
  "use strict";
  const OSRM = "https://routing.openstreetmap.de/routed-bike/";
  const PHOTON = "https://photon.komoot.io/";
  const REF = 15;                                   // vitesse sur laquelle se règle le profil vélo du serveur
  const dansBelgique = (lat, lon) => lat > 49.45 && lat < 51.55 && lon > 2.5 && lon < 6.45;

  let file = Promise.resolve(), dernier = 0;
  const cache = new Map();
  async function lire(url, delai) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), delai || 20000);
    try { const r = await fetch(url, { signal: c.signal }); if (!r.ok && r.status !== 400) throw new Error("HTTP " + r.status); return await r.json(); }
    finally { clearTimeout(t); }
  }
  function osrm(chemin) {
    if (cache.has(chemin)) return cache.get(chemin);
    const p = file.then(async () => {
      const pause = dernier + 1050 - Date.now();
      if (pause > 0) await new Promise(r => setTimeout(r, pause));
      try {
        let d;
        try { d = await lire(OSRM + chemin); }
        catch (e) { await new Promise(r => setTimeout(r, 1500)); d = await lire(OSRM + chemin); }
        if (d.code !== "Ok") throw new Error(d.code || "osrm");
        return d;
      } finally { dernier = Date.now(); }
    });
    file = p.catch(() => { });
    cache.set(chemin, p);
    p.catch(() => cache.delete(chemin));
    return p;
  }
  const pt = p => p[1].toFixed(5) + "," + p[0].toFixed(5);
  const duree = (km, s, v) => Math.max(km / v * 60, s / 60 * REF / v);

  /* Vraies distances à vélo entre le départ, l'arrivée et les gares autour : une seule demande.
     Côté arrivée, la distance est prise dans l'autre sens ; le tracé affiché ensuite corrige l'écart. */
  async function distances(H, q) {
    const r = V.rayon(q), A = V.garesProches(H, q.de, r), B = V.garesProches(H, q.a, r), n = A.length;
    const c = [q.de, q.a, ...A.map(g => [g.lat, g.lon]), ...B.map(g => [g.lat, g.lon])].map(pt).join(";");
    const d = await osrm(`table/v1/driving/${c}?annotations=duration,distance&sources=0;1`);
    const val = (l, k) => d.distances[l][k] == null ? null : [d.distances[l][k] / 1000, duree(d.distances[l][k] / 1000, d.durations[l][k], q.vitesse)];
    const acces = {}, sortie = {};
    A.forEach((g, i) => { const v = val(0, 2 + i); if (v) acces[g.i] = v; });
    B.forEach((g, i) => { const v = val(1, 2 + n + i); if (v) sortie[g.i] = v; });
    return { acces, sortie, direct: val(0, 1) };
  }

  /* Les mêmes distances en passant par les points-nœuds quand le réseau y mène. */
  function parNoeuds(N, H, q, reel) {
    const est = (a, b, base) => {
      const p = N.plan(a, b);
      if (!p) return base;
      const d = V.DETOUR * (V.km(...a, ...p.debut) + V.km(...p.fin, ...b)) + p.km;
      return [d, d / q.vitesse * 60 + p.bacs.length * V.BAC_ATTENTE];
    };
    const o = { acces: {}, sortie: {}, direct: reel.direct && est(q.de, q.a, reel.direct) };
    for (const i in reel.acces) { const g = H.gares[i]; o.acces[i] = est(q.de, [g.lat, g.lon], reel.acces[i]); }
    for (const i in reel.sortie) { const g = H.gares[i]; o.sortie[i] = est([g.lat, g.lon], q.a, reel.sortie[i]); }
    return o;
  }

  function lireRoute(r, v, N) {
    const bacs = [], voies = new Map(); let mn = 0, interdit = false;
    for (const l of r.legs) for (const s of l.steps) {
      const bac = s.mode === "ferry" || (s.intersections || []).some(i => (i.classes || []).includes("ferry"));
      if (bac) {
        const g = s.geometry.coordinates, m = g[g.length >> 1], ok = N && N.bacAccepte([m[1], m[0]]);
        if (N && !ok) interdit = true;
        const nom = s.name || (ok && ok.nom) || "";
        if (!bacs.some(b => b.nom === nom)) { bacs.push({ nom, lieu: [m[1], m[0]] }); mn += V.BAC_ATTENTE; }
        mn += s.duration / 60;
        continue;
      }
      mn += duree(s.distance / 1000, s.duration, v);
      const n = [s.name, s.ref].filter(Boolean).join(" ");
      if (/ravel|vennbahn|fietssnelweg|fietsostrade|\bF\d{1,3}\b|jaagpad|chemin de halage/i.test(n)) voies.set(s.name || s.ref, (voies.get(s.name || s.ref) || 0) + s.distance / 1000);
    }
    return { trace: r.geometry.coordinates.map(c => [c[1], c[0]]), km: r.distance / 1000, mn, bacs, interdit,
      voies: [...voies].filter(x => x[1] > 0.3).sort((a, b) => b[1] - a[1]).slice(0, 4) };
  }

  async function plusCourt(a, b, v, N) {
    if (V.km(...a, ...b) < 0.05) return { trace: [a, b], km: 0, mn: 0, bacs: [], voies: [] };
    const opt = "?overview=full&geometries=geojson&steps=true";
    const demande = async (pts, plus) => (await osrm(`route/v1/driving/${pts.map(pt).join(";")}${opt}${plus || ""}`)).routes.map(r => lireRoute(r, v, N));
    const [r] = await demande([a, b]);
    if (!r.interdit) return r;
    // un bateau que n'emprunte aucune piste cyclable : on cherche un autre chemin
    const L = await demande([a, b], "&alternatives=3");
    const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dx = (b[1] - a[1]) * 0.63, dy = b[0] - a[0], n = Math.hypot(dx, dy) || 1;
    for (const e of [0.03, -0.03]) if (!L.some(x => !x.interdit)) {
      try { L.push(...await demande([a, [m[0] - dx / n * e, m[1] + dy / n * e / 0.63], b])); } catch (_) { /* point inaccessible */ }
    }
    return L.filter(x => !x.interdit).sort((x, y) => x.mn - y.mn)[0] || r;
  }

  async function trajetVelo(a, b, v, N, noeuds) {
    const p = noeuds && N && N.plan(a, b);
    if (!p) return plusCourt(a, b, v, N);
    const [d, f] = await Promise.all([plusCourt(a, p.debut, v, N), plusCourt(p.fin, b, v, N)]);
    return { trace: [...d.trace, ...p.trace, ...f.trace], km: d.km + p.km + f.km, mn: d.mn + p.km / v * 60 + p.bacs.length * V.BAC_ATTENTE + f.mn,
      bacs: [...d.bacs, ...p.bacs, ...f.bacs], voies: [], numeros: p.numeros, points: p.points };
  }

  /* Calcul complet : distances réelles, puis propositions. Les tracés sont demandés à l'affichage (voir detail). */
  /* commun : distances déjà demandées ; inverse : elles l'ont été pour l'autre sens (aller-retour). */
  async function chercher(H, N, q, commun, inverse) {
    let reel, approx = false;
    try {
      const v = await (commun || distances(H, q));
      reel = inverse ? { acces: v.sortie, sortie: v.acces, direct: v.direct } : v;
    } catch (e) { reel = {}; approx = true; }
    if (!reel.direct) { const d = V.km(...q.de, ...q.a) * V.DETOUR; reel.direct = [d, d / q.vitesse * 60]; }
    if (q.noeuds && N && !approx) reel = parNoeuds(N, H, q, reel);
    return { q, H, N, reel, approx, propositions: proposer(H, q, reel) };
  }

  function proposer(H, q, reel) {
    const velo = { type: "velo", mn: reel.direct[1], km: reel.direct[0], cout: reel.direct[1] };
    if (q.moyen === "velo") { const L = [heures(velo, q)]; L.voulu = true; return L; }
    const R = V.options(H, q, reel);
    let sansDirect = false;
    if (q.direct) {
      const un = R.liste.filter(o => o.trains === 1);
      if (un.length || velo.km <= 80 && q.moyen !== "train") R.liste = un; else sansDirect = true;      // mieux vaut une correspondance que 300 km à vélo
    }
    const P = V.choisir(R).map(o => {
      const trains = V.detailler(H, q, R, o);
      if (!trains) return null;
      const [ga, gb] = [trains[0].de, trains[trains.length - 1].a];
      const p = { type: o.type, trains, acces: reel.acces?.[ga] || estime(H, ga, q.de, q), sortie: reel.sortie?.[gb] || estime(H, gb, q.a, q) };
      return heures(p, q);
    }).filter(Boolean).filter((p, i, T) => T.findIndex(x => x.debut === p.debut && x.fin === p.fin && x.trains[0].de === p.trains[0].de) === i);
    const cout = p => q.mode === "arrivee" ? q.minute - p.debut : p.fin - q.minute;
    P.forEach(p => { p.cout = cout(p); });
    heures(velo, q);
    let L = [...P, velo];
    if (P.length && q.moyen === "train") L = P;                      // le train est demandé, même si le vélo seul va plus vite
    else if (P.length && velo.cout <= P[0].cout) {                       // le vélo seul arrive avant : il passe en premier
      L = [velo, ...P.filter(p => p.cout < velo.cout * 1.5 + 20 && p.type !== "rapide")];
      L.forEach(p => { if (p.type === "conseil") p.type = "train"; });
    } else if (P.length && velo.km > 80) L = P;                      // au-delà, « tout à vélo » n'aide personne
    L.sansDirect = sansDirect;
    return avecPrix(H, q, L);
  }
  const estime = (H, i, P, q) => { const g = H.gares[i], d = V.km(...P, g.lat, g.lon) * V.DETOUR; return [d, d / q.vitesse * 60]; };

  const avecPrix = (H, q, L) => { for (const p of L) if (p.trains && !p.prix) p.prix = V.prix(H, p.trains, q.jour, p.trains[0].depart); return L; };
  function heures(p, q) {
    if (p.type === "velo") {
      p.debut = q.mode === "arrivee" ? q.minute - p.mn : q.minute; p.fin = p.debut + p.mn;
    } else {
      p.debut = Math.floor(p.trains[0].depart - V.MARGE_GARE - p.acces[1]);
      p.fin = Math.ceil(p.trains[p.trains.length - 1].arrivee + p.sortie[1]);
      p.km = p.acces[0] + p.sortie[0];
    }
    p.duree = p.fin - p.debut;
    return p;
  }

  /* Tracés à vélo d'une proposition. Si le vrai trajet ne permet plus d'attraper le train, tout est recalculé. */
  async function detail(etat, p, essai) {
    const { H, N, q } = etat;
    if (p.velos) return { etat, p };
    if (p.type === "velo") {
      const r = await trajetVelo(q.de, q.a, q.vitesse, N, q.noeuds);
      Object.assign(p, { velos: [r], km: r.km, mn: r.mn }); heures(p, q);
      return { etat, p };
    }
    const [ga, gb] = [p.trains[0].de, p.trains[p.trains.length - 1].a].map(i => H.gares[i]);
    const [x, y] = await Promise.all([trajetVelo(q.de, [ga.lat, ga.lon], q.vitesse, N, q.noeuds), trajetVelo([gb.lat, gb.lon], q.a, q.vitesse, N, q.noeuds)]);
    p.acces = [x.km, x.mn]; p.sortie = [y.km, y.mn]; heures(p, q);
    const rate = q.mode === "arrivee" ? p.fin > q.minute + 2 : p.debut < q.minute - 2;
    if (rate && (essai || 0) < 3) {
      const r = etat.reel;
      const suite = { ...etat, reel: { ...r, acces: { ...r.acces, [ga.i]: p.acces }, sortie: { ...r.sortie, [gb.i]: p.sortie } } };
      suite.propositions = proposer(H, q, suite.reel);
      return detail(suite, suite.propositions.find(o => o.type === p.type) || suite.propositions[0], (essai || 0) + 1);
    }
    p.velos = [x, y];
    return { etat, p };
  }

  /* ---------- Temps réel (iRail) ---------- */
  const hBruxelles = new Intl.DateTimeFormat("fr-BE", { timeZone: "Europe/Brussels", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const minuteDe = ts => { const [h, m] = hBruxelles.format(new Date(ts * 1000)).split(/\D+/).map(Number); return h * 60 + m; };
  /* Pour chaque train : { dep, arr } (retards en minutes), voie, supprime ; null si iRail ne connaît pas ce train. */
  async function tempsReel(H, trains, iso) {
    const [a, m, j] = iso.split("-");
    return Promise.all(trains.map(async t => {
      try {
        const d = await lire(`https://api.irail.be/vehicle/?id=BE.NMBS.${encodeURIComponent(t.nom.replace(/\s+/g, ""))}&date=${j}${m}${a.slice(2)}&format=json`, 8000);
        const L = d.stops.stop, arret = (i, champ, minute) => L.find(x => x.stationinfo.id.slice(-7) === H.gares[i].uic && minuteDe(x[champ]) === ((minute % 1440) + 1440) % 1440);
        const x = arret(t.de, "scheduledDepartureTime", t.depart), y = arret(t.a, "scheduledArrivalTime", t.arrivee);
        if (!x || !y) return null;
        const oui = v => v === "1" || v === 1;
        return { dep: Math.round(x.departureDelay / 60), arr: Math.round(y.arrivalDelay / 60), voie: /^\?*$/.test(x.platform || "") ? "" : x.platform,
          autreVoie: x.platforminfo && x.platforminfo.normal === "0", parti: oui(x.left), arrive: oui(y.arrived), supprime: oui(x.departureCanceled) || oui(y.arrivalCanceled) || oui(x.canceled) || oui(y.canceled) };
      } catch (e) { return null; }
    }));
  }

  /* ---------- Adresses ---------- */
  const lisse = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const MOTS = /\b(gare|station|statie|bahnhof|bf|de|du|van|von|halte|treinstation)\b/g;
  function gares(H, texte, lang, max) {
    const t = lisse(texte), c = t.replace(MOTS, " ").replace(/\s+/g, " ").trim();
    if (c.length < 2) return [];
    if (!H._poids) {                                  // les gares les plus desservies d'abord
      H._poids = H.gares.map(() => 0);
      for (const t of H.d.trains) for (const i of H.d.motifs[t[0]][0]) H._poids[i]++;
    }
    const L = [];
    for (const g of H.gares) {
      if (!H._poids[g.i]) continue;
      const n = [g.fr, g.nl, g.de].map(x => lisse(x).replace(MOTS, " ").replace(/\s+/g, " ").trim());
      const rang = n.some(x => x === c) ? 0 : n.some(x => x.startsWith(c)) ? 1 : n.some(x => (" " + x).includes(" " + c)) ? 2 : 9;
      if (rang < 9) L.push([rang, -H._poids[g.i], { texte: g[lang], lat: g.lat, lon: g.lon, gare: g.i }]);
    }
    return L.sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, max || 3).map(x => x[2]);
  }
  /* Communes et villages, trouvés dans n'importe laquelle des langues. */
  function communes(X, texte, lang, max) {
    const t = lisse(texte), k = { fr: 0, nl: 1, de: 2 }[lang], L = [];
    if (t.length < 2 || !X) return [];
    if (!X._l) X._l = X.lieux.map(x => x.slice(0, 4).map(lisse));
    X.lieux.forEach((x, i) => {
      for (const [rang, f] of [[0, n => n === t], [1, n => n.startsWith(t)]]) {
        const v = [k, 3, 0, 1, 2].find(c => f(X._l[i][c]));
        if (v == null) continue;
        L.push([rang, x[6], { texte: x[v] + (x[7] ? ` (${x[7]})` : ""), lat: x[4], lon: x[5], exact: !rang }]);
        break;
      }
    });
    return L.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2].texte.length - b[2].texte.length).slice(0, max || 3).map(x => x[2]);
  }
  function etiquette(p) {
    const rue = p.street || (p.osm_key === "highway" ? p.name : ""), adr = [rue, p.housenumber].filter(Boolean).join(" ");
    const village = p.district || p.locality;
    const lieu = [p.postcode, p.city || p.town || p.village || (p.type === "city" ? "" : p.county)].filter(Boolean).join(" ");
    return [...new Set([p.name && p.name !== rue ? p.name : "", adr, village && !lieu.includes(village) ? village : "", lieu].filter(Boolean))].join(", ");
  }
  async function adresses(texte, lang, max) {
    const l = lang === "nl" ? "" : "&lang=" + lang;
    const d = await lire(`${PHOTON}api/?q=${encodeURIComponent(texte)}&limit=10&bbox=2.54,49.49,6.41,51.51${l}`, 8000);
    const vus = new Set(), L = [];
    for (const f of d.features || []) {
      const p = f.properties, t = etiquette(p);
      if (p.countrycode !== "BE" || !t || vus.has(t)) continue;
      vus.add(t); L.push({ texte: t, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0] });
    }
    return L.slice(0, max || 5);
  }
  async function inverse(lat, lon, lang) {
    const d = await lire(`${PHOTON}reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}${lang === "nl" ? "" : "&lang=" + lang}`, 8000);
    const p = d.features?.[0]?.properties;
    return p ? { belge: p.countrycode === "BE", texte: etiquette(p) } : null;
  }

  return { chercher, distances, detail, proposer, tempsReel, gares, communes, adresses, inverse, dansBelgique };
});
