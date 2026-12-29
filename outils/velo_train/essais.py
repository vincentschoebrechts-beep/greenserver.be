# -*- coding: utf-8 -*-
"""Essaie la vraie page Vélo + Train (vrais services) sur une liste de trajets, dans un navigateur.
Compare chaque trajet en train avec iRail, interrogé séparément. Lancé par le workflow « Vélo + Train : essais ».

    python essais.py https://adresse/velo-train/ dossier_sortie
"""
import json, os, sys, time, urllib.parse, urllib.request
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from playwright.sync_api import sync_playwright

URL, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)


def jour(n):                                            # prochain lundi = 0 ... dimanche = 6, dans au moins 7 jours
    d = date.today() + timedelta(days=7)
    return (d + timedelta(days=(n - d.weekday()) % 7)).isoformat()


MER, SAM, DIM = jour(2), jour(5), jour(6)
# départ, arrivée, jour, heure, mode, options
TRAJETS = [
    ("Virton", "Blankenberge", MER, "07:00", "depart", {}),
    ("Trou du Bois, Xhendelesse", "gare Ostende", MER, "08:00", "depart", {}),
    ("Jemeppe-sur-Sambre", "Trou du Bois, Xhendelesse", SAM, "09:00", "depart", {}),
    ("Trou du Bois, Xhendelesse", "Place Saint-Lambert, Liège", MER, "08:00", "depart", {}),
    ("Grand-Place, Bruxelles", "Korenmarkt, Gent", SAM, "10:00", "depart", {}),
    ("Eupen", "Grote Markt, Hasselt", DIM, "09:00", "depart", {}),
    ("Grote Markt, Hasselt", "Dinant", MER, "18:00", "arrivee", {}),
    ("Durbuy", "Brugge", SAM, "17:00", "arrivee", {}),
    ("Virton", "gare Ostende", MER, "07:00", "depart", {"direct": 1}),
    ("Kruibeke", "Hoboken", SAM, "14:00", "depart", {}),
    ("Hamme", "Sint-Niklaas", SAM, "14:00", "depart", {"noeuds": 1}),
    ("Brugge", "Damme", SAM, "14:00", "depart", {"noeuds": 1}),
    ("Hemiksem", "Grote Markt, Antwerpen", SAM, "11:00", "depart", {}),
    ("Trou du Bois, Xhendelesse", "Sankt Vith", SAM, "09:00", "depart", {}),
    ("Namur", "Dinant", DIM, "10:00", "depart", {"noeuds": 1}),
    ("Moerzeke", "Baasrode", SAM, "14:00", "depart", {"noeuds": 1}),
    ("Sint-Niklaas", "Gent", SAM, "10:00", "depart", {"noeuds": 1}),
    ("La Louvière", "Bastogne", MER, "09:00", "depart", {}),
    ("Trou du Bois, Xhendelesse", "Place Saint-Lambert, Liège", SAM, "09:00", "depart", {"moyen": "velo", "retour": ("17:00", "train")}),
    ("Namur", "Dinant", SAM, "10:00", "depart", {"noeuds": 1, "moyen": "velo", "retour": ("16:00", "train")}),
    ("Brugge", "Oostende", SAM, "10:00", "depart", {"moyen": "train", "retour": ("15:00", "velo")}),
    ("Tournai", "Maaseik", MER, "22:30", "depart", {}),
]


