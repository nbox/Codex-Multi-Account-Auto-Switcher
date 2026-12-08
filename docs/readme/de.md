[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

<p align="center"><img src="../../apps/desktop/build/icon.png" width="112" alt="Symbol von Codex Multi-Account Auto-Switcher" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">Lokale Desktop-App zur Kontoverwaltung und quotenbewussten Weiterleitung für OpenAI Codex.</p>

<p align="center">
  <a href="https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="Letzte Version" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="Nur lokal" />
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 oder höher" /></a>
</p>

Codex Multi-Account Auto-Switcher ist eine Open-Source-Desktop-App für Nutzer, die OpenAI Codex mit
mehreren ChatGPT-Konten verwenden. Sie verbindet Kontoverwaltung, vom Anbieter gemeldete
Kontingente, modellbewusstes automatisches Umschalten, sicheres Failover, Token-Statistiken,
`auth.json`-Import und die Bereinigung des lokalen Codex-Speichers für macOS und Windows.

Funktional lässt sich die App als lokaler Sub2API-ähnlicher Account-Router für Codex beschreiben:
Account-Pool, quotenbewusstes Routing und Failover laufen auf deinem Rechner statt über ein
gehostetes Gateway. Sie ist eine eigenständige Codex-Anwendung und nicht das Sub2API-Projekt selbst.

[Letzte Version](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest) · [Benutzerhandbuch](../guides/de.md) · [Installation (English)](../installation.md) · [Wiederherstellung (English)](../uninstall-and-recovery.md)

> Dies ist ein unabhängiges Community-Projekt. Es ist nicht mit OpenAI verbunden, wird von OpenAI
> nicht empfohlen und nicht unterstützt. Lies vor der Installation die Sicherheits- und Vertriebshinweise.

## Warum dieses Projekt

Codex verwendet normalerweise nur eine native Anmeldung. Die App speichert mehrere eigene Konten in
einem verschlüsselten lokalen Tresor und ergänzt eine reversible Integration. Du kannst manuell
wechseln oder den lokalen Router für neue Arbeit ein kompatibles Konto auswählen lassen.
Geeignete Sitzungskonten werden bevorzugt; Fortsetzungen, die auf eine kontoeigene Antwortbindung
angewiesen sind, benötigen das verifizierte zugehörige Konto.

## Funktionen

- **Konten:** Browser-OAuth, expliziter Import von `auth.json` und Sub2API-OAuth, verschlüsselte
  lokale Ablage, nach Workspace getrennte Konten, erneute Anmeldung, Aktivieren/Deaktivieren,
  Token-Aktualisierung und sichere Rotation.
- **Quoten:** vom Anbieter gemeldete Fenster, darunter fünfstündige und wöchentliche, soweit verfügbar,
  Countdown, Tarif und verbleibende Laufzeit,
  Reset-Guthaben, Pool-Summe, Kontozustand und Sortierung.
- **Zwei Modi:** Automatisches Umschalten über den verwalteten Loopback-Router oder Native manual mit
  sicherem Credential-Wechsel und Codex-Neustart.
- **Routing:** bis zur Nichtverfügbarkeit, höchster bestätigter Kontostand, gleichmäßige Verteilung,
  kompatible Konten, Free zuerst mit bezahltem Fallback, Pools nur für bezahlte oder Free-Konten,
  Auswahlliste, P1–P5-Prioritäten und Modellzugriffsprüfung.
- **Recovery:** begrenzte Versuche pro Anfrage und Konto, einstellbare Basisintervalle, Quoten-Cooldown, Modellprüfung,
  Sitzungsbindung und kein Replay nach sichtbarer Ausgabe oder einem Tool-Nebeneffekt.
- **Nutzung:** Kontoaktivität für alle gespeicherten Konten sowie lokale Routerdaten zu Anfragen,
  Failover, Kontowechsel und Input-, Cached-Input-, Output- und Reasoning-Tokens.
- **Codex-Versionen:** verfügbare aktuelle und frühere offizielle Versionen, installierte Version und Download-Links.
- **Speicherbereinigung:** lokale Historie prüfen, aktive Chats schützen, geprüfte Recovery-Snapshots
  erstellen und ausgewählte Subagent- oder Archiv-Sitzungen entfernen.
- **Diagnose:** optionale detaillierte Logs, bereinigte Exporte, Routerstatus, Tray-Menü, lokale
  Benachrichtigungen, Autostart, manuelle Update-Prüfung und `codex-routerctl`.
- **HTTP-Routing als Standard:** Der Standardmodus nutzt HTTP Responses und Hintergrund-Quotenprüfungen;
  der Kompatibilitätsmodus nutzt weiterhin HTTP, aber ohne Hintergrundprüfungen.
- **Sprachen:** English, русский, 简体中文, español, Deutsch, français, português (Brasil), हिन्दी, 日本語 und 한국어.

## Download und Installation

Öffne die [letzte Version](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest), lade die passende Datei herunter und prüfe vor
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

Deinstallation unter Beibehaltung lokaler Daten:

```sh
brew uninstall --cask codex-multi-account-auto-switcher
```

Trenne vor der Deinstallation die Integration. Füge `--zap` nur hinzu, wenn du Tresor, Einstellungen,
Logs und standardmäßige Wiederherstellungsdaten absichtlich dauerhaft löschen möchtest; bewahre
benötigte Backups. Sichere Entfernung erklärt das [Benutzerhandbuch](../guides/de.md).

Homebrew stellt außerdem `codex-routerctl` bereit. Das Cask entfernt nur das Quarantäne-Attribut der
installierten App; es erzeugt keine vertrauenswürdige Signatur.

### Signatur und erster Start

Releases haben kein vertrauenswürdiges Publisher-Zertifikat und sind nicht notarisiert. macOS-Bundles
tragen nur eine Ad-hoc-Integritätssignatur. Prüfe zuerst die Checksums; macOS kann Gatekeeper und
Windows SmartScreen anzeigen. Die vollständigen Schritte stehen in [Installation (English)](../installation.md).

## Erste Schritte

1. Starte **Codex Multi-Account Auto-Switcher**.
2. Öffne **Dashboard → Add account** und schließe die Autorisierung im Browser ab.
3. Füge weitere eigene Konten hinzu oder importiere `auth.json` ausdrücklich.
4. Aktualisiere die Quoten und wähle den gewünschten Pool.
5. Öffne **Integration** und wähle **Automatic switching** oder **Native manual**.
6. Starte Codex und lasse Switcher im Tray laufen.

Für ein einzelnes Konto nutzt du **Use only this account** im Dashboard. In Native manual ändert
**Use and restart Codex** das Credential bei angehaltenem Codex. Der Moduswechsel ist reversibel und
bewahrt andere Codex-Einstellungen. Beende oder pausiere wichtige Aufgaben vor einem Neustart:
Ist Codex Teil von ChatGPT, kann die gesamte ChatGPT-Anwendung geschlossen werden. Puffer für das
Oberflächenkonto, Token-Konflikte und Wiederherstellung erklärt das [Benutzerhandbuch](../guides/de.md).

## So funktioniert automatisches Umschalten

- **Bis zur Nichtverfügbarkeit verwenden** hält ein gesundes Konto, bis der Anbieter einen Quoten- oder Rate-Limit-Fehler bestätigt.
- **Höchstes bestätigtes Restkontingent** wählt das kompatible Konto mit der höchsten bestätigten Kapazität; bei verschiedenen Fenstern gewinnt der niedrigere bekannte Prozentwert.
- **Gleichmäßig verteilen** verteilt neue Sitzungen auf geeignete Konten.
- **Compatible accounts**, **Free accounts first, paid fallback**, **Paid accounts only**, **Free
  accounts only** und **Selected accounts** definieren den Pool; unbekannte Tarife werden nicht geraten.
- Konten werden zusätzlich zu ihrer E-Mail nach Workspace bzw. Berechtigungsumfang getrennt. Ein
  persönliches Plus-Konto und ein Team- oder Bildungskonto derselben E-Mail können daher eigene
  Quoten und Prioritäten haben.
- Jedes Konto hat eine Routing-Priorität von **P1** bis **P5**. Das automatische Routing verwendet
  zuerst die höchste aktuell nutzbare Prioritätsstufe und wendet darin die gewählte Strategie an.
  Ein nicht verfügbares Konto mit hoher Priorität blockiert niedrigere Stufen nicht.
- Das ausgewählte Modell wird nicht stillschweigend geändert. Bei aktivierter Prüfung muss das Konto genau dieses Modell anbieten.
- Ein angenommenes Sitzungskonto wird bevorzugt, solange es geeignet ist; ungebundene Anfragen folgen
  ansonsten den aktuellen Routingregeln. Fortsetzungen mit `previous_response_id` benötigen ein
  verifiziertes zugehöriges Konto; nur nachweislich sichere Wiederherstellung aus vollständigen Eingaben
  darf eine veraltete Bindung entfernen.

Modelle stammen aus dem aktuellen Codex-Katalog jedes Kontos. Ist die Erkennung nicht verfügbar,
greift die Auswahl auf Codex' lokalen Cache und danach auf eine mitgelieferte Ersatzliste mit
GPT-6.1 Sol zurück. Ersatzeinträge beweisen keinen Kontozugriff und ersetzen nicht das konfigurierte
Modell. Der GPT-6.1-Sol-Ersatz nutzt Clientmetadaten der Codex CLI 0.159.2, nicht Kontextlimits der
öffentlichen API.

Die Wiederherstellung ist begrenzt: standardmäßig 100 Versuche pro Anfrage, 5 pro Konto, 8 Stunden
und ein Basisintervall von 5 Sekunden; einstellbar bis 5.000 Versuche, 10 in Folge pro Konto, ein kürzeres Wiederherstellungsfenster und
1–15 Sekunden Basisintervall. Einige Wiederholungswege variieren die Pause leicht. Ein begrenztes
`Retry-After` des Anbieters kann eine einzelne Pause verlängern, aber nicht die Gesamtfrist aufheben.
Netzwerkfehler, Timeout, 5xx und Capacity werden wiederholt. Bestätigt ungültige Credentials,
erschöpfte Quoten und nicht unterstützte Modelle schließen das Konto aus. Unterstützte 401-Pfade
können einmalig den Token erneuern und sicher mit einem neuen Token wiederholen, aber nur wenn
Switcher die Rotation verwaltet. Native, von Codex verwaltete Tokens erneuert Switcher so nicht.
Nach sichtbarer Ausgabe oder einem Tool-Ereignis wird die Anfrage nicht auf einem anderen Konto wiederholt.
Lange Wiederherstellung benötigt die ursprüngliche Verbindung: Abbruch, Trennung oder Neustart beendet sie.
Abgeschlossene Schritte werden nicht fortgesetzt. Siehe [Wiederherstellungseinstellungen (English)](../getting-started.md#priorities-ownership-and-recovery).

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
ein geprüfter Snapshot erstellt werden. Falls die Oberfläche nicht startet, beginne mit den
schreibgeschützten Prüfungen `codex-routerctl status` und `codex-routerctl doctor`. Führe
`codex-routerctl disconnect` nur aus, wenn du die Integration bewusst trennen willst, nachdem
ChatGPT/Codex und sämtliche Codex-CLI-Prozesse vollständig beendet wurden, in einem separaten Terminal
außerhalb von ChatGPT/Codex. Siehe [Deinstallation und Wiederherstellung (English)](../uninstall-and-recovery.md).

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

Lies [Datenschutz (English)](../../PRIVACY.md) und [Sicherheit (English)](../../SECURITY.md), bevor du echte Konten
verwendest. Die wesentlichen Regeln stehen auch im [deutschen Benutzerhandbuch](../guides/de.md).

## Unterstützte Plattformen

- macOS 26 Tahoe: Apple Silicon und Intel
- Windows 11: x64
- Eine aktuelle, vom Betriebssystem unterstützte Codex-Version

Linux und Windows arm64 gehören nicht zu Version 1. Die Kompatibilität einzelner Codex-Builds steht in den Release Notes.

## Dokumentation

- [Benutzerhandbuch: Konten, Kontingente, Datenschutz und sichere Wiederherstellung](../guides/de.md)
- [Installation und Prüfsummen (English)](../installation.md)
- [Erste Schritte (English)](../getting-started.md)
- [Manuelle Updates (English)](../updates.md)
- [Codex-Speicherbereinigung (English)](../storage-cleanup.md)
- [Deinstallation und Wiederherstellung (English)](../uninstall-and-recovery.md)
- [Entwicklungsdiagnose (English)](../development-diagnostics.md)
- [Mitwirken (English)](../../CONTRIBUTING.md)
- [Changelog (English)](../../CHANGELOG.md)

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

Packaging, Smoke-Tests, Diagnose und Releases sind in [CONTRIBUTING.md (English)](../../CONTRIBUTING.md) beschrieben.

## Lizenz und Nichtzugehörigkeit

Dieses Projekt steht unter der [GNU GPL v3 oder höher](../../LICENSE). Codex, ChatGPT und OpenAI sind Marken ihrer
jeweiligen Eigentümer. Das Projekt ist nicht mit OpenAI verbunden, wird von OpenAI nicht empfohlen
und nicht unterstützt.
