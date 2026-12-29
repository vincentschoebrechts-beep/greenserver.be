# greenserver.be

Site statique en anglais, publié par GitHub Pages depuis le dossier `docs/` de la branche `main`. Aucune étape de construction : ce qui est dans `docs/` est ce qui est en ligne. Le reste du dépôt (ce fichier, `outils/`) n'est pas publié.

## Contenu de `docs/`

| Adresse | Fichier | Rôle |
|---|---|---|
| `/` | `index.html` | Accueil : les outils |
| `/pc-time/` | `pc-time/index.html` | Présentation de PC Time |
| `/update/` | `update/` | **Utilisée par le bouton « Mise à jour » de PC Time.** Téléchargement de la dernière version |
| `/velo-train/` | `velo-train/` | Vélo + Train : trajets vélo + train en Belgique (FR/NL/DE), calculés dans le navigateur, voir plus bas |
| `/smtp/` | `smtp/index.html` + `assets/smtp.js` | Testeur SMTP (DNS du domaine expéditeur, commandes de test) |
| `/ewon/` | `ewon/index.html` + `assets/ewon.js` | eWon Backup Cleaner : remplace les mots de passe chiffrés `#_6_` d'un backup eWon par un mot de passe en clair (tout se fait dans le navigateur) |
| `/ewon-check/` | `ewon-check/index.html` + `assets/ewon-check.js` (et `assets/ewon.js` pour lire les backups) | Contrôle de sécurité eWon (EN/FR) : passe en revue un backup eWon Flexy et coche point par point ce qui n'est pas sûr (tout se fait dans le navigateur). Un cadenas (mot de passe simple) écarte les curieux : ce n'est pas une vraie protection, le code est public. Pour changer le mot de passe, voir la fin de `ewon-check.js`. `outils/ewon_check/hors_ligne.py` fabrique la version hors ligne, sans cadenas, en un seul fichier |
| `/files/` | `files/` | Documents chiffrés, accessibles par mot de passe |
| `/sap/`, `/sap/fr/` | `sap/` | Formation gratuite « SAP from the shop floor / SAP vu de l'atelier » : 10 leçons, annexe, QCM final |
| `/share/` | `share/index.html` + `assets/share.js` | Panier commun (EN/FR) : dépôt et téléchargement de fichiers avec un mot de passe commun. Les fichiers sont chez Cloudflare, voir plus bas |
| toute adresse inconnue | `404.html` | Page d'erreur |

`assets/` contient la feuille de style, l'icône et les polices (Barlow, IBM Plex Mono, licence SIL OFL), sans appel à Google Fonts. `CNAME` contient le domaine, `.nojekyll` dit à GitHub de servir les fichiers tels quels.

## Publier des documents protégés

Les documents ne sont jamais poussés en clair : le dépôt est public.

```
pip install cryptography
python outils/chiffrer_documents.py "C:\chemin\vers\dossier_hors_depot"
git add docs/files
git commit -m "Documents"
git push
```

Les sous-dossiers du dossier donné (un niveau) deviennent des rubriques sur la page. Le script reconstruit `docs/files/data/` à partir du dossier donné : pour ajouter ou retirer un document, ou changer un mot de passe, on le relance avec le dossier complet.

Le script demande deux mots de passe :

- le **mot de passe principal** ouvre tous les documents ;
- le **second mot de passe** (facultatif, Entrée pour aucun) ouvre tout sauf le contenu du sous-dossier `_reserve`. Les fichiers placés directement dans `_reserve` s'affichent en haut de la page avec le mot de passe principal ; un sous-dossier de `_reserve` devient une rubrique. Pour montrer un document à tout le monde, on le sort de `_reserve` et on relance le script.

**Mode travaux** : avec l'option `--travaux`, la page affiche un bandeau « En travaux », le second mot de passe n'ouvre plus rien (la page dit que les documents sont en cours de mise à jour) et le mot de passe principal ouvre toujours tout. Pour rouvrir, on relance le script sans `--travaux`.

Chaque document a sa propre clé. Chaque mot de passe ouvre une liste chiffrée (`manifest.bin`, `manifest-2.bin`) qui contient les noms et les clés des documents qu'il peut voir : les clés des documents de `_reserve` ne sont que dans la liste du mot de passe principal. Le nombre de fichiers chiffrés dans `data/` reste visible, pas leurs noms.

## DNS

Le domaine est chez EasyHost. Les enregistrements A, AAAA et `www` pointent vers GitHub Pages. **Ne pas toucher aux enregistrements SMTP2GO** (CNAME `em…`, `s…._domainkey`, DMARC) : ils servent aux mails de l'automate.