def irail(p, q):
    """Meilleure liaison d'iRail entre les mêmes gares, dès que le cycliste est à la gare."""
    t = p["trains"]; d = datetime.strptime(q["jour"], "%Y-%m-%d")
    pret = d + timedelta(minutes=t[-1]["arrivee"] if q["mode"] == "arrivee" else p["pret"])
    u = "https://api.irail.be/connections/?" + urllib.parse.urlencode({"from": "BE.NMBS.00" + t[0]["uicDe"], "to": "BE.NMBS.00" + t[-1]["uicA"],
        "date": pret.strftime("%d%m%y"), "time": pret.strftime("%H%M"), "timesel": "arrival" if q["mode"] == "arrivee" else "departure", "format": "json", "lang": "fr"})
    r = urllib.request.Request(u, headers={"User-Agent": "greenserver.be velo-train essais (https://greenserver.be)"})
    h = lambda ts: datetime.fromtimestamp(int(ts), ZoneInfo("Europe/Brussels")).replace(tzinfo=None)
    try:
        L = json.load(urllib.request.urlopen(r, timeout=30))["connection"]
    except Exception as e:
        return "iRail : " + str(e)
    C = [(int((h(c["departure"]["time"]) - d).total_seconds() // 60), int((h(c["arrival"]["time"]) - d).total_seconds() // 60),
          [c["departure"]["vehicle"].split(".")[-1]] + [v["departure"]["vehicle"].split(".")[-1] for v in c.get("vias", {}).get("via", [])]) for c in L]
    return C


hm = lambda m: f"{int(m) // 60 % 24:02d}:{int(m) % 60:02d}"
rap = []
with sync_playwright() as pw:
    b = pw.chromium.launch()
    for i, (de, a, j, h, mode, opt) in enumerate(TRAJETS):
        cx = b.new_context(viewport={"width": 1366, "height": 900}, locale="fr-BE", timezone_id="Europe/Brussels")
        cx.add_init_script("try { localStorage.setItem('skipgc', 't') } catch (e) {}")      # ne pas compter ces visites
        pg = cx.new_page(); err = []
        pg.on("pageerror", lambda e: err.append(str(e)))
        t0 = time.time()
        pg.goto(URL + "?lang=fr#essai"); pg.wait_for_timeout(2000)
        pg.fill("#de", de); pg.fill("#a", a); pg.fill("#jour", j); pg.fill("#heure", h)
        pg.check(f"[name=mode][value={mode}]", force=True)
        for o in opt:
            if o == "moyen": pg.check(f"[name=moyen][value={opt[o]}]", force=True)
            elif o == "retour":
                pg.check("#ar"); pg.fill("#jour2", j); pg.fill("#heure2", opt[o][0]); pg.check(f"[name=moyen2][value={opt[o][1]}]", force=True)
            else: pg.check("#" + o)
        t1 = time.time(); pg.click("#go")
        try:
            pg.wait_for_function("!document.querySelector('#go').disabled", timeout=90000)
        except Exception as e:
            err.append("délai dépassé")
        dt = time.time() - t1; pg.wait_for_timeout(1500)
        E = pg.evaluate("window.__vt ? window.__vt() : null")
        print(f"\n== {i} {de} -> {a} | {j} {mode} {h} {opt or ''} ({dt:.1f} s) | {pg.input_value('#de')} -> {pg.input_value('#a')}")
        if dt > 8: print("   appels :", pg.evaluate("performance.getEntriesByType('resource').filter(e => /osrm|routed|photon|githubusercontent|noeuds.json/.test(e.name)).map(e => e.name.split('/')[2] + ' ' + Math.round(e.startTime) + '+' + Math.round(e.duration)).join(', ')"))
        msg = " / ".join([pg.inner_text("#etat").strip()] + pg.locator("#res .note-box").all_inner_texts()).strip(" /")
        R = pg.evaluate("window.__vt(1) || null") if "retour" in opt else None
        if msg: print("   message :", msg)
        if err: print("   ERREUR :", err)
        for p in (E or {}).get("propositions", []) + ([None] + R["propositions"] if R else []):
            if p is None: print("   -- retour"); continue
            print(f"   [{p['type']}] {hm(p['debut'])}->{hm(p['fin'])} {p['duree']:.0f} min, {p['km']:.1f} km vélo{' %.2f EUR' % (p['prix']['adulte'] + p['prix']['velo']) if p.get('prix') else ''}", " | ".join(f"{t['de']} {hm(t['depart'])} {t['nom']} {t['a']} {hm(t['arrivee'])}" for t in p.get("trains") or []))
            for v in p.get("velos") or []:
                print("       vélo", round(v["km"], 1), "km", round(v["mn"]), "min", v["voies"], v["numeros"] or "", v["bacs"] or "")
            if p.get("trains"):
                C = irail(p, {"jour": j, "mode": "depart" if R and p in R["propositions"] else mode}); time.sleep(.5)
                if isinstance(C, str): print("      ", C); continue
                egal = any(c[0] == p["trains"][0]["depart"] and c[1] == p["trains"][-1]["arrivee"] for c in C)
                mieux = [c for c in C if (c[1] < p["trains"][-1]["arrivee"] and c[0] >= p["pret"] if mode == "depart" else c[0] > p["trains"][0]["depart"] and c[1] <= p["trains"][-1]["arrivee"])]
                print("       iRail :", "IDENTIQUE" if egal else "ABSENT", "" if not mieux else "MIEUX : " + "; ".join(f"{hm(c[0])}->{hm(c[1])} {c[2]}" for c in mieux[:3]))
        rap.append({"de": de, "a": a, "etat": E, "message": msg, "erreurs": err})
        pg.screenshot(path=f"{OUT}/{i:02d}.png", full_page=True); cx.close(); time.sleep(1)
    m = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, locale="nl-BE").new_page()
    m.add_init_script("try { localStorage.setItem('skipgc', 't') } catch (e) {}")
    m.goto(URL + "?lang=nl"); m.wait_for_timeout(1500)
    m.fill("#de", "Hamme"); m.fill("#a", "Sint-Niklaas station"); m.check("#noeuds"); m.fill("#jour", SAM); m.fill("#heure", "14:00"); m.click("#go")
    m.wait_for_selector("#res .fil", timeout=90000); m.wait_for_timeout(3000); m.screenshot(path=f"{OUT}/tel.png", full_page=True)
    b.close()
json.dump(rap, open(f"{OUT}/rapport.json", "w"), ensure_ascii=False)
