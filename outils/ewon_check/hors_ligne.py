"""Fabrique la version hors ligne du contrôle de sécurité eWon : un seul fichier HTML, sans connexion.

    python outils/ewon_check/hors_ligne.py sortie.html
"""
import base64
import pathlib
import re
import sys

DOCS = pathlib.Path(__file__).resolve().parents[2] / "docs"
A = DOCS / "assets"


def lire(p):
    return p.read_text(encoding="utf-8")


def css():
    s = lire(A / "site.css")
    # ne garder que les polices utiles à cette page
    utiles = ("barlow-latin-400-normal", "barlow-latin-600-normal", "barlow-semi-condensed-latin-700-normal", "ibm-plex-mono-latin-400-normal")

    def police(m):
        bloc = m.group(0)
        f = re.search(r'url\("fonts/([^"]+)"\)', bloc).group(1)
        if not f.startswith(utiles):
            return ""
        data = base64.b64encode((A / "fonts" / f).read_bytes()).decode()
        return bloc.replace(f'url("fonts/{f}")', f'url("data:font/woff2;base64,{data}")')

    return re.sub(r"@font-face \{[^}]*\}", police, s)


def main(sortie):
    page = lire(DOCS / "ewon-check" / "index.html")
    outil = re.search(r"<!-- tool:start.*?-->(.*?)<!-- tool:end -->", page, re.S).group(1)
    # pas de cadenas hors ligne
    outil = re.sub(r"<!-- gate:start.*?gate:end -->", "", outil, flags=re.S).replace('id="ck-app" hidden', 'id="ck-app"')
    core = lire(A / "ewon.js").split("/* ======================= Page ======================= */")[0]
    js = core + "\n" + lire(A / "ewon-check.js")
    assert "</script" not in js
    html = f"""<!DOCTYPE html>
<html lang="en" data-auto>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>eWon Security Check</title>
<meta name="claude:search" content="Security checklist for eWon Flexy industrial gateways, in English and French. Drop a backup file and the page ticks, point by point, what is safe, what isn't and how to fix it. Everything runs in the browser.">
<style>
{css()}
</style>
</head>
<body>
<header class="top"><div class="wrap top-in"><span class="brand"><span class="led on" aria-hidden="true"></span><span>eWon Security Check</span></span>
<nav><a href="?lang=fr" id="ck-lang" hreflang="fr" lang="fr">Français</a></nav></div></header>
<main>{outil}</main>
<footer class="foot"><div class="wrap"><span>greenserver.be, 2026</span></div></footer>
<script>
{js}
</script>
</body>
</html>
"""
    pathlib.Path(sortie).write_text(html, encoding="utf-8")
    print(sortie, len(html) // 1024, "Ko")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "eWon_Security_Check.html")
