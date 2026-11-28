<?php

namespace Cloud;

use PDO;
use RuntimeException;
use Throwable;
use ZipArchive;

class BackupManager
{
    /**
     * Creates a consistent database & configuration backup ZIP archive.
     * Returns the absolute path to the generated ZIP file.
     */
    public static function createBackup(): string
    {
        Auth::requireAdmin();

        $pdo = Database::pdo();
        $dbFile = Database::DB_FILE;
        if (!file_exists($dbFile)) {
            throw new RuntimeException('Datenbankdatei nicht gefunden: ' . $dbFile);
        }

        $tmpDir = sys_get_temp_dir();
        $uniqueId = bin2hex(random_bytes(6));
        $dbSnapshot = $tmpDir . '/purecloud_snap_' . $uniqueId . '.sqlite';

        // 1. Create a 100% consistent live SQLite snapshot
        $snapshotSuccess = false;
        try {
            // VACUUM INTO is atomic, defragmented and safe under concurrency (SQLite 3.27+)
            $pdo->exec('VACUUM INTO ' . $pdo->quote($dbSnapshot));
            $snapshotSuccess = file_exists($dbSnapshot) && filesize($dbSnapshot) > 0;
        } catch (Throwable $e) {
            $snapshotSuccess = false;
        }

        if (!$snapshotSuccess) {
            // Fallback: Safe file copy
            if (!copy($dbFile, $dbSnapshot)) {
                throw new RuntimeException('Fehler beim Erstellen des Datenbank-Snapshots.');
            }
        }

        // 2. Build metadata manifest
        $manifest = [
            'app'          => 'PureCloud',
            'version'      => '1.0.0',
            'created_at'   => date('c'),
            'timestamp'    => time(),
            'php_version'  => PHP_VERSION,
            'os'           => PHP_OS,
            'db_sha256'    => hash_file('sha256', $dbSnapshot),
            'stats'        => [
                'users'         => (int)$pdo->query('SELECT COUNT(*) FROM users')->fetchColumn(),
                'files'         => (int)$pdo->query('SELECT COUNT(*) FROM files WHERE deleted_at IS NULL')->fetchColumn(),
                'folders'       => (int)$pdo->query('SELECT COUNT(*) FROM folders WHERE deleted_at IS NULL')->fetchColumn(),
                'public_shares' => (int)$pdo->query('SELECT COUNT(*) FROM public_shares')->fetchColumn(),
            ],
        ];

        // 3. Create ZIP Archive
        $zipName = 'purecloud-backup-' . date('Y-m-d_His') . '.zip';
        $zipPath = $tmpDir . '/' . $zipName;

        $zip = new ZipArchive();
        if ($zip->open($zipPath, ZipArchive::CREATE | ZipArchive::OVERWRITE) !== true) {
            @unlink($dbSnapshot);
            throw new RuntimeException('ZIP-Archiv konnte nicht erstellt werden.');
        }

        // Add database snapshot
        $zip->addFile($dbSnapshot, 'database.sqlite');

        // Add config.php if present
        $configPath = dirname(__DIR__) . '/config/config.php';
        if (file_exists($configPath)) {
            $zip->addFile($configPath, 'config/config.php');
        }

        // Add manifest.json
        $zip->addFromString('manifest.json', json_encode($manifest, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));

        // Add README for disaster recovery instructions
        $readme = "# PureCloud Notfall-Wiederherstellung (Disaster Recovery)\n\n"
            . "Dieses Backup enthält:\n"
            . "- `database.sqlite`: Der vollständige Datenbankstand zum Zeitpunkt der Erstellung.\n"
            . "- `config/config.php`: Die Server- und Sicherheitseinstellungen.\n"
            . "- `manifest.json`: Technische Metadaten und Prüfsummen.\n\n"
            . "## Wiederherstellung:\n"
            . "1. PureCloud Webserver stoppen.\n"
            . "2. `database.sqlite` in das Verzeichnis `storage/database.sqlite` kopieren.\n"
            . "3. Falls erforderlich, `config/config.php` wiederherstellen.\n"
            . "4. Dateiberechtigungen prüfen (z. B. chown -R www-data:www-data storage/).\n"
            . "5. Webserver starten.\n";
        $zip->addFromString('README.txt', $readme);

        $zip->close();
        @unlink($dbSnapshot);

        AuditLogger::log(
            action: 'backup.created',
            details: "Vollständiges Backup ($zipName, " . round(filesize($zipPath) / 1024, 1) . ' KB) erstellt.',
            severity: AuditLogger::SEVERITY_INFO
        );

        return $zipPath;
    }

    /**
     * Streams backup ZIP to client and cleans up temporary file on exit.
     */
    public static function streamBackup(string $zipPath): void
    {
        if (!file_exists($zipPath)) {
            throw new RuntimeException('Backup-Datei nicht gefunden.');
        }

        $filename = basename($zipPath);
        $filesize = filesize($zipPath);

        register_shutdown_function(function () use ($zipPath) {
            if (file_exists($zipPath)) {
                @unlink($zipPath);
            }
        });

        if (ob_get_level()) {
            ob_end_clean();
        }

        header('Content-Type: application/zip');
        header('Content-Disposition: attachment; filename="' . $filename . '"');
        header('Content-Length: ' . $filesize);
        header('Cache-Control: no-cache, no-store, must-revalidate');
        header('Pragma: no-cache');
        header('Expires: 0');

        readfile($zipPath);
        exit;
    }
}
