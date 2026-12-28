/* Vélo + Train : calcul des trajets (Belgique).
   Aucun serveur : tout se calcule ici, à partir des horaires SNCB et des points-nœuds préparés par outils/velo_train.
   Le même fichier sert dans la page et dans les tests (Node). */
(function (racine, fabrique) {
  if (typeof module === "object" && module.exports) module.exports = fabrique();
  else racine.VeloTrain = fabrique();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const INF = 1e9;
  const MAX_TRAINS = 4;            // au plus 3 correspondances
  const MARGE_GARE = 5;            // minutes entre l'arrivée à vélo à la gare et le train
  const CORRESPONDANCE_VELO = 7;   // minutes au minimum pour changer de train avec un vélo
  const DETOUR = 1.3;              // route / vol d'oiseau, quand le vrai trajet n'est pas connu
  const BAC_ATTENTE = 10;          // minutes comptées pour attendre et passer un petit bac
  // Bruxelles-Central, Bruxelles-Chapelle, Bruxelles-Congrès : vélos interdits
  const SANS_VELO = new Set(["8813003", "8813037", "8813045"]);

  const rad = Math.PI / 180;
  function km(a, b, c, d) {
    const x = Math.sin((c - a) * rad / 2) ** 2 + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin((d - b) * rad / 2) ** 2;
    return 12742 * Math.asin(Math.min(1, Math.sqrt(x)));
  }

  /* ---------- Horaires ---------- */
  class Horaires {
    constructor(d) {
      this.d = d;
      this.gares = d.gares.map(([uic, fr, nl, de, lat, lon, corr], i) => ({ i, uic, fr, nl, de, lat, lon, corr: Math.max(corr, CORRESPONDANCE_VELO) }));
      this.jour0 = Date.parse(d.jour0 + "T00:00:00Z") / 864e5;
      this.cal = d.calendriers.map(h => {                       // chaîne hexadécimale -> jours de circulation
        const j = new Uint8Array(d.jours);
        for (let k = 0; k < d.jours; k++) {
          const c = h.length - 1 - (k >> 2);
          j[k] = c >= 0 ? parseInt(h[c], 16) >> (k & 3) & 1 : 0;
        }
        return j;
      });
      this._jours = new Map();
    }
    indiceJour(iso) { return Date.parse(iso + "T00:00:00Z") / 864e5 - this.jour0; }
    couvre(iso) { const k = this.indiceJour(iso); return k >= 0 && k < this.d.jours; }
    premierJour() { return new Date((this.jour0 + 1) * 864e5).toISOString().slice(0, 10); }
    dernierJour() { return new Date((this.jour0 + this.d.jours - 1) * 864e5).toISOString().slice(0, 10); }

    /* Toutes les étapes de gare à gare vues depuis le jour k : la fin de la veille, le jour même, le lendemain.
       sens = 1 : dans l'ordre du temps ; sens = -1 : temps et direction inversés (« je veux arriver à… »). */
    jour(k, sens) {
      const cle = k + "/" + sens;
      if (this._jours.has(cle)) return this._jours.get(cle);
      const { motifs, trains } = this.d, L = [];
      let nc = 0;
      for (let j = -1; j <= 1; j++) {
        if (k + j < 0 || k + j >= this.d.jours) continue;
        for (let t = 0; t < trains.length; t++) {
          if (!this.cal[trains[t][2]][k + j]) continue;
          const n = motifs[trains[t][0]][0].length;
          L.push([t, trains[t][1] + j * 1440, n]);
          nc += n - 1;
        }
      }
      const dep = new Int32Array(nc), arr = new Int32Array(nc), de = new Int16Array(nc), vers = new Int16Array(nc),
        course = new Int32Array(nc), rang = new Int16Array(nc), ok = new Uint8Array(nc);
      let c = 0;
      L.forEach(([t, h, n], r) => {
        const [g, tps, dr] = motifs[trains[t][0]];
        for (let p = 0; p < n - 1; p++, c++) {
          const a = h + tps[2 * p];
          const monte = !(dr && dr[p] & 1), descend = !(dr && dr[p + 1] & 2);
          if (sens > 0) { dep[c] = h; arr[c] = a; de[c] = g[p]; vers[c] = g[p + 1]; ok[c] = (monte ? 1 : 0) | (descend ? 2 : 0); }
          else { dep[c] = -a; arr[c] = -h; de[c] = g[p + 1]; vers[c] = g[p]; ok[c] = (descend ? 1 : 0) | (monte ? 2 : 0); }
          course[c] = r; rang[c] = p;
          h = a + tps[2 * p + 1];
        }
      });
      // à la même minute, l'ordre des arrêts du train doit être respecté
      const ordre = Array.from({ length: nc }, (_, i) => i).sort((x, y) => dep[x] - dep[y] || arr[x] - arr[y] || (rang[x] - rang[y]) * sens);
      const tri = T => { const o = new T.constructor(nc); for (let i = 0; i < nc; i++) o[i] = T[ordre[i]]; return o; };
      const J = { n: nc, dep: tri(dep), arr: tri(arr), de: tri(de), vers: tri(vers), course: tri(course), rang: tri(rang), ok: tri(ok),
        trains: L.map(x => x[0]), nb: L.length, sens };
      this._jours.set(cle, J);
      if (this._jours.size > 4) this._jours.delete(this._jours.keys().next().value);
      return J;
    }

    /* Depuis une gare, à partir de l'heure t0 : arrivée la plus tôt partout, avec 1, 2, 3… trains. */
    balayage(J, src, t0, limite) {
      const N = this.gares.length, M = MAX_TRAINS;
      const pret = new Int32Array((M + 1) * N).fill(INF), arr = new Int32Array((M + 1) * N).fill(INF);
      const monte = new Int32Array((M + 1) * J.nb).fill(-1), jE = new Int32Array((M + 1) * N), jX = new Int32Array((M + 1) * N);
      pret[src] = t0;
      let lo = 0, hi = J.n;
      while (lo < hi) { const m = lo + hi >> 1; if (J.dep[m] < t0) lo = m + 1; else hi = m; }
      for (let i = lo; i < J.n && J.dep[i] <= limite; i++) {
        const r = J.course[i], s = J.vers[i], a = J.arr[i], d = J.de[i], o = J.ok[i];
        for (let l = 1; l <= M; l++) {
          const q = l * J.nb + r;
          let e = monte[q];
          if (e < 0) {
            if (!(o & 1) || pret[(l - 1) * N + d] > J.dep[i]) continue;
            monte[q] = e = i;
          }
          const p = l * N + s;
          if (o & 2 && a < arr[p]) {
            let utile = true;
            for (let v = 1; v < l; v++) if (arr[v * N + s] <= a) { utile = false; break; }   // aussi tôt avec moins de trains
            if (!utile) continue;
            arr[p] = a; jE[p] = e; jX[p] = i;
            pret[p] = a + (SANS_VELO.has(this.gares[s].uic) ? INF : this.gares[s].corr);
          }
        }
      }
      return { arr, jE, jX, N };
    }

    remonter(J, B, src, cible, l) {
      const L = [];
      for (let s = cible; l > 0; l--) {
        const e = B.jE[l * B.N + s], x = B.jX[l * B.N + s];
        L.unshift([e, x]);
        s = J.de[e];
      }
      return J.de[L[0][0]] === src ? L : null;
    }

    /* Étapes brutes -> trains lisibles, dans l'ordre du voyage. */
    decrire(J, L) {
      const { motifs, trains, destinations } = this.d;
      const T = L.map(([e, x]) => {
        const t = J.trains[J.course[e]], [g] = motifs[trains[t][0]];
        const [p, q] = J.sens > 0 ? [J.rang[e], J.rang[x] + 1] : [J.rang[x], J.rang[e] + 1];
        return { nom: trains[t][3], vers: destinations[trains[t][4]], de: g[p], a: g[q], arrets: g.slice(p, q + 1),
          depart: J.sens > 0 ? J.dep[e] : -J.arr[x], arrivee: J.sens > 0 ? J.arr[x] : -J.dep[e] };
      });
      return J.sens > 0 ? T : T.reverse();
    }
  }

  /* Tous les couples (gare de départ, gare d'arrivée) atteignables à vélo, avec le meilleur horaire de chacun.
     q : {de:[lat,lon], a:[lat,lon], jour:"AAAA-MM-JJ", minute, mode:"depart"|"arrivee", vitesse}
     reel : trajets à vélo connus, {acces:{gare:[km,min]}, sortie:{gare:[km,min]}, direct:[km,min]} */
  function options(H, q, reel) {
    reel = reel || {};
    const k = H.indiceJour(q.jour), sens = q.mode === "arrivee" ? -1 : 1, J = H.jour(k, sens);
    const [O, D] = sens > 0 ? [q.de, q.a] : [q.a, q.de];
    const [dO, dD] = sens > 0 ? [reel.acces || {}, reel.sortie || {}] : [reel.sortie || {}, reel.acces || {}];
    const min = d => d / q.vitesse * 60;
    const direct = reel.direct ? reel.direct[0] : km(...q.de, ...q.a) * DETOUR;
    const proches = (P, connu) => garesProches(H, P, rayon(q)).map(g => {
      const [d, mn] = connu[g.i] || [g.km * DETOUR, min(g.km * DETOUR)];
      return { i: g.i, km: d, mn };
    });
    const A = proches(O, dO), B = proches(D, dD), T = sens * q.minute, res = [];
    // en montant dans le train il faut la marge en gare ; en temps inversé elle se trouve à l'autre bout
    const mO = sens > 0 ? MARGE_GARE : 0, mD = sens > 0 ? 0 : MARGE_GARE;
    let mieux = INF;
    for (const a of A) {
      const t0 = Math.ceil(T + a.mn + mO), S = H.balayage(J, a.i, t0, Math.min(T + 1440, mieux + 180));
      for (const b of B) {
        if (a.i === b.i || a.km + b.km > direct * 0.95) continue;
        for (let l = 1; l <= MAX_TRAINS; l++) {
          const x = S.arr[l * S.N + b.i];
          if (x >= INF) continue;
          const fin = x + b.mn + mD;
          mieux = Math.min(mieux, fin);
          res.push({ a: a.i, b: b.i, trains: l, velo: a.km + b.km, cout: fin - T, S });
        }
      }
    }
    return { liste: res, J, direct, sens };
  }

  const rayon = q => Math.min(30, Math.max(10, 0.35 * km(...q.de, ...q.a)));
  function garesProches(H, P, r) {
    const servies = H._servies || (H._servies = new Set(H.d.motifs.flatMap(m => m[0])));
    return H.gares.filter(g => servies.has(g.i) && !SANS_VELO.has(g.uic))
      .map(g => ({ i: g.i, lat: g.lat, lon: g.lon, km: km(P[0], P[1], g.lat, g.lon) }))
      .filter(g => g.km <= r).sort((x, y) => x.km - y.km).slice(0, 40);
  }

  const premier = (L, f) => L.reduce((m, x) => { const v = f(x); return !m || v < m[0] ? [v, x] : m; }, null)?.[1];

  /* Le trajet conseillé, puis ce qui en diffère vraiment : plus rapide, moins de vélo, un seul train.
     Conseillé : l'heure compte d'abord, mais 1 km de vélo en plus doit faire gagner au moins 1,2 min
     (en plus du temps passé à pédaler) et un changement au moins 3 min. */
  function choisir(R) {
    const L = R.liste, out = [];
    if (!L.length) return out;
    const conseil = premier(L, o => o.cout + 1.2 * o.velo + 3 * o.trains);
    out.push({ type: "conseil", ...conseil });
    const rapide = premier(L, o => o.cout + 0.1 * o.velo + o.trains);
    if (conseil.cout - rapide.cout > 5) out.push({ type: "rapide", ...rapide });
    const cool = premier(L.filter(o => o.cout <= conseil.cout * 1.6 + 45), o => o.velo + 1.5 * o.trains + o.cout / 60);
    if (conseil.velo - cool.velo >= 2) out.push({ type: "peu", ...cool });
    if (out.every(o => o.trains > 1)) {
      const un = L.filter(o => o.trains === 1 && o.cout <= conseil.cout * 2 + 60);
      if (un.length) out.push({ type: "direct", ...premier(un, o => o.cout + 1.5 * o.velo) });
    }
    return out;
  }

  /* Trains détaillés d'une option, en partant le plus tard possible (ou en arrivant le plus tôt possible). */
  function detailler(H, q, R, o) {
    const L = H.remonter(R.J, o.S, o.a, o.b, o.trains);
    if (!L) return null;
    let T = H.decrire(R.J, L);
    const J2 = H.jour(H.indiceJour(q.jour), -R.sens), fin = -R.J.arr[L[L.length - 1][1]];
    const S2 = H.balayage(J2, o.b, fin, -R.J.dep[L[0][0]]);
    let l = 0;
    for (let v = 1; v <= o.trains; v++) if (S2.arr[v * S2.N + o.a] < INF) l = v;      // la dernière est la meilleure
    if (l) {
      const L2 = H.remonter(J2, S2, o.b, o.a, l);
      if (L2) T = H.decrire(J2, L2);
    }
    return T;
  }

  /* ---------- Points-nœuds ---------- */
  function depolyligne(s) {
    const P = []; let i = 0, a = 0, o = 0;
    const lire = () => { let r = 0, d = 0, b; do { b = s.charCodeAt(i++) - 63; r |= (b & 31) << d; d += 5; } while (b >= 32); return r & 1 ? ~(r >> 1) : r >> 1; };
    while (i < s.length) { a += lire(); o += lire(); P.push([a / 1e5, o / 1e5]); }
    return P;
  }

  class Noeuds {
    constructor(d) {
      this.n = d.noeuds; this.l = d.liens; this.adj = d.noeuds.map(() => []);
      d.liens.forEach(([a, b, m], i) => { this.adj[a].push([b, m / 1000, i]); this.adj[b].push([a, m / 1000, i]); });
      this.bacs = d.bacs.map(([nom, p]) => ({ nom, p: depolyligne(p) }));
    }
    autour(P, r) {
      return this.n.map((x, i) => [km(P[0], P[1], x[0], x[1]), i]).filter(x => x[0] <= r).sort((x, y) => x[0] - y[0]).slice(0, 6);
    }
    /* Meilleure suite de points-nœuds de s à e, ou null si le réseau n'y mène pas raisonnablement. */
    plan(s, e) {
      const D = km(...s, ...e);
      if (D < 2.5) return null;
      const r = Math.min(5, Math.max(1.5, 0.25 * D)), sortie = new Map(this.autour(e, r).map(([d, i]) => [i, d]));
      const g = new Map(), avant = new Map(), T = [];
      const pousser = (f, c, u) => { let i = T.push([f, c, u]) - 1; while (i && T[i - 1 >> 1][0] > T[i][0]) { const p = i - 1 >> 1;[T[p], T[i]] = [T[i], T[p]]; i = p; } };
      const tirer = () => { const x = T[0], y = T.pop(); if (T.length) { T[0] = y; for (let i = 0; ;) { let m = i; for (const c of [2 * i + 1, 2 * i + 2]) if (c < T.length && T[c][0] < T[m][0]) m = c; if (m === i) break;[T[m], T[i]] = [T[i], T[m]]; i = m; } } return x; };
      const h = u => km(this.n[u][0], this.n[u][1], ...e);
      for (const [d, u] of this.autour(s, r)) { g.set(u, d * DETOUR); avant.set(u, null); pousser(d * DETOUR + h(u), d * DETOUR, u); }
      let mieux = INF, bout = null;
      while (T.length) {
        const [f, c, u] = tirer();
        if (f >= mieux) break;
        if (c > g.get(u) + 1e-9) continue;
        if (sortie.has(u) && avant.get(u)) { const t = c + DETOUR * sortie.get(u); if (t < mieux) { mieux = t; bout = u; } }
        for (const [v, w, i] of this.adj[u]) if (!(g.get(v) <= c + w)) { g.set(v, c + w); avant.set(v, [u, i]); pousser(c + w + h(v), c + w, v); }
      }
      if (bout == null || mieux > 1.8 * D) return null;
      const suite = [bout], trace = []; let kms = 0;
      for (let u = bout; avant.get(u);) {
        const [p, i] = avant.get(u), pts = depolyligne(this.l[i][3]);
        if (this.l[i][0] !== p) pts.reverse();                  // tracé enregistré de a vers b
        trace.unshift(pts); kms += this.l[i][2] / 1000; suite.unshift(p); u = p;
      }
      const T2 = trace.flat();
      // un carrefour peut porter plusieurs panneaux du même numéro : un seul suffit
      const vus = suite.filter((u, i) => !i || this.n[u][2] !== this.n[suite[i - 1]][2]), xy = u => [this.n[u][0], this.n[u][1]];
      return { numeros: vus.map(u => this.n[u][2]), points: vus.map(xy), debut: xy(suite[0]), fin: xy(bout), trace: T2, km: kms, bacs: this.bacsSur(T2) };
    }
    bacsSur(trace) {
      const ok = [];
      for (const b of this.bacs) {
        const [p, q] = [b.p[0], b.p[b.p.length - 1]];
        const pres = P => trace.some(t => Math.abs(t[0] - P[0]) < 3e-4 && Math.abs(t[1] - P[1]) < 5e-4);
        if (pres(p) && pres(q)) ok.push({ nom: b.nom, lieu: p });
      }
      return ok;
    }
    /* Un bateau n'est accepté que si une piste cyclable balisée l'emprunte. */
    bacAccepte(P) { return this.bacs.find(b => b.p.some(p => km(P[0], P[1], p[0], p[1]) < 0.4)); }
  }

  return { Horaires, Noeuds, options, choisir, detailler, garesProches, rayon, km, depolyligne, MARGE_GARE, BAC_ATTENTE, DETOUR, SANS_VELO };
});
