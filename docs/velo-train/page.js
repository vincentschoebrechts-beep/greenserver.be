/* Vélo + Train : la page (formulaire, résultats, carte). */
(() => {
  "use strict";
  const V = VeloTrain, S = VeloServices, $ = id => document.getElementById(id);
  const DONNEES = ["https://raw.githubusercontent.com/vincentschoebrechts-beep/greenserver.be/velo-train-data/", "data/"];
  const lit = c => { try { return localStorage.getItem(c); } catch (e) { return null; } };
  const garde = (c, v) => { try { localStorage.setItem(c, v); } catch (e) { /* stockage bloqué */ } };
  const ech = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  let lang = [new URLSearchParams(location.search).get("lang"), lit("vt-langue"), ...(navigator.languages || [])].map(x => (x || "").slice(0, 2)).find(x => TEXTES[x]) || "fr";
  let T = TEXTES[lang], H = null, N = null, X = null, sens = [], jeton = 0;      // sens : l'aller, puis le retour s'il est demandé ; { etat, choisie }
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
    charger().then(h => { H = h; $("jour").min = aujourdhui(); $("jour").max = $("jour2").max = h.dernierJour(); $("jour2").min = aujourdhui(); majInfo(); }),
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
    majInfo(); if (sens.length) afficher();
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
    const n = ++jeton; $("go").disabled = true; $("res").innerHTML = ""; sens = []; vider(); if (H) H.toutReprendre();
    try {
      if (!H || !N) { dire(T.charge); try { await prets; } catch (e) { throw new Error(T.eHor); } }
      const [de, a] = [await lieu("de"), await lieu("a")], ar = $("ar").checked, coche = x => document.querySelector(`[name=${x}]:checked`).value;
      const minute = id => { const [h, m] = $(id).value.split(":").map(Number); return (h || 0) * 60 + (m || 0); };
      if (V.km(de.lat, de.lon, a.lat, a.lon) < 0.1) throw new Error(T.eTrop);
      for (const j of ar ? ["jour", "jour2"] : ["jour"]) if (!$(j).value || !H.couvre($(j).value) || $(j).value < aujourdhui()) throw new Error(T.eDate(dateLisible(aujourdhui()), dateLisible(H.dernierJour())));
      dire(T.cherche);
      const commun = { vitesse: +$("vit").value, noeuds: $("noeuds").checked, direct: $("direct").checked }, p = x => [x.lat, x.lon];
      const voyages = [[de, a, { ...commun, de: p(de), a: p(a), jour: $("jour").value, minute: minute("heure"), mode: coche("mode"), moyen: coche("moyen") }]];
      if (ar) voyages.push([a, de, { ...commun, de: p(a), a: p(de), jour: $("jour2").value, minute: minute("heure2"), mode: "depart", moyen: coche("moyen2") }]);
      const distances = S.distances(H, voyages[0][2]); distances.catch(() => { /* signalé plus bas */ });
      const E = await Promise.all(voyages.map(([x, y, q], k) => S.chercher(H, N, q, distances, k > 0).then(e => ({ etat: { ...e, noms: [x, y] }, choisie: e.propositions[0] }))));
      if (n !== jeton) return;
      sens = E;
      await Promise.all(sens.map((x, k) => choisir(k, x.choisie, n)));
      if (n === jeton && innerWidth <= 900) $("res").scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) { if (n === jeton) dire(e.message, true); }
    finally { if (n === jeton) $("go").disabled = false; }
  });

  async function choisir(k, p, n) {
    const x = sens[k]; x.choisie = p; dire(T.trace); afficher();
    try {
      const noms = x.etat.noms, r = await S.detail(x.etat, p);
      if (n !== jeton || x.choisie !== p) return;
      x.etat = { ...r.etat, noms }; x.choisie = r.p;
    } catch (e) {
      if (n !== jeton || x.choisie !== p) return;
      x.etat.approx = true;
      const { q } = x.etat, P = p.trains && [p.trains[0].de, p.trains[p.trains.length - 1].a].map(i => [H.gares[i].lat, H.gares[i].lon]);
      const droit = (a, b, [d, mn]) => ({ trace: [a, b], km: d, mn, bacs: [], voies: [], estime: true });
      p.velos = P ? [droit(q.de, P[0], p.acces), droit(P[1], q.a, p.sortie)] : [droit(q.de, q.a, [p.km, p.mn])];
    }
    if (sens.every(y => y.choisie.velos)) dire("");
    afficher(); dessiner(); direct(k, n);
  }

  /* ---------- Retards : seulement pour les trajets du jour, une fois le résultat affiché ---------- */
  const maintenant = () => { const [h, m] = bruxelles({ hour: "2-digit", minute: "2-digit" }).split(":").map(Number); return h * 60 + m; };
  async function direct(k, n) {
    const x = sens[k], p = x && x.choisie;
    if (!p || !p.trains || x.etat.q.jour !== aujourdhui() || p.trains[p.trains.length - 1].arrivee < maintenant() - 60) return;
    const R = await S.tempsReel(H, p.trains, x.etat.q.jour);
    if (n !== jeton || sens[k] !== x || x.choisie !== p) return;
    p.reel = { trains: R, heure: maintenant() };
    afficher();
  }
  setInterval(() => { if (!document.hidden) sens.forEach((x, k) => direct(k, jeton)); }, 120000);      // toutes les 2 minutes

  /* Ce qui empêche le trajet de se passer comme prévu : { texte, train } ; train : celui qu'il faut éviter. */
  function souci(p) {
    if (!p.reel) return null;
    const R = p.reel.trains;
    for (let i = 0; i < R.length; i++) {
      if (R[i] && R[i].supprime) return { texte: T.supprime(p.trains[i].nom), train: p.trains[i].nom };
      if (!i || !R[i - 1]) continue;
      const reste = p.trains[i].depart + (R[i] ? R[i].dep : 0) - p.trains[i - 1].arrivee - R[i - 1].arr;
      if (reste < 1) return { texte: T.manquee(gare(p.trains[i].de)), train: p.trains[i].nom };
      if (reste < 5) return { texte: T.menacee(gare(p.trains[i].de), reste), train: p.trains[i].nom };
    }
    return null;
  }
  async function autre(k, nom) {
    const x = sens[k], n = jeton, { q, reel, noms, approx } = x.etat;
    H.exclure(q.jour, nom);
    const P = S.proposer(H, q, reel);
    x.etat = { q, H, N, reel, noms, approx, propositions: P };
    await choisir(k, P[0], n);
  }

  /* ---------- Affichage ---------- */
  const deux = x => String(x).padStart(2, "0");
  const hm = m => { m = Math.round(m); const j = Math.floor(m / 1440), r = m - j * 1440; return `${deux(r / 60 | 0)}:${deux(r % 60)}` + (j ? `<sup>${j > 0 ? "+" : "−"}${Math.abs(j)}</sup>` : ""); };
  const dur = m => { m = Math.round(m); return m < 60 ? `${m} min` : `${m / 60 | 0} h ${deux(m % 60)}`; };
  const kms = x => x.toLocaleString(T.loc, { maximumFractionDigits: 1, minimumFractionDigits: x < 10 ? 1 : 0 }) + " km";
  const gare = i => H.gares[i][lang];
  const vers = x => (H.gares.find(g => g.fr === x || g.nl === x || g.de === x) || { [lang]: x })[lang];

  const euro = x => x.toLocaleString(T.loc, { style: "currency", currency: "EUR" });
  const total = p => p.prix ? p.prix.adulte + p.prix.velo : 0;

  const quand = (iso, m) => Date.parse(iso + "T00:00:00Z") / 6e4 + m;
  function remarque(k) {
    const { etat, choisie } = sens[k], P = etat.propositions;
    if (k && quand(etat.q.jour, choisie.debut) < quand(sens[0].etat.q.jour, sens[0].choisie.fin)) return T.tot;
    return etat.approx ? T.approx : P.sansDirect ? T.sansDirect : P.voulu || P.some(x => x.trains) ? "" : T.sans;
  }
  function afficher() {
    const nom = { conseil: T.conseil, train: T.train, rapide: T.rapide, peu: T.peu, direct: T.directp, velo: T.velo };
    $("res").innerHTML = sens.map(({ etat, choisie }, k) => {
      const r = remarque(k);
      return `<section class="sens" data-k="${k}">${sens.length > 1 ? `<h2>${k ? T.sRetour : T.sAller} · ${new Date(etat.q.jour + "T12:00:00Z").toLocaleDateString(T.loc, { weekday: "long", day: "numeric", month: "long" })}</h2>` : ""}
      ${r ? `<div class="note-box">${ech(r)}</div>` : ""}
      <div class="props">${etat.propositions.map((p, i) => `<button type="button" class="prop" data-i="${i}" aria-pressed="${p === choisie}">
      <span class="t">${nom[p.type]}</span><span class="d">${dur(p.duree)}</span>
      <span class="h">${hm(p.debut)} → ${hm(p.fin)}</span><span></span>
      <span class="r">${p.trains ? `${ech(gare(p.trains[0].de))} → ${ech(gare(p.trains[p.trains.length - 1].a))}, ${T.corr(p.trains.length - 1)} · ` : ""}${kms(p.km)} ${T.avelo}${p.prix ? ` · ${T.environ} ${euro(total(p))}` : ""}</span></button>`).join("")}</div>
      <div class="detail">${choisie.velos ? fiche(etat, choisie, nom) : ""}</div></section>`;
    }).join("") + (sens.length > 1 && sens.every(x => x.choisie.prix) ? `<p class="panel total">${T.totalAR(euro(sens.reduce((s, x) => s + total(x.choisie), 0)))}</p>` : "");
  }
  function suivi(p, i) {
    const r = p.reel && p.reel.trains[i];
    if (!r) return "";
    if (r.supprime) return `<div class="rt grave">${T.annule}</div>`;
    const v = r.voie ? `<b class="voie${r.autreVoie ? " autre" : ""}">${T.voie} ${ech(r.voie)}</b>` : "", s = x => (x > 0 ? "+" : "") + x + " min";
    return `<div class="rt ${r.dep > 0 || r.arr > 0 ? "retard" : "ok"}">${v} ${r.dep > 0 || r.arr > 0 ? T.retard(s(r.dep), s(r.arr)) : T.aLheure}</div>`;
  }
  function fiche(etat, p, nom) {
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
          <div><strong>${ech(t.nom)}</strong> <span class="quoi">${T.vers} ${ech(vers(t.vers))}, ${T.arrets(t.arrets.length - 1)}, ${dur(t.arrivee - t.depart)}</span></div>${suivi(p, i)}</li>`);
      });
      const f = p.trains[p.trains.length - 1];
      if (p.velos[1].km >= 0.05) L.push(velo(f.arrivee, gare(f.a), p.velos[1]));
    } else L.push(velo(p.debut, A.texte, p.velos[0]));
    const dernier = p.reel && p.reel.trains[p.trains.length - 1], tard = dernier && !dernier.supprime ? dernier.arr : 0;
    L.push(`<li class="fin"><span class="hh">${hm(p.fin)}</span><span class="lieu-nom">${ech(B.texte)}</span>${tard > 0 && !souci(p) ? `<div class="rt retard">${T.arrivee(hm(p.fin + tard))}</div>` : ""}</li>`);
    const ennui = p.trains && souci(p);
    return `<div class="panel"><h3>${nom[p.type]} · ${dur(p.duree)}</h3>${ennui ? `<div class="note-box"><p>${ech(ennui.texte)}</p><button type="button" class="btn ghost autre" data-train="${ech(ennui.train)}">${T.autre}</button></div>` : ""}<ol class="fil">${L.join("")}</ol>${p.reel ? `<p class="rt-pied">${p.reel.trains.some(Boolean) ? T.reel(hm(p.reel.heure)) : T.pasReel}</p>` : ""}
      ${p.trains ? `<div class="bon"><p><strong>${T.prix(euro(total(p)))}</strong></p><p>${T.prixDetail(euro(p.prix.adulte), euro(p.prix.velo), p.prix.pointe, euro(p.prix.reduit))}${p.prix.aeroport ? " " + T.aeroport : ""}</p><p>${T.places}</p><p><a href="${T.site}" target="_blank" rel="noopener">${T.verif}</a></p></div>` : ""}
      ${p.velos.some(v => v.estime) ? "" : `<div class="actions"><button type="button" class="btn ghost gpx">${T.gpx}</button></div>`}</div>`;
  }
  $("res").addEventListener("click", e => {
    const k = +e.target.closest(".sens")?.dataset.k, b = e.target.closest(".prop");
    if (b) choisir(k, sens[k].etat.propositions[+b.dataset.i], jeton);
    else if (e.target.closest(".gpx")) gpx(k);
    else if (e.target.closest(".autre")) autre(k, e.target.closest(".autre").dataset.train);
  });

  function gpx(k) {
    const { etat, choisie: p } = sens[k], x = p.velos.filter(v => v.km > 0).map((v, i) => `<trk><name>${ech(etat.noms[0].texte)} - ${ech(etat.noms[1].texte)} (${i + 1})</name><trkseg>${v.trace.map(c => `<trkpt lat="${c[0].toFixed(5)}" lon="${c[1].toFixed(5)}"/>`).join("")}</trkseg></trk>`).join("");
    const u = URL.createObjectURL(new Blob([`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="greenserver.be" xmlns="http://www.topografix.com/GPX/1/1">${x}</gpx>`], { type: "application/gpx+xml" }));
    const a = Object.assign(document.createElement("a"), { href: u, download: k ? "velo-train-retour.gpx" : "velo-train.gpx" }); a.click(); setTimeout(() => URL.revokeObjectURL(u), 5000);
  }

  /* ---------- Carte ---------- */
  const carte = L.map("carte", { zoomSnap: .5 }).fitBounds([[49.5, 2.55], [51.5, 6.4]]);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(carte);
  carte.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  const couche = L.layerGroup().addTo(carte);
  const vider = () => couche.clearLayers();
  function dessiner() {
    vider();
    const tout = [], trait = (t, o) => { L.polyline(t, { color: "#fff", weight: 8, opacity: .85 }).addTo(couche); L.polyline(t, o).addTo(couche); tout.push(...t); };
    const prets = sens.filter(x => x.choisie.velos);
    for (const { choisie: p } of prets) for (const t of p.trains || []) trait(t.arrets.map(i => [H.gares[i].lat, H.gares[i].lon]), { color: "#b8451a", weight: 5 });
    for (const { choisie: p } of prets) for (const v of p.velos) {
      trait(v.trace, { color: "#17653f", weight: 5, dashArray: v.estime ? "2 9" : null });
      (v.points || []).forEach((c, i) => L.marker(c, { interactive: false, icon: L.divIcon({ className: "noeud", html: ech(v.numeros[i]), iconSize: [26, 20] }) }).addTo(couche));
    }
    for (const { choisie: p } of prets) for (const t of p.trains || []) for (const i of [t.de, t.a]) L.circleMarker([H.gares[i].lat, H.gares[i].lon], { radius: 6, color: "#b8451a", weight: 3, fillColor: "#fff", fillOpacity: 1 }).bindTooltip(ech(gare(i))).addTo(couche);
    const { q, noms } = sens[0].etat;
    [q.de, q.a].forEach((c, i) => L.circleMarker(c, { radius: 8, color: "#fff", weight: 3, fillColor: i ? "#1c2528" : "#17653f", fillOpacity: 1 }).bindTooltip(ech(noms[i].texte)).addTo(couche));
    if (tout.length) carte.fitBounds(L.latLngBounds(tout), { padding: [30, 30], maxZoom: 15 });
  }

  $("ar").addEventListener("change", () => { $("ret").classList.toggle("cache", !$("ar").checked); });
  $("jour").addEventListener("change", () => { if ($("jour2").value < $("jour").value) $("jour2").value = $("jour").value; });

  // utilisé par outils/velo_train/essais.py : le résultat affiché, sans les tracés
  if (location.hash === "#essai") window.__vt = k => sens[k || 0] && (({ etat }) => ({ propositions: etat.propositions.map(p => ({ type: p.type, prix: p.prix, debut: p.debut, fin: p.fin, duree: p.duree, km: p.km,
    pret: p.trains && etat.q.minute + p.acces[1] + V.MARGE_GARE, velos: p.velos && p.velos.map(v => ({ km: v.km, mn: v.mn, voies: v.voies, numeros: v.numeros, bacs: v.bacs })),
    trains: p.trains && p.trains.map(t => ({ ...t, de: H.gares[t.de].fr, a: H.gares[t.a].fr, uicDe: H.gares[t.de].uic, uicA: H.gares[t.a].uic })) })) }))(sens[k || 0]);

  $("jour2").value = $("jour").value = aujourdhui(); $("heure").value = bruxelles({ hour: "2-digit", minute: "2-digit" });
  traduire();
})();
