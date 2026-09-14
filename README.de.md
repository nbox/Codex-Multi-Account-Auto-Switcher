[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-Hans.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português (Brasil)](README.pt-BR.md) · [हिन्दी](README.hi.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

<p align="center"><img src="apps/desktop/build/icon.png" width="112" alt="Symbol von Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Lokale Desktop-App zur Kontoverwaltung und quotenbewussten Weiterleitung für OpenAI Codex.</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Letzte Version" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Nur lokal" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 oder höher" /></a>
</p>

Codex Multi-Account Auto-Switcher ist eine Open-Source-Desktop-App für Nutzer, die OpenAI Codex mit
mehreren ChatGPT-Konten verwenden. Sie verbindet Kontoverwaltung, fünfstündige und wöchentliche
Quoten, modellbewusstes automatisches Umschalten, sicheres Failover, Token-Statistiken,
`auth.json`-Import und die Bereinigung des lokalen Codex-Speichers für macOS und Windows.

Funktional lässt sich die App als lokaler Sub2API-ähnlicher Account-Router für Codex beschreiben:
Account-Pool, quotenbewusstes Routing und Failover laufen auf deinem Rechner statt über ein
gehostetes Gateway. Sie ist eine eigenständige Codex-Anwendung und nicht das Sub2API-Projekt selbst.

[Letzte Version](../../releases/latest) · [Installation](docs/installation.md) · [Erste Schritte](docs/getting-started.md) · [Wiederherstellung](docs/uninstall-and-recovery.md)

> Dies ist ein unabhängiges Community-Projekt. Es ist nicht mit OpenAI verbunden, wird von OpenAI
> nicht empfohlen und nicht unterstützt. Lies vor der Installation die Sicherheits- und Vertriebshinweise.

## Screenshots

Das README enthält zwei reservierte Plätze für Screenshots des finalen Builds. Ersetze die folgenden
Beschreibungen nach der visuellen Prüfung durch Bilder aus `docs/assets/screenshots/`.

| Dashboard                                                                             | Automatisches Umschalten                                                                                |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Kontonamen, Tarife, fünfstündige und wöchentliche Quoten, Resets und Kontofunktionen. | Konto-Pool, Modellkompatibilität, Wiederholungsbudgets, Routerstatus und tatsächlich verwendetes Konto. |

## Warum dieses Projekt

Codex verwendet normalerweise nur eine native Anmeldung. Die App speichert mehrere eigene Konten in
einem verschlüsselten lokalen Tresor und ergänzt eine reversible Integration. Du kannst manuell
wechseln oder den lokalen Router für jede neue Sitzung ein kompatibles Konto auswählen lassen; die
Fortsetzung bleibt beim Konto, das die Sitzung angenommen hat.

## Funktionen

- **Konten:** Browser-OAuth, expliziter Import von `auth.json` und Sub2API-OAuth, verschlüsselte
  lokale Ablage, nach Workspace getrennte Konten, erneute Anmeldung, Aktivieren/Deaktivieren,
  Token-Aktualisierung und sichere Rotation.
- **Quoten:** fünfstündige und wöchentliche Fenster, Countdown, Tarif und verbleibende Laufzeit,
  Reset-Guthaben, Pool-Summe, Kontozustand und Sortierung.
- **Zwei Modi:** Automatisches Umschalten über den verwalteten Loopback-Router oder Native manual mit
  sicherem Credential-Wechsel und Codex-Neustart.
- **Routing:** bis zur Nichtverfügbarkeit, höchster bestätigter Kontostand, gleichmäßige Verteilung,
  kompatible Konten, Free zuerst mit bezahltem Fallback, Pools nur für bezahlte oder Free-Konten,
  Auswahlliste, P1–P5-Prioritäten und Modellzugriffsprüfung.
- **Recovery:** begrenzte Versuche pro Anfrage und Konto, feste Wiederholungsintervalle, Quoten-Cooldown, Modellprüfung,
  Sitzungsbindung und kein Replay nach sichtbarer Ausgabe oder einem Tool-Nebeneffekt.
- **Nutzung:** Kontoaktivität für alle gespeicherten Konten sowie lokale Routerdaten zu Anfragen,
  Failover, Kontowechsel und Input-, Cached-Input-, Output- und Reasoning-Tokens.
- **Codex-Versionen:** verfügbare aktuelle und frühere offizielle Versionen, installierte Version und Download-Links.
- **Speicherbereinigung:** lokale Historie prüfen, aktive Chats schützen, geprüfte Recovery-Snapshots
  erstellen und ausgewählte Subagent- oder Archiv-Sitzungen entfernen.
- **Diagnose:** optionale detaillierte Logs, bereinigte Exporte, Routerstatus, Tray-Menü, lokale
  Benachrichtigungen, Autostart, manuelle Update-Prüfung und `codex-routerctl`.
- **Kompatibilitätsmodus:** HTTP-only-Fallback für Codex-Builds mit Problemen bei WebSocket Responses oder Hintergrund-Quotenprüfungen.
- **Sprachen:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 und 한국어.

## Download und Installation

Öffne die [letzte Version](../../releases/latest), lade die passende Datei herunter und prüfe vor
dem Start `SHA256SUMS.txt`.

| Plattform           | Datei                                                               |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

Der öffentliche Tap wird auf der Release-Seite verlinkt. Nach dem Hinzufügen des Taps installierst du das Cask:

```sh
brew install --cask codex-multi-account-auto-switcher
```

Deinstallation mit den Homebrew-Daten:

```sh
brew uninstall --cask --zap codex-multi-account-auto-switcher
```

Homebrew stellt außerdem `codex-routerctl` bereit. Das Cask entfernt nur das Quarantäne-Attribut der
installierten App; es erzeugt keine vertrauenswürdige Signatur.

### Signatur und erster Start

Releases haben kein vertrauenswürdiges Publisher-Zertifikat und sind nicht notarisiert. macOS-Bundles
tragen nur eine Ad-hoc-Integritätssignatur. Prüfe zuerst die Checksums; macOS kann Gatekeeper und
Windows SmartScreen anzeigen. Die vollständigen Schritte stehen in [Installation](docs/installation.md).

## Erste Schritte

1. Starte **Codex Multi-Account Auto-Switcher**.
2. Öffne **Dashboard → Add account** und schließe die Autorisierung im Browser ab.
3. Füge weitere eigene Konten hinzu oder importiere `auth.json` ausdrücklich.
4. Aktualisiere die Quoten und wähle den gewünschten Pool.
5. Öffne **Integration** und wähle **Automatic switching** oder **Native manual**.
6. Starte Codex und lasse Switcher im Tray laufen.

Für ein einzelnes Konto nutzt du **Use only this account** im Dashboard. In Native manual ändert
**Use and restart Codex** das Credential bei angehaltenem Codex. Der Moduswechsel ist reversibel und
bewahrt andere Codex-Einstellungen.

## So funktioniert automatisches Umschalten

- **Use until unavailable** hält ein gesundes Konto, bis der Anbieter einen Quoten- oder Rate-Limit-Fehler bestätigt.
- **Highest verified balance** wählt das kompatible Konto mit der höchsten bestätigten Kapazität; bei verschiedenen Fenstern gewinnt der niedrigere bekannte Prozentwert.
- **Distribute evenly** verteilt neue Sitzungen auf geeignete Konten.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** und **Selected accounts** definieren den Pool; unbekannte Tarife werden nicht geraten.
- Konten werden zusätzlich zu ihrer E-Mail nach Workspace bzw. Berechtigungsumfang getrennt. Ein
  persönliches Plus-Konto und ein Team- oder Bildungskonto derselben E-Mail können daher eigene
  Quoten und Prioritäten haben.
- Jedes Konto hat eine Routing-Priorität von **P1** bis **P5**. Das automatische Routing verwendet
  zuerst die höchste aktuell nutzbare Prioritätsstufe und wendet darin die gewählte Strategie an.
  Ein nicht verfügbares Konto mit hoher Priorität blockiert niedrigere Stufen nicht.
- Das ausgewählte Modell wird nicht stillschweigend geändert. Bei aktivierter Prüfung muss das Konto genau dieses Modell anbieten.
- Eine Sitzung bleibt an ihrem Konto. Eine Continuation mit konto-eigenem Anchor wird nicht verschoben.

Die Wiederherstellung ist begrenzt: standardmäßig 100 Versuche pro Anfrage, 5 pro Konto, 10 Minuten
und ein festes Intervall von 5 Sekunden; einstellbar bis 200 Versuche, 10 pro Konto, 30 Minuten und
1–15 Sekunden. Ein begrenztes `Retry-After` des Anbieters kann eine einzelne Pause verlängern.
Netzwerkfehler, Timeout, 5xx und Capacity werden wiederholt. Ungültige Credentials, bestätigte
Quotenerschöpfung und nicht unterstützte Modelle überspringen das Konto sofort. Nach sichtbarer
Ausgabe oder einem Tool-Ereignis wird die Anfrage nicht auf einem anderen Konto wiederholt.

## Quoten und Nutzung

Das Dashboard zeigt die native Quote und im Automatic mode eine separate **Pool**-Zeile. Poolwerte
werden addiert: `200%` bedeutet zwei vollständige Kontingente im gewählten Pool. Fehlende
Fünfstunden-Daten erscheinen als unbekannt, nicht als null.

Usage trennt zwei Quellen:

- **All accounts:** von Codex gemeldete, möglicherweise verzögerte Aktivität aller gespeicherten Konten; auch im Native-manual-Modus verfügbar, aber ohne garantierte Kategorien.
- **Local router history:** exakte lokale Daten zu Anfragen, Failover, Kontowechseln, Modellen, Tagen und Input-, Cached-Input-, Output- und Reasoning-Tokens aus Automatic switching. Prompts und Antworten werden nicht gespeichert; Native manual pausiert nur diese Detailerfassung.

## Speicherbereinigung und Wiederherstellung

**Storage** misst aktive Chats, Subagent-Sitzungen, Archive, Integrations-Backups und Recovery-
Snapshots. Aktive Top-Level-Chats und unbekannte Datensätze sind geschützt. Vor der Bereinigung kann
ein geprüfter Snapshot erstellt werden. Falls die Oberfläche nicht startet, nutze
`codex-routerctl doctor` und `codex-routerctl disconnect`. Siehe [Deinstallation und Wiederherstellung](docs/uninstall-and-recovery.md).

## Wiederherstellung

Vor der Deinstallation **Integration → Disconnect / restore native** öffnen und auf **Not connected**
warten. Falls die Oberfläche nicht startet, bietet `codex-routerctl` `status`, `doctor`, `disconnect`
sowie Prüf-, Vorschau-, Wiederherstellungs- und Rückgängig-Befehle für die Historie. Bei Homebrew ist
der Befehl direkt verfügbar; bei macOS liegt er im App-Bundle.

## Datenschutz und Sicherheit

- Credentials werden im sicheren Speicher des Betriebssystems verschlüsselt und bleiben im Main-Prozess.
- Router und OAuth-Callback hören nur auf Loopback und verwenden eine lokale Capability.
- Renderer-IPC, Logs und Diagnoseexporte enthalten keine Tokens, Prompts oder Antworten; detaillierte Logs sind optional und zeitlich begrenzt.
- Keine Analyse, Telemetrie, Werbe-SDK, Cloud-Datenbank oder automatische Crash-Übertragung.
- Failover überschreitet nie die Grenze sichtbarer Ausgabe oder eines Nebeneffekts.

Lies [PRIVACY.md](PRIVACY.md) und [SECURITY.md](SECURITY.md), bevor du echte Konten verwendest.

## Unterstützte Plattformen

- macOS 26 Tahoe: Apple Silicon und Intel
- Windows 11: x64
- Eine aktuelle, vom Betriebssystem unterstützte Codex-Version

Linux und Windows arm64 gehören nicht zu Version 1. Die Kompatibilität einzelner Codex-Builds steht in den Release Notes.

## Dokumentation

- [Installation und Checksums](docs/installation.md)
- [Erste Schritte](docs/getting-started.md)
- [Manuelle Updates](docs/updates.md)
- [Codex-Speicherbereinigung](docs/storage-cleanup.md)
- [Deinstallation und Wiederherstellung](docs/uninstall-and-recovery.md)
- [Entwicklungsdiagnose](docs/development-diagnostics.md)
- [Mitwirken](CONTRIBUTING.md)
- [Changelog](CHANGELOG.md)

## Entwicklung

Benötigt werden Git und Node.js `22.20.0` mit Corepack:

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

Prüfungen:

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

Packaging, Smoke-Tests, Diagnose und Releases sind in [CONTRIBUTING.md](CONTRIBUTING.md) beschrieben.

## Lizenz und Nichtzugehörigkeit

Dieses Projekt steht unter der [GNU GPL v3 oder höher](LICENSE). Codex, ChatGPT und OpenAI sind Marken ihrer
jeweiligen Eigentümer. Das Projekt ist nicht mit OpenAI verbunden, wird von OpenAI nicht empfohlen
und nicht unterstützt.
