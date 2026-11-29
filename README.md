# ☁️ PureCloud — Schlanke, autarke Datei-Cloud (PHP 8.1+ & SQLite)

Fokussierte, extrem schnelle und zu **100 % autarke** selbstgehostete Datei-Cloud ohne externe Abhängigkeiten. Läuft auf jedem Webspace oder Server sofort ohne externen Datenbank-Server dank **SQLite (WAL-Modus)** und einer reaktionsschnellen **Single-Page-Oberfläche (Vanilla JS)**.

---

## ✨ Kernfunktionen

1. **📁 Moderne Dateiverwaltung (SPA ohne Seiten-Reload)**
   - **3 Ansichten:** Listenansicht (`☰`), kompakte Kachelansicht (`⊞`) und **Zweifenstermodus / Split-View (`◫`)** zum direkten Verschieben/Kopieren zwischen zwei Ordnern.
   - **Excel-artige Sortierung & Filterung:** Klick auf Spaltenköpfe (`Name`, `Größe`, `Geändert`) zum Sortieren sowie integrierter Typ- und Echtzeit-Dateinamen-Filter (`▾ Filter`).
   - **Rechtsklick- & Mobile Long-Touch-Kontextmenü:** Inkl. `📋 Kopieren` / `✂️ Ausschneiden` / `📥 Einfügen` (`Strg+C`/`Strg+X`/`Strg+V`) sowie **Touch-Drag-&-Drop** auf Smartphones.
   - **Selektiver Rückgängig-Verlauf (`↩️`):** Jede Datei-Aktion (Verschieben, Kopieren, Umbenennen, Löschen, Neuer Ordner) lässt sich über das Verlaufs-Dropdown auch unabhängig von der Chronologie einzeln rückgängig machen.
   - **Chunked-Upload (2-MB-Blöcke):** Problemloser Upload beliebig großer Dateien sowie ganzer Ordnerstrukturen per Drag & Drop (selbst bei strikten Shared-Hosting-Limits).
   - **Vorschau & Editor:** Direkte Browser-Vorschau für Bilder (inkl. automatischer 240×240 WebP/JPEG-Thumbnails), Video/Audio (`HTTP 206 Partial Content` Streaming), PDF sowie integrierter Text-/Markdown-/Code-Editor.
   - **Farb-Tags (`🎨`) & Dateinotizen (`📝`):** 6 dezente Farbmarkierungen (Rot, Orange, Gelb, Grün, Blau, Lila) und individuelle Dateinotizen per Kontextmenü, direkt filterbar über die Filterleiste.
   - **Revisionsverlauf / Dateiversionierung (`🕒`):** Bis zu 10 Vorversionen pro Datei automatisch archiviert (beim Überschreiben oder Speichern im Editor), mit 1-Klick-Download oder Wiederherstellung.
   - **Upload-Konflikt-Behandlung (`⚠️`):** Bei Namenskonflikten wahlweise *Überschreiben* (sichert bisherige Version), *Beide behalten* (automatische Nummerierung) oder *Überspringen*.
   - **ZIP-Werkzeuge:** ZIP-Archive im Browser inspizieren, direkt auf dem Server entpacken (inkl. Zip-Slip-, Symlink- & ZIP-Bomben-Schutz) oder beliebige Ordner/Dateien als `.zip` herunterladen.

2. **📝 Weboffice & Echtzeit-Kollaboration (Word, Excel, PowerPoint)**
   - **Vollwertige Office-Suite im Browser:** Öffnen, Erstellen und Bearbeiten von `.docx`, `.xlsx`, `.pptx` (sowie ODF und Textdateien) via nahtloser OnlyOffice-Integration.
   - **Simultane Zusammenarbeit (Fast Co-Editing):** Mehrere Benutzer oder Gäste können zeitgleich am selben Dokument mit separaten Farb-Cursorn und Namensfahnen arbeiten.
   - **Autospeichern & Zwischenspeichern:** Unterbrechungsfreie automatische Speicherung und manuelle Zwischenspeicherung (`Strg+S`) direkt in die PureCloud-Versionshistorie.
   - **Gast-Freigaben mit Schreibrechten:** Öffentliche Freigaben können mit Schreibrecht versehen werden, sodass externe Personen ohne Cloud-Account Dokumente im Browser mitbearbeiten können.
   - **Flexible Server-Anbindung:** Einstellbar über die Admin-Oberfläche (Ein/Aus, beliebige Server-URL und JWT-Geheimschlüssel).

3. **🔒 AES-256-GCM Zero-Knowledge Tresor (Dateien & ganze Ordner)**
   - Einzelne Dateien oder **komplette Ordnerstrukturen (rekursiv)** lassen sich mit einem persönlichen Passwort (`PBKDF2-HMAC-SHA256`, 100.000 Iterationen, 96-Bit IV, 128-Bit Auth-Tag) verschlüsseln – auch direkt per Drag & Drop auf `🔒 Tresor`.
   - Entschlüsselung entweder dauerhaft oder *on-the-fly* beim einmaligen Download.

4. **👪 Benutzergruppen & Gruppenordner (wie in Nextcloud)**
   - **Benutzergruppen (`⚙️ Admin` → `👪 Gruppen`):** Beliebig viele Teams/Gruppen anlegen und Mitglieder zuweisen.
   - **Zentrale Gruppenordner (`⚙️ Admin` → `📂 Gruppenordner`):** Vom Administrator angelegte Gruppenordner werden für alle Mitglieder der zugewiesenen Gruppe(n) automatisch im Sammelordner **`📁 Gruppenordner`** bereitgestellt (geschützt vor versehentlichem Löschen oder Umbenennen).

