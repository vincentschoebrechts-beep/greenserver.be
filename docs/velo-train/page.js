/* Vélo + Train : la page (formulaire, résultats, carte). */
(() => {
  "use strict";
  const V = VeloTrain, S = VeloServices, $ = id => document.getElementById(id);
  const DONNEES = ["https://raw.githubusercontent.com/vincentschoebrechts-beep/greenserver.be/velo-train-data/", "data/"];
  const lit = c => { try { return localStorage.getItem(c); } catch (e) { return null; } };
  const garde = (c, v) => { try { localStorage.setItem(c, v); } catch (e) { /* stockage bloqué */ } };
  const ech = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  let lang = [new URLSearchParams(location.search).get("lang"), lit("vt-langue"), ...(navigator.languages || [])].map(x => (x || "").slice(0, 2)).find(x => TEXTES[x]) || "fr";
  let T = TEXTES[lang], H = null, N = null, X = null, etat = null, choisie = null, jeton = 0;
  const lieux = { de: null, a: null };

  /* ---------- Données ---------- */
  async function gz(url, delai) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), delai);
    try {
      const r = await fetch(url, { signal: c.signal });
      if (!r.ok) throw new Error(r.status);
      return JSON.parse(await new Response(r.body.pipeThrough(new DecompressionStream("gzip"))).text());
    } finally { clearTimeout(t); }
  }
  async function charger() {
    for (const base of DONNEES) {
      try {
        const h = new V.Horaires(await gz(base + "horaires.json.gz", 9000));
        if (h.couvre(aujourdhui())) return h;
      } catch (e) { /* source suivante */ }
    }
    throw new Error("horaires");
  }
  const bruxelles = o => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Brussels", ...o }).format(new Date());
  const aujourdhui = () => bruxelles({ year: "numeric", month: "2-digit", day: "2-digit" });
  const dateLisible = iso => new Date(iso + "T12:00:00Z").toLocaleDateString(T.loc, { day: "numeric", month: "long", year: "numeric" });
  const prets = Promise.all([
    charger().then(h => { H = h; $("jour").min = aujourdhui(); $("jour").max = h.dernierJour(); majInfo(); }),
    gz("data/lieux.json.gz", 20000).then(d => { X = d; }).catch(() => { /* les adresses suffisent */ }),
    gz("data/noeuds.json.gz", 30000).then(d => { N = new V.Noeuds(d); }).catch(() => { $("noeuds").disabled = true; })
  ]);
  prets.catch(() => dire(T.eHor, true));
  const majInfo = () => { if (H) $("maj").textContent = T.maj(dateLisible(H.d.cree.slice(0, 10))); };

  /* ---------- Langue ---------- */
  function traduire() {
    T = TEXTES[lang];
    document.documentElement.lang = lang; document.title = T.page;
    document.querySelectorAll("[data-t]").forEach(e => { e.textContent = T[e.dataset.t]; });
    document.querySelectorAll("[data-lang]").forEach(b => b.setAttribute("aria-pressed", b.dataset.lang === lang));
    for (const c of ["de", "a"]) { $(c).placeholder = T.indice; const l = lieux[c]; if (l && l.gare != null && H) $(c).value = l.texte = H.gares[l.gare][lang]; }
    $("ici").title = T.ici; $("ici").setAttribute("aria-label", T.ici);
    $("inv").title = T.inverser; $("inv").setAttribute("aria-label", T.inverser);
    $("accueil").href = T.accueil; $("carte").setAttribute("aria-label", T.page);
    majInfo(); if (etat) afficher();
  }
  document.querySelectorAll("[data-lang]").forEach(b => b.addEventListener("click", () => { lang = b.dataset.lang; garde("vt-langue", lang); traduire(); }));

  const dire = (x, err) => { $("etat").innerHTML = x ? `<div class="${err ? "note-box" : "muted"}">${ech(x)}</div>` : ""; };

  /* ---------- Saisie des lieux ---------- */
  function champ(c) {
    const e = $(c), u = $(c + "-l"); let L = [], act = -1, tempo, tour = 0;
    const fermer = () => { u.classList.add("cache"); e.setAttribute("aria-expanded", "false"); e.removeAttribute("aria-activedescendant"); act = -1; };
    const prendre = i => { lieux[c] = L[i]; e.value = L[i].texte; fermer(); };
    const montrer = () => {
      u.innerHTML = L.map((x, i) => `<li role="option" id="${c}-o${i}" aria-selected="${i === act}"><span>${ech(x.texte)}</span>${x.gare != null ? `<small>${T.gare}</small>` : ""}</li>`).join("");
      u.classList.toggle("cache", !L.length); e.setAttribute("aria-expanded", String(!!L.length));
      if (act >= 0) { e.setAttribute("aria-activedescendant", `${c}-o${act}`); u.children[act].scrollIntoView({ block: "nearest" }); }
    };
    e.addEventListener("input", () => {
      lieux[c] = null; clearTimeout(tempo); const n = ++tour, t = e.value.trim();
      act = -1;
      const C = S.communes(X, t, lang), G = H && t.length > 1 ? S.gares(H, t, lang) : [];
      const M = [...C.filter(x => x.exact), ...G, ...C.filter(x => !x.exact)];
      L = M; montrer();
      if (t.length < 3) return;
      tempo = setTimeout(async () => {
        try { const A = await S.adresses(t, lang); if (n === tour && document.activeElement === e) { const vus = M.map(x => x.texte); L = [...M, ...A.filter(x => !vus.some(v => x.texte === v || x.texte.startsWith(v + ", ") && !/\d+[a-z]?,/i.test(x.texte) && x.texte.split(", ").length < 3))]; montrer(); } } catch (x) { /* les gares restent proposées */ }
      }, 350);
    });
    e.addEventListener("keydown", k => {
      if (u.classList.contains("cache")) return;
      if (k.key === "ArrowDown" || k.key === "ArrowUp") { k.preventDefault(); act = (act + (k.key === "ArrowDown" ? 1 : -1) + L.length) % L.length; montrer(); }
      else if (k.key === "Enter" && act >= 0) { k.preventDefault(); prendre(act); }
      else if (k.key === "Escape") fermer();
    });
    u.addEventListener("mousedown", k => { k.preventDefault(); const li = k.target.closest("li"); if (li) prendre([...u.children].indexOf(li)); });
    e.addEventListener("blur", () => { tour++; clearTimeout(tempo); fermer(); });
  }
  champ("de"); champ("a");
  async function lieu(c) {
    const t = $(c).value.trim();
    if (!t) throw new Error(T.eLieu);
    if (lieux[c]) return lieux[c];
    // texte tapé sans choisir dans la liste : une gare si le mot « gare » y est, sinon l'adresse la plus probable
    const g = S.gares(H, t, lang)[0];
    let l = g && /\b(gare|station|bahnhof)\b/i.test(t) ? g : S.communes(X, t, lang, 1).find(x => x.exact) || null;
    if (!l) { try { l = (await S.adresses(t, lang, 1))[0]; } catch (e) { if (!g) throw new Error(T.eAdr); } }
    l = l || g;
    if (!l) throw new Error(T.eTrouve(t));
    lieux[c] = l; $(c).value = l.texte;
    return l;
  }
  $("inv").addEventListener("click", () => { [lieux.de, lieux.a] = [lieux.a, lieux.de]; [$("de").value, $("a").value] = [$("a").value, $("de").value]; });
  $("ici").addEventListener("click", () => {
    if (!navigator.geolocation) return dire(T.ePos, true);
    navigator.geolocation.getCurrentPosition(async p => {
      const { latitude: lat, longitude: lon } = p.coords;
      let r = null; try { r = await S.inverse(lat, lon, lang); } catch (e) { /* adresse inconnue */ }
      if (r ? !r.belge : !S.dansBelgique(lat, lon)) return dire(T.eBE, true);
      lieux.de = { texte: r?.texte || T.ici, lat, lon }; $("de").value = lieux.de.texte; dire("");
    }, () => dire(T.ePos, true), { enableHighAccuracy: true, timeout: 12000 });
  });

  /* ---------- Calcul ---------- */
  $("f").addEventListener("submit", async ev => {
    ev.preventDefault();
    const n = ++jeton; $("go").disabled = true; $("props").innerHTML = $("detail").innerHTML = ""; etat = null; vider();
    try {
      if (!H || !N) { dire(T.charge); try { await prets; } catch (e) { throw new Error(T.eHor); } }
      const [de, a] = [await lieu("de"), await lieu("a")], jour = $("jour").value, [h, m] = $("heure").value.split(":").map(Number);
      if (V.km(de.lat, de.lon, a.lat, a.lon) < 0.1) throw new Error(T.eTrop);
      if (!jour || !H.couvre(jour) || jour < aujourdhui()) throw new Error(T.eDate(dateLisible(aujourdhui()), dateLisible(H.dernierJour())));
      dire(T.cherche);
      const q = { de: [de.lat, de.lon], a: [a.lat, a.lon], jour, minute: (h || 0) * 60 + (m || 0), mode: document.querySelector("[name=mode]:checked").value,
        vitesse: +$("vit").value, noeuds: $("noeuds").checked, direct: $("direct").checked };
      const e = await S.chercher(H, N, q);
      if (n !== jeton) return;
      e.noms = [de, a]; etat = e;
      await choisir(e.propositions[0], n);
      if (n === jeton && innerWidth <= 900) $("props").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) { if (n === jeton) dire(e.message, true); }
    finally { if (n === jeton) $("go").disabled = false; }
  });

  async function choisir(p, n) {
    choisie = p; dire(T.trace); afficher();
    try {
      const noms = etat.noms, r = await S.detail(etat, p);
      if (n !== jeton || choisie !== p) return;
      etat = { ...r.etat, noms }; choisie = r.p;
    } catch (e) {
      if (n !== jeton || choisie !== p) return;
      etat.approx = true;
      const { q } = etat, P = p.trains && [p.trains[0].de, p.trains[p.trains.length - 1].a].map(i => [H.gares[i].lat, H.gares[i].lon]);
      const droit = (a, b, [k, mn]) => ({ trace: [a, b], km: k, mn, bacs: [], voies: [], estime: true });
      p.velos = P ? [droit(q.de, P[0], p.acces), droit(P[1], q.a, p.sortie)] : [droit(q.de, q.a, [p.km, p.mn])];
    }
    dire(etat.approx ? T.approx : etat.propositions.sansDirect ? T.sansDirect : etat.propositions.some(x => x.trains) ? "" : T.sans, true);
    afficher(); dessiner();
  }

  /* ---------- Affichage ---------- */
  const deux = x => String(x).padStart(2, "0");
  const hm = m => { m = Math.round(m); const j = Math.floor(m / 1440), r = m - j * 1440; return `${deux(r / 60 | 0)}:${deux(r % 60)}` + (j ? `<sup>${j > 0 ? "+" : "−"}${Math.abs(j)}</sup>` : ""); };
  const dur = m => { m = Math.round(m); return m < 60 ? `${m} min` : `${m / 60 | 0} h ${deux(m % 60)}`; };
  const kms = x => x.toLocaleString(T.loc, { maximumFractionDigits: 1, minimumFractionDigits: x < 10 ? 1 : 0 }) + " km";
  const gare = i => H.gares[i][lang];
  const vers = x => (H.gares.find(g => g.fr === x || g.nl === x || g.de === x) || { [lang]: x })[lang];

  function paques(a) {
    const b = a % 19, c = a / 100 | 0, d = a % 100, e = c >> 2, f = c % 4, g = (c + 8) / 25 | 0, h = (c - g + 1) / 3 | 0, i = (19 * b + c - e - h + 15) % 30,
      l = (32 + 2 * f + 2 * (d >> 2) - i - d % 4) % 7, m = (b + 11 * i + 22 * l) / 451 | 0, n = i + l - 7 * m + 114;
    return Date.UTC(a, (n / 31 | 0) - 1, n % 31 + 1);
  }
  function pointe(iso, m) {                          // 6 h 01 – 8 h 59 et 16 h 01 – 17 h 59, en semaine
    const t = Date.parse(iso + "T00:00:00Z") + Math.floor(m / 1440) * 864e5, d = new Date(t), p = paques(d.getUTCFullYear()); m = ((m % 1440) + 1440) % 1440;
    const ferie = ["01-01", "05-01", "07-21", "08-15", "11-01", "11-11", "12-25"].includes(d.toISOString().slice(5, 10)) || [1, 39, 50].some(k => t === p + k * 864e5);
    return !(ferie || d.getUTCDay() % 6 === 0) && ((m >= 361 && m <= 539) || (m >= 961 && m <= 1079));
  }

  function afficher() {
    const nom = { conseil: T.conseil, train: T.train, rapide: T.rapide, peu: T.peu, direct: T.directp, velo: T.velo };
    $("props").innerHTML = etat.propositions.map((p, i) => `<button type="button" class="prop" data-i="${i}" aria-pressed="${p === choisie}">
      <span class="t">${nom[p.type]}</span><span class="d">${dur(p.duree)}</span>
      <span class="h">${hm(p.debut)} → ${hm(p.fin)}</span><span></span>
      <span class="r">${p.trains ? `${ech(gare(p.trains[0].de))} → ${ech(gare(p.trains[p.trains.length - 1].a))}, ${T.corr(p.trains.length - 1)} · ` : ""}${kms(p.km)} ${T.avelo}</span></button>`).join("");
    const p = choisie;
    if (!p.velos) { $("detail").innerHTML = ""; return; }
    const [A, B] = etat.noms, L = [];
    const velo = (h, l, v) => `<li class="velo"><span class="hh">${hm(h)}</span><span class="lieu-nom">${ech(l)}</span>
      <div class="quoi">${kms(v.km)} ${T.avelo}, ${dur(v.mn)}</div>
      ${v.voies.length ? `<div>${T.par} ${v.voies.map(x => `${ech(x[0])} (${kms(x[1])})`).join(", ")}</div>` : ""}
      ${v.numeros ? `<div class="nums">${v.numeros.map(x => `<b>${ech(x)}</b>`).join("")}</div>` : ""}
      ${v.bacs.map(b => `<div>${ech(T.bac(b.nom))}</div>`).join("")}</li>`;
    if (p.trains) {
      if (p.velos[0].km >= 0.05) L.push(velo(p.debut, A.texte, p.velos[0]));
      p.trains.forEach((t, i) => {
        if (i) L.push(`<li><span class="hh">${hm(p.trains[i - 1].arrivee)}</span><span class="lieu-nom">${ech(gare(t.de))}</span><div class="corr">${T.attente(t.depart - p.trains[i - 1].arrivee)}</div></li>`);
        L.push(`<li class="train"><span class="hh">${hm(t.depart)}</span><span class="lieu-nom">${i ? "" : ech(gare(t.de))}</span>${i ? "" : `<div class="corr">${T.gareAvant(V.MARGE_GARE)}</div>`}
          <div><strong>${ech(t.nom)}</strong> <span class="quoi">${T.vers} ${ech(vers(t.vers))}, ${T.arrets(t.arrets.length - 1)}, ${dur(t.arrivee - t.depart)}</span></div></li>`);
      });
      const f = p.trains[p.trains.length - 1];
      if (p.velos[1].km >= 0.05) L.push(velo(f.arrivee, gare(f.a), p.velos[1]));
    } else L.push(velo(p.debut, A.texte, p.velos[0]));
    L.push(`<li class="fin"><span class="hh">${hm(p.fin)}</span><span class="lieu-nom">${ech(B.texte)}</span></li>`);
    const pt = p.trains && pointe(etat.q.jour, p.trains[0].depart);
    $("detail").innerHTML = `<div class="panel"><h2>${nom[p.type]} · ${dur(p.duree)}</h2><ol class="fil">${L.join("")}</ol>
      ${p.trains ? `<div class="bon"><p>${T.supp(pt ? 5 : 3, pt)}</p><p>${T.places}</p><p><a href="${T.site}" target="_blank" rel="noopener">${T.verif}</a></p></div>` : ""}
      ${p.velos.some(v => v.estime) ? "" : `<div class="actions"><button type="button" class="btn ghost" id="gpx">${T.gpx}</button></div>`}</div>`;
    $("gpx")?.addEventListener("click", gpx);
  }
  $("props").addEventListener("click", e => { const b = e.target.closest(".prop"); if (b && etat) choisir(etat.propositions[+b.dataset.i], jeton); });

  function gpx() {
    const p = choisie, x = p.velos.filter(v => v.km > 0).map((v, i) => `<trk><name>${ech(etat.noms[0].texte)} - ${ech(etat.noms[1].texte)} (${i + 1})</name><trkseg>${v.trace.map(c => `<trkpt lat="${c[0].toFixed(5)}" lon="${c[1].toFixed(5)}"/>`).join("")}</trkseg></trk>`).join("");
    const u = URL.createObjectURL(new Blob([`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="greenserver.be" xmlns="http://www.topografix.com/GPX/1/1">${x}</gpx>`], { type: "application/gpx+xml" }));
    const a = Object.assign(document.createElement("a"), { href: u, download: "velo-train.gpx" }); a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
  }

  /* ---------- Carte ---------- */
  const carte = L.map("carte", { zoomSnap: .5 }).fitBounds([[49.5, 2.55], [51.5, 6.4]]);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(carte);
  carte.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  const couche = L.layerGroup().addTo(carte);
  const vider = () => couche.clearLayers();
  function dessiner() {
    vider();
    const p = choisie, tout = [], ligne = (t, o) => { L.polyline(t, { color: "#fff", weight: 8, opacity: .85 }).addTo(couche); L.polyline(t, o).addTo(couche); tout.push(...t); };
    for (const t of p.trains || []) {
      const pts = t.arrets.map(i => [H.gares[i].lat, H.gares[i].lon]);
      ligne(pts, { color: "#b8451a", weight: 5 });
    }
    for (const v of p.velos) {
      ligne(v.trace, { color: "#17653f", weight: 5, dashArray: v.estime ? "2 9" : null });
      (v.points || []).forEach((c, i) => L.marker(c, { interactive: false, icon: L.divIcon({ className: "noeud", html: ech(v.numeros[i]), iconSize: [26, 20] }) }).addTo(couche));
    }
    for (const t of p.trains || []) for (const i of [t.de, t.a]) L.circleMarker([H.gares[i].lat, H.gares[i].lon], { radius: 6, color: "#b8451a", weight: 3, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(ech(gare(i))).addTo(couche);
    [etat.q.de, etat.q.a].forEach((c, i) => L.circleMarker(c, { radius: 8, color: "#fff", weight: 3, fillColor: i ? "#1c2528" : "#17653f", fillOpacity: 1 }).bindTooltip(ech(etat.noms[i].texte)).addTo(couche));
    carte.fitBounds(L.latLngBounds(tout), { padding: [30, 30], maxZoom: 15 });
  }

  // utilisé par outils/velo_train/essais.py : le résultat affiché, sans les tracés
  if (location.hash === "#essai") window.__vt = () => etat && { propositions: etat.propositions.map(p => ({ type: p.type, debut: p.debut, fin: p.fin, duree: p.duree, km: p.km,
    pret: p.trains && etat.q.minute + p.acces[1] + V.MARGE_GARE, velos: p.velos && p.velos.map(v => ({ km: v.km, mn: v.mn, voies: v.voies, numeros: v.numeros, bacs: v.bacs })),
    trains: p.trains && p.trains.map(t => ({ ...t, de: H.gares[t.de].fr, a: H.gares[t.a].fr, uicDe: H.gares[t.de].uic, uicA: H.gares[t.a].uic })) })) };

  $("jour").value = aujourdhui(); $("heure").value = bruxelles({ hour: "2-digit", minute: "2-digit" });
  traduire();
})();
