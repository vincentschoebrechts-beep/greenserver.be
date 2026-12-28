# -*- coding: utf-8 -*-
"""Compile les horaires SNCB (GTFS) en un petit fichier lu par la page Vélo + Train.

    python horaires.py gtfs.zip stations.csv sortie/horaires.json.gz

Ne garde que ce qui sert à un cycliste en Belgique : les trains qui acceptent les vélos
(pas les bus de remplacement), les gares belges, une fenêtre de 60 jours.
Les trains qui ont les mêmes arrêts et les mêmes temps de parcours partagent un « motif ».
"""
import csv, gzip, io, json, sys, zipfile
from collections import defaultdict
from datetime import date, datetime, timedelta

FENETRE = 60


def lire(zf, nom):
    return csv.DictReader(io.TextIOWrapper(zf.open(nom), encoding="utf-8-sig", newline=""))


def hms(v):
    h, m, s = v.split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def main(gtfs, stations_csv, sortie):
    jour0 = date.today() - timedelta(days=1)
    jours = {(jour0 + timedelta(days=k)).strftime("%Y%m%d"): k for k in range(FENETRE + 1)}
    noms = {}
    with open(stations_csv, encoding="utf-8-sig", newline="") as fh:
        for r in csv.DictReader(fh):
            uic = r["URI"].rsplit("/", 1)[-1][-7:]
            n = r["name"]
            fr, nl, de = r["alternative-fr"] or n, r["alternative-nl"] or n, r["alternative-de"]
            noms[uic] = (fr, nl, de or (fr if r["alternative-fr"] else n))

    with zipfile.ZipFile(gtfs) as zf:
        feed = next(lire(zf, "feed_info.txt"), {}) if "feed_info.txt" in zf.namelist() else {}
        arrets = list(lire(zf, "stops.txt"))
        gares, idx, gare_de = [], {}, {}
        parent = {r["stop_id"]: r for r in arrets}
        for r in arrets:
            p = parent.get(r.get("parent_station") or r["stop_id"], r)
            uic = p["stop_id"].split(":")[-1].split("_")[0].lstrip("S")
            if not (len(uic) == 7 and uic.startswith("88")):
                continue                                             # gare étrangère
            if uic not in idx:
                idx[uic] = len(gares)
                fr, nl, de = noms.get(uic, (p["stop_name"],) * 3)
                gares.append([uic, fr, nl, de, round(float(p["stop_lat"]), 5), round(float(p["stop_lon"]), 5), 5])
            gare_de[r["stop_id"]] = idx[uic]
        if "transfers.txt" in zf.namelist():
            for r in lire(zf, "transfers.txt"):
                a, b = gare_de.get(r["from_stop_id"]), gare_de.get(r["to_stop_id"])
                if a is not None and a == b and r.get("min_transfer_time"):
                    gares[a][6] = max(gares[a][6], -(-int(float(r["min_transfer_time"])) // 60))

        services = defaultdict(set)
        colonnes = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
        if "calendar.txt" in zf.namelist():
            for r in lire(zf, "calendar.txt"):
                for j, k in jours.items():
                    if r["start_date"] <= j <= r["end_date"] and r[colonnes[datetime.strptime(j, "%Y%m%d").weekday()]] == "1":
                        services[r["service_id"]].add(k)
        if "calendar_dates.txt" in zf.namelist():
            for r in lire(zf, "calendar_dates.txt"):
                k = jours.get(r["date"])
                if k is not None:
                    (services[r["service_id"]].add if r["exception_type"] == "1" else services[r["service_id"]].discard)(k)

        lignes = {r["route_id"]: (r.get("route_short_name") or "", r.get("route_type") or "2") for r in lire(zf, "routes.txt")}
        trains, ecartes = {}, 0
        for r in lire(zf, "trips.txt"):
            if not services.get(r["service_id"]):
                continue
            court, typ = lignes.get(r["route_id"], ("", "2"))
            if typ in ("3", "700", "714") or court.upper() in ("BUS", "NJ", "EUR", "TGV", "ICE", "THA", "EST") or r.get("bikes_allowed") != "1":
                ecartes += 1
                continue
            num = (r.get("trip_short_name") or "").strip()
            nom = f"{court} {num}".strip() if num and num != court else court
            trains[r["trip_id"]] = (frozenset(services[r["service_id"]]), nom, (r.get("trip_headsign") or "").strip())

        passages = defaultdict(list)
        secondes = 0
        for r in lire(zf, "stop_times.txt"):
            if r["trip_id"] not in trains:
                continue
            g = gare_de.get(r["stop_id"])
            pu, de_ = r.get("pickup_type") == "1", r.get("drop_off_type") == "1"
            if g is None or (pu and de_):
                continue
            a, d = hms(r["arrival_time"] or r["departure_time"]), hms(r["departure_time"] or r["arrival_time"])
            secondes += bool(a % 60 or d % 60)
            # montée interdite : 1, descente interdite : 2
            passages[r["trip_id"]].append((int(r["stop_sequence"]), g, a // 60, d // 60, pu + 2 * de_))

    motifs, liste_motifs, cal, liste_cal, dest, liste_dest, sortie_trains = {}, [], {}, [], {}, [], []
    for t, (js, nom, vers) in trains.items():
        p = sorted(passages.get(t, ()))
        if len(p) < 2:
            continue
        depart = p[0][3]
        temps, avant = [], depart
        for k, (_, _, a, d, _) in enumerate(p):
            if k:
                temps += [a - avant, d - a]
            avant = d
        cle = (tuple(x[1] for x in p), tuple(temps), tuple(x[4] for x in p))
        if cle not in motifs:
            motifs[cle] = len(liste_motifs)
            liste_motifs.append([list(cle[0]), list(cle[1]), list(cle[2]) if any(cle[2]) else 0])
        if js not in cal:
            cal[js] = len(liste_cal)
            liste_cal.append(format(sum(1 << k for k in js), "x"))
        if vers not in dest:
            dest[vers] = len(liste_dest)
            liste_dest.append(vers)
        sortie_trains.append([motifs[cle], depart, cal[js], nom, dest[vers]])
    if len(sortie_trains) < 3000:
        raise SystemExit(f"fichier SNCB suspect : {len(sortie_trains)} trains seulement")
    sortie_trains.sort()
    data = {"format": 1, "source": feed.get("feed_version", ""), "cree": datetime.now().isoformat(timespec="minutes"),
            "jour0": jour0.isoformat(), "jours": FENETRE + 1, "gares": gares, "motifs": liste_motifs,
            "calendriers": liste_cal, "destinations": liste_dest, "trains": sortie_trains}
    brut = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    with open(sortie, "wb") as fh, gzip.GzipFile(fileobj=fh, mode="wb", compresslevel=9, mtime=0, filename="") as z:
        z.write(brut)
    par_jour = [sum(1 for t in sortie_trains if int(liste_cal[t[2]], 16) >> k & 1) for k in range(FENETRE + 1)]
    print(f"{len(gares)} gares, {len(sortie_trains)} trains, {len(liste_motifs)} motifs, {ecartes} écartés (bus, sans vélo), "
          f"{secondes} horaires avec secondes, {len(brut) / 1e6:.1f} Mo")
    print("trains par jour :", par_jour)


if __name__ == "__main__":
    main(*sys.argv[1:4])