5. **🔗 Teilen per Link & Interne Freigaben**
   - **Öffentliche Links (`share.php`):** Optional mit Passwort, Ablaufdatum, Download-Limit und 3 Ordner-Modi (*Nur Download*, *Digitaler Briefkasten / File-Drop* oder *Lesen & Hochladen*) sowie Weboffice-Bearbeitung für Einzeldokumente.
   - **Interne Freigaben:** Ordner und Dateien gezielt für einzelne Cloud-Benutzer oder ganze Benutzergruppen mit *Lese-* oder *Schreibrecht* freigeben.

6. **🛡️ Gehärtete Sicherheit & 2-Faktor-Authentifizierung (2FA)**
   - **3 kombinierbare 2FA-Methoden:**
     - **📱 Authenticator-App (TOTP, RFC 6238)** inkl. **100 % lokaler SVG-QR-Code-Generierung** (keine Datenweitergabe an externe QR-Server).
     - **🔑 Biometrie / Passkeys (WebAuthn):** Fingerabdruck, FaceID oder Windows Hello.
     - **✉️ E-Mail-Sicherheitscode** mit 2-stufiger Verifizierung vor Aktivierung.
   - **30 Tage „Angemeldet bleiben“** über kryptografisch gehashte Selector/Validator-Tokens (`SHA-256`).
   - **Brute-Force-Rate-Limiting**, strikte `Content-Security-Policy` (Sandbox gegen Stored XSS) und eigene **WebDAV-App-Passwörter**.

7. **📡 Native WebDAV-Schnittstelle (`webdav.php`) & Desktop Sync-Client**
   - Direkt als Netzlaufwerk im Windows Explorer, macOS Finder, unter Linux (`davfs2`/GNOME/KDE) oder auf dem Smartphone einbindbar.
   - Installierbar als **Progressive Web App (PWA)** auf Desktop, Android und iOS.
   - **🖥️ Eigener Desktop Sync-Client (Tauri 2.0):** Ein nativer, maßgeschneiderter Sync-Client für Linux, Windows und macOS mit System-Tray und Echtzeit-Synchronisation im Ordner [`desktop/`](desktop/).

8. **🔑 Optionale LDAP / Active Directory Anbindung (Enterprise & JIT-Provisioning)**
   - Nahtlose Authentifizierung gegen **Microsoft Active Directory**, **Samba 4**, **OpenLDAP**, **FreeIPA** oder **Synology/QNAP NAS**.
   - **Just-In-Time (JIT) Benutzerbereitstellung:** LDAP-Nutzer werden beim ersten Login automatisch mit Quota und Standard-Ordnern in SQLite angelegt (Passwörter verbleiben sicher im LDAP).
   - **Automatische Gruppen-Synchronisation:** LDAP-Gruppen (`memberOf` oder Gruppen-Suchpfad) werden automatisch in PureCloud-Gruppen und -Gruppenordner übertragen.
   - **Ausfallsicherer Hybrid-Betrieb:** Lokale Administratoren können sich weiterhin anmelden, selbst wenn der Verzeichnisdienst offline sein sollte.
   - **Integrierte Diagnose:** Schnell-Vorlagen (AD, OpenLDAP, Testserver) und 1-Klick-Verbindungstest im Admin-Bereich (`⚙️ Administration` → `🔑 LDAP / AD`).

---

## 📖 Handbuch & IT-Sicherheitskonzept
* 📘 **[HILFE.md — Vollständiges Benutzerhandbuch](HILFE.md):** Schritt-für-Schritt-Anleitung aller Funktionen, Tastenkürzel und praktischer Tipps.
* 🛡️ **[SICHERHEITSKONZEPT.md — IT-Sicherheitskonzept](SICHERHEITSKONZEPT.md):** Detailliertes IT-Sicherheitskonzept, STRIDE-Bedrohungsanalyse und Sicherheitsnachweis nach **BSI IT-Grundschutz** und **ISO/IEC 27001**.

---

## 🚀 Installation

### Auf jedem Webspace / Server (Apache / Nginx)
Einfach den gesamten Projektinhalt in das gewünschte Webverzeichnis hochladen. Beim ersten Aufruf im Browser legt [`src/Database.php`](src/Database.php) das Verzeichnis `storage/` (inkl. `.htaccess`-Schutz und SQLite-Datenbank) **vollautomatisch** an und zeigt den Einrichtungsdialog für das erste Administrator-Konto.

### Lokal testen
```bash
chmod +x start.sh
./start.sh 8080
```

### 🧪 Automatisierte Test-Suite & Systemdiagnose
PureCloud enthält ein umfassendes, automatisiertes Test-Tool zur Qualitätssicherung:
* **Im Browser:** Unter `⚙️ Administration` → `🩺 Selbsttest` können sowohl die **System-Infrastruktur** (32 Hardware-/Serverprüfungen) als auch die **E2E Funktions-Test-Suite** (16 echte Benutzer-Workflows in einer isolierten Sandbox) mit einem Klick ausgeführt werden.
* **Im Terminal (CLI / CI-CD):**
  ```bash
  # Farbiger Konsolen-Durchlauf
  php test_suite.php

  # Maschinenlesbare JSON-Ausgabe (z. B. für Monitoring oder GitHub Actions)
  php test_suite.php --json
  ```
