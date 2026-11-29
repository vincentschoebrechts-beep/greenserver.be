#!/usr/bin/env python3
"""
Chiffre les documents d'un dossier pour la page protégée https://greenserver.be/files/

Utilisation (depuis n'importe où) :
    pip install cryptography
    python outils/chiffrer_documents.py "C:\\Users\\Vincent\\Documents\\a_publier"

Ensuite : git add docs/files && git commit -m "Documents" && git push

Deux mots de passe
- Le mot de passe principal ouvre tous les documents.
- Un second mot de passe, facultatif, ouvre tous les documents SAUF ceux du sous-dossier
  « _reserve » du dossier source. Les fichiers placés directement dans _reserve s'affichent
  en haut de la page, comme les fichiers à la racine ; un sous-dossier de _reserve devient
  une rubrique. Pour rendre un document visible avec le second mot de passe, sortez-le de
  _reserve et relancez le script.

Mode travaux
    python outils/chiffrer_documents.py --travaux "C:\\...\\a_publier"
- La page affiche un bandeau « En travaux » ; le second mot de passe n'ouvre plus rien
  (il affiche un message « en cours de mise à jour ») ; le principal ouvre toujours tout.
- Pour rouvrir, relancez le script sans --travaux.

Fonctionnement
- Le script demande les mots de passe (deux fois chacun) et chiffre chaque fichier du dossier
  en AES-256-GCM, avec sa propre clé aléatoire.
- Chaque mot de passe donne une clé (PBKDF2-SHA256, 600 000 tours) qui chiffre une liste
  (manifest) : les noms des documents qu'il ouvre et leurs clés. La liste du second mot de
  passe ne contient pas les documents de _reserve : leurs clés ne dépendent que du mot de
  passe principal.
- Les sous-dossiers du dossier source (un niveau) deviennent des rubriques sur la page.
- Il reconstruit entièrement docs/files/data/ : le dossier source est la référence.
  Pour ajouter ou retirer un document, ou changer un mot de passe, relancez-le.
- Les noms des fichiers sont chiffrés aussi ; seuls leur nombre et leur taille approximative
  restent visibles.
- Les originaux ne sont jamais copiés dans le dépôt, qui est public.

Pour lancer sans saisie (automatisation), les mots de passe peuvent être passés dans les
variables d'environnement GREENSERVER_FILES_PASSWORD (principal) et
GREENSERVER_FILES_PASSWORD2 (second, facultatif).
"""
import argparse
import base64
import getpass
import json
import mimetypes
import os
import secrets
import sys
import unicodedata
from datetime import datetime, timezone
from pathlib import Path

try:
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
except ImportError:
    sys.exit("Module manquant : lancez d'abord  pip install cryptography")

ITERATIONS = 600_000
LONGUEUR_MIN = 12
ALERTE_TAILLE = 50 * 1024 * 1024     # GitHub avertit au-delà de 50 Mo
TAILLE_MAX = 95 * 1024 * 1024        # et refuse les fichiers de plus de 100 Mo
IGNORES = {"desktop.ini", "thumbs.db", ".ds_store"}
RESERVE = "_reserve"                 # documents visibles avec le mot de passe principal seulement

DEPOT = Path(__file__).resolve().parent.parent
SORTIE_DEFAUT = DEPOT / "docs" / "files"


def taille_lisible(n):
    for unite in ("o", "Ko", "Mo", "Go"):
        if n < 1024 or unite == "Go":
            return f"{n:.0f} {unite}" if unite == "o" else f"{n:.1f} {unite}"
        n /= 1024


def saisir(invite, facultatif=False):
    mdp = getpass.getpass(invite)
    if not mdp and facultatif:
        return ""
    if getpass.getpass("Confirmez : ") != mdp:
        sys.exit("Les deux saisies ne correspondent pas.")
    return mdp


def lire_mots_de_passe():
    env = os.environ.get("GREENSERVER_FILES_PASSWORD")
    if env:
        principal = env
        second = os.environ.get("GREENSERVER_FILES_PASSWORD2", "")
    else:
        principal = saisir("Mot de passe principal (ouvre tout) : ")
        second = saisir(f"Second mot de passe (ouvre tout sauf {RESERVE}) — Entrée pour aucun : ",
                        facultatif=True)
    principal = unicodedata.normalize("NFC", principal)
    second = unicodedata.normalize("NFC", second)
    if len(principal) < LONGUEUR_MIN:
        sys.exit(f"Mot de passe principal trop court : {LONGUEUR_MIN} caractères minimum "
                 "(une phrase de 4 ou 5 mots est idéale).")
    if second and second == principal:
        sys.exit("Le second mot de passe doit être différent du mot de passe principal.")
    if second and len(second) < LONGUEUR_MIN:
        print(f"Attention : le second mot de passe fait moins de {LONGUEUR_MIN} caractères. Les fichiers "
              "chiffrés étant publics, quelqu'un de déterminé pourrait le deviner et ouvrir les "
              f"documents hors {RESERVE} (ceux de {RESERVE} restent protégés par le principal).")
    return principal, second


def deriver(mdp, sel):
    return AESGCM(PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=sel,
                             iterations=ITERATIONS).derive(mdp.encode("utf-8")))


def chiffrer(aes, donnees, aad):
    iv = secrets.token_bytes(12)
    return iv + aes.encrypt(iv, donnees, aad.encode())


