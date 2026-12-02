# 🛡️ Sicherheitsarchitektur & IT-Sicherheitskonzept: PureCloud
**Referenzarchitektur, Bedrohungsmodell & Sicherheitsnachweis (orientiert an BSI IT-Grundschutz und ISO/IEC 27001)**

---

| Metadaten | Information |
| :--- | :--- |
| **Software:** | PureCloud |
| **Dokumenttyp:** | Öffentliche Sicherheitsarchitektur & Referenzkonzept |
| **Klassifizierung:** | Öffentlich (Produktdokumentation – frei von Instanz- oder Betriebsgeheimnissen) |
| **Geltungsbereich:** | Web-Core, API, Dateispeicher, SQLite-Datenbank, optionales Weboffice-Subsystem |

> **Hinweis für Betreiber:** Dieses Dokument beschreibt die allgemeine Sicherheitsarchitektur von PureCloud. Instanzspezifische Betriebsdaten (konkrete Domains, IP-Adressen, interne Ports, Backup-Ziele, Schlüssel oder Zuständigkeiten) sind in einem separaten, internen Betriebsdokument außerhalb öffentlicher Repositories zu pflegen.

---

## 1. Management Summary & Sicherheitsphilosophie

PureCloud ist eine schlanke, autarke Self-Hosted-Cloud-Lösung zur Dateiverwaltung, Zusammenarbeit und optionalen Browser-Dokumentenbearbeitung.

Im Gegensatz zu monolithischen Cloud-Plattformen mit tausenden Drittanbieter-Abhängigkeiten folgt PureCloud einer konsequenten Sicherheitsphilosophie: **„Secure by Design & Minimal Attack Surface“**.

### Die drei Leitprinzipien von PureCloud:
1. **Reduktion der Angriffsfläche (Attack Surface Reduction):**  
   PureCloud verzichtet vollständig auf externe Netzwerk-Datenbankserver (wie MySQL oder PostgreSQL) und arbeitet mit **SQLite im WAL-Modus (Write-Ahead Logging)** rein dateibasiert und lokal. Wo keine Netzwerk-Ports für Datenbanken geöffnet werden müssen, existiert keine Angriffsfläche für Remote-Database-Exploits.
2. **Defense in Depth (Mehrschichtige Verteidigung):**  
   Sicherheitsmaßnahmen sind mehrschichtig aufgebaut. Selbst wenn eine Barriere (z. B. ein Benutzerpasswort) kompromittiert wird, greifen nachgelagerte Schutzmechanismen (FIDO2/WebAuthn, TOTP, Zero-Knowledge-Verschlüsselung, Dual-Rate-Limiting).
3. **Zero-Knowledge-Fähigkeit & Volle Datenhoheit:**  
   Hochsensible Dokumente können im integrierten Tresor mit einem Schlüssel verschlüsselt werden, den ausschließlich der Benutzer kennt. Ohne dieses Passwort sind verschlüsselte Inhalte auch bei direktem Dateisystemzugriff mathematisch nicht entschlüsselbar.

---

## 2. Referenz-Architektur & Komponenten-Übersicht

```
+-----------------------------------------------------------------------------------------+
|                                    ÖFFENTLICHES INTERNET                                |
+-----------------------------------------------------------------------------------------+
                                             │ HTTPS (Port 443 / TLS 1.3 / HSTS)
                                             ▼
+-----------------------------------------------------------------------------------------+
| REVERSE PROXY & SECURITY GATEWAY (Nginx / Apache)                                       |
| - Strikte HTTP Security Header (HSTS, CSP, X-Frame-Options, Nosniff)                    |
| - 403-Wall: Blockiert /storage/, /src/, .sqlite, .db, .log, .git vor PHP-Ausführung     |
| - Gzip-Kompression & WebSocket-Proxying                                                 |
+-----------------------------------------------------------------------------------------+
         │                                                        │
         │ Lokaler PHP-FPM Socket                                 │ Interner Proxy (Loopback)
         ▼                                                        ▼
+------------------------------------+   JWT HS256 Tokens  +------------------------------+
| PHP 8.1+ CORE ENGINE               |◄───────────────────►| OPTIONALES WEBOFFICE         |
| - CSRF & Input Sanitization        |     (Signiert)      | (OnlyOffice Document Server) |
| - Dual Rate-Limiting (IP & User)   |                     | - Isolierter Container       |
| - WebAuthn / Passkeys & TOTP       |                     | - Nur via Loopback gebunden  |
| - Zero-Knowledge AES-256-GCM       |                     | - Fast Co-Editing            |
+------------------------------------+                     +------------------------------+
         │
         │ Lokale I/O-Operationen (kein DB-Netzwerkport)
         ▼
+-----------------------------------------------------------------------------------------+
| GESCHÜTZTES STORAGE-VERZEICHNIS (<app-root>/storage/)                                   |
| ├── database.sqlite (SQLite WAL, Busy-Timeout, restriktive Dateirechte)                 |
| ├── files/ (Kryptografisch randomisierte Dateinamen)                                    |
| ├── chunks/ (Temporäre Upload- & Stream-Puffer mit automatischer Bereinigung)           |
| └── .htaccess & Webserver-Regeln (deny all)                                             |
+-----------------------------------------------------------------------------------------+
```

