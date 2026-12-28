# -*- coding: utf-8 -*-
"""Extrait d'OpenStreetMap (fichier Belgique de Geofabrik) ce qui sert à la page Vélo + Train :
- le réseau de points-nœuds : numéros et liaisons balisées ;
- les communes et villages, avec leurs noms dans les trois langues ;
- les bacs empruntés par un itinéraire cyclable balisé (les seuls bateaux acceptés).

    osmium tags-filter belgium-latest.osm.pbf r/route=bicycle w/route=ferry n/place=city,town,village,suburb -o velo.osm.pbf
    python noeuds.py velo.osm.pbf sortie/noeuds.json.gz sortie/lieux.json.gz
"""
import gzip, heapq, json, math, sys
from collections import defaultdict
import osmium

def km(a, b, c, d):
    p1, p2 = math.radians(a), math.radians(c)
    x = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(d - b) / 2) ** 2
    return 2 * 6371.0 * math.asin(min(1.0, math.sqrt(x)))


def _seg_dist_km(p, a, b):
    """Distance from p to the segment a-b (local flat projection, km)."""
    cos0 = max(0.2, math.cos(math.radians(p[0])))
    X = lambda q: ((q[1] - p[1]) * 111.32 * cos0, (q[0] - p[0]) * 110.57)
    ax, ay = X(a); bx, by = X(b)
    dx, dy = bx - ax, by - ay
    den = dx * dx + dy * dy
    t = 0.0 if den < 1e-12 else max(0.0, min(1.0, (-ax * dx - ay * dy) / den))
    return math.hypot(ax + t * dx, ay + t * dy)


def _simplify(path, tol_km=0.008):
    """Douglas-Peucker (iterative) — keeps the shape within ~8 m."""
    if len(path) < 3:
        return list(path)
    keep = [False] * len(path); keep[0] = keep[-1] = True
    stack = [(0, len(path) - 1)]
    while stack:
        i, j = stack.pop()
        best, bi = 0.0, None
        for k in range(i + 1, j):
            d = _seg_dist_km(path[k], path[i], path[j])
            if d > best:
                best, bi = d, k
        if bi is not None and best > tol_km:
            keep[bi] = True
            stack.append((i, bi)); stack.append((bi, j))
    return [p for p, k in zip(path, keep) if k]


SKIP_STATES = ("proposed", "disused", "abandoned", "construction")


def build_tile(elements):
    """Overpass answer (route relations with their geometry + the numbered
    nodes on their ways) -> {"nodes": {id: (lat, lon, ref)},
    "links": {(a, b): (km, ((lat, lon), ...))}} with a < b and the path
    oriented from a to b.

    A relation is usually one signposted link between two numbered nodes, but
    some hold several nodes in a row, or two parallel one-way branches. Each
    relation is therefore turned into its own little graph of vertices, and
    every numbered node is linked to the numbered nodes it reaches WITHOUT
    passing through another one (shortest way inside the relation)."""
    nodes = {}
    for x in elements:
        tags = x.get("tags") or {}
        if x.get("type") == "node" and "lat" in x and tags.get("rcn_ref"):
            nodes[x["id"]] = (float(x["lat"]), float(x["lon"]), str(tags["rcn_ref"]).strip())
    key = lambda la, lo: (round(la * 1e7), round(lo * 1e7))
    at = {}
    for nid, (la, lo, _) in nodes.items():
        at.setdefault(key(la, lo), nid)
    links = {}
    for x in elements:
        if x.get("type") != "relation" or (x.get("tags") or {}).get("state") in SKIP_STATES:
            continue
        adj = defaultdict(dict)
        coord = {}
        loose = []
        for m in x.get("members") or []:
            if m.get("type") == "way" and m.get("geometry"):
                prev = None
                for p in m["geometry"]:
                    if not p or "lat" not in p:
                        prev = None
                        continue
                    la, lo = float(p["lat"]), float(p["lon"])
                    k = key(la, lo)
                    coord[k] = (la, lo)
                    if prev is not None and prev != k:
                        d = km(coord[prev][0], coord[prev][1], la, lo)
                        if d < adj[prev].get(k, 1e9):
                            adj[prev][k] = d; adj[k][prev] = d
                    prev = k
            elif m.get("type") == "node" and m.get("ref") in nodes:
                loose.append(m["ref"])
        if not coord:
            continue
        # a numbered node placed as a relation member next to (not on) the way
        for nid in loose:
            la, lo, _ = nodes[nid]
            k = key(la, lo)
            if k in coord:
                continue
            near = min(coord, key=lambda v: km(la, lo, coord[v][0], coord[v][1]))
            d = km(la, lo, coord[near][0], coord[near][1])
            if d <= 0.03:
                coord[k] = (la, lo); at.setdefault(k, nid)
                adj[k][near] = d; adj[near][k] = d
        net = [k for k in coord if k in at]
        if len(net) < 2:
            continue
        netset = set(net)
        for src in net:
            dist = {src: 0.0}; prev = {src: None}; pq = [(0.0, src)]
            while pq:
                d, u = heapq.heappop(pq)
                if d > dist[u]:
                    continue
                if u != src and u in netset:
                    a, b = at[src], at[u]
                    if a != b:
                        k2 = (min(a, b), max(a, b))
                        if k2 not in links or d < links[k2][0] - 1e-9:
                            path = []; v = u
                            while v is not None:
                                path.append(coord[v]); v = prev[v]
                            path.reverse()                       # src -> u
                            if a > b:
                                path.reverse()                   # stored from the smaller id
                            links[k2] = (round(d, 4), _simplify(path))
                    continue                                     # never through another numbered node
                for v, w in adj[u].items():
                    nd = d + w
                    if nd < dist.get(v, 1e18):
                        dist[v] = nd; prev[v] = u
                        heapq.heappush(pq, (nd, v))
    used = {n for ab in links for n in ab}
    return {"nodes": {n: nodes[n] for n in used}, "links": links}



