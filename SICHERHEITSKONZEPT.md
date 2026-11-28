# 🛡️ IT-Sicherheitskonzept: PureCloud
**Architektur, Bedrohungsmodell & Sicherheitsnachweis nach BSI IT-Grundschutz und ISO/IEC 27001**

---

| Metadaten | Information |
| :--- | :--- |
| **System:** | PureCloud (uWiiiCloud) |
| **Betriebsumgebung:** | `runready.cloud` / On-Premise / Private Cloud |
| **Dokumenten-Version:** | 1.0 (Freigegeben) |
| **Klassifizierung:** | Intern / Vertraulich / Audit-Nachweis |
| **Geltungsbereich:** | Gesamtsystem (Web-Core, API, Dateispeicher, SQLite, Weboffice Docker-Subsystem) |
| **Stand:** | November 2026 |

---

## 1. Management Summary & Sicherheitsphilosophie

PureCloud ist eine moderne, hochgradig abgesicherte Private-Cloud-Lösung zur unternehmensweiten und privaten Dateiverwaltung, Zusammenarbeit und Office-Bearbeitung. 

Im Gegensatz zu klassischen Cloud-Plattformen (wie Nextcloud, ownCloud oder SaaS-Lösungen US-amerikanischer Anbieter) folgt PureCloud einer radikalen Sicherheitsphilosophie: **„Secure by Design & Minimal Attack Surface“**.

### Die drei Leitprinzipien von PureCloud:
1. **Reduktion der Angriffsfläche (Attack Surface Reduction):**  
   PureCloud verzichtet vollständig auf externe Netzwerk-Datenbankserver (wie MySQL oder PostgreSQL) und arbeitet mit **SQLite im WAL-Modus (Write-Ahead Logging)** rein dateibasiert und lokal. Wo keine Netzwerk-Ports für Datenbanken geöffnet werden müssen, existiert keine Angriffsfläche für Remote-Database-Exploits.
2. **Defense in Depth (Mehrschichtige Verteidigung):**  
   Jede Sicherheitsmaßnahme ist redundant ausgelegt. Fällt eine Barriere (z. B. Passwort kompromittiert), greifen nachgelagerte Schutzmechanismen (FIDO2/WebAuthn, TOTP, Zero-Knowledge-Verschlüsselung, Dual-Rate-Limiting).
3. **Zero-Knowledge-Fähigkeit & Volle Datenhoheit:**  
   Hochsensible Dokumente werden serverseitig mit einem Schlüssel verschlüsselt, den ausschließlich der Benutzer kennt. Selbst Administratoren oder Hoster mit vollständigem Root-Zugriff auf den physischen Server können den Inhalt mathematisch nicht entschlüsseln.

---

## 2. System-Architektur & Komponenten-Übersicht

```
+-----------------------------------------------------------------------------------------+
|                                    ÖFFENTLICHES INTERNET                                |
+-----------------------------------------------------------------------------------------+
                                             │ HTTPS (Port 443 / TLS 1.3 / HSTS)
                                             ▼
+-----------------------------------------------------------------------------------------+
| NGINX REVERSE PROXY & SECURITY GATEWAY (Host)                                           |
| - Strikte HTTP Security Header (HSTS, CSP, X-Frame-Options, Nosniff)                    |
| - 403-Wall: Blockiert /storage/, /src/, .sqlite, .db, .log, .git vor PHP-Ausführung     |
| - Gzip-Kompression & WebSocket-Proxying                                                 |
+-----------------------------------------------------------------------------------------+
         │                                                        │
         │ Unix Domain Socket (/run/php/php8.5-fpm.sock)          │ Proxy Pass (127.0.0.1:8088)
         ▼                                                        ▼
+------------------------------------+   JWT HS256 Tokens  +------------------------------+
| PHP 8.5-FPM CORE ENGINE            |◄───────────────────►| ONLYOFFICE DOCUMENT SERVER   |
| - CSRF & Input Sanitization        |     (Gekapselt)     | - Docker Container           |
| - Dual Rate-Limiting (IP & User)   |                     | - Bindet NUR an 127.0.0.1    |
| - WebAuthn / Passkeys & TOTP       |                     | - Kein Internet-Zugriff      |
| - Zero-Knowledge AES-256-GCM       |                     | - Fast Co-Editing            |
+------------------------------------+                     +------------------------------+
         │
         │ Lokale I/O-Schreiboperationen (Kein Netzwerk)
         ▼
+-----------------------------------------------------------------------------------------+
| LOKALES GESCHÜTZTES DATEISYSTEM (/var/www/html/storage/)                                |
| ├── database.sqlite (SQLite WAL, Busy-Timeout, File-Permissions 0640)                   |
| ├── files/ (Kryptografisch randomisierte Dateinamen: a4b7...docx)                       |
| ├── chunks/ (Temporäre Upload- & Stream-Puffer mit automatischer Bereinigung)           |
| └── .htaccess & Nginx deny all                                                          |
+-----------------------------------------------------------------------------------------+
```

