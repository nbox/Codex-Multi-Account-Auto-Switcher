[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

Nutze deine ChatGPT-Konten gemeinsam in Codex auf macOS und Windows. Switcher zeigt die Limits pro Konto, wählt für neue Aufgaben ein passendes Konto und wiederholt Anfragen nach vorübergehenden Fehlern. Du arbeitest weiter in der gewohnten Codex-App.

**[Switcher herunterladen](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![Übersicht mit Beispielkonten und Limits](../assets/screenshots/dashboard.png)

## Was du mit Switcher machen kannst

- **Konten automatisch oder manuell wechseln.** Lege Prioritäten fest oder wähle ein Konto für Codex oder nur für neue Chats.
- **Limits im Blick behalten.** Sieh den Rest und den nächsten Reset je Konto. Wenn OpenAI dir einen Reset gutschreibt, kannst du ihn im Kontomenü einlösen.
- **Konten hinzufügen.** Melde dich im Browser an oder importiere eine vorhandene `auth.json`.
- **Speicherplatz freigeben.** Entferne abgeschlossene Subagent-Sitzungen und alten Plugin-Katalog-Cache. Nicht archivierte Hauptchats bleiben erhalten.
- **Offizielle Codex-Versionen finden.** Die App zeigt deine installierte Version und öffnet die offiziellen Downloads für deinen Computer.
- **Konten schnell finden.** Drücke unter Windows/Linux **Ctrl+F** oder unter macOS **Cmd+F**, um die aktuelle Seite zu durchsuchen. Mit Enter/Shift+Enter wechselst du zwischen Treffern, mit Esc schließt du die Suche.

## Download und Installation

Wähle auf der Release-Seite die DMG für Apple Silicon oder Intel (**macOS 26**) bzw. die EXE für **Windows 11 x64**. Ziehe Switcher unter macOS in **Programme** oder führe unter Windows die EXE aus. [Prüfsumme und Warnungen beim Start](../installation.md) (Englisch).

### Homebrew (macOS)

Wenn [Homebrew](https://brew.sh/) installiert ist, führe diesen Befehl im Terminal aus. Öffne Switcher anschließend unter **Programme**:

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## Erste Schritte

1. Installiere [Codex](https://openai.com/codex/) und melde dich an.
2. Öffne **Übersicht → Konto hinzufügen** in Switcher und melde dich im Browser an. Wiederhole den Schritt für weitere Konten.
3. Öffne **Codex-Integration**, bestätige die Änderung und klicke auf **Codex verbinden**. Falls Windows die Anmeldung per Datei erst einrichten muss, bestätige das Speichern und klicke auf **Einrichten und verbinden**. Pausiere laufende Aufgaben vor dem Neustart.
4. Sende in Codex eine Nachricht. Lass Switcher im Automatikmodus geöffnet. [Anleitung auf Deutsch](../guides/de.md).

## Lange Aufgaben weiterlaufen lassen

Bei einer überlasteten Modellauswahl, Serverfehlern wie HTTP 502/503/504 oder einer unterbrochenen Verbindung zu OpenAI wiederholt Switcher die Anfrage, solange noch keine Antwort oder Werkzeugaktion begonnen hat. Ist ein Limit erreicht, kann eine geeignete Anfrage auf ein anderes Konto wechseln oder bei aktiven Limitprüfungen auf einen bestätigten Reset warten.

Für die Nacht: Öffne **Übersicht → Auswahl konfigurieren → Zuverlässigkeit** und stelle **8 Stunden**, **3.000 Versuche pro Anfrage** und **10 Sekunden Pause** ein. Lass Codex und Switcher offen und verhindere den Ruhezustand.

<details>
<summary>Screenshots: Kontowahl und Einstellungen</summary>

![Einstellungen für automatische Kontowahl und Wiederholungen](../assets/screenshots/automatic-routing.png)

![Optionen für Sprache, Updates und Kompatibilität](../assets/screenshots/settings.png)

</details>

## Wenn Codex nicht antwortet

Starte Switcher und versuche es erneut. Wenn das nicht hilft, trenne die Integration, wähle ein Konto und starte Codex neu. [Hilfe für deine Installationsart](../uninstall-and-recovery.md) (Englisch).

<details>
<summary>Datenschutz und Sicherheit</summary>

Switcher verschlüsselt die Zugangsdaten in seinem Tresor und sammelt keine Telemetrie. Codex speichert seine eigene `auth.json` separat und unverschlüsselt. Gib sie nicht weiter.

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). Ein unabhängiges Projekt ohne Verbindung zu OpenAI.
