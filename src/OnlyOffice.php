<?php
declare(strict_types=1);

namespace Cloud;

use RuntimeException;
use PDO;

class OnlyOffice
{
    public const OFFICE_URL_DEFAULT = '';
    public const JWT_SECRET_DEFAULT = '';

    public static function isEnabled(): bool
    {
        return (int)(Database::getSetting('onlyoffice_enabled', '0')) === 1
            && self::getOfficeUrl() !== ''
            && self::getJwtSecret() !== '';
    }

    public static function getOfficeUrl(): string
    {
        return rtrim(trim((string)(Database::getSetting('onlyoffice_url', self::OFFICE_URL_DEFAULT) ?? self::OFFICE_URL_DEFAULT)), '/');
    }

    public static function getJwtSecret(): string
    {
        return trim((string)(Database::getSetting('onlyoffice_jwt_secret', self::JWT_SECRET_DEFAULT) ?? self::JWT_SECRET_DEFAULT));
    }

    public static function isSupportedFile(string $fileName): bool
    {
        $ext = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));
        return in_array($ext, [
            // Word processing
            'docx', 'doc', 'odt', 'rtf', 'txt', 'html', 'htm',
            // Spreadsheets
            'xlsx', 'xls', 'ods', 'csv',
            // Presentations
            'pptx', 'ppt', 'odp'
        ], true);
    }

    public static function getDocumentType(string $fileName): string
    {
        $ext = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));
        return match ($ext) {
            'xlsx', 'xls', 'ods', 'csv' => 'cell',
            'pptx', 'ppt', 'odp'        => 'slide',
            default                     => 'word',
        };
    }

    public static function isEditable(string $fileName): bool
    {
        $ext = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));
        return in_array($ext, ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'csv', 'txt'], true);
    }

    public static function base64UrlEncode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    public static function base64UrlDecode(string $data): string
    {
        $remainder = strlen($data) % 4;
        if ($remainder) {
            $padlen = 4 - $remainder;
            $data .= str_repeat('=', $padlen);
        }
        return base64_decode(strtr($data, '-_', '+/')) ?: '';
    }

    public static function encodeJwt(array $payload, string $secret): string
    {
        $header = ['alg' => 'HS256', 'typ' => 'JWT'];
        $segments = [
            self::base64UrlEncode((string)json_encode($header, JSON_UNESCAPED_SLASHES)),
            self::base64UrlEncode((string)json_encode($payload, JSON_UNESCAPED_SLASHES)),
        ];
        $signingInput = implode('.', $segments);
        $signature = hash_hmac('sha256', $signingInput, $secret, true);
        $segments[] = self::base64UrlEncode($signature);
        return implode('.', $segments);
    }

    public static function decodeJwt(string $token, string $secret): ?array
    {
        if ($secret === '') {
            return null;
        }
        $parts = explode('.', $token);
        if (count($parts) !== 3) {
            return null;
        }
        [$head64, $payload64, $sig64] = $parts;
        $signingInput = "$head64.$payload64";
        $signature = self::base64UrlDecode($sig64);
        $expectedSignature = hash_hmac('sha256', $signingInput, $secret, true);
        if (!hash_equals($expectedSignature, $signature)) {
            return null;
        }
        $payloadJson = self::base64UrlDecode($payload64);
        $payload = json_decode($payloadJson, true);
        return is_array($payload) ? $payload : null;
    }

    public static function getAppBaseUrl(): string
    {
        $proto = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        $host  = $_SERVER['HTTP_HOST'] ?? ($_SERVER['SERVER_NAME'] ?? 'localhost');
        return "$proto://$host";
    }

    public static function createActionToken(int $fileId, int $userId, string $actionType, int $ttl = 86400, int $versionId = 0): string
    {
        $secret = self::getJwtSecret();
        if ($secret === '') {
            throw new RuntimeException('Weboffice JWT-Secret ist nicht konfiguriert.');
        }
        $payload = [
            'file_id'    => $fileId,
            'user_id'    => $userId,
            'action'     => $actionType,
            'version_id' => $versionId,
            'exp'        => time() + $ttl,
        ];
        return self::encodeJwt($payload, $secret);
    }

    public static function verifyActionToken(string $token, string $expectedAction): ?array
    {
        $secret = self::getJwtSecret();
        if ($secret === '') {
            return null;
        }
        $payload = self::decodeJwt($token, $secret);
        if (!$payload) {
            return null;
        }
        if (($payload['action'] ?? '') !== $expectedAction) {
            return null;
        }
        if (isset($payload['exp']) && $payload['exp'] < time()) {
            return null;
        }
        return $payload;
    }

    public static function buildEditorConfig(int $userId, string $userName, array $file, bool $canEdit, ?array $version = null): array
    {
        $secret    = self::getJwtSecret();
        $officeUrl = self::getOfficeUrl();
        if ($officeUrl === '' || $secret === '') {
            throw new RuntimeException('Weboffice-Server-URL und JWT-Secret müssen in den Admin-Einstellungen konfiguriert werden.');
        }
        $baseUrl   = self::getAppBaseUrl();

        $fileId    = (int)$file['id'];
        $fileName  = (string)$file['name'];
        $ext       = strtolower(pathinfo($fileName, PATHINFO_EXTENSION));
        $docType   = self::getDocumentType($fileName);

        $isVersion = !empty($version);
        $versionId = $isVersion ? (int)$version['id'] : 0;
        $editable  = !$isVersion && $canEdit && self::isEditable($fileName);

        // Download token & Callback token
        $dlToken   = self::createActionToken($fileId, $userId, 'office_download', 86400, $versionId);
        $cbToken   = self::createActionToken($fileId, $userId, 'office_callback');

        $downloadUrl = $baseUrl . '/api.php?action=office_download&token=' . urlencode($dlToken);
        $callbackUrl = $baseUrl . '/api.php?action=office_callback&token=' . urlencode($cbToken);

        // Key must change whenever the document changes (alphanumeric, max 128 chars)
        $docKey = $isVersion
            ? substr(hash('sha256', $fileId . '_ver_' . $version['id'] . '_' . ($version['sha256'] ?? '') . '_' . ($version['size_bytes'] ?? 0)), 0, 32)
            : substr(hash('sha256', $fileId . '_' . ($file['updated_at'] ?? '') . '_' . ($file['storage_name'] ?? '') . '_' . ($file['size_bytes'] ?? 0)), 0, 32);

        $title = $isVersion
            ? pathinfo($fileName, PATHINFO_FILENAME) . ' (Version ' . $version['version_num'] . ').' . $ext
            : $fileName;

        $config = [
            'document' => [
                'fileType' => $ext,
                'key'      => $docKey,
                'title'    => $fileName,
                'url'      => $downloadUrl,
                'permissions' => [
                    'download' => true,
                    'edit'     => $editable,
                    'print'    => true,
                    'review'   => $editable,
                    'comment'  => $editable,
                    'copy'     => true,
                ],
            ],
            'documentType' => $docType,
            'editorConfig' => [
                'callbackUrl' => $callbackUrl,
                'lang'        => 'de',
                'mode'        => $editable ? 'edit' : 'view',
                'coEditing'   => [
                    'mode'   => 'fast',
                    'change' => true,
                ],
                'user'        => [
                    'id'   => (string)$userId . '_' . substr(md5(session_id() . '_' . ($_SERVER['REMOTE_ADDR'] ?? '')), 0, 6),
                    'name' => $userName,
                ],
                'customization' => [
                    'autosave'       => true,
                    'forcesave'      => true,
                    'chat'           => false,
                    'comments'       => true,
                    'zoom'           => 100,
                    'uiTheme'        => 'theme-dark',
                    'compactHeader'  => true,
                    'toolbarNoTabs'  => false,
                    'feedback'       => false,
                    'goback'         => false,
                ],
            ],
        ];

        // Sign configuration with JWT
        $config['token'] = self::encodeJwt($config, $secret);

        return [
            'api_url'  => $officeUrl . '/web-apps/apps/api/documents/api.js',
            'config'   => $config,
            'editable' => $editable,
            'file'     => [
                'id'        => $fileId,
                'name'      => $fileName,
                'extension' => $ext,
                'doc_type'  => $docType,
            ],
        ];
    }

    public static function handleCallback(array $input, int $fileId, int $userId): array
    {
        $status = (int)($input['status'] ?? 0);
        // Status 2 = ready for saving, Status 6 = forcesave
        if ($status === 2 || $status === 6) {
            $downloadUrl = (string)($input['url'] ?? '');
            if ($downloadUrl === '') {
                return ['error' => 1, 'message' => 'Missing download URL'];
            }

            // Validate URL and prevent SSRF to metadata/internal addresses
            $parsed = parse_url($downloadUrl);
            if (!isset($parsed['scheme'], $parsed['host']) || !in_array(strtolower($parsed['scheme']), ['http', 'https'], true)) {
                return ['error' => 1, 'message' => 'Invalid download URL scheme'];
            }
            $host = strtolower($parsed['host']);
            if (in_array($host, ['169.254.169.254', 'metadata.google.internal', 'instance-data', '127.0.0.1', 'localhost'], true)) {
                return ['error' => 1, 'message' => 'Forbidden download host'];
            }

            $tmpPath = Database::CHUNKS_DIR . '/off_cb_' . bin2hex(random_bytes(8));
            $fp = fopen($tmpPath, 'wb');
            if (!$fp) {
                return ['error' => 1, 'message' => 'Failed to create temp file'];
            }

            // Stream edited file directly to disk to minimize PHP memory footprint
            $ch = curl_init($downloadUrl);
            curl_setopt_array($ch, [
                CURLOPT_FILE           => $fp,
                CURLOPT_FOLLOWLOCATION => true,
                CURLOPT_SSL_VERIFYPEER => true,
                CURLOPT_SSL_VERIFYHOST => 2,
                CURLOPT_TIMEOUT        => 120,
            ]);
            $execOk = curl_exec($ch);
            $httpCode = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $err = curl_error($ch);
            curl_close($ch);
            fclose($fp);

            if (!$execOk || $httpCode !== 200 || !is_file($tmpPath) || filesize($tmpPath) === 0) {
                @unlink($tmpPath);
                return ['error' => 1, 'message' => 'Failed to fetch updated file from OnlyOffice: ' . ($err ?: "HTTP $httpCode")];
            }

            $pdo = Database::get();
            $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND deleted_at IS NULL LIMIT 1');
            $stmt->execute([':id' => $fileId]);
            $file = $stmt->fetch();
            if (!$file) {
                @unlink($tmpPath);
                return ['error' => 1, 'message' => 'File not found in storage'];
            }

            $ownerId = (int)$file['owner_id'];
            $newSize = (int)filesize($tmpPath);
            $diffBytes = $newSize - (int)$file['size_bytes'];
            if ($diffBytes > 0 && !Auth::canFitBytes($ownerId, $diffBytes)) {
                @unlink($tmpPath);
                return ['error' => 1, 'message' => 'Quota exceeded'];
            }

            // Archive old version into file history
            FileManager::archiveFileVersion($fileId, $file['storage_name'], (int)$file['size_bytes'], $file['sha256'] ?? '');
            FileManager::purgeThumbnail($file['storage_name']);

            $ext = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));
            $newStorageName = bin2hex(random_bytes(16)) . ($ext !== '' ? '.' . $ext : '');
            $filePath = Database::FILES_DIR . '/' . $newStorageName;

            if (!rename($tmpPath, $filePath)) {
                if (!copy($tmpPath, $filePath)) {
                    @unlink($tmpPath);
                    return ['error' => 1, 'message' => 'Failed to write updated file to disk'];
                }
                @unlink($tmpPath);
            }

            $sha256 = hash_file('sha256', $filePath);
            $upd = $pdo->prepare("
                UPDATE files
                SET storage_name = :sname,
                    size_bytes   = :sz,
                    sha256       = :sha,
                    updated_at   = datetime('now')
                WHERE id = :id
            ");
            $upd->execute([
                ':sname' => $newStorageName,
                ':sz'    => $newSize,
                ':sha'   => $sha256,
                ':id'    => $fileId,
            ]);
        }

        return ['error' => 0];
    }

    public static function createOfficeDocument(int $userId, ?int $folderId, string $rawName, string $type): array
    {
        $templateMap = [
            'docx' => __DIR__ . '/../assets/templates/new.docx',
            'xlsx' => __DIR__ . '/../assets/templates/new.xlsx',
            'pptx' => __DIR__ . '/../assets/templates/new.pptx',
        ];

        $ext = match ($type) {
            'cell', 'spreadsheet', 'excel', 'xlsx' => 'xlsx',
            'slide', 'presentation', 'powerpoint', 'pptx' => 'pptx',
            default => 'docx',
        };

        $tplPath = $templateMap[$ext] ?? null;
        if (!$tplPath || !is_file($tplPath)) {
            throw new RuntimeException('Weboffice-Vorlage nicht gefunden.');
        }

        $cleanName = FileManager::sanitizeName($rawName);
        if ($cleanName === '') {
            $cleanName = match ($ext) {
                'xlsx'  => 'Neue Tabelle',
                'pptx'  => 'Neue Präsentation',
                default => 'Neues Dokument',
            };
        }

        if (!str_ends_with(strtolower($cleanName), '.' . $ext)) {
            $cleanName .= '.' . $ext;
        }

        $access = FileManager::canWriteFolder($userId, $folderId);
        $tmp = Database::CHUNKS_DIR . '/off_' . bin2hex(random_bytes(8)) . '.' . $ext;
        if (!copy($tplPath, $tmp)) {
            throw new RuntimeException('Konnte Vorlage nicht kopieren.');
        }

        return FileManager::storeAssembledFile($access['effective_owner_id'], $folderId, $cleanName, $tmp);
    }
}