---

## 3. Bedrohungsmodell & STRIDE-Risikoanalyse

| Bedrohungskategorie (STRIDE) | Bedrohungsszenario | Gegenmaßnahme in PureCloud |
| :--- | :--- | :--- |
| **S - Spoofing** *(Identitätsdiebstahl)* | Angreifer stiehlt Zugangsdaten oder probiert Passwörter per Brute-Force durch. | • **Dual-Lockout:** Nach 3 Fehlversuchen 10 Min. Sperre für IP und Benutzerkonto.<br>• **MFA:** FIDO2 Passkeys, TOTP, E-Mail-Codes.<br>• **Timing-Schutz:** `hash_equals()` und `password_verify()`. |
| **T - Tampering** *(Datenmanipulation)* | Veränderung von Dokumenten oder Injektion von Skripten (Stored XSS). | • **SHA-256 Integritätsprüfung:** Jede Datei wird kryptografisch gehasht.<br>• **Revisionshistorie:** Konfigurierbare Vorversionen automatisch gesichert.<br>• **Strikte CSP & Escaping:** Keine Skriptausführung aus Uploads möglich. |
| **R - Repudiation** *(Leugnung)* | Unklare Herkunft oder Nachvollziehbarkeit von Dateiänderungen. | • **Revisions- & Verlaufsspeicher:** Vorversionen und Dateioperationen werden protokolliert und sind per Undo (`↩️`) nachvollziehbar. |
| **I - Information Disclosure** *(Informationsabfluss)* | Direkter Dateizugriff, Path Traversal oder Auslesen fremder Daten. | • **Zero-Knowledge Tresor:** AES-256-GCM Verschlüsselung.<br>• **Storage-Randomisierung:** Echte Dateinamen existieren nur in SQLite, auf der Festplatte liegen Zufallshashes.<br>• **Webserver-403-Wall:** Direkter URL-Aufruf von Speicherdateien blockiert. |
| **D - Denial of Service** *(Verfügbarkeit)* | Speicherflutung durch riesige Uploads oder RAM-Erschöpfung. | • **Chunked-Upload:** Zerlegung in 2-MB-Blöcke schützt Server-RAM.<br>• **Quotas:** Speicherlimits pro Benutzerkonto verhindern Festplattenerschöpfung.<br>• **Streaming:** Dateien werden speicherschonend gestreamt statt komplett in den RAM geladen. |
| **E - Elevation of Privilege** *(Rechteausweitung)* | Normaler Benutzer versucht administrative Befehle oder Callbacks zu kapern. | • **Rollenmodell:** Strenge serverseitige Prüfung (`admin`-Rolle) vor jeder privilegierten API-Aktion.<br>• **JWT HMAC-SHA256 Action Tokens:** Kurzlebige, signierte Tokens mit Ablaufzeit (`exp`) und Fail-Closed-Prüfung. |

---

## 4. Die 7 Schutzschichten im Detail