## Formation SAP

Les pages de `docs/sap/` et la banque de questions `docs/assets/sap-questions.js` sont générées : ne les modifiez pas à la main. Le contenu se trouve dans `outils/sap_course/` (`content_en.py`, `content_fr.py`, `questions.py`). Après une modification :

```
python outils/sap_course/build.py
git add docs outils
git commit -m "Formation SAP : …"
git push
```

## Compteur de visites

`docs/assets/compteur.js` compte les visites avec GoatCounter (gratuit, sans cookies), comme sur baybonnet7.be. Les chiffres se lisent sur https://greenserver.goatcounter.com, jamais sur le site. Le code est servi par le site lui-même, pour qu'aucun script extérieur ne tourne à côté des outils.

Les espaces privés (`/files/`, `/share/`) et la page d'erreur ne sont pas comptés. Pour ne pas compter ses propres visites : ouvrir https://greenserver.be/#toggle-goatcounter une fois par navigateur. Une nouvelle page doit contenir `<script src="../assets/compteur.js" defer></script>` avant `</body>`.

## Vélo + Train (`/velo-train/`)

Version simplifiée de l'application du dépôt `velo-train` : Belgique seulement, trois langues nationales, aucun serveur. `moteur.js` cherche les trains, `services.js` demande les adresses (Photon) et les trajets à vélo (serveur OSRM de FOSSGIS, une demande par seconde au plus), `page.js` affiche, `textes.js` contient les textes.

- **Horaires SNCB** : le workflow « Vélo + Train : données » les compile chaque nuit sur la branche `velo-train-data`, que la page lit. Le 1er du mois, il met aussi à jour `docs/velo-train/data/` (points-nœuds, communes et copie de secours des horaires).
- **Règles** : 5 min de marge en gare, 7 min au minimum par correspondance, ni bus de remplacement ni gares bruxelloises interdites aux vélos.
- **Prix** : estimé par `prix()` dans `moteur.js` (barème SNCB du 01.02.2026, +4,06 % au 01.02.2027). À revoir à chaque changement de tarif, en février.
- **Retards et voies** : pour les trajets du jour, demandés à iRail par le navigateur après l'affichage du résultat, puis toutes les 2 minutes.
- **Bateau** : seulement les bacs empruntés par un itinéraire cyclable balisé d'OpenStreetMap.
- **Essais** : le workflow « Vélo + Train : essais » calcule une vingtaine de vrais trajets et compare les trains avec iRail. Les captures arrivent sur la branche `velo-train-essais`.

Après un changement dans `docs/velo-train`, lancer `python outils/velo_train/version.py` avant le commit : les visiteurs reçoivent tout de suite la nouvelle version.

Les deux workflows se lancent aussi à la main dans l'onglet Actions.

## Panier commun (`/share/`)

La page est statique, mais les fichiers ne peuvent pas être stockés sur GitHub Pages. Ils vont dans un Worker Cloudflare gratuit avec un espace KV : 25 Mo par fichier, 1 Go au total, environ 1000 dépôts par jour. Le code du Worker est dans `outils/panier-commun/worker.js`. Le mot de passe est un secret Cloudflare : il n'est jamais dans le dépôt, et on le change sans toucher au code.

Mise en place, une seule fois, depuis le tableau de bord Cloudflare (compte gratuit, pas de carte bancaire) :

1. **Storage & Databases > KV > Create** : un espace nommé `panier-commun`.
2. **Compute (Workers) > Create > Start with Hello World** : nommer le Worker `panier-commun`, **Deploy**, puis **Edit code** : remplacer tout le code par le contenu de `outils/panier-commun/worker.js`, **Deploy**.
3. Dans le Worker, **Settings > Bindings > Add > KV namespace** : nom de variable `FILES`, espace `panier-commun`.
4. **Settings > Variables and Secrets > Add**, type **Secret** :
   - `PASSWORD` = le mot de passe commun (`1234`) ;
   - `ADMIN_PASSWORD` = un autre mot de passe, pour supprimer des fichiers depuis la page (« Gérer »). Sans lui, la suppression est désactivée.
5. Copier l'adresse du Worker (`https://panier-commun.<votre-sous-domaine>.workers.dev`) dans `docs/share/index.html`, attribut `data-api` de `<section id="sh">`, puis commit et push.

Les fichiers n'expirent pas : on les supprime depuis la page (« Gérer », avec `ADMIN_PASSWORD`) ou dans Cloudflare (**KV > panier-commun > KV Pairs**). Pour changer le mot de passe commun : modifier le secret `PASSWORD` dans Cloudflare, rien à changer ici.

