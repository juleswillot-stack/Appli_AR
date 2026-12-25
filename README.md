# À parts égales

Application web pour téléphone : filme une pizza ou un gâteau, touche-le, choisis de 2 à 16 parts.
Les lignes de coupe se posent sur le plat et y restent pendant que tu bouges et que tu coupes.

Tout se passe dans le téléphone : aucun serveur, aucune image envoyée, et l'application marche sans
connexion après la première ouverture.

## Les outils

Une fois les lignes posées, quatre boutons apparaissent sous le nombre de parts :

- **Tailles.** Touche une part, puis choisis ×½, ×1, ×1,5 ou ×2. Les autres s'ajustent.
- **Poids.** Saisis le poids total, et les kcal pour 100 g si tu veux. Chaque part affiche son poids.
- **Garniture.** Touche une olive ou un pepperoni : l'application repère les morceaux semblables et tourne
  les lignes pour les répartir au mieux. Touche un morceau oublié pour l'ajouter.
- **Vérifier.** Après la coupe, l'application prend une photo, cherche les coupes et donne l'écart entre les
  parts. Les coupes qu'elle ne voit pas sont en pointillés : pose-les au doigt, puis valide.

Une pizza bosselée est reconnue toute seule (« Irrégulier » dans l'écran du contour, huit poignées).

## Essayer sur l'iPhone tout de suite

La caméra d'un iPhone n'est accessible qu'en HTTPS. Une commande compile l'application et ouvre une
adresse HTTPS temporaire :

```sh
npm install
npm run iphone
```

Scanne le code affiché avec l'appareil photo de l'iPhone. `Ctrl+C` ferme l'adresse.

Cette commande utilise un tunnel Cloudflare gratuit et sans compte. L'adresse est aléatoire mais
publique tant que la commande tourne ; elle ne transporte que les fichiers de l'application.

Avec `/?debug=1` à la fin de l'adresse, les mesures et les erreurs s'affichent à l'écran, avec un
bouton « Copier le rapport ». Dans l'application installée, touche cinq fois le nombre de parts.

## Commandes

| Commande | Effet |
| --- | --- |
| `npm run dev` | version de développement sur le réseau local (caméra : seulement sur `localhost`) |
| `npm test` | géométrie, parts égales et suivi sur vidéos synthétiques (environ 2 min) |
| `npm run build` | version finale dans `dist/` |
| `npm run test:e2e` | parcours complet dans Chromium et WebKit (environ 4 min) |
| `npm run iphone` | compile et ouvre l'adresse HTTPS temporaire |

Il faut Node 22.12 ou plus récent. Pour `test:e2e`, installe une fois les navigateurs avec
`npx playwright install chromium webkit`. Les captures d'écran arrivent dans
`test-results/captures/`.

## Installer sur l'écran d'accueil

Dans Safari : bouton Partager, puis « Sur l'écran d'accueil ». **Ouvre une première fois l'icône avec
une connexion** : iOS sépare la mémoire de Safari et celle de l'application installée, qui doit donc
télécharger une fois ses 26 Mo. Quand la caméra s'ouvre, c'est bon.

## Mettre en ligne pour tout le monde (Cloudflare, gratuit)

Le dépôt peut rester privé. Dans le tableau de bord Cloudflare, ouvre le projet relié à ce dépôt, puis Settings › Build :

| Réglage | Valeur |
| --- | --- |
| Production branch | `main` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |
| Builds for non-production branches | désactivé |

Le projet Cloudflare doit porter le même nom que `name` dans `wrangler.jsonc`. Son adresse est
`https://<projet>.<compte>.workers.dev`. Avec un projet de type « Pages », choisis plutôt `dist` comme dossier de
sortie, sans commande de déploiement ; l'adresse est alors `https://<projet>.pages.dev`.

**Mises à jour.** Ce qui arrive sur `main` est publié tout seul : il faut donc passer les tests avant. Chez les
utilisateurs, la nouvelle version se télécharge en arrière-plan à l'ouverture, puis s'affiche. Une découpe en cours
n'est jamais interrompue. Pour revenir en arrière : Deployments › version précédente › Rollback.

`public/_headers` règle le cache et la sécurité. `public/404.html` évite que Cloudflare réponde par la page d'accueil
quand un fichier manque.

## Autre possibilité : GitHub Pages

Rien n'est publié automatiquement. Quand tu le décides :

1. Dépôt › Settings › Pages › Source : **GitHub Actions**.
2. Onglet Actions › « Publier sur GitHub Pages » › **Run workflow**.

Le bouton « Run workflow » n'apparaît qu'une fois `.github/workflows/pages.yml` présent sur la branche
principale. Le dépôt est privé : GitHub Pages demande alors un abonnement payant, sinon il faut rendre
le dépôt public. Dans les deux cas, le site est visible par tous.

Les chemins sont relatifs (`base: './'` dans `vite.config.ts`) : `dist/` marche tel quel à la racine
d'un domaine ou dans un sous-dossier, chez n'importe quel hébergeur de fichiers en HTTPS.

## Comment ça marche

1. **Contour.** MediaPipe Interactive Segmenter isole le plat à partir du point touché. OpenCV nettoie
   le masque, garde le contour touché, puis ajuste une ellipse et un quadrilatère ; le mieux ajusté est
   proposé. Si rien n'est trouvé, une forme par défaut se place sous le doigt.
2. **Perspective.** Les capteurs donnent la verticale, donc l'orientation de la table. L'image est
   redressée comme si le téléphone était pile au-dessus, et c'est là que les parts sont calculées.
3. **Découpe.** Rond ou irrégulier : N rayons partant du centre, placés pour que chaque part ait l'aire voulue
   sur le contour réel. Rectangle : grille la plus carrée possible, ou bandes
   parallèles au petit côté (obligatoires si N est premier), aux largeurs réglées selon les tailles. Les lignes
   sont ensuite reprojetées.
4. **Suivi.** Les détails du plat sont suivis d'une image à l'autre (Lucas-Kanade aller-retour, RANSAC),
   puis recalés sur l'image de départ : aucune dérive ne s'accumule. Avant d'afficher, le plat est
   comparé case par case à la référence. Si trop peu de cases concordent, les lignes disparaissent et
   ORB cherche le plat dans toute l'image.

| Dossier | Contenu |
| --- | --- |
| `src/geometry/` | caméra, redressement, formes, découpe (fonctions pures) |
| `src/coords.ts` | **toutes** les conversions vidéo ↔ analyse ↔ écran |
| `src/vision/` | OpenCV dans un Web Worker, ajustement du contour, suivi, MediaPipe |
| `src/app/` | écrans, caméra, capteurs, dessin, photo, debug |
| `tests/synth/` | générateur de vidéos : pizza, gâteau, main, flou, bruit, reflets, relief |
| `tests/unit/`, `tests/track/`, `tests/e2e/` | tests |

## Décisions

**OpenCV.js 4.13 et non 5.0.** Les deux versions 5.0 publiées sur npm n'ont pas `goodFeaturesToTrack`.
Le WebAssembly est extrait du paquet dans `vendor/` avant chaque compilation
(`scripts/prepare-assets.mjs`).

**MediaPipe figé en 0.10.35. Ne le mets pas à jour sans vérifier.** À partir de la 1.0, la bibliothèque
envoie des statistiques d'utilisation à Google. La version 0.10.35 n'en envoie pas. En plus, la version
compilée contient une règle (`connect-src 'self'`) qui interdit au navigateur tout envoi vers un autre
site, et les tests échouent si une seule requête sort.

**MediaPipe sur le fil principal.** Il a besoin de WebGL, absent des Web Workers dans le WebKit testé. Il
ne tourne qu'une fois par plat, image figée. OpenCV, lui, est bien dans un Web Worker.

**Contour corrigé sur image figée.** Régler une poignée sur une image qui bouge est pénible, et cette image
devient la référence du suivi.

**Rectangle : « Tourner 90° » au lieu du curseur.** Une grille tournée d'un angle quelconque ne donne pas
des parts égales. Le curseur sert aux plats ronds.

**Cadre pendant la visée.** Quatre petits coins au milieu de l'écran penchent comme le téléphone ; leur centre, où l'on touche, reste
libre. Menthe jusqu'à 10° : le cadre se redresse d'un coup. Crème jusqu'à 25°, corail au-delà, avec demande de se placer
plus au-dessus.

**Numéros des parts translucides.** Pastille de verre à 24 % et chiffre blanc à contour sombre.

**Plat allongé (pain, bûche) : tranches en travers.** Au-delà d'un rapport longueur/largeur de 1,8, les coupes en
étoile couperaient le plat dans sa longueur. L'app coupe alors en tranches perpendiculaires à la longueur, d'aire
égale. Le bouton « En étoile » / « En tranches », à côté de « Pivoter », force l'autre choix.

**App installée sur iPhone, bande noire en bas.** iOS annonce parfois une page plus courte que l'écran, de la hauteur
de la barre d'état. `fillScreen()` (`src/app/app.ts`) prolonge l'image jusqu'en bas. Simulé dans Chromium seulement.

**Plat rond déjà entamé (camembert, gâteau) : coupes depuis la pointe.** Si le contour est un disque auquel il manque
une part, les coupes partent de la pointe, d'un bord coupé à l'autre, sans rien compter dans le vide. Le bouton à côté
passe en tranches, puis en étoile. Un demi-disque compte aussi comme entamé.

**Le flanc d'un plat épais n'est pas du dessus.** Vu d'en haut, les côtés d'un fromage entamé se voient et le modèle
les prend avec le reste. L'app cherche l'arête du dessus (`src/vision/top.ts`) et retire le flanc. Sur les fromages de
synthèse (3 hauteurs, 3 tailles), l'écart entre 4 parts reste sous 3 %, contre jusqu'à 27 % flanc compris. Sur un plat
plein, rien n'est retiré : la croûte d'une pizza ressemblerait à un flanc. Un couteau qui dépasse est retiré du contour.

**« Irrégulier » est choisi tout seul quand c'est utile** : si l'ellipse donnait plus de 8 % d'écart entre les parts
et si le bord s'en éloigne à plusieurs endroits, ou si une grille donnait plus de 20 % d'écart (triangle, cœur, L,
trapèze). Un creux n'est pris pour une vraie forme que si le contour est symétrique : une main posée sur le bord ne
l'est pas. Une forme dont le centre est vide (U, couronne ouverte) n'est pas reconnue.

**Le contrôle préfère le doute à l'erreur.** Aucun chiffre ne s'affiche tant que toutes les coupes ne sont pas
vues ou validées. L'écart est mesuré par rapport aux tailles choisies.

**Garniture d'un gâteau rectangulaire :** seul le sens de la grille peut changer (deux possibilités).

**Style « Verre ».** Les commandes flottent sur l'image en verre dépoli. Le verre assombrit ce qu'il recouvre : même
sur une nappe toute blanche, le texte des boutons garde un contraste d'au moins 4,5. Si l'iPhone est réglé sur « Réduire la
transparence », le verre devient opaque. Police du système, aucune police à télécharger.

**Boutons courts, noms complets.** « Figer » et « Contour » s'affichent en court à côté d'une icône.
VoiceOver lit « Figer l'image » et « Corriger le contour ».

**Démarrage direct.** L'app charge, puis ouvre la caméra toute seule. L'iPhone ne donne l'inclinaison qu'après un
geste : la question s'affiche donc à la première touche sur le plat.

**Traits translucides.** Blanc à 50 %, 2,2 pixels, entre deux filets sombres : le plat reste visible sous le trait.

**Téléphone qui ralentit.** L'image analysée passe de 480 à 400 puis 320 pixels, jamais moins, et le recalage garde
toujours une image de 240 pixels. Plus bas, un petit gâteau n'accrochait que par un bout et ses lignes partaient de
travers.

**Un seul écran de réglage caché.** Le champ de vision (65° par défaut) se règle dans le mode debug.

## Limites connues

- **L'égalité des parts dépend de l'inclinaison.** Un champ de vision ou un capteur imprécis laisse un petit
  décalage du centre, qui grandit avec l'angle. Dans la zone verte, l'écart entre parts reste d'environ 3 %
  (4 % dans le pire cas simulé). À 25°, il peut atteindre 4 à 7 %. Sans capteurs, il faut vraiment être à la verticale :
  8 % d'écart pour 5° d'inclinaison.
- **Vérifier : les vraies coupes sont souvent à poser au doigt.** Sur les images de synthèse, toutes sont trouvées et
  l'écart est juste à 0,3 à 1,5 point près en moyenne (4,2 au pire). Mais sur trois vraies photos de pizzas coupées
  (640 pixels), aucune n'a été confirmée : le fromage referme les coupes. En revanche, aucune fausse coupe n'a été
  annoncée sur 11 vraies pizzas entières (286 traits essayés).
- **Couteau posé en travers du plat.** Le modèle peut ne voir que le côté touché. Il vaut mieux l'enlever avant de
  toucher le plat ; sinon, « Recommencer » et toucher l'autre côté, ou tirer les poignées.
- **Garniture : la couleur doit trancher.** Sur les images de synthèse, une touche trouve 49 à 76 % des morceaux, et
  deux à quatre touches 99 % ou plus. Sur de vraies photos, olives et pepperoni sont en partie reconnus, le brocoli
  et le poivron mal. Une garniture tassée d'un seul côté ne peut pas être répartie en tournant les lignes.
- **Le poids suppose une épaisseur égale partout** : une croûte épaisse ou un creux le fausse.
- **Plat très uni** (glaçage lisse, sucre glace) : le suivi est impossible, l'application propose de figer
  l'image.
- **Parts qui s'écartent en coupant** : les lignes suivent l'ensemble, avec environ 1 % d'erreur pour 8 mm
  d'écart.
- **Contour automatique** : sur 50 photos réelles de pizzas et gâteaux (COCO), le recouvrement médian est de
  0,90. Il échoue surtout sur les vues de côté et prend parfois l'assiette avec le plat. Les poignées servent
  à ça.
- Les tests WebKit utilisent le moteur de Safari sous Linux, **pas le vrai Safari d'iOS**. Ce moteur
  de test n'affiche pas le flou du verre : son rendu et sa fluidité restent à vérifier sur un iPhone.

## Licences

OpenCV.js, MediaPipe et le modèle `magic_touch` sont sous licence Apache 2.0. Le texte est dans
`public/licences.txt`, publié avec l'application.
