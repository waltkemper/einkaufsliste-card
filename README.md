# Einkaufsliste Card (Warengruppen + Barcode)

Eine Home-Assistant-Lovelace-Karte für die To-do-Einkaufsliste, sortiert nach
**Warengruppen in deiner Laufreihenfolge im Laden** – oben anfangen, nach unten
abhaken, kein Zurücklaufen. Mit Barcode-Scanner (Kamera **und** Bluetooth-
Fingerscanner), Produktbildern aus OpenFoodFacts und tippsicherem Abhaken.

> Idee & Konzept: **Walt** · Umsetzung: **Claude (Anthropic)** · Lizenz: **MIT**

<!-- Tipp: Hier später einen Screenshot/GIF einfügen -->
<!-- ![Screenshot](docs/screenshot.png) -->

## Funktionen

- **Warengruppen-Blöcke ohne Überschriften** – die Reihenfolge der Gruppen ist
  deine Laufreihenfolge im Laden. Erledigte Artikel sammeln sich unten.
- **Tippen = abhaken.** Das Abhaken führt nicht in den Editor (finger-freundlich).
- **Editor per Stift ✏️:** Name, Menge (−/+), Warengruppe.
- **Warengruppen verwalten ⚙️:** anlegen, umbenennen, Reihenfolge (↑/↓), löschen.
- **Suche 🔍:** Live-Treffer schon ab dem ersten Buchstaben, auch Wortteile
  („lakritz" findet „Lakritzschnecke"). Ergebnisse direkt zum Abhaken.
- **Barcode 📷:** Kamera (BarcodeDetector) **oder** Bluetooth-Fingerscanner.
  Reine Zahlen im Feld „Artikel oder Barcode" starten automatisch die Abfrage.
- **OpenFoodFacts:** Name + Produktbild beim Scan; Bild als Thumbnail in der Liste.

## Voraussetzungen

- Home Assistant mit einer To-do-Liste (Standard: `todo.einkaufsliste`, z. B. über
  die Integration **Local To-do** oder **Shopping List**).
- Für den Kamera-Scan: HTTPS-Zugriff auf Home Assistant (Kamera braucht einen
  „secure context"). Der Fingerscanner/das Eintippen funktioniert auch ohne.

## Installation

### HACS (empfohlen)

1. HACS → oben rechts ⋮ → **Custom repositories**.
2. `https://github.com/waltkemper/einkaufsliste-card` eintragen, Kategorie **Dashboard** (Lovelace).
3. „Einkaufsliste Card" installieren.
4. Browser hart neu laden (Strg+Umschalt+R).

### Manuell

1. `einkaufsliste-card.js` nach `/config/www/` kopieren.
2. Einstellungen → Dashboards → **Ressourcen** → hinzufügen:
   - URL: `/local/einkaufsliste-card.js`
   - Typ: **JavaScript-Modul**
3. Browser hart neu laden.

## Wichtig: Schreib-Dienst einrichten

Die To-do-Entität speichert pro Eintrag **nur Text** – kein Feld für Warengruppe
oder Bild. Diese Zusatzdaten liegen deshalb in `/config/www/einkaufsliste-meta.json`.
Damit die Karte diese Datei **zurückschreiben** kann (Warengruppen, Zuordnungen,
Bilder – haushaltsweit für alle Nutzer), braucht es einen kleinen Dienst.

In `configuration.yaml` ergänzen:

```yaml
shell_command:
  einkaufsliste_meta_save: 'sh -c "echo ''{{ b64 }}'' | base64 -d > /config/www/einkaufsliste-meta.json"'
```

Danach **einmal Home Assistant neu starten** (der `shell_command` wird erst dann
geladen; spätere Änderungen gehen per Entwicklerwerkzeuge → YAML → „Shell Command"
neu laden).

> Ohne diesen Dienst funktioniert die Karte trotzdem – nur bleiben Änderungen an
> Warengruppen/Zuordnungen/Bildern dann nicht über einen Neuladen hinaus erhalten.

## Karte hinzufügen

```yaml
type: custom:einkaufsliste-card
entity: todo.einkaufsliste
```

### Optionen

| Option | Standard | Beschreibung |
|---|---|---|
| `entity` | – (Pflicht) | Deine To-do-Liste, z. B. `todo.einkaufsliste` |
| `title` | `Einkaufsliste` | Überschrift der Karte |
| `meta_url` | `/local/einkaufsliste-meta.json` | Pfad zur Metadaten-Datei |

## Bedienung

- **Warengruppen** legst du über ⚙️ an und ordnest ihre Reihenfolge deiner
  Laufreihenfolge im Laden zu. Neue/unbekannte Artikel erscheinen zuerst im Block
  „❓ noch zuordnen"; einmal zuordnen, danach merkt sich die Karte die Gruppe.
- **Scannen:** Feld „Artikel oder Barcode" antippen und mit dem Fingerscanner
  scannen, oder 📷 für die Kamera. Gefundene Produkte kommen mit Name + Bild.
- **Bild fehlt?** Nicht jeder Barcode steht in OpenFoodFacts – dann Name selbst
  eintippen, der Artikel landet trotzdem auf der Liste.

## Metadaten-Datei (Struktur)

```json
{
  "version": 1,
  "groups": [ { "id": "obst_gemuese", "name": "Obst & Gemüse", "emoji": "🥦" } ],
  "assign": { "bananen": "obst_gemuese" },
  "images": { "nutella": "https://images.openfoodfacts.org/..." }
}
```

`assign` und `images` sind auf den bereinigten, kleingeschriebenen Artikelnamen
(ohne Mengen-Präfix und ohne Emoji) verschlüsselt.

## Non-Food (optional)

OpenFoodFacts deckt Lebensmittel ab. Für einzelne Non-Food-Artikel (Batterien
usw.) lassen sich die kostenlosen Schwester-Datenbanken **Open Products Facts**,
**Open Beauty Facts** und **Open Pet Food Facts** (gleiche API) als weitere
Abfragestufen ergänzen – die Abdeckung ist dort aber deutlich dünner.

## Danke

Produktdaten und -bilder stammen von [OpenFoodFacts](https://openfoodfacts.org)
und stehen unter der Open Database License (ODbL). Danke an die Community!

## Lizenz

MIT – siehe [LICENSE](LICENSE).