class Lecture(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.pts, self.voies, self.rel, self.bacs, self.lieux = {}, {}, [], {}, []

    def node(self, n):
        self.pts[n.id] = (n.location.lat, n.location.lon, n.tags.get("rcn_ref"))
        rang = {"city": 0, "town": 1, "village": 2, "suburb": 3}.get(n.tags.get("place"))
        nom = n.tags.get("name")
        if rang is not None and nom:
            local = nom.split(" - ")[0]
            v = [n.tags.get("name:" + l, "").split(";")[0].strip() or local for l in ("fr", "nl", "de")]
            self.lieux.append([*v, local, round(n.location.lat, 5), round(n.location.lon, 5), rang])

    def way(self, w):
        self.voies[w.id] = [x.ref for x in w.nodes]
        if w.tags.get("route") == "ferry" or w.tags.get("ferry") == "yes":
            self.bacs[w.id] = (w.tags.get("name", ""), w.tags.get("bicycle", ""), w.tags.get("duration", ""))

    def relation(self, r):
        if r.tags.get("route") == "bicycle":
            self.rel.append((r.id, dict(r.tags), [(m.type, m.ref) for m in r.members]))


def polyligne(pts):
    """Codage « polyline » à 1e-5 degré (environ 1 m)."""
    out, pa, po = [], 0, 0
    for la, lo in pts:
        a, o = round(la * 1e5), round(lo * 1e5)
        for v in (a - pa, o - po):
            v = ~(v << 1) if v < 0 else v << 1
            while v >= 32:
                out.append(chr((32 | v & 31) + 63)); v >>= 5
            out.append(chr(v + 63))
        pa, po = a, o
    return "".join(out)


def ecrire(data, sortie):
    brut = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    with open(sortie, "wb") as fh, gzip.GzipFile(fileobj=fh, mode="wb", compresslevel=9, mtime=0, filename="") as z:
        z.write(brut)
    return len(brut) / 1e6


def main(entree, sortie, sortie_lieux):
    h = Lecture()
    h.apply_file(entree)
    # deux villages du même nom : on précise la ville la plus proche
    noms = defaultdict(int)
    for x in h.lieux:
        noms[x[3]] += 1
    villes = [x for x in h.lieux if x[6] < 2]
    lieux = [x + ([min((v for v in villes if v[3] != x[3]), key=lambda v: km(x[4], x[5], v[4], v[5]))[3]] if noms[x[3]] > 1 and x[6] > 1 else [])
             for x in sorted(h.lieux, key=lambda x: (x[6], x[3]))]
    if len(lieux) < 1500:
        raise SystemExit(f"liste de communes suspecte : {len(lieux)}")
    print(f"{len(lieux)} communes et villages, {ecrire({'format': 1, 'lieux': lieux}, sortie_lieux):.2f} Mo")
    elements = [{"type": "node", "id": i, "lat": a, "lon": o, "tags": {"rcn_ref": ref}} for i, (a, o, ref) in h.pts.items() if ref]
    geo = lambda w: [h.pts[n] for n in h.voies.get(w, ()) if n in h.pts]
    bacs = {}
    for rid, tags, membres in h.rel:
        if tags.get("state") in SKIP_STATES:
            continue
        for t, ref in membres:
            if t == "w" and ref in h.bacs and h.bacs[ref][1] != "no" and geo(ref):
                bacs.setdefault(ref, set()).add(tags.get("network", ""))
        if tags.get("network") == "rcn" and tags.get("network:type") == "node_network":
            elements.append({"type": "relation", "tags": tags, "members": [
                {"type": "way", "geometry": [{"lat": p[0], "lon": p[1]} for p in geo(ref)]} if t == "w" else {"type": "node", "ref": ref}
                for t, ref in membres if t in "wn"]})
    res = build_tile(elements)
    num = {n: k for k, n in enumerate(res["nodes"])}
    data = {"format": 1,
            "noeuds": [[round(a, 5), round(o, 5), ref] for a, o, ref in res["nodes"].values()],
            "liens": [[num[a], num[b], round(d * 1000), polyligne(p)] for (a, b), (d, p) in res["links"].items()],
            "bacs": [[h.bacs[w][0], polyligne([(p[0], p[1]) for p in geo(w)])] for w in bacs]}
    if len(data["liens"]) < 5000:
        raise SystemExit(f"réseau suspect : {len(data['liens'])} liaisons seulement")
    taille = ecrire(data, sortie)
    print(f"{len(data['noeuds'])} points-nœuds, {len(data['liens'])} liaisons, {taille:.1f} Mo")
    for w, reseaux in sorted(bacs.items()):
        g = geo(w)
        print("bac :", w, h.bacs[w], sorted(reseaux), [round(x, 4) for x in g[0][:2]], f"{sum(km(*a[:2], *b[:2]) for a, b in zip(g, g[1:])):.2f} km")
    print("bacs hors itinéraire cyclable :", [(w, v) for w, v in h.bacs.items() if w not in bacs][:60])


if __name__ == "__main__":
    main(*sys.argv[1:4])
