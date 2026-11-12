# Benutzerhandbuch für Codex Switcher

Handbücher: [English](en.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

Projekt-READMEs: [English](../../README.md) · [Русский](../../README.ru.md) · [简体中文](../../README.zh-Hans.md) · [Español](../../README.es.md) · [Deutsch](../../README.de.md) · [Français](../../README.fr.md) · [Português (Brasil)](../../README.pt-BR.md) · [हिन्दी](../../README.hi.md) · [日本語](../../README.ja.md) · [한국어](../../README.ko.md)

Codex Multi-Account Auto-Switcher verwaltet Konten lokal und leitet Codex-Anfragen unter
Berücksichtigung ihrer Kontingente weiter. Verwende eigene Konten, wechsle ausdrücklich zwischen
ihnen oder leite neue Arbeit über einen kompatiblen Pool. Das Projekt ist unabhängig von OpenAI.
Es umgeht keine Limits, gewährt keinen Modellzugriff und führt Modelle nicht offline aus.

## Installation und Überprüfung des Downloads

Installiere zuerst eine unterstützte ChatGPT/Codex-Anwendung und die Codex CLI. Lade Switcher
zusammen mit `SHA256SUMS.txt` von der Release-Seite im [Projekt-README](../../README.de.md).
Version 1 richtet sich an macOS 26 Tahoe und Windows 11 x64; beachte die Kompatibilitätshinweise
des jeweiligen Releases.

| Computer              | Download                                                            |
| --------------------- | ------------------------------------------------------------------- |
| Mac mit Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| Mac mit Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows x64           | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

Berechne den SHA-256-Wert der Datei und vergleiche ihn mit ihrem Eintrag in `SHA256SUMS.txt`.
Ersetze `<version>` und auf dem Mac bei Bedarf die Architektur:

```sh
shasum -a 256 "codex-multi-account-auto-switcher-<version>-macos-arm64.dmg"
```

```powershell
Get-FileHash ".\codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe" -Algorithm SHA256
```

macOS-Bundles tragen nur eine Ad-hoc-Integritätssignatur, keine vertrauenswürdige Herausgebersignatur
oder Notarisierung. Windows-Installer sind unsigniert. Kopiere nach der Prüfung die Mac-Anwendung
nach `/Applications` oder starte den Windows-Installer. Bei einer Sperre helfen die gezielten
Gatekeeper- oder SmartScreen-Schritte in der [englischen Installationsreferenz](../installation.md).
Deaktiviere den Systemschutz nicht global.

Füge für Homebrew den auf der Release-Seite genannten Tap hinzu und führe dann aus:

```sh
brew install --cask codex-multi-account-auto-switcher
```

Das Cask entfernt die Quarantäne nur vom installierten Bundle. Es erzeugt keine vertrauenswürdige Signatur.

Unter Windows benötigen sowohl der native manuelle Kontowechsel als auch die Oberflächenanmeldung
im automatischen Modus folgende Einstellung in `%USERPROFILE%\.codex\config.toml`:

```toml
cli_auth_credentials_store = "file"
```

Bewahre andere Einstellungen und vermeide doppelte Zuweisungen. Speichere die Datei und starte
ChatGPT/Codex neu, sobald keine wichtige Aufgabe mehr läuft. Nicht unterstützte Anmeldedaten im
Systemschlüsselbund werden nicht stillschweigend ersetzt.

## Konten hinzufügen und einen Modus wählen

Öffne **Dashboard → Konto hinzufügen**, autorisiere dich im Systembrowser und kehre zu Switcher
zurück. Browser-OAuth speichert Sitzungsdaten in einem verschlüsselten lokalen Tresor; Switcher
ist kein Passwort- oder Zwei-Faktor-Code-Manager. **Anmeldedatei importieren** übernimmt ausdrücklich
eine vorhandene Anmeldedatei. Halte sie vertraulich. Nutze bei Bedarf **Testen**, **Kontingent
aktualisieren** oder **Erneut authentifizieren**. Konten mit gleicher E-Mail-Adresse können getrennt
bleiben, wenn Arbeitsbereich oder Berechtigungen unterschiedlich sind. Unter **Einstellungen → Sprache**
wählst du die Sprache; **Systemstandard** folgt dem Betriebssystem.

In der **Codex-Integration** stehen zwei Modi bereit:

- **Nativ manuell:** Wähle ein Konto und **Verwenden und Codex neu starten**. Switcher ändert die
  native Anmeldung bei angehaltenem Codex und behält einen verschlüsselten Rücksetzungswert.
- **Automatischer Wechsel:** Prüfe Bestätigung, Hinweis zur Chatsichtbarkeit und Pooleinstellungen und bestätige
  **Automatisches Umschalten aktivieren und Codex neu starten**. Ein bloßer Tabwechsel ändert nichts.
  Warte auf **Verbunden und fehlerfrei** und lasse Switcher laufen; das Schließen des Fensters
  lässt die Anwendung im Infobereich aktiv.

Ein Neustart kann die gesamte ChatGPT-Desktop-Anwendung schließen, wenn Codex darin läuft. Beende
oder pausiere wichtige Aufgaben vor Kontowechseln, Bereinigung, Wiederherstellung oder Neustarts.
Bei uneindeutiger Erkennung folge der angezeigten Anleitung zum manuellen Neustart; gehe nicht
davon aus, dass eine andere Anwendung beendet wurde. Beim Wechsel von Nativ manuell zum automatischen
Modus bleibt die Sichtbarkeit bestehender Chats bei Bedarf automatisch erhalten; die Bestätigung
zeigt einen Hinweis, keine Checkbox zum Abschalten. Der separate Bildschirm für die erste Verbindung
kann eine Option zur Chatsichtbarkeit anzeigen. Falls sie erscheint, lass sie eingeschaltet, sofern
du ihre Warnung nicht verstehst. Änderungen am Verlauf betreffen Anbietermetadaten, nicht Chatinhalte,
und werden durch einen geprüften Wiederherstellungssnapshot abgesichert.

Bei einem Konflikt nach direkter Anmeldung in Codex bietet der native manuelle Modus **Codex-Anmeldung
verwenden**, um die Sitzung ohne Neustart anzunehmen, oder **Gespeicherte Anmeldung wiederherstellen
und Codex neu starten**. Ändert sich eine Sitzung, aktualisiere den Status vor einer neuen Entscheidung.
Unerwartete Anmeldeänderungen im automatischen Modus werden blockiert, nicht stillschweigend übernommen.
Beachte Grund und Fortschrittsanzeige, wenn Token-Aktualisierungen oder Wiederherstellung die
Bedienelemente vorübergehend sperren. **Aus Codex importieren** übernimmt ausdrücklich eine bislang
nicht verwaltete native Anmeldung.

## Automatisches Routing verstehen

**Bis zur Nichtverfügbarkeit verwenden** behält ein gesundes Konto; **Höchstes bestätigtes
Restkontingent** wählt die stärkste bestätigte Kapazität; **Gleichmäßig verteilen** wechselt für neue
Arbeit zwischen Konten. Wähle kompatible, ausschließlich bezahlte, ausschließlich kostenlose,
kostenlose mit bezahltem Rückfall oder ausdrücklich ausgewählte Konten. Unbekannte Tarife werden
nicht geraten. Lass **Bestätigten Modellzugriff verlangen** aktiv: Das Konto muss genau dieses
Modell anbieten. Ein Eintrag im Ersatzkatalog beweist keinen Zugriff. Switcher ändert Modelle niemals
stillschweigend.

P1–P5 wählen zuerst die höchste nutzbare Prioritätsstufe, danach die Strategie innerhalb dieser Stufe.
**Nur dieses Konto verwenden** ist eine bewusste Sperre: Ein nicht verfügbares festgelegtes Konto
löst keinen unbemerkten Wechsel aus. Stelle die automatische Auswahl wieder her, um die Sperre
zu lösen. Das Konto einer angenommenen Sitzung wird bevorzugt, solange es geeignet ist; Anfragen
ohne Bindung folgen ansonsten den aktuellen Routingregeln. Eine Fortsetzung, die auf
`previous_response_id` angewiesen ist, verlangt das verifizierte zugehörige Konto. Ist die Zuordnung
unbekannt oder widersprüchlich, wird die Anfrage abgelehnt. Eine veraltete Bindung darf nur entfernt
werden, wenn vollständige Eingaben eine sichere Wiederherstellung ohne diese Bindung erlauben.

Der automatische Modus benötigt außerdem ein echtes natives **Oberflächenkonto**, etwa für Diktat.
Sein Profil muss nicht dem gerouteten Konto entsprechen. Bevorzugt werden ein bestätigter
Kontingentpuffer, danach ein bezahltes Konto innerhalb einer vergleichbaren Pufferstufe und eine
niedrigere Nutzerpriorität. Für neue Arbeit ohne Eigentümer wird dieses Konto nach anderen geeigneten
Konten verwendet; feste Zuordnungen und notwendige Eigentümerschaft gehen vor. Bei mehreren
Poolkonten sperrt ein frisch bestätigter Rest von 10% oder weniger diesen letzten Rückfall, um
Oberflächenkapazität zu bewahren. Ein einzelnes Konto wird normal verwendet; seine Erschöpfung kann
aber weiterhin die native 0%-Sperre von Codex auslösen. Der Puffer garantiert weder Sprachzugriff
noch unterbrechungsfreies Arbeiten. Switcher ersetzt die native Anmeldung nicht während des Betriebs.

Wiederherstellung ist begrenzt: Standardwerte sind 100 Versuche je Anfrage, 5 je Konto, ein Fenster
von 8 Stunden und ein Basisintervall von 5 Sekunden. Einstellungen können diese Grenzen ändern.
Einige Wiederholungswege variieren die Pause leicht; ein begrenztes `Retry-After` des Anbieters kann
sie verlängern, aber nicht die Gesamtfrist aufheben. Bestätigt ungültige Credentials schließen das
Konto aus. Unterstützte 401-Pfade können einmalig den Token erneuern und sicher mit einem neuen
Token wiederholen, aber nur wenn Switcher die Rotation verwaltet. Native, von Codex verwaltete
Tokens erneuert Switcher so nicht. Sichere Anfragen können vor der Ausgabe vorübergehende Fehler
überstehen oder ein anderes geeignetes Konto nutzen. Nach sichtbarer Ausgabe,
einem möglichen Tool-Nebeneffekt oder bei unsicherer Zuordnung beziehungsweise Wiederherstellung
wird kontoübergreifendes Wiederholen abgelehnt. Beginne lieber einen neuen Chat, statt die Fortsetzung
auf ein anderes Konto zu erzwingen. Siehe die [englische Routingreferenz](../getting-started.md).

Lass für lange Störungen **8h** eingestellt und wähle genügend Versuche (etwa **3.000** bei **10s**);
die Einstellungen erlauben bis zu **5.000**. Anbieterwartezeiten und Abkühlphasen können das
Intervall verlängern. Dies gilt nur für die ursprüngliche verbundene Anfrage: Abbruch, Trennung
oder Neustart beendet die Wiederherstellung; abgeschlossene Schritte werden nicht fortgesetzt.

## Kontingente und Zurücksetzungen ablesen

Bei aktivierten Kontingentprüfungen werden aktive, einsatzfähige Konten beim Zurückkehren zum
Switcher-Fenster von jeder Ansicht aus geprüft. Prüfungen der letzten 60 Sekunden werden
wiederverwendet; Wartezeiten nach Fehlern bleiben gültig. Ein kompaktes Symbol zeigt veraltete
Daten oder wartende/laufende Prüfungen. Mit Mauszeiger oder Tastaturfokus auf dem Kontingent
erscheinen Datenzeitpunkt, Status und frühester Hintergrundprüfzeitpunkt. Das ist keine Zusage
für Abschluss oder neues Kontingent. Konten mit Handlungsbedarf werden durch Fokus nicht freigegeben.

Der Anbieter bestimmt die Kontingentfenster; nicht jeder Tarif hat dieselben fünfstündigen,
wöchentlichen oder anderen Fenster. Das Routing verwendet den restriktivsten bekannten Restwert.
Tarifbezeichnungen und Modellzugriff sind getrennte Nachweise, keine aus dem Abonnementnamen
abgeleiteten Zusagen.

Aktualisiere veraltete Beobachtungen, bevor du dich darauf verlässt. Fehlende Werte sind unbekannt,
nicht null. Die Prozentwerte des automatischen **Pools** sind addierte Kontingentäquivalente:
200% entsprechen zwei vollständigen Kontingenten im gewählten Pool, nicht 200% auf einem Konto.
Wartezeiten und Kontingent-Zurücksetzungen können ein Konto vorübergehend ausschließen; bestätigte
aktuelle Verfügbarkeit macht es wieder geeignet.

**Einstellungen → Pool-Limits in ChatGPT anzeigen** ist standardmäßig eingeschaltet. Im
automatischen Modus ergänzt dies eine Zeile mit zusammengefassten Pool-Limits über einen separaten
Loopback-DevTools-Port ohne zusätzliche Authentifizierung. Loopback authentifiziert nicht den
Betriebssystemnutzer: Andere lokale Prozesse können sich mit diesem Port verbinden. Er bietet
weitergehenden Debugging-Zugriff, nicht nur Zugriff auf die Zeile. Ausschalten entfernt die Zeile
und beendet ihre Aktualisierung; ein bereits geöffneter Port schließt erst nach einem ChatGPT-Neustart
ohne Debugging-Flags. Beende oder pausiere wichtige Aufgaben, bevor du ChatGPT mit ausgeschalteter
Einstellung sicher über Switcher neu startest; dabei kann die gesamte ChatGPT-Anwendung schließen.
Routing, natives Audio/Diktat und die Kontingentanzeige in Switcher bleiben unverändert.

Verfügbare Zurücksetzungen sind nicht dasselbe wie der normale Countdown bis zum nächsten Fenster.
Die Detailansicht der Zurücksetzung zeigt Ablaufdatum und Uhrzeit; bei mehreren gibt es ein
Zählerabzeichen und eine Liste der Fristen. Ein Ablauf innerhalb der nächsten 24 Stunden erhält
einen kleinen Feuerindikator. Fehlende Ablaufdaten sind ausdrücklich unbekannt. Das Ansehen
verbraucht nichts. **Limit zurücksetzen** verlangt Bestätigung und verbraucht eine begrenzt verfügbare
Zurücksetzung des Anbieters; Switcher verwendet sie nicht automatisch.

## Nutzung und Speicher prüfen

**Nutzung** unterscheidet zwei Quellen:

- **Alle Konten:** vom Anbieter gemeldete Kontoaktivität, verfügbar in beiden Modi. Sie kann
  verspätet oder teilweise nicht verfügbar sein; fehlende Daten werden nicht durch null ersetzt.
- **Lokaler Routingverlauf:** gespeicherte automatische Anfragen, Kontowechsel bei Fehlern,
  aktive Kontowechsel, Modell- und Tagesaufschlüsselungen sowie Eingabe-, gecachte Eingabe-, Ausgabe-
  und Reasoning-Tokens. Der native manuelle Modus pausiert nur diese Detailsammlung; frühere
  automatische Daten bleiben sichtbar.

Das lokale Verlaufsbudget beträgt standardmäßig 100 MiB und lässt sich unter **Einstellungen →
Speicher für den Nutzungsverlauf** ändern. Zuerst werden die ältesten abgeschlossenen Gruppen entfernt.
**Statistik löschen** entfernt lokale Routing- und Tokendaten, nicht Anbieteraktivität, Konten,
Anmeldedaten, Kontingente, Chats oder Wiederherstellungssnapshots.

Analysiere im **Speicher**, bevor du löschst. Aktive Hauptchats und unbekannte Datensätze sind geschützt.
Probiere die Bereinigung zuerst mit entbehrlichen archivierten Chats oder Subagenten aus; das Löschen
eines archivierten Elternchats entfernt auch seine Nachkommen. Lass **Wiederherstellungssnapshot
erstellen** aktiv, prüfe die genaue Vorschau und bestätige **Bereinigen und Codex neu starten**.

Ein Snapshot auf demselben Datenträger kann den Speicherplatz bis zu seiner Löschung weiter belegen.
**Ohne Snapshot löschen** verlangt eine zusätzliche Bestätigung und lässt sich durch Switcher nicht
rückgängig machen. Ein geprüfter Bereinigungssnapshot wird mit Codex-Neustart wiederhergestellt;
abweichende Chatdateien werden nicht überschrieben. Ein Historien-Rollback ist ein anderer Vorgang:
Eine exakte Wiederherstellung der Integrationshistorie kann Chats ersetzen, die nach dem Backup
hinzukamen. Verwechsle diese Wege nicht. Aktive Integrations-Recovery-Dateien bleiben geschützt;
externe Bereinigungssnapshots überstehen die Deinstallation. Siehe die
[englische Speicherbereinigungsreferenz](../storage-cleanup.md) und
[englische Wiederherstellungsreferenz](../uninstall-and-recovery.md).

## Aktualisieren, trennen oder deinstallieren

**Einstellungen → Updates → Prüfen** prüft Releases; Switcher lädt und installiert niemals automatisch
Upgrades. Beende Aufgaben mit Routerzugriff, beende Switcher, prüfe die neue Datei und ersetze die
Anwendung oder starte ihren Installer. Bei Homebrew folgen auf `brew update` der Befehl
`brew upgrade --cask codex-multi-account-auto-switcher`. Normale Upgrades bewahren lokale Daten.
Ein Downgrade ist nur sinnvoll, wenn die Release Notes Datenbankkompatibilität bestätigen. Lösche
keine Daten, um eine Warnung vor einem neueren Schema zu umgehen. Siehe
[manuelle Updates auf Englisch](../updates.md).

Wähle vor der Deinstallation **Codex-Integration → Trennen und wiederherstellen** oder gegebenenfalls
**Ursprüngliche Konfiguration und Chats wiederherstellen** und warte auf **Nicht verbunden**.
Der abgesicherte Ablauf stellt die geschützte native Ausgangsanmeldung und die Anbindung wieder her;
aktualisierte Tokens müssen nicht dieselben Bytes wie zuvor haben. Der spätere Wechsel in den
automatischen Modus kann ein anderes Oberflächenkonto installieren. Startet die Oberfläche nicht,
beginne mit der Wiederherstellungsreferenz und den nur lesenden Befehlen `codex-routerctl status` /
`codex-routerctl doctor`. Schließe Codex und seine CLI vollständig vor verändernden Befehlen.

Eine normale Deinstallation bewahrt Anwendungsdaten. Homebrew `--zap` oder das separate Löschen des
Datenverzeichnisses entfernt Tresor, Einstellungen, Logs, Verlauf und Standardsnapshots dauerhaft.
Trenne zuerst die Integration und bewahre benötigte Backups. Lösche keine Codex-Datenbanken oder
Sitzungsdateien, um Verbindungsprobleme zu lösen.

## Datenschutz und sichere Unterstützung

Lokales Routing ist keine Offline-Inferenz: Modellanfragen gehen weiterhin an den Anbieter.
OAuth und Token-Aktualisierung nutzen `auth.openai.com`, Anfragen und Kontingentprüfungen `chatgpt.com`.
Manuelle Release-Prüfungen kontaktieren das konfigurierte GitHub-Repository. Codex-Versions- und
Release-Historienprüfungen lesen Metadaten von `persistent.oaistatic.com`. Auf Wunsch öffnen sich
Anbieter-Downloadlinks einschließlich Microsoft Store im Standardbrowser; sie sind von Switchers
eigener Updatequelle getrennt. Router und OAuth-Rückruf lauschen nur auf Loopback. Es gibt keine
Analyse, Telemetrie-Endpunkte, Cloud-Datenbank oder automatische Absturzübermittlung.

Lokaler Tresor und native Rücksetzungsdaten sind durch das Betriebssystem verschlüsselt. Der
Nutzungsverlauf speichert keine Prompts oder Antworten, das Routing verarbeitet jedoch vollständige
Anfragekörper. Große Körper können in privaten temporären Betriebssystemdateien mit Prompts oder
Anhängen liegen. Nach Abschluss, Abbruch oder Fehler wird ihre Bereinigung versucht; Abstürze oder
Dateisystemfehler können Dateien zurücklassen. Wiederherstellungssnapshots enthalten die ausgewählten
Gesprächsdateien. Logs und Exporte entfernen Geheimnisse; prüfe Diagnosepakete vor dem Teilen.
Halte Backups vertraulich und lösche nicht den schützenden Schlüsselbund-Eintrag des Tresors,
um eine Zugriffsabfrage zu beseitigen.

Weitere Einzelheiten stehen in [Datenschutz auf Englisch](../../PRIVACY.md) und
[Sicherheit auf Englisch](../../SECURITY.md). Melde Sicherheitslücken über den privaten Sicherheitskanal
des Repositorys, niemals mit Tokens, privaten Chats oder unbereinigter Diagnose in öffentlichen Issues.
Falls privates Melden nicht verfügbar ist, nutze den sicheren Ersatzkontakt der Sicherheitsrichtlinie.
Dieses Community-Projekt ist weder mit OpenAI verbunden noch von OpenAI empfohlen oder unterstützt.