### 1. Schicht: Netzwerk-, Transport- & Webserver-Härtung
* **TLS 1.3 / 1.2 & HSTS:** Durchgehende Transportverschlüsselung mit `Strict-Transport-Security: max-age=31536000; includeSubDomains`.
* **Empfohlene Webserver-Schutzwälle (Nginx-Beispiel):**
  ```nginx
  location ^~ /storage/ { deny all; return 403; }
  location ^~ /src/ { deny all; return 403; }
  location ~* \.(md|sql|sqlite|sqlite3|db|log|bak|ini|sh)$ { deny all; return 403; }
  location ~ /\.(?!well-known) { deny all; return 403; }
  ```
* **Security Header:**
  * `X-Frame-Options: SAMEORIGIN` (Clickjacking-Schutz)
  * `X-Content-Type-Options: nosniff` (MIME-Sniffing-Schutz)
  * `Referrer-Policy: strict-origin-when-cross-origin`
  * `Permissions-Policy` zur Begrenzung von Browser-Berechtigungen

### 2. Schicht: Identitäts- & Zugriffsmanagement
* **Passwort-Hashing:** Gespeichert via `password_hash(..., PASSWORD_DEFAULT)` (BCrypt/Argon2 je nach PHP-Build), Verifizierung in konstanter Zeit.
* **Duales Brute-Force Rate-Limiting:**
  * Nach **3 Fehlversuchen** greift eine **10-minütige Sperre (600 Sekunden)** – synchron auf die Client-IP (`login_ip`) und auf das Zielkonto (`login_user`).
* **Fehlversuchs-Transparenz:** Bei erfolgreichem Login warnt PureCloud den Benutzer, sofern seit dem letzten Login Fehlversuche stattgefunden haben.
* **Multi-Faktor-Authentifizierung (3 kombinierbare Methoden):**
  * **FIDO2 / WebAuthn:** Hardware-Sicherheitsschlüssel, TouchID, FaceID, Windows Hello.
  * **TOTP (RFC 6238):** 100 % lokale SVG-QR-Code-Generierung ohne externe QR-Dienste.
  * **E-Mail-Einmalcode:** Zeitlich begrenzter 6-stelliger Sicherheitscode.
* **Persistente Login-Tokens („Angemeldet bleiben“):** Kryptografisch gehashte Tokens (`SHA-256`) mit sicherem Vergleich (`hash_equals()`).
* **Optionale LDAP-/Active-Directory-Anbindung:** Unterstützt LDAPS/StartTLS, JIT-Provisioning und Gruppen-Mapping.

### 3. Schicht: Zero-Knowledge Tresor (Ende-zu-Ende-Kryptografie)
* **Algorithmus:** **AES-256-GCM** (Galois/Counter Mode) für authentifizierte Verschlüsselung (Vertraulichkeit + Integrität).
* **Schlüsselableitung:** **PBKDF2-HMAC-SHA256 mit 100.000 Iterationen** und kryptografischem Zufallssalz.
* **IV & Auth-Tag:** Pro Datei wird ein frischer 96-Bit-Initialisierungsvektor (`random_bytes(12)`) sowie ein 128-Bit-Authentifizierungs-Tag erzeugt.
* **Zero-Knowledge-Prinzip:** Das Tresor-Passwort wird niemals in der Datenbank gespeichert.

### 4. Schicht: Dateisystem-Sicherheit & Storage-Abstraktion
* **Kryptografische Hash-Speicherung:** Physische Dateien werden unter zufälligen Hex-Namen gespeichert; Klartext-Dateinamen existieren ausschließlich als Metadaten in SQLite.
* **Path-Traversal-Schutz:** Striktes `basename()` und Datenbank-ID-Auflösung verhindern Verzeichnisausbrüche (`../`).
* **Quota-Prüfung & Streaming:** Speicherlimits werden vor Schreibvorgängen geprüft; Downloads und Weboffice-Callbacks streamen direkt auf Platte/Client statt große Dateien im RAM zu halten.

