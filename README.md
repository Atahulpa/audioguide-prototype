# Audioguide universel : prototype

**En ligne :** https://atahulpa.github.io/audioguide-prototype/ (QR codes : `qr.html`)

Web app mobile (PWA). Les récits viennent d'un **pack de contenu sourcé**, et l'IA tourne **sur le téléphone**. Aucune API ni aucun serveur d'IA n'est utilisé.

## Ce que fait le prototype

| Déclencheur | Comment le tester |
| --- | --- |
| **GPS, mode ville** | « Commencer la visite à pied ». À moins de 60 m d'un lieu, le commentaire démarre tout seul. Sans GPS, choisissez « Simuler ma position » ou « Simuler une promenade ». |
| **QR code, musée** | Ouvrez `qr.html`, imprimez, puis scannez avec l'appareil photo du téléphone. L'URL `?site=<id>` ouvre la fiche. |
| **Photo** | « Photographier une œuvre » : un modèle CLIP compare la photo aux images du pack, sur le téléphone. |

- **Langues** : 22 au choix. Pour 11 d'entre elles, le texte vient directement de Wikipédia. Pour les autres, le modèle local traduit à partir de l'anglais ou du français.
- **Voix** : synthèse vocale du système, locale et gratuite.
- **Modèles** : Qwen2.5 0,5B (~0,8 Go en q4) ou Gemma 3 1B (~0,9 Go), via transformers.js et WebGPU (sinon WebAssembly). L'app les charge d'abord depuis `models/` (copie locale : `scripts/download_models.sh`), sinon depuis Hugging Face.
- **Sans IA** : décochez « Raconter avec l'IA » pour lire le texte source tel quel.

## Lancer sur l'ordinateur

```bash
python3 -m http.server 8765 --directory .
```

Puis ouvrez http://localhost:8765.

## Tester sur un téléphone

La caméra, le GPS et WebGPU exigent une connexion **HTTPS**. Deux options simples :

1. Héberger ce dossier sur un hébergement statique HTTPS (GitHub Pages, Netlify, Cloudflare Pages).
2. Ouvrir un tunnel HTTPS vers votre ordinateur (par exemple `cloudflared tunnel --url http://localhost:8765`).

Sur iPhone, WebGPU demande iOS 26 ou plus récent. Sinon, le modèle tourne sur le processeur, plus lentement.

## Mettre à jour le pack

```bash
python3 scripts/build_pack.py
```

Le script interroge **uniquement** les sources de la liste blanche (`WHITELIST` dans le script) : Wikidata, Wikipédia, Wikimedia Commons et la base POP/Mérimée. Il refuse toute URL hors liste. Il écrit `packs/paris/pack.json` et les images.

## Résultats des tests (navigateur intégré, format mobile 375×812, Mac avec WebGPU)

| Test | Résultat |
| --- | --- |
| Lien QR `?site=q2981` | Ouvre la fiche Notre-Dame avec ses sources |
| Position simulée près de Notre-Dame | Fiche ouverte et récit lancé tout seul |
| Promenade simulée | Déclenchement automatique à l'approche des lieux |
| Récit IA en français, anglais, japonais | Généré en environ 20 s par récit ; texte propre en FR et EN |
| Photo (recadrage du *Radeau de la Méduse*) | Reconnue avec 87 % de ressemblance, contre 72 % pour le suivant |
| Page QR à imprimer | 10 QR codes générés |

## Limites connues
- Le modèle de 0,5B commet encore des erreurs factuelles. Exemple : en japonais, il a parlé de « la tour en façade » brûlée en 2019, au lieu de la flèche. Pour les grands lieux, il faut pré-générer et relire les récits, ou passer au modèle Gemma 3 1B.
- En q4f16 (demi-précision), le modèle produisait des caractères vides de sens sur ce GPU ; le prototype utilise donc q4.
- La photo de test était un recadrage d'une image du pack. Il faut tester avec de vraies photos prises au musée.
- Si le récit est trop court ou répétitif, l'app lit le texte source à la place.
- La vitesse réelle doit être mesurée sur un vrai téléphone. La voix n'a pas pu être écoutée pendant le test (navigateur en arrière-plan), et le modèle Gemma 3 1B n'a pas été testé.
- Pas encore de balises NFC/BLE : elles arriveront avec l'app native.