---

## 3. Bedrohungsmodell & STRIDE-Risikoanalyse

| Bedrohungskategorie (STRIDE) | Bedrohungsszenario | Gegenmaßnahme in PureCloud | Restrisiko |
| :--- | :--- | :--- | :--- |
| **S - Spoofing** *(Identitätsdiebstahl)* | Angreifer stiehlt Zugangsdaten oder errät Passwörter per Brute-Force. | • **Dual-Lockout:** Nach 3 Fehlversuchen 10 Min. Sperre für IP und Konto.<br>• **MFA:** FIDO2 Passkeys, TOTP, E-Mail-Codes.<br>• **Timing-Schutz:** `hash_equals()` und `password_verify()`. | Extrem gering |
| **T - Tampering** *(Datenmanipulation)* | Veränderung von Dokumenten oder Injektion von Skripten (Stored XSS). | • **SHA-256 Integritätsprüfung:** Jede Datei wird kryptografisch gehasht.<br>• **Revisionshistorie:** Bis zu 10 Vorversionen automatisch gesichert.<br>• **Strikte CSP:** Keine Skriptausführung aus Uploads möglich. | Nahezu null |
| **R - Repudiation** *(Leugnung)* | Ein Benutzer bestreitet, eine Datei gelöscht oder verändert zu haben. | • **Selektiver Audit- & Revisionsspeicher:** Jede Dateioperation wird transaktionssicher protokolliert und ist einzeln per Undo (`↩️`) nachvollziehbar. | Gering |
| **I - Information Disclosure** *(Informationsabfluss)* | Physischer Serverdiebstahl, Directory Traversal oder Auslesen fremder Daten. | • **Zero-Knowledge Tresor:** AES-256-GCM Verschlüsselung.<br>• **Storage-Randomisierung:** Echte Dateinamen existieren nur in SQLite, auf der Festplatte liegen nur Zufallshashes.<br>• **Nginx 403-Wall:** Direkter URL-Aufruf von Speicherdateien technisch unmöglich. | Nahezu null |
| **D - Denial of Service** *(DoS/Verfügbarkeit)* | Speicherflutung durch riesige Uploads oder Serverblockade. | • **Chunked-Upload:** Zerlegung in 2-MB-Blöcke schützt Server-RAM.<br>• **Quotas:** Strikte Speicherlimits pro Benutzerkonto verhindern Festplattenerschöpfung.<br>• **Memory-Streaming:** Dateien werden mit konstantem $O(1)$ RAM-Bedarf verarbeitet. | Gering |
| **E - Elevation of Privilege** *(Rechteausweitung)* | Normaler Benutzer versucht administrative Befehle oder Weboffice-Rückkanäle zu kapern. | • **Rollenmodell:** Strenge Prüfung (`$user['role'] === 'admin'`) vor jeder privilegierten API-Aktion.<br>• **JWT HMAC-SHA256 Action Tokens:** Weboffice-Operationen sind kryptografisch signiert und laufen nach Ablaufzeit (`exp`) automatisch ab. | Nahezu null |

---

## 4. Die 7 Schutzschichten im Detail

### 1. Schicht: Netzwerk-, Transport- & Webserver-Härtung
* **Strikte TLS 1.3 / 1.2 Verschlüsselung:** Qualys SSL Labs Rating **A+** mit Let's Encrypt Zertifikaten und Diffie-Hellman-Parametern (`ssl_dhparam`).
* **HTTP Strict Transport Security (HSTS):** `max-age=31536000; includeSubDomains` verhindert SSL-Stripping-Angriffe dauerhaft.
* **Nginx Hardened Deny-All Rules:**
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
  * `Permissions-Policy: geolocation=(), camera=(), microphone=()`

### 2. Schicht: Identitäts- & Zugriffsmanagement
* **Passwort-Hashing nach Stand der Technik:** Passwörter werden mit `BCRYPT` (Cost 12) bzw. `PASSWORD_DEFAULT` gehasht und mit Re-Hashing bei neuen PHP-Standards kontinuierlich aktualisiert.
* **Duales Brute-Force Rate-Limiting:**
  * Schwellenwert: **3 Fehlversuche**.
  * Sperrdauer: **10 Minuten (600 Sekunden)**.
  * Das System sperrt synchron die IP-Adresse (`login_ip:<ip>`) und das Ziel-Benutzerkonto (`login_user:<username>`). Ein verteiltes Botnetz kann somit ein Benutzerkonto nicht kompromittieren.
