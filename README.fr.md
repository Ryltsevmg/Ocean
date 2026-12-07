<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Logo Ocean">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | Français | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Espace de travail de bureau pour les agents d’IA.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[Site](https://oceanharness.com/fr/) · [Télécharger](https://github.com/Ryltsevmg/Ocean/releases/latest) · [Plugins](https://oceanharness.com/fr/plugins/) · [Guide d’utilisation](docs/user/index.fr.md) · [English](README.md)

![Fenêtre principale d’Ocean](docs/assets/readme/hero.png)

Emplacement réservé : l’image ci-dessus n’est pas une capture du produit. Une capture de la fenêtre principale n’est pas encore dans ce dépôt.

Ocean lance un agent d’IA sur votre ordinateur. Vous lui donnez une tâche et des fichiers, et vous suivez ce qu’il lit, planifie et fait dans un seul chat. Vous apportez votre modèle : un compte ou une clé d’API du fournisseur que vous choisissez. Le reste vient des plugins.

Ocean est en developer preview. Lisez l’[avis de sécurité](SAFETY.md) avant de le lancer.

<a id="what-ocean-does"></a>

## Ce que fait Ocean

- Décrivez le résultat voulu, joignez des fichiers ou des liens, puis revenez plus tard aux sessions enregistrées.
- Ajoutez un fournisseur dans Paramètres → Modèles. L’accès aux modèles et leur prix dépendent du fournisseur choisi.
- Installez des plugins depuis le catalogue. L’index publié compte 76 plugins, dont Super Agent et Browser control. [Pages des plugins](https://oceanharness.com/fr/plugins/).
- Vous choisissez les sites et les applications qu’Ocean peut atteindre. Les connexions aux comptes et les autres étapes manuelles restent les vôtres.

<a id="install"></a>

## Installation

| Système | Fichier de la [dernière version](https://github.com/Ryltsevmg/Ocean/releases/latest) | Signé |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, notarisé |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | Non. Windows SmartScreen affiche un avertissement |
| Linux x64 et arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | Non |

Il n’y a pas encore de build pour les Mac Intel. Comparez le téléchargement avec `SHA256SUMS` de la même version. Cette version contient aussi `ocean-<version>-store-x64.appx` pour une soumission au Microsoft Store. Ce paquet n’est pas signé localement et n’est pas un installateur pour cet ordinateur.

<a id="first-run"></a>

## Premier lancement

1. Installez l’application et ouvrez-la.
2. Ouvrez Paramètres → Modèles et ajoutez votre fournisseur.
3. Créez une session et décrivez votre première tâche.

Étape par étape : [démarrage rapide](https://oceanharness.com/fr/start/).

<a id="ocean-pass"></a>

## Ocean Pass

Ocean Pass est un service payant distinct, proposé par l’auteur d’Ocean. Il fournit une clé d’API compatible OpenAI, avec paiement en roubles et documents de clôture pour les entrepreneurs individuels et les sociétés en Russie.

Ocean l’utilise comme n’importe quel fournisseur compatible OpenAI. Dans Paramètres → Modèles, choisissez Ajouter un fournisseur de modèles, puis API de modèles personnalisée, et saisissez l’URL de base `https://oceanpass.ru/v1` et votre clé. Ocean Pass n’est pas intégré à Ocean, et Ocean fonctionne aussi avec n’importe quel autre fournisseur. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

Emplacement réservé : une capture de Paramètres → Modèles sur ce formulaire n’est pas encore dans ce dépôt.

<a id="where-ocean-comes-from"></a>

## D’où vient Ocean

Ocean est une version dérivée, maintenue de façon indépendante, de [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), développé à l’origine par DeepSeek. Les modifications n’impliquent pas l’approbation du projet d’origine. Les mentions de droits d’auteur et les licences des dépendances sont dans [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Documentation

- [Guide d’utilisation](docs/user/index.fr.md)
- [Architecture](docs/architecture.md)
- [Contribuer](CONTRIBUTING.md)
- [Sécurité](SAFETY.md)
- [Charte graphique](docs/brand-guidelines.md)

Le processus de vérification de [GitHub Actions](.github/workflows/) s'exécute sur les pull requests et les envois vers main. Les versions portent le tag `ocean-v<version>`. Le packaging est une étape manuelle qui dépend de la configuration de la machine de packaging : les paquets macOS sont signés avec un Developer ID et notariés, les AppImage Linux sont produits par le workflow [ocean-release-linux](.github/workflows/ocean-release-linux.yml), et la procédure de chaque plateforme appartient au [guide de packaging Desktop](apps/desktop/packaging/README.md). Un paquet n'atteint le flux de mises à jour que par un envoi explicite ; une compilation locale n'est donc jamais un canal de mise à jour.

<a id="feedback"></a>

## Vos retours

Si vous avez accès au dépôt, signalez les bugs reproductibles dans les [tickets Ocean](https://github.com/Ryltsevmg/Ocean/issues). Vous pouvez aussi contacter l’[assistance Ocean](mailto:support@oceanharness.com) ou son [bot Telegram](https://t.me/oceanchatsupportbot). Ne publiez jamais de jetons, de journaux privés de session ou de données personnelles dans un ticket public.

<a id="license-and-acknowledgements"></a>

## Licence et remerciements

[MIT](LICENSE). L’origine du code, les mentions de droits d’auteur conservées et les conditions des dépendances figurent dans les [mentions relatives aux composants tiers](THIRD_PARTY_NOTICES.md).
