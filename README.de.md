<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Ocean-Logo">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | [日本語](README.ja.md) | [Español](README.es.md) | [Français](README.fr.md) | Deutsch | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

Desktop-Arbeitsbereich für KI-Agenten.

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[Website](https://oceanharness.com/de/) · [Herunterladen](https://github.com/Ryltsevmg/Ocean/releases/latest) · [Plugins](https://oceanharness.com/de/plugins/) · [Benutzerhandbuch](docs/user/index.de.md) · [English](README.md)

![Ocean-Hauptfenster](docs/assets/readme/hero.png)

Platzhalter: Das Bild oben ist kein Produkt-Screenshot. Eine Aufnahme des Hauptfensters liegt in diesem Repository noch nicht vor.

Ocean führt einen KI-Agenten auf Ihrem Computer aus. Sie geben eine Aufgabe und Dateien vor und verfolgen in einem Chat, was er liest, plant und tut. Das Modell bringen Sie mit: ein Konto oder einen API-Schlüssel des Anbieters, den Sie wählen. Alles andere kommt aus Plugins.

Ocean ist eine Developer Preview. Lesen Sie vor dem Start die [Sicherheitshinweise](SAFETY.md).

<a id="what-ocean-does"></a>

## Was Ocean tut

- Beschreiben Sie das gewünschte Ergebnis, hängen Sie Dateien oder Links an und kehren Sie später zu gespeicherten Sitzungen zurück.
- Fügen Sie unter Einstellungen → Modelle einen Anbieter hinzu. Der Zugang zu den Modellen und ihr Preis hängen vom gewählten Anbieter ab.
- Installieren Sie Plugins aus dem Katalog. Der veröffentlichte Index enthält 76 Plugins, darunter Super Agent und Browser control. [Plugin-Seiten](https://oceanharness.com/de/plugins/).
- Sie wählen, welche Websites und Apps Ocean erreichen darf. Anmeldungen und andere manuelle Schritte bleiben bei Ihnen.

<a id="install"></a>

## Installation

| System | Datei im [neuesten Release](https://github.com/Ryltsevmg/Ocean/releases/latest) | Signiert |
|---|---|---|
| macOS, Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID, notarisiert |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | Nein. Windows SmartScreen zeigt eine Warnung |
| Linux x64 und arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | Nein |

Einen Build für Intel-Macs gibt es noch nicht. Vergleichen Sie den Download mit `SHA256SUMS` aus demselben Release. Dasselbe Release enthält auch `ocean-<version>-store-x64.appx` für die Einreichung im Microsoft Store. Dieses Paket ist lokal unsigniert und kein Installer für diesen Computer.

<a id="first-run"></a>

## Erster Start

1. Installieren Sie die App und öffnen Sie sie.
2. Öffnen Sie Einstellungen → Modelle und fügen Sie Ihren Anbieter hinzu.
3. Erstellen Sie eine Sitzung und beschreiben Sie Ihre erste Aufgabe.

Schritt für Schritt: [Schnellstart](https://oceanharness.com/de/start/).

<a id="ocean-pass"></a>

## Ocean Pass

Ocean Pass ist ein separater kostenpflichtiger Dienst des Autors von Ocean. Er stellt einen OpenAI-kompatiblen API-Schlüssel bereit, mit Zahlung in Rubel und Abschlussunterlagen für Einzelunternehmer und Unternehmen in Russland.

Ocean arbeitet damit wie mit jedem OpenAI-kompatiblen Anbieter. Wählen Sie unter Einstellungen → Modelle zuerst Modellanbieter hinzufügen und dann Benutzerdefinierte Modell-API, und tragen Sie die Basis-URL `https://oceanpass.ru/v1` und Ihren Schlüssel ein. Ocean Pass ist nicht in Ocean eingebaut, und Ocean läuft auch mit jedem anderen Anbieter. [oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

Platzhalter: Eine Aufnahme von Einstellungen → Modelle in diesem Formular liegt in diesem Repository noch nicht vor.

<a id="where-ocean-comes-from"></a>

## Woher Ocean kommt

Ocean ist eine unabhängig gepflegte Ableitung von [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness), ursprünglich entwickelt von DeepSeek. Änderungen bedeuten keine Billigung durch das Ursprungsprojekt. Urheberrechtshinweise und Lizenzen der Abhängigkeiten stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<a id="documentation"></a>

## Dokumentation

- [Benutzerhandbuch](docs/user/index.de.md)
- [Architektur](docs/architecture.md)
- [Mitwirken](CONTRIBUTING.md)
- [Sicherheit](SAFETY.md)
- [Gestaltungsrichtlinien](docs/brand-guidelines.md)

Der Prüfworkflow in [GitHub Actions](.github/workflows/) läuft bei Pull Requests und Pushes nach main. Releases erhalten das Tag `ocean-v<version>`. Das Packaging ist ein manueller Schritt, der von der Konfiguration der Packaging-Maschine abhängt: macOS-Pakete werden mit einer Developer ID signiert und notarisiert, Linux-AppImages erzeugt der Workflow [ocean-release-linux](.github/workflows/ocean-release-linux.yml), und das Vorgehen für jede Plattform gehört zum [Desktop-Packaging-Leitfaden](apps/desktop/packaging/README.md). Pakete gelangen nur durch einen expliziten Upload in den Update-Feed; ein lokaler Build ist daher nie ein Update-Kanal.

<a id="feedback"></a>

## Rückmeldungen

Melden Sie reproduzierbare Fehler in den [Ocean-Issues](https://github.com/Ryltsevmg/Ocean/issues), sofern Sie Zugriff auf das Repository haben. Sie können außerdem den [Ocean-Support](mailto:support@oceanharness.com) oder den [Support-Bot in Telegram](https://t.me/oceanchatsupportbot) kontaktieren. Veröffentlichen Sie keine Tokens, privaten Sitzungsprotokolle oder personenbezogenen Daten in einem öffentlichen Issue.

<a id="license-and-acknowledgements"></a>

## Lizenz und Danksagung

[MIT](LICENSE). Herkunft des Quellcodes, übernommene Urheberrechtshinweise und Lizenzbedingungen der Abhängigkeiten stehen in den [Hinweisen zu Drittsoftware](THIRD_PARTY_NOTICES.md).