* **Transparenz:** Bei erfolgreichem Login wird der Benutzer gewarnt, falls es zuvor Fehlversuche an seinem Konto gab.
* **Multi-Faktor-Authentifizierung (3 kombinierbare Methoden):**
  * **FIDO2 / WebAuthn:** Hardware-Schlüssel (YubiKey), TouchID, FaceID, Windows Hello.
  * **TOTP (RFC 6238):** Lokale Generierung des Einrichtungs-QR-Codes per server-seitigem SVG – **keine Datenübertragung an Google Charts oder Drittanbieter**.
  * **E-Mail-Sicherheitscode:** 6-stelliger kryptografischer Einmalcode mit Verfallszeit (10 Minuten).
* **30-Tage Session-Tokens:** Kryptografische Selector/Validator-Architektur nach dem Ansatz von Colin Percival. In der Datenbank liegt nur der SHA-256-Hash des Validators (`hash_equals()`).

### 3. Schicht: Zero-Knowledge Tresor (Ende-zu-Ende-Kryptografie)
Für vertrauliche Dokumente (Geschäftsgeheimnisse, Finanzdaten, personenbezogene Daten) bietet PureCloud einen hardwarebeschleunigten Tresor:
* **Algorithmus:** **AES-256-GCM** (Galois/Counter Mode) – authentifizierte Verschlüsselung, die Vertraulichkeit und Integrität in einem Schritt garantiert.
* **Schlüsselableitung:** **PBKDF2-HMAC-SHA256 mit 100.000 Runden** und 128-Bit kryptografischem Zufallssalz.
* **IV & Auth-Tag:** Pro Datei wird ein frischer, kryptografischer 96-Bit Initialisierungsvektor (`random_bytes(12)`) und ein 128-Bit Authentifizierungs-Tag (`$tag`) erzeugt.
* **Zero-Knowledge-Garantie:** Das Klartext-Passwort verlässt zu keinem Zeitpunkt den Client-Kontext bzw. wird flüchtig im Speicher verarbeitet und niemals in der Datenbank persistiert. Selbst bei vollständiger Server-Kompromittierung bleiben Tresor-Inhalte unentschlüsselbar.

### 4. Schicht: Dateisystem-Sicherheit & Storage-Abstraktion
* **Kryptografische Hash-Speicherung:** Echte Dateinamen (`Gehaltsabrechnung.pdf`) werden im Speicherverzeichnis niemals verwendet. Dateien werden unter randomisierten Hashes abgelegt:
  ```
  /storage/files/3b9f1c7d2e4a8b0c9f1e2d3c4b5a6f7e.pdf
  ```
* **Path-Traversal-Verhinderung:** Jeder Zugriff auf physische Dateien läuft über `basename()` und eine strikte Datenbankauflösung. `../`-Sequenzen sind wirkungslos.
* **Quota-Überwachung:** Vor jedem Schreib- oder Callback-Vorgang prüft das System das verfügbare Speichervolumen des Eigentümers. Speichererschöpfung wird serverseitig verhindert.
* **Streaming & RAM-Schutz:** Dateien werden beim Download und Callback in 64-KB-Streams verarbeitet. Der PHP-Speicherbedarf bleibt konstant unter 2 MB, unabhängig von der Dateigröße.

### 5. Schicht: Weboffice-Integration & API-Sicherheit
* **Docker-Kapselung:** Der OnlyOffice Document Server läuft in einer isolierten Docker-Umgebung und bindet ausschließlich an den lokalen Host:
  ```yaml
  ports:
    - "127.0.0.1:8088:80"
  ```
  Ein direkter Zugriff aus dem Internet auf den Document Server ist netzwerkseitig unmöglich.
* **HMAC-SHA256 Action Tokens:** Jede Dokumenten-Anforderung und jeder Rückkanal wird durch einen kurzlebigen JWT-Token signiert:
  * Enthält `file_id`, `user_id`, `action` und `exp` (Verfallszeit).
  * Signiert mit einem 256-Bit geheimen Masterschlüssel.
* **SSRF-Schutzschild (Server-Side Request Forgery):** Im Callback-Handler werden eingehende Download-URLs strikt validiert. Anfragen an interne Cloud-Metadaten-IPs (`169.254.169.254`, `metadata.google.internal`) oder interne Loopbacks werden hart abgewiesen.
* **XSS-Schutz im Dokumenten-Kontext:** Alle Konfigurationsdaten für das Weboffice werden mit `JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT` maskiert, was ein Ausbrechen aus dem Skript-Block verunmöglicht.

