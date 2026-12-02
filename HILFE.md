# 📖 PureCloud — Benutzerhandbuch & Hilfe

Willkommen bei **PureCloud**! Dieses Handbuch bietet Ihnen und Ihren Nutzern eine vollständige Übersicht über alle Funktionen, praktische Tipps, Tastatur-Shortcuts und Schritt-für-Schritt-Anleitungen.

---

## 📑 Inhaltsverzeichnis
1. [📝 Weboffice (Word, Excel, PowerPoint)](#1--weboffice-word-excel-powerpoint)
2. [📁 Dateiverwaltung & Navigation](#2--dateiverwaltung--navigation)
3. [🔗 Freigaben & Zusammenarbeit mit Gästen](#3--freigaben--zusammenarbeit-mit-gästen)
4. [🔒 Tresor & Zero-Knowledge-Verschlüsselung](#4--tresor--zero-knowledge-verschlüsselung)
5. [🛡️ Zwei-Faktor-Authentifizierung (2FA) & Sicherheit](#5--zwei-faktor-authentifizierung-2fa--sicherheit)
6. [📡 Netzlaufwerk (WebDAV) auf PC & Smartphone einbinden](#6--netzlaufwerk-webdav-auf-pc--smartphone-einbinden)
7. [⌨️ Tastatur-Kurzbefehle & Gesten](#7--tastatur-kurzbefehle--gesten)
8. [🕒 Versionierung & Rückgängig-Verlauf](#8--versionierung--rückgängig-verlauf)
9. [⚙️ Verwaltung & Administrator-Funktionen](#9--verwaltung--administrator-funktionen)

---

## 1. 📝 Weboffice (Word, Excel, PowerPoint)

Mit dem integrierten Weboffice (OnlyOffice) können Sie Office-Dokumente direkt im Browser ansehen, erstellen und gleichzeitig mit anderen in Echtzeit bearbeiten – ohne dass Microsoft Office lokal installiert sein muss.

### Unterstützte Dateiformate
* **Texte / Word:** `.docx`, `.doc`, `.odt`, `.rtf`, `.txt`
* **Tabellen / Excel:** `.xlsx`, `.xls`, `.ods`, `.csv`
* **Präsentationen / PowerPoint:** `.pptx`, `.ppt`, `.odp`

### Neues Dokument anlegen
1. Klicken Sie in der oberen Leiste auf **`➕ Neu`** (oder führen Sie einen Rechtsklick auf den Hintergrund aus).
2. Wählen Sie:
   * 📘 **Neues Word-Dokument**
   * 📗 **Neue Excel-Tabelle**
   * 📙 **Neue Präsentation**
3. Geben Sie den gewünschten Namen ein. Das Dokument wird sofort erstellt und im Weboffice geöffnet.

### Dokumente öffnen & bearbeiten
* **1-Klick im Vollbild:** Ein Klick auf ein Office-Dokument öffnet dieses automatisch in einem neuen, übersichtlichen Vollbild-Browser-Tab.
* **Alternativ über Kontextmenü:** Rechtsklick auf die Datei ➔ **`📝 Im Weboffice bearbeiten`**.

### 👥 Echtzeit-Kollaboration (Simultanes Bearbeiten)
* **Gleichzeitig am selben Dokument:** Mehrere Benutzer (oder eingeladene Gäste) können dasselbe Dokument zeitgleich bearbeiten.
* **Farbige Cursor:** Jeder Bearbeiter erhält automatisch eine eigene Farbe und Namensfahne. Änderungen der anderen Personen erscheinen verzögerungsfrei im Subsekunden-Takt.

### 💾 Automatisches Speichern & Zwischenspeichern
* **Kontinuierlich gesichert:** Jedes getippte Zeichen wird sofort im Cache des Document Servers gesichert.
* **Automatisches Zurückschreiben:** Sobald alle Bearbeiter das Dokument schließen, wird die fertige Datei automatisch in PureCloud gespeichert.
* **Zwischenversion speichern (Forcesave):** Sie können jederzeit während des Schreibens auf das **Disketten-Symbol** oben links klicken oder **`Strg + S`** drücken. PureCloud erzeugt sofort eine neue Version in der Historie.

### 🖱️ Tab-zu-Tab Drag & Drop (Bild- & Dokumentenübergabe)
* **Bilder direkt einfügen:** Ziehen Sie ein Bild aus der PureCloud-Dateiliste einfach per Drag & Drop auf den Tab oder das Fenster des Weboffice. Das Bild wird automatisch an der aktuellen Cursor-Position in das Word-Dokument oder die Präsentation eingefügt.
* **Dokumenten-Schnellwechsel:** Ziehen Sie ein anderes Office-Dokument (`.docx`, `.xlsx`, `.pptx`) auf das Weboffice, öffnet sich das Dokument direkt im Editor.

---

## 2. 📁 Dateiverwaltung & Navigation

### Ansichten & Zweifenstermodus
* **☰ Listenansicht:** Klassische Detailansicht mit Name, Größe, Änderungsdatum und Sortierfunktion per Spaltenklick.
* **⊞ Kachelansicht:** Große Vorschaukacheln mit Thumbnails für Fotos, Grafiken und Dokumente.
* **◫ Zweifenstermodus (Split-View):** Öffnet zwei Ordner nebeneinander. Ideal, um Dateien schnell und sicher per Drag & Drop zwischen zwei Verzeichnissen zu verschieben oder zu kopieren.

### Uploads & Ordnerstrukturen
* **Drag & Drop:** Ziehen Sie beliebig viele Dateien oder ganze Ordner von Ihrem Desktop direkt in den Browser.
* **Große Dateien:** Uploads werden automatisch in 2-MB-Blöcke (Chunks) zerlegt. Selbst Dateien mit mehreren Gigabyte laden zuverlässig hoch.
* **Namenskonflikte:** Sollte eine Datei bereits existieren, fragt PureCloud, ob Sie die Datei überschreiben (Vorversion wird archiviert), beide behalten oder überspringen möchten.

### Integrierte Werkzeuge
* **Bilder & Multimedia (Fotogalerie / Lightbox mit Zoom & Pan):** Schnelle Bildanzeige, Video-/Audio-Streaming und PDF-Vorschau. In der Bildansicht können Sie mit den Pfeiltasten (**`←`** / **`→`**), den Bildschirmpfeilen oder per Wischgeste auf dem Smartphone unterbrechungsfrei durch alle Fotos des Ordners blättern (`Bild X von Y`). Mit dem **Mausrad**, den Tasten **`+`** / **`-`** oder der Schwebetoolbar können Sie Bilder stufenlos bis 500 % vergrößern und per Klick & Ziehen frei verschieben. Ein **Doppelklick** schaltet schnell zwischen Normalgröße und Detailzoom (2,5×) um.
* **📸 Photo-Werkstatt Integration:** Bearbeiten Sie Fotos direkt aus PureCloud (über das Kontextmenü oder die Bildvorschau) in der vollwertigen Desktop-Bildbearbeitungssuite im Browser. Beinhaltet KI-Personenfreistellung, DSGVO-Gesichts- & Kennzeichenzensur, KI-Objektentfernung (Inpainting), Dokumenten-Entzerrung, Retusche und Filter. Ein Klick auf *„In PureCloud speichern“* aktualisiert das Foto nahtlos inklusive automatischer Revisionsversionierung.
* **🎵 Musik- & Audioplayer (Ordner-Playlist):** Starten Sie eine Audiodatei (`.mp3`, `.wav`, `.flac`, `.ogg`, `.m4a`), öffnet sich der dezente Miniplayer unten rechts. Er spielt automatisch alle weiteren Audiodateien des aktuellen Ordners nacheinander ab (`Titel X / Y`) und bietet Schaltflächen zum Vor- und Zurückspringen (`⏮` / `⏭`).
* **🔔 Benachrichtigungen bei Uploads:** Sobald Gäste über einen Freigabelink Dateien in einen digitalen Briefkasten hochladen, informiert Sie das Glockensymbol in der oberen Leiste. Ein Klick führt direkt in den Zielordner.
* **ZIP-Dateien:** Archive direkt im Browser öffnen, ansehen oder serverseitig entpacken.
* **Farb-Tags & Notizen:** Weisen Sie Dateien 6 dezente Farbpunkte zu oder hinterlegen Sie Notizen, die auch über den Filter auffindbar sind.

---

## 3. 🔗 Freigaben & Zusammenarbeit mit Gästen

### Öffentliche Freigabelinks (`share.php`)
Rechtsklick auf eine Datei oder einen Ordner ➔ **`🔗 Freigeben`**.

#### Freigabe-Modi für einzelne Dateien:
* **👁️ Nur ansehen & herunterladen:** Der Empfänger kann die Datei ansehen und herunterladen.
* **✏️ Im Weboffice bearbeiten (Lesen & Schreiben):** Der Empfänger kann Word-, Excel- oder PowerPoint-Dateien direkt im Browser bearbeiten – **ohne PureCloud-Konto**! Beim Öffnen kann der Gast optional seinen Namen angeben.

#### Freigabe-Modi für Ordner:
* **📥 Nur Download:** Gast kann Ordnerinhalte ansehen und als ZIP herunterladen.
* **📬 Digitaler Briefkasten (File-Drop):** Externe Personen können Dateien in Ihren Ordner hochladen, sehen aber den restlichen Inhalt nicht (ideal für Kunden, Mandanten oder Schüler).
* **🔄 Lesen & Hochladen:** Voller Lese- und Schreibzugriff auf den geteilten Ordner.

#### Schutzoptionen:
* **🔑 Passwortschutz:** Zugriff nur nach Eingabe des Passworts.
* **⏳ Ablaufdatum:** Der Link wird nach Ablauf automatisch ungültig.
* **🔢 Download-Limit:** Link erlischt nach einer vorgegebenen Anzahl an Aufrufen.
* **📱 QR-Code:** Ein-Klick-Generierung eines QR-Codes zum schnellen Scannen auf Smartphones.

### Interne Freigaben
Teilen Sie Dateien und Ordner direkt mit anderen registrierten Cloud-Nutzern oder ganzen **Gruppen** mit flexiblen Lese- oder Schreibrechten.

---

## 4. 🔒 Tresor & Zero-Knowledge-Verschlüsselung

Für streng vertrauliche Dokumente bietet PureCloud einen hardwarebeschleunigten **AES-256-GCM** Tresor.

* **Echtes Zero-Knowledge:** Die Verschlüsselung wird mit einem von Ihnen gewählten Passwort über PBKDF2-HMAC-SHA256 (100.000 Runden) durchgeführt. Weder der Serveradministrator noch der Webhoster können den Inhalt entschlüsseln.
* **Dateien verschlüsseln:** Ziehen Sie Dateien direkt auf **`🔒 Tresor`** in der linken Seitenleiste oder wählen Sie im Kontextmenü **`🔒 In Tresor legen`**.
* **Entschlüsseln:** Im Tresor können Sie Dateien mit Ihrem Tresor-Passwort wieder dauerhaft entschlüsseln oder *on-the-fly* entschlüsselt herunterladen.

---

## 5. 🛡️ Zwei-Faktor-Authentifizierung (2FA) & Sicherheit

Schützen Sie Ihr Benutzerkonto unter **`👤 Profil`** (Klick auf Ihren Namen unten links) ➔ Reiter **`🔐 2FA`**:

1. **📱 Authenticator-App (TOTP):**
   * Funktioniert mit allen gängigen Apps (Google Authenticator, Microsoft Authenticator, Aegis, Bitwarden, 2FAS, Apple Passwörter).
   * Der Einrichtungs-QR-Code wird zu 100 % lokal auf dem Server generiert (keine Datenübertragung an Drittanbieter).
2. **🔑 Biometrie / Passkeys (WebAuthn):**
   * Blitzschnelle Anmeldung mit Fingerabdruck, FaceID oder Windows Hello.
3. **✉️ E-Mail-Sicherheitscode:**
   * Vor dem Login wird ein 6-stelliger Einmalcode per E-Mail gesendet.

### 🚫 Schutz vor Brute-Force & Fehlversuchen
* **Automatische 10-Minuten-Sperre:** Nach **3 fehlgeschlagenen Anmeldeversuchen** wird der Zugang für 10 Minuten blockiert (sowohl für die IP als auch für das Benutzerkonto).
* **Sicherheitshinweis bei Login:** Sobald Sie sich erfolgreich anmelden, zeigt PureCloud einen auffälligen Hinweis, falls es vor Ihrem Login Fehlversuche gab (inkl. Zeitstempel).

### 📋 Passwort- & Sicherheitsrichtlinien (vom Administrator konfigurierbar)
Der Administrator kann in den Systemeinstellungen flexible Vorgaben festlegen:
* **Komplexitätsregeln:** Mindestlänge (bis 16 Zeichen) sowie Pflicht für Groß-/Kleinbuchstaben, Ziffern und Sonderzeichen.
* **2FA-Pflicht:** Erzwingt die Einrichtung eines zweiten Faktors für ausnahmslos alle Cloud-Benutzer.
* **Passwort-Ablauf:** Vorgabe zur regelmäßigen Erneuerung des Kennworts (z. B. alle 90 oder 180 Tage). Nach Ablauf fordert PureCloud direkt zur Vergabe eines neuen Passworts auf.

---

## 6. 📡 Netzlaufwerk (WebDAV) auf PC & Smartphone einbinden

Sie können PureCloud als normales Laufwerk in Ihr Betriebssystem einbinden:

* **Server-Adresse:** `https://<ihre-cloud-domain>/webdav.php/`
* **Benutzername:** Ihr Cloud-Benutzername
* **Passwort:** Ihr Cloud-Passwort (oder ein unter `👤 Profil` ➔ `📡 WebDAV` generiertes separates **App-Passwort**)

### Anleitung nach Betriebssystem:
* **Windows (Explorer):**
  1. Öffnen Sie den Arbeitsplatz („Dieser PC“).
  2. Klicken Sie oben auf **„Netzlaufwerk verbinden“**.
  3. Geben Sie die Adresse `https://<ihre-cloud-domain>/webdav.php/` ein und aktivieren Sie „Verbindung bei der Anmeldung wiederherstellen“.
* **macOS (Finder):**
  1. Drücken Sie im Finder **`Cmd + K`** (oder Menü *Gehe zu* ➔ *Mit Server verbinden*).
  2. Adresse `https://<ihre-cloud-domain>/webdav.php/` eintragen und auf „Verbinden“ klicken.
* **Linux (GNOME / KDE):**
  1. Im Dateimanager auf „Andere Orte“ gehen und `davs://<ihre-cloud-domain>/webdav.php/` eingeben.
* **Smartphones (Android / iOS):**
  1. Verwenden Sie Apps wie *FolderSync*, *Solid Explorer*, *Total Commander* (Android) oder *Documents by Readdle* (iOS).

---

## 7. ⌨️ Tastatur-Kurzbefehle & Gesten

Steuern Sie PureCloud wie eine native Desktop-Anwendung:

| Tastenkombination | Aktion |
| :--- | :--- |
| **`Strg + K`** | **Schnellsuche öffnen** (sucht blitzschnell nach Dateinamen & Typen) |
| **`Strg + C`** | Ausgewählte Datei(en) / Ordner kopieren |
| **`Strg + X`** | Ausgewählte Datei(en) / Ordner ausschneiden |
| **`Strg + V`** | Kopierte/Ausgeschnittene Elemente im aktuellen Ordner einfügen |
| **`Strg + Z`** | Letzte Datei-Aktion rückgängig machen |
| **`F2`** | Ausgewähltes Element umbenennen |
| **`Leertaste`** | Schnellvorschau der Datei öffnen / schließen |
| **`←` / `→`** *(in Bildvorschau)* | Vorheriges / Nächstes Foto in der Galerie anzeigen |
| **`Entf`** | Ausgewählte Datei(en) in den Papierkorb verschieben |
| **`Esc`** | Geöffneten Dialog, Menü oder Vorschau schließen |
| **`Strg + S`** *(im Weboffice)* | Sofortiges Zwischenspeichern der Datei nach PureCloud auslösen |

---

## 8. 🕒 Versionierung & Rückgängig-Verlauf

### Datei-Versionierung
* PureCloud archiviert beim Überschreiben oder Bearbeiten von Dokumenten automatisch bis zu **10 Vorversionen**.
* Rechtsklick auf eine Datei ➔ **`🕒 Versionen`** zeigt alle vergangenen Stände mit Datum, Dateigröße und Autor. Sie können jeden früheren Stand herunterladen oder mit einem Klick wiederherstellen.

### Selektiver Rückgängig-Verlauf (`↩️`)
* Jede Datei-Aktion (Verschieben, Kopieren, Löschen, Umbenennen, Ordner anlegen) wird im Rückgängig-Speicher festgehalten.
* Klick auf das Pfeilsymbol **`↩️`** in der oberen Leiste zeigt eine Liste der letzten Aktionen. Sie können Aktionen chronologisch oder einzeln selektiv rückgängig machen.

---

## 9. ⚙️ Verwaltung & Administrator-Funktionen

Administratoren finden unter **`👤 Profil`** ➔ **`⚙️`** umfangreiche Verwaltungsfunktionen:

* **👥 Benutzerverwaltung:** Neue Benutzer anlegen, Passwörter zurücksetzen, Speicherplatzlimits (Quotas) festlegen.
* **👪 Gruppen & 📂 Gruppenordner:** Teams bilden und gemeinsame Ordner mit Leserechten zuweisen.
* **🔑 LDAP & Active Directory:**
  * Optionale Anbindung an Microsoft Windows Server Active Directory, Samba 4, OpenLDAP, FreeIPA oder Synology/QNAP-NAS.
  * Benutzer werden beim ersten Login per Just-In-Time (JIT) Provisioning automatisch mit Quota und Standard-Ordnern in SQLite registriert.
  * Gruppen-Synchronisation (`memberOf`) und integrierter Verbindungstest mit Schnell-Vorlagen.
* **⚙️ Einstellungen:**
  * Cloud-Name anpassen.
  * Weboffice, PDF-Werkstatt & Photo-Werkstatt ein- oder ausschalten und URLs frei konfigurieren.
  * Aufbewahrungsdauer für den Papierkorb und Passwortrichtlinien festlegen.
  * **📦 1-Klick Disaster-Recovery Backup:** Erstellt per Knopfdruck einen konsistenten SQLite-Snapshot samt Konfiguration als ZIP-Archiv zum Download.
* **🛡️ Audit & Protokoll:** Revisionssichere Aufzeichnung aller sicherheitsrelevanten Vorgänge (Anmeldungen, Sperren, Admin-Eingriffe, Freigaben) inklusive Filterung und CSV-Export für Audits (ISO 27001 / BSI IT-Grundschutz).
* **🩺 Selbsttest & Diagnose:** 32 automatisierte Systemprüfungen und E2E-Workflows zur Überprüfung der Servergesundheit.

---

## 🛡️ IT-Sicherheitskonzept & Compliance
Für Audit-Nachweise, BSI IT-Grundschutz und ISO/IEC 27001 Konformität steht ein dediziertes Sicherheitsdokument bereit:  
👉 **[SICHERHEITSKONZEPT.md — IT-Sicherheitskonzept ansehen](SICHERHEITSKONZEPT.md)**
