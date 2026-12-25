# À parts égales

Application web pour téléphone : filme une pizza ou un gâteau, touche-le, choisis de 2 à 16 parts.
Les lignes de coupe se posent sur le plat et y restent pendant que tu bouges et que tu coupes.

Tout se passe dans le téléphone : aucun serveur, aucune image envoyée, et l'application marche sans
connexion après la première ouverture.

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
bouton « Copier le rapport ». Dans l'application installée, touche cinq fois le titre de l'accueil.

## Commandes

| Commande | Effet |
| --- | --- |
| `npm run dev` | version de développement sur le réseau local (caméra : seulement sur `localhost`) |
| `npm test` | géométrie, parts égales et suivi sur vidéos synthétiques (environ 1 min 30) |
| `npm run build` | version finale dans `dist/` |
| `npm run test:e2e` | parcours complet dans Chromium et WebKit (environ 3 min) |
| `npm run iphone` | compile et ouvre l'adresse HTTPS temporaire |

Il faut Node 22.12 ou plus récent. Pour `test:e2e`, installe une fois les navigateurs avec
`npx playwright install chromium webkit`. Les captures d'écran arrivent dans
`test-results/captures/`.

## Installer sur l'écran d'accueil

Dans Safari : bouton Partager, puis « Sur l'écran d'accueil ». **Ouvre une première fois l'icône avec
une connexion** : iOS sépare la mémoire de Safari et celle de l'application installée, qui doit donc
télécharger une fois ses 26 Mo. Quand l'accueil affiche « Prête, même sans connexion. », c'est bon.

## Publier sur GitHub Pages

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
3. **Découpe.** Rond : N rayons à angles égaux. Rectangle : grille la plus carrée possible, ou bandes
   parallèles au petit côté (obligatoires si N est premier). Les lignes sont ensuite reprojetées.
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

**Niveau à bulle pendant la visée.** Vert jusqu'à 10°, orange jusqu'à 25°, rouge au-delà avec demande de se
placer plus au-dessus.

**Un seul écran de réglage caché.** Le champ de vision (65° par défaut) se règle dans le mode debug.

## Limites connues

- **L'égalité des parts dépend de l'inclinaison.** Un champ de vision ou un capteur imprécis laisse un petit
  décalage du centre, qui grandit avec l'angle. Dans la zone verte, l'écart entre parts reste d'environ 3 %
  (4 % dans le pire cas simulé). À 25°, il peut atteindre 4 à 7 %. Sans capteurs, il faut vraiment être à la verticale :
  8 % d'écart pour 5° d'inclinaison.
- **Une pizza ovale ou bosselée** est découpée selon l'ellipse la plus proche.
- **Plat très uni** (glaçage lisse, sucre glace) : le suivi est impossible, l'application propose de figer
  l'image.
- **Parts qui s'écartent en coupant** : les lignes suivent l'ensemble, avec environ 1 % d'erreur pour 8 mm
  d'écart.
- **Contour automatique** : sur 50 photos réelles de pizzas et gâteaux (COCO), le recouvrement médian est de
  0,90. Il échoue surtout sur les vues de côté et prend parfois l'assiette avec le plat. Les poignées servent
  à ça.
- Les tests WebKit utilisent le moteur de Safari sous Linux, **pas le vrai Safari d'iOS**.

## Licences

OpenCV.js, MediaPipe et le modèle `magic_touch` sont sous licence Apache 2.0.