### 5. Schicht: Optionale Weboffice-Integration & API-Sicherheit
* **Container-Kapselung:** Der OnlyOffice Document Server wird isoliert betrieben und ausschließlich über das lokale Loopback-Interface an den Reverse Proxy gebunden.
* **HMAC-SHA256 Action Tokens:** Jeder Dokumentenabruf (`office_download`) und Rückkanal (`office_callback`) ist mit einem kurzlebigen, signierten JWT abgesichert. Ohne konfiguriertes JWT-Secret verweigert das System die Verarbeitung (*Fail-Closed*).
* **SSRF-Schutz:** Der Callback-Handler prüft eingehende Download-URLs und blockiert Anfragen an interne Cloud-Metadaten-Endpunkte (`169.254.169.254`, `metadata.google.internal`) sowie Loopback-Adressen.
* **XSS-Härtung:** JSON-Konfigurationen im HTML-Kontext werden mit `JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT` gegen Script-Breakouts maskiert.

### 6. Schicht: Revisionssicherheit & Datenintegrität
* **Automatische Dateiversionierung:** Vorherige Dateistände werden beim Überschreiben oder Bearbeiten automatisch in `file_versions` archiviert (inkl. SHA-256-Prüfsumme).
* **Selektiver Rückgängig-Verlauf (`↩️`):** Dateioperationen lassen sich gezielt rückgängig machen.

### 7. Schicht: Datenschutz (DSGVO) & Datenhoheit
* **100 % Autark:** Keine erzwungenen Verbindungen zu externen CDNs, Schriftarten-Servern oder Tracking-Diensten.
* **Privacy by Design (Art. 25 DSGVO) & Sicherheit der Verarbeitung (Art. 32 DSGVO):** Mandantenisolierte Benutzerbereiche, Verschlüsselung, Integritätssicherung und einfache Wiederherstellbarkeit.

---

## 5. Konfigurierbare Passwort- & Sicherheitsrichtlinien

Administratoren können im Bereich **Admin ➔ ⚙️ Einstellungen** folgende Sicherheitsrichtlinien aktivieren:

| Richtlinie | Einstellmöglichkeiten | Sicherheitsfunktion |
| :--- | :--- | :--- |
| **Passwort-Mindestlänge** | 6, 8, 10, 12 oder 16 Zeichen | Erhöht die Entropie gegen Wörterbuch- und Brute-Force-Angriffe. |
| **Groß- & Kleinbuchstaben** | Optional / Pflicht | Erzwingt gemischte Schreibweise (`A-Z` & `a-z`). |
| **Ziffernpflicht** | Optional / Pflicht | Erzwingt mindestens eine Zahl (`0-9`). |
| **Sonderzeichenpflicht** | Optional / Pflicht | Erzwingt mindestens ein Sonderzeichen. |
| **2FA-Pflicht (Enforce 2FA)** | Optional / Pflicht | Leitet Benutzer ohne MFA direkt zur 2FA-Einrichtung. |
| **Passwort-Gültigkeit** | Nie, 60, 90, 180 oder 365 Tage | Erzwingt regelmäßige Kennworterneuerung nach Ablauf. |

---

## 6. Backup- & Disaster-Recovery-Referenz

### Konsistente Online-Sicherungen (SQLite WAL)
Dank SQLite im WAL-Modus lässt sich die Datenbank im laufenden Betrieb konsistent sichern:
```bash
sqlite3 <app-root>/storage/database.sqlite ".backup '<backup-ziel>/database_$(date +%F).sqlite'"
```

### Schnelle Wiederherstellung
Für eine vollständige Wiederherstellung auf einem Ersatzsystem genügen:
1. `<app-root>/storage/database.sqlite` (Metadaten, Benutzer, Berechtigungen, Einstellungen)
2. `<app-root>/storage/files/` (Physische Dateiinhalte)

---

## 7. Normen- & Compliance-Einordnung

Die Architektur von PureCloud unterstützt Betreiber bei der Erfüllung wesentlicher Anforderungen aus:
* **BSI IT-Grundschutz:** Bausteine *APP.3.1 (Webanwendungen)*, *SYS.1.3 (Server unter Linux)*, *CON.1 (Kryptokonzept)*.
* **ISO/IEC 27001:2022:** Controls *A.8.20 (Netzwerksicherheit)*, *A.8.24 (Kryptografie)*, *A.8.26 (Anwendungssicherheit)*.
* **EU-DSGVO:** Art. 5 (Grundsätze), Art. 25 (Privacy by Design), Art. 32 (Sicherheit der Verarbeitung).
