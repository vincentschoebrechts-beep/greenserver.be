# -*- coding: utf-8 -*-
"""A lancer après chaque changement de docs/velo-train : numérote les fichiers dans index.html,
pour que le navigateur ne garde pas une ancienne version (GitHub Pages : 10 minutes de cache)."""
import hashlib, os, re
D = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "docs", "velo-train")
p = os.path.join(D, "index.html")
s = open(p, encoding="utf-8").read()
for f in ("style.css", "moteur.js", "services.js", "textes.js", "page.js"):
    h = hashlib.sha256(open(os.path.join(D, f), "rb").read()).hexdigest()[:8]
    s = re.sub('"' + re.escape(f) + r'(\?v=\w+)?"', f'"{f}?v={h}"', s)
open(p, "w", encoding="utf-8").write(s)