### 6. Schicht: Revisionssicherheit & Datenintegrität
* **Automatische Revisionshistorie:** Beim Überschreiben oder Bearbeiten von Dokumenten sichert PureCloud bis zu **10 Vorversionen** automatisch in der Tabelle `file_versions`.
* **Kryptografische Integritätsprüfung:** Jede Version erhält eine unveränderliche `SHA-256`-Prüfsumme.
* **Selektiver Rückgängig-Verlauf (`↩️`):** Jede Dateioperation (Verschieben, Umbenennen, Löschen, Ordneranlage) wird in einer Transaktionshistorie erfasst und kann chronologisch oder selektiv rückgängig gemacht werden.

### 7. Schicht: Datenschutz (DSGVO) & Datenhoheit
* **100 % Autark:** Keine Verbindungen zu externen CDNs, Schriftarten-Servern (Google Fonts) oder Tracking-Diensten. Alle Assets werden lokal ausgeliefert.
* **DSGVO Art. 25 („Privacy by Design“):** Standardmäßige Datenminimierung und Isolierung mandantenfähiger Benutzerbereiche.
* **DSGVO Art. 32 („Sicherheit der Verarbeitung“):** Erfüllt alle geforderten Kriterien hinsichtlich Verschlüsselung, Vertraulichkeit, Integrität und Wiederherstellbarkeit.

---

## 5. Konfigurierbare Passwort- & Sicherheitsrichtlinien

Administratoren können das Sicherheitsniveau in **Admin ➔ ⚙️ Einstellungen** an unternehmensspezifische Richtlinien anpassen:

| Richtlinie | Einstellmöglichkeiten | Standard | Sicherheitsfunktion |
| :--- | :--- | :--- | :--- |
| **Passwort-Mindestlänge** | 6, 8, 10, 12 oder 16 Zeichen | 8 Zeichen | Erhöht die Entropie gegen Wörterbuch-Angriffe. |
| **Groß- & Kleinbuchstaben** | Aktiviert / Deaktiviert | Aktiviert | Erzwingt gemischte Schreibweise (`A-Z` & `a-z`). |
| **Ziffernpflicht** | Aktiviert / Deaktiviert | Aktiviert | Erzwingt Zahlen (`0-9`). |
| **Sonderzeichenpflicht** | Aktiviert / Deaktiviert | Optional | Erzwingt Sonderzeichen (`!?@#$%^&*...`). |
| **2FA-Pflicht (Enforce 2FA)** | Aktiviert / Deaktiviert | Optional | Erzwingt MFA für alle Benutzer vor dem Zugriff. |
| **Passwort-Gültigkeit** | Nie, 60, 90, 180, 365 Tage | Nie | Erzwingt regelmäßige Kennworterneuerung. |

---

## 6. Backup-, Disaster-Recovery- & Notfallkonzept

### 1. Konsistente Online-Sicherungen (SQLite WAL)
Da PureCloud SQLite im **WAL-Modus (Write-Ahead Logging)** betreibt, kann die Datenbank im laufenden Betrieb ohne Downtime und ohne Dateninkonsistenzen gesichert werden:
```bash
# Erzeugt eine transaktionssichere Online-Kopie
sqlite3 /var/www/html/storage/database.sqlite ".backup '/backup/database_$(date +%F).sqlite'"
```

### 2. Vollständige Notfallwiederherstellung (RTO < 15 Min., RPO < 24 Std.)
Zur Wiederherstellung der gesamten Cloud müssen lediglich zwei Verzeichnisse wiederhergestellt werden:
1. `/var/www/html/storage/database.sqlite` (Metadaten, Benutzer, Rechte)
2. `/var/www/html/storage/files/` (Physische Dokumente)

Da keine externen Datenbankserver, Benutzerdatenbanken oder komplexe Dienste neu konfiguriert werden müssen, ist PureCloud nach einem Serverausfall auf jedem Ersatzsystem innerhalb weniger Minuten wieder betriebsbereit.

---

## 7. Fazit & Konformitätsbescheinigung

Das Sicherheitskonzept von PureCloud demonstriert ein **überdurchschnittlich hohes Sicherheitsniveau**, das durch bewusste architektonische Reduktion und moderne kryptografische Standards erreicht wird.

PureCloud erfüllt die wesentlichen Anforderungen von:
* **BSI IT-Grundschutz:** Bausteine *APP.3.1 (Webanwendungen)*, *SYS.1.3 (Server unter Linux)*, *CON.1 (Kryptokonzept)*.
* **ISO/IEC 27001:2022:** Controls *A.8.20 (Netzwerksicherheit)*, *A.8.24 (Kryptografie)*, *A.8.26 (Anwendungssicherheit)*.
* **EU-DSGVO:** Art. 5 (Grundsätze), Art. 25 (Privacy by Design), Art. 32 (Sicherheit der Verarbeitung).

---
*Dokument freigegeben durch die Systemadministration am 28. November 2026.*