def main():
    p = argparse.ArgumentParser(description="Chiffre un dossier de documents pour greenserver.be/files/")
    p.add_argument("source", type=Path, help="dossier contenant les documents à publier")
    p.add_argument("--sortie", type=Path, default=SORTIE_DEFAUT,
                   help=f"dossier de la page (défaut : {SORTIE_DEFAUT})")
    p.add_argument("--travaux", action="store_true",
                   help="bandeau « En travaux » et second mot de passe fermé (le principal ouvre tout)")
    args = p.parse_args()

    source = args.source.resolve()
    sortie = args.sortie.resolve()
    if not source.is_dir():
        sys.exit(f"Dossier introuvable : {source}")
    if source == DEPOT or DEPOT in source.parents:
        sys.exit("Le dossier source est dans le dépôt Git, qui est public : les originaux "
                 "risqueraient d'être publiés. Placez-les dans un dossier hors du dépôt.")
    if not (sortie / "index.html").is_file():
        sys.exit(f"Page introuvable : {sortie / 'index.html'}")

    def utiles(dossier):
        return [f for f in dossier.iterdir()
                if f.is_file() and not f.name.startswith(".") and f.name.lower() not in IGNORES]

    def sous_dossiers(dossier):
        return [x for x in dossier.iterdir() if x.is_dir() and not x.name.startswith(".")]

    # (rubrique, fichier, réservé) : un sous-dossier = une rubrique ; _reserve suit la même règle
    fichiers = []
    dossier_reserve = next((x for x in sous_dossiers(source) if x.name.lower() == RESERVE), None)
    for racine, reserve in ((source, False), (dossier_reserve, True)):
        if racine is None:
            continue
        fichiers += [("", f, reserve) for f in utiles(racine)]
        for sous in sous_dossiers(racine):
            if not reserve and sous.name.lower() == RESERVE:
                continue
            fichiers += [(sous.name, f, reserve) for f in utiles(sous)]
    # Les fichiers « à la racine » d'abord, puis les rubriques, par ordre alphabétique
    fichiers.sort(key=lambda x: (x[0] != "", x[0].lower(), x[1].name.lower()))
    if not fichiers:
        sys.exit(f"Aucun document dans {source}")
    for _, f, _ in fichiers:
        t = f.stat().st_size
        if t > TAILLE_MAX:
            sys.exit(f"{f.name} fait {taille_lisible(t)} : GitHub refuse les fichiers de plus de 100 Mo.")
        if t > ALERTE_TAILLE:
            print(f"Attention : {f.name} fait {taille_lisible(t)} (lent à ouvrir sur téléphone).")

    principal, second = lire_mots_de_passe()
    nb_reserves = sum(1 for x in fichiers if x[2])
    if nb_reserves and not second:
        print(f"Pas de second mot de passe : les documents de {RESERVE} sont visibles comme les autres.")
    if second and not nb_reserves:
        print(f"Aucun document dans {RESERVE} : les deux mots de passe ouvriront la même liste.")

    sel = secrets.token_bytes(16)
    print("Dérivation des clés…")
    aes_principal = deriver(principal, sel)
    aes_second = deriver(second, sel) if second else None

    data = sortie / "data"
    data.mkdir(parents=True, exist_ok=True)
    for ancien in data.glob("*.bin"):
        ancien.unlink()

    tous, publics = [], []
    for rubrique, f, reserve in fichiers:
        ident = secrets.token_hex(8)
        cle = secrets.token_bytes(32)
        contenu = f.read_bytes()
        (data / f"{ident}.bin").write_bytes(chiffrer(AESGCM(cle), contenu, ident))
        type_mime = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        entree = {"id": ident, "name": f.name, "folder": rubrique, "size": len(contenu),
                  "type": type_mime, "key": base64.b64encode(cle).decode()}
        tous.append(entree)
        if not reserve:
            publics.append(entree)
        marque = f"  [{RESERVE}]" if reserve and second else ""
        print(f"  chiffré : {rubrique + '/' if rubrique else ''}{f.name} ({taille_lisible(len(contenu))}){marque}")

    maj = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    listes = [(aes_principal, tous)] + ([(aes_second, publics)] if aes_second else [])
    noms = []
    for n, (aes, liste) in enumerate(listes, start=1):
        nom = "manifest.bin" if n == 1 else f"manifest-{n}.bin"
        manifeste = {"v": 2, "updated": maj, "files": liste}
        if args.travaux and n > 1:
            # Le second mot de passe est reconnu, mais n'ouvre rien : la page affiche « en travaux »
            manifeste = {"v": 2, "updated": maj, "files": [], "travaux": True}
        (data / nom).write_bytes(
            chiffrer(aes, json.dumps(manifeste, ensure_ascii=False).encode("utf-8"), "manifest"))
        noms.append(nom)

    coffre = {
        "v": 2,
        "kdf": "PBKDF2-SHA256",
        "iterations": ITERATIONS,
        "salt": base64.b64encode(sel).decode(),
        "cipher": "AES-256-GCM",
        "manifests": noms,
    }
    if args.travaux:
        coffre["travaux"] = True
    (sortie / "vault.json").write_text(json.dumps(coffre, indent=2) + "\n", encoding="utf-8")

    print(f"\n{len(tous)} document(s) chiffré(s) dans {sortie}")
    if args.travaux:
        print(f"Mode travaux : bandeau affiché ; mot de passe principal : {len(tous)} documents ; "
              "second mot de passe : fermé. Relancez sans --travaux pour rouvrir.")
    elif aes_second:
        print(f"Mot de passe principal : {len(tous)} documents · second mot de passe : {len(publics)} documents")
    print("Publiez avec :  git add docs/files  puis  git commit  et  git push")


if __name__ == "__main__":
    main()
