<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';

use Cloud\AppUpdater;
use Cloud\AuditLogger;
use Cloud\Auth;
use Cloud\BackupManager;
use Cloud\CryptoVault;
use Cloud\Database;
use Cloud\FileManager;
use Cloud\FunctionalTestSuite;
use Cloud\LdapAuth;
use Cloud\NotificationManager;
use Cloud\OnlyOffice;
use Cloud\PdfStudio;
use Cloud\PhotoStudio;
use Cloud\SelfTest;
use Cloud\ShareManager;
use Cloud\TwoFactor;
use Cloud\UserManager;

Auth::startSession();
Auth::sendSecurityHeaders();

if (!isset($_SESSION['last_auto_purge']) || (time() - (int)$_SESSION['last_auto_purge'] > 3600)) {
    $_SESSION['last_auto_purge'] = time();
    $purgeDays = (int)(Database::getSetting('trash_retention_days') ?? Database::getSetting('trash_auto_purge_days') ?? 30);
    if ($purgeDays > 0) {
        FileManager::autoPurgeTrash($purgeDays);
    }
}

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
$input  = [];
if ($method === 'POST') {
    $contentType = $_SERVER['CONTENT_TYPE'] ?? '';
    if (stripos($contentType, 'application/json') !== false) {
        $raw = file_get_contents('php://input');
        $decoded = is_string($raw) ? json_decode($raw, true) : null;
        if (is_array($decoded)) {
            $input = $decoded;
        }
    } else {
        $input = $_POST;
    }
}

$action = (string)($_GET['action'] ?? $input['action'] ?? '');

function jsonResponse(array $data, int $status = 200): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store, no-cache, must-revalidate');
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

try {
    // 1. Unauthenticated / Setup / Auth endpoints
    if ($action === 'setup_admin' && $method === 'POST') {
        $user = UserManager::createFirstAdmin(
            (string)($input['username'] ?? ''),
            (string)($input['display_name'] ?? ''),
            (string)($input['password'] ?? ''),
            (string)($input['app_name'] ?? 'PureCloud')
        );
        jsonResponse([
            'ok'         => true,
            'user'       => $user,
            'csrf_token' => Auth::csrfToken(),
        ]);
    }

    if ($action === 'login' && $method === 'POST') {
        $loginRes = Auth::login(
            (string)($input['username'] ?? ''),
            (string)($input['password'] ?? ''),
            !empty($input['remember'])
        );
        if (!$loginRes) {
            jsonResponse(['ok' => false, 'error' => 'Ungültiger Benutzername oder Passwort.'], 401);
        }
        if (!empty($loginRes['two_factor_required'])) {
            jsonResponse(['ok' => true] + $loginRes);
        }
        jsonResponse([
            'ok'                   => true,
            'two_factor_required'  => false,
            'user'                 => $loginRes['user'],
            'csrf_token'           => Auth::csrfToken(),
            'failed_login_warning' => $loginRes['failed_login_warning'] ?? null,
            'password_expired'     => $loginRes['password_expired'] ?? false,
            'setup_2fa_required'   => $loginRes['setup_2fa_required'] ?? false,
        ]);
    }

    if ($action === 'verify_2fa' && $method === 'POST') {
        Auth::assertNotRateLimited('2fa');
        $pendingUid = (int)($_SESSION['pending_2fa_user_id'] ?? 0);
        if ($pendingUid <= 0) {
            jsonResponse(['ok' => false, 'error' => 'Keine offene 2FA-Anmeldung gefunden. Bitte erneut anmelden.'], 401);
        }
        $attempts = (int)($_SESSION['pending_2fa_attempts'] ?? 0) + 1;
        $_SESSION['pending_2fa_attempts'] = $attempts;
        if ($attempts > 5) {
            unset($_SESSION['pending_2fa_user_id'], $_SESSION['pending_2fa_attempts']);
            Auth::recordFailedAttempt('2fa', null, 5, 600, 600);
            jsonResponse(['ok' => false, 'error' => 'Zu viele ungültige 2FA-Versuche. Bitte melden Sie sich erneut an.'], 429);
        }

        $mType = (string)($input['method'] ?? 'totp');
        $code  = (string)($input['code'] ?? '');
        $pdo   = Database::get();
        $stmt  = $pdo->prepare('SELECT totp_secret, totp_enabled FROM users WHERE id = :id AND is_active = 1 LIMIT 1');
        $stmt->execute([':id' => $pendingUid]);
        $uRow  = $stmt->fetch();
        if (!$uRow) {
            jsonResponse(['ok' => false, 'error' => 'Benutzerkonto nicht gefunden.'], 401);
        }

        if ($mType === 'email') {
            if (!TwoFactor::verifyEmailCode($pendingUid, $code)) {
                Auth::recordFailedAttempt('2fa', null, 5, 600, 600);
                jsonResponse(['ok' => false, 'error' => 'Ungültiger oder abgelaufener E-Mail-Sicherheitscode.'], 401);
            }
        } else {
            if (!TwoFactor::verifyTotpCode((string)$uRow['totp_secret'], $code)) {
                Auth::recordFailedAttempt('2fa', null, 5, 600, 600);
                jsonResponse(['ok' => false, 'error' => 'Ungültiger 6-stelliger Authenticator-Code.'], 401);
            }
        }

        $loggedInUser = Auth::completeLoginForUserId($pendingUid);
        $secFlags = Auth::checkLoginSecurityFlags($pendingUid);
        jsonResponse([
            'ok'                   => true,
            'user'                 => $loggedInUser,
            'csrf_token'           => Auth::csrfToken(),
            'failed_login_warning' => $secFlags['failed_login_warning'] ?? null,
            'password_expired'     => $secFlags['password_expired'] ?? false,
            'setup_2fa_required'   => $secFlags['setup_2fa_required'] ?? false,
        ]);
    }

    if ($action === 'send_email_2fa' && $method === 'POST') {
        Auth::assertNotRateLimited('2fa_mail');
        $pendingUid = (int)($_SESSION['pending_2fa_user_id'] ?? 0);
        if ($pendingUid <= 0) {
            jsonResponse(['ok' => false, 'error' => 'Keine offene 2FA-Anmeldung gefunden.'], 401);
        }
        Auth::recordFailedAttempt('2fa_mail', 5, 300, 300);
        $masked = TwoFactor::sendEmailCode($pendingUid);
        jsonResponse(['ok' => true, 'masked_email' => $masked]);
    }

    if ($action === 'passkey_login_options' && $method === 'POST') {
        $pendingUid = !empty($_SESSION['pending_2fa_user_id']) ? (int)$_SESSION['pending_2fa_user_id'] : null;
        $username   = (string)($input['username'] ?? '');
        $opts       = TwoFactor::getPasskeyLoginOptions($pendingUid, $username);
        jsonResponse(['ok' => true] + $opts);
    }

    if ($action === 'passkey_login_verify' && $method === 'POST') {
        $pendingUid   = !empty($_SESSION['pending_2fa_user_id']) ? (int)$_SESSION['pending_2fa_user_id'] : null;
        $loggedInUser = TwoFactor::verifyPasskeyLogin($input, $pendingUid);
        $secFlags     = Auth::checkLoginSecurityFlags((int)$loggedInUser['id']);
        jsonResponse([
            'ok'                   => true,
            'user'                 => $loggedInUser,
            'csrf_token'           => Auth::csrfToken(),
            'failed_login_warning' => $secFlags['failed_login_warning'] ?? null,
            'password_expired'     => $secFlags['password_expired'] ?? false,
            'setup_2fa_required'   => $secFlags['setup_2fa_required'] ?? false,
        ]);
    }

    if ($action === 'logout' && $method === 'POST') {
        Auth::logout();
        jsonResponse(['ok' => true]);
    }

    // OnlyOffice integration endpoints (authenticated via HMAC-SHA256 JWT Action Token)
    if ($action === 'office_download') {
        $token = (string)($_GET['token'] ?? '');
        $payload = OnlyOffice::verifyActionToken($token, 'office_download');
        if (!$payload) {
            http_response_code(403);
            echo 'Ungültiger oder abgelaufener Token.';
            exit;
        }
        $fileId    = (int)$payload['file_id'];
        $versionId = (int)($payload['version_id'] ?? 0);
        $pdo       = Database::get();

        if ($versionId > 0) {
            $stmt = $pdo->prepare('SELECT v.*, f.name, f.mime_type FROM file_versions v JOIN files f ON f.id = v.file_id WHERE v.id = :vid AND v.file_id = :fid LIMIT 1');
            $stmt->execute([':vid' => $versionId, ':fid' => $fileId]);
            $ver = $stmt->fetch();
            if (!$ver) {
                http_response_code(404);
                echo 'Version nicht gefunden.';
                exit;
            }
            $filePath = Database::FILES_DIR . '/' . basename($ver['storage_name']);
            if (!is_file($filePath)) {
                http_response_code(404);
                echo 'Physische Datei nicht gefunden.';
                exit;
            }
            FileManager::streamPhysicalFile($filePath, $ver['name'], $ver['mime_type'], false);
            exit;
        }

        $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND deleted_at IS NULL LIMIT 1');
        $stmt->execute([':id' => $fileId]);
        $file = $stmt->fetch();
        if (!$file) {
            http_response_code(404);
            echo 'Datei nicht gefunden.';
            exit;
        }
        $filePath = Database::FILES_DIR . '/' . basename($file['storage_name']);
        if (!is_file($filePath)) {
            http_response_code(404);
            echo 'Physische Datei nicht gefunden.';
            exit;
        }
        FileManager::streamPhysicalFile($filePath, $file['name'], $file['mime_type'], false);
    }

    if ($action === 'office_callback' && $method === 'POST') {
        $token = (string)($_GET['token'] ?? '');
        $payload = OnlyOffice::verifyActionToken($token, 'office_callback');
        if (!$payload) {
            jsonResponse(['error' => 1, 'message' => 'Invalid or expired callback token'], 403);
        }
        $fileId = (int)$payload['file_id'];
        $actionUserId = (int)$payload['user_id'];
        $res = OnlyOffice::handleCallback($input, $fileId, $actionUserId);
        jsonResponse($res);
    }

    if ($action === 'office_get_image_url') {
        $user = Auth::currentUser();
        if (!$user) {
            jsonResponse(['ok' => false, 'error' => 'Nicht angemeldet.'], 401);
        }
        $userId = (int)$user['id'];
        $imageId = (int)($_GET['id'] ?? 0);
        $access = FileManager::resolveFileAccess($userId, $imageId);
        if (!$access || !$access['file']) {
            jsonResponse(['ok' => false, 'error' => 'Datei nicht gefunden oder kein Zugriff.'], 404);
        }
        $file = $access['file'];
        if ((int)($file['is_encrypted'] ?? 0) === 1) {
            jsonResponse(['ok' => false, 'error' => 'Verschlüsselte Bilder können nicht direkt eingefügt werden.'], 400);
        }
        $token = OnlyOffice::createActionToken($imageId, $userId, 'office_download');
        $baseUrl = OnlyOffice::getAppBaseUrl();
        $downloadUrl = $baseUrl . '/api.php?action=office_download&token=' . urlencode($token);
        $ext = strtolower(pathinfo((string)$file['name'], PATHINFO_EXTENSION)) ?: 'png';
        jsonResponse([
            'ok'       => true,
            'url'      => $downloadUrl,
            'fileType' => $ext,
            'name'     => $file['name'],
        ]);
    }

    // PDF-Werkstatt integration endpoints (authenticated via HMAC Action Token)
    if ($action === 'pdf_studio_download') {
        $token = (string)($_GET['token'] ?? '');
        $payload = PdfStudio::verifyToken($token);
        if (!$payload || ($payload['action'] ?? '') !== 'pdf_studio_handoff') {
            http_response_code(403);
            echo 'Ungültiger oder abgelaufener Token.';
            exit;
        }
        $fileId = (int)$payload['file_id'];
        $pdo = Database::get();
        $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND deleted_at IS NULL LIMIT 1');
        $stmt->execute([':id' => $fileId]);
        $file = $stmt->fetch();
        if (!$file) {
            http_response_code(404);
            echo 'Datei nicht gefunden.';
            exit;
        }
        $filePath = Database::FILES_DIR . '/' . basename($file['storage_name']);
        if (!is_file($filePath)) {
            http_response_code(404);
            echo 'Physische Datei nicht gefunden.';
            exit;
        }
        FileManager::streamPhysicalFile($filePath, $file['name'], 'application/pdf', false);
        exit;
    }

    if ($action === 'pdf_studio_save' && $method === 'POST') {
        $token = (string)($_POST['token'] ?? $_GET['token'] ?? '');
        $payload = PdfStudio::verifyToken($token);
        if (!$payload || ($payload['action'] ?? '') !== 'pdf_studio_handoff') {
            jsonResponse(['ok' => false, 'error' => 'Ungültiger oder abgelaufener Token.'], 403);
        }
        $canWrite = !empty($payload['can_write']);
        if (!$canWrite) {
            $access = FileManager::resolveFileAccess($userId, $fileId);
            $canWrite = in_array($access['permission'] ?? '', ['owner', 'write'], true);
        }
        if (!$canWrite) {
            jsonResponse(['ok' => false, 'error' => 'Keine Schreibberechtigung für diese Datei.'], 403);
        }
        $fileId = (int)$payload['file_id'];
        $userId = (int)$payload['user_id'];

        $pdo = Database::get();
        $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND deleted_at IS NULL LIMIT 1');
        $stmt->execute([':id' => $fileId]);
        $file = $stmt->fetch();
        if (!$file) {
            jsonResponse(['ok' => false, 'error' => 'Datei in PureCloud nicht gefunden.'], 404);
        }

        $tmpPath = Database::CHUNKS_DIR . '/pdf_save_' . bin2hex(random_bytes(8));
        $written = false;

        if (isset($_FILES['file']) && is_uploaded_file($_FILES['file']['tmp_name'])) {
            $written = move_uploaded_file($_FILES['file']['tmp_name'], $tmpPath);
        } elseif (isset($_POST['pdf_base64'])) {
            $raw = base64_decode((string)$_POST['pdf_base64']);
            if ($raw !== false && strlen($raw) > 10) {
                file_put_contents($tmpPath, $raw);
                $written = true;
            }
        } else {
            $rawInput = file_get_contents('php://input');
            if (strlen($rawInput) > 10 && substr($rawInput, 0, 4) === '%PDF') {
                file_put_contents($tmpPath, $rawInput);
                $written = true;
            }
        }

        if (!$written || !is_file($tmpPath) || filesize($tmpPath) === 0) {
            @unlink($tmpPath);
            jsonResponse(['ok' => false, 'error' => 'Keine gültigen PDF-Daten empfangen.'], 400);
        }

        $ownerId = (int)$file['owner_id'];
        $newSize = (int)filesize($tmpPath);
        $diffBytes = $newSize - (int)$file['size_bytes'];
        if ($diffBytes > 0 && !Auth::canFitBytes($ownerId, $diffBytes)) {
            @unlink($tmpPath);
            jsonResponse(['ok' => false, 'error' => 'Speicherplatz-Kontingent (Quota) überschritten.'], 400);
        }

        // Archive previous version in revision history
        FileManager::archiveFileVersion($fileId, $file['storage_name'], (int)$file['size_bytes'], $file['sha256'] ?? '');
        FileManager::purgeThumbnail($file['storage_name']);

        $ext = 'pdf';
        $newStorageName = bin2hex(random_bytes(16)) . '.' . $ext;
        $destPath = Database::FILES_DIR . '/' . $newStorageName;

        if (!rename($tmpPath, $destPath)) {
            if (!copy($tmpPath, $destPath)) {
                @unlink($tmpPath);
                jsonResponse(['ok' => false, 'error' => 'Konnte Datei nicht auf dem Speicher ablegen.'], 500);
            }
            @unlink($tmpPath);
        }

        $sha256 = hash_file('sha256', $destPath);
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

        if ($diffBytes !== 0) {
            Auth::adjustUsedBytes($ownerId, $diffBytes);
        }

        jsonResponse([
            'ok'      => true,
            'message' => 'Dokument erfolgreich in PureCloud gespeichert.',
            'file_id' => $fileId,
            'size'    => $newSize,
        ]);
    }

    // Photo-Werkstatt integration endpoints (authenticated via HMAC Action Token)
    if ($action === 'photo_studio_download') {
        $token = (string)($_GET['token'] ?? '');
        $payload = PhotoStudio::verifyToken($token);
        if (!$payload || ($payload['action'] ?? '') !== 'photo_studio_handoff') {
            http_response_code(403);
            echo 'Ungültiger oder abgelaufener Token.';
            exit;
        }
        $fileId = (int)$payload['file_id'];
        $pdo = Database::get();
        $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND deleted_at IS NULL LIMIT 1');
        $stmt->execute([':id' => $fileId]);
        $file = $stmt->fetch();
        if (!$file) {
            http_response_code(404);
            echo 'Datei nicht gefunden.';
            exit;
        }
        $filePath = Database::FILES_DIR . '/' . basename($file['storage_name']);
        if (!is_file($filePath)) {
            http_response_code(404);
            echo 'Physische Datei nicht gefunden.';
            exit;
        }
        FileManager::streamPhysicalFile($filePath, $file['name'], $file['mime_type'] ?: 'image/jpeg', false);
        exit;
    }

    if ($action === 'photo_studio_save' && $method === 'POST') {
        $token = (string)($_POST['token'] ?? $_GET['token'] ?? '');
        $payload = PhotoStudio::verifyToken($token);
        if (!$payload || ($payload['action'] ?? '') !== 'photo_studio_handoff') {
            jsonResponse(['ok' => false, 'error' => 'Ungültiger oder abgelaufener Token.'], 403);
        }
        $canWrite = !empty($payload['can_write']);
        $fileId = (int)$payload['file_id'];
        $userId = (int)$payload['user_id'];
        if (!$canWrite) {
            $access = FileManager::resolveFileAccess($userId, $fileId);
            $canWrite = in_array($access['permission'] ?? '', ['owner', 'write'], true);
        }
        if (!$canWrite) {
            jsonResponse(['ok' => false, 'error' => 'Keine Schreibberechtigung für diese Datei.'], 403);
        }

        $pdo = Database::get();
        $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND deleted_at IS NULL LIMIT 1');
        $stmt->execute([':id' => $fileId]);
        $file = $stmt->fetch();
        if (!$file) {
            jsonResponse(['ok' => false, 'error' => 'Datei in PureCloud nicht gefunden.'], 404);
        }

        $tmpPath = Database::CHUNKS_DIR . '/photo_save_' . bin2hex(random_bytes(8));
        $written = false;

        if (isset($_FILES['file']) && is_uploaded_file($_FILES['file']['tmp_name'])) {
            $written = move_uploaded_file($_FILES['file']['tmp_name'], $tmpPath);
        } elseif (isset($_POST['image_base64'])) {
            $raw = base64_decode((string)$_POST['image_base64']);
            if ($raw !== false && strlen($raw) > 10) {
                file_put_contents($tmpPath, $raw);
                $written = true;
            }
        } else {
            $rawInput = file_get_contents('php://input');
            if (strlen($rawInput) > 10) {
                file_put_contents($tmpPath, $rawInput);
                $written = true;
            }
        }

        if (!$written || !is_file($tmpPath) || filesize($tmpPath) === 0) {
            @unlink($tmpPath);
            jsonResponse(['ok' => false, 'error' => 'Keine gültigen Bilddaten empfangen.'], 400);
        }

        $ownerId = (int)$file['owner_id'];
        $newSize = (int)filesize($tmpPath);
        $diffBytes = $newSize - (int)$file['size_bytes'];
        if ($diffBytes > 0 && !Auth::canFitBytes($ownerId, $diffBytes)) {
            @unlink($tmpPath);
            jsonResponse(['ok' => false, 'error' => 'Speicherplatz-Kontingent (Quota) überschritten.'], 400);
        }

        // Archive previous version in revision history
        FileManager::archiveFileVersion($fileId, $file['storage_name'], (int)$file['size_bytes'], $file['sha256'] ?? '');
        FileManager::purgeThumbnail($file['storage_name']);

        $ext = strtolower(pathinfo((string)$file['name'], PATHINFO_EXTENSION)) ?: 'jpg';
        $newStorageName = bin2hex(random_bytes(16)) . '.' . $ext;
        $destPath = Database::FILES_DIR . '/' . $newStorageName;

        if (!rename($tmpPath, $destPath)) {
            if (!copy($tmpPath, $destPath)) {
                @unlink($tmpPath);
                jsonResponse(['ok' => false, 'error' => 'Konnte Datei nicht auf dem Speicher ablegen.'], 500);
            }
            @unlink($tmpPath);
        }

        $sha256 = hash_file('sha256', $destPath);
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

        if ($diffBytes !== 0) {
            Auth::adjustUsedBytes($ownerId, $diffBytes);
        }

        AuditLogger::log('photo_studio_save', 'file', $fileId, $file['name'], "Bearbeitetes Foto aus Photo-Werkstatt gespeichert ({$newSize} Bytes)", $userId);

        jsonResponse([
            'ok'      => true,
            'message' => 'Foto erfolgreich in PureCloud gespeichert.',
            'file_id' => $fileId,
            'size'    => $newSize,
        ]);
    }

    // 2. Require authenticated user for all remaining endpoints
    $user = Auth::currentUser();
    if (!$user) {
        jsonResponse(['ok' => false, 'error' => 'Nicht angemeldet.', 'auth_required' => true], 401);
    }
    $userId = (int)$user['id'];

    // Verify CSRF on all POST requests (unless authenticated via Basic Auth for desktop sync/API)
    $hasBasicAuth = !empty($_SERVER['PHP_AUTH_USER']) || !empty($_SERVER['HTTP_AUTHORIZATION']) || !empty($_SERVER['REDIRECT_HTTP_AUTHORIZATION']);
    if ($method === 'POST' && !$hasBasicAuth) {
        $csrfHeader = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? ($input['csrf_token'] ?? null);
        if (!Auth::verifyCsrf(is_string($csrfHeader) ? $csrfHeader : null)) {
            jsonResponse(['ok' => false, 'error' => 'Ungültiges Sicherheits-Token (CSRF). Bitte Seite neu laden.'], 403);
        }
    }

    switch ($action) {
        case 'office_config':
            if (!OnlyOffice::isEnabled()) {
                jsonResponse(['ok' => false, 'error' => 'Weboffice ist derzeit deaktiviert.'], 400);
            }
            $fileId = (int)($_GET['id'] ?? $input['id'] ?? 0);
            if ($fileId <= 0) {
                jsonResponse(['ok' => false, 'error' => 'Keine Datei-ID angegeben.'], 400);
            }
            $access = FileManager::resolveFileAccess($userId, $fileId);
            if (!$access) {
                jsonResponse(['ok' => false, 'error' => 'Zugriff verweigert.'], 403);
            }
            $file = $access['file'];
            if ((int)$file['is_encrypted'] === 1) {
                jsonResponse(['ok' => false, 'error' => 'Verschlüsselte Dateien müssen vor dem Bearbeiten im Tresor entschlüsselt werden.'], 400);
            }
            if (!OnlyOffice::isSupportedFile((string)$file['name'])) {
                jsonResponse(['ok' => false, 'error' => 'Dieser Dateityp wird vom Weboffice nicht unterstützt.'], 400);
            }
            $canEdit = in_array($access['permission'], ['owner', 'write'], true);
            $userName = (string)($user['display_name'] ?: $user['username']);
            $cfg = OnlyOffice::buildEditorConfig($userId, $userName, $file, $canEdit);
            jsonResponse(['ok' => true, 'data' => $cfg]);

        case 'create_office_document':
            if ($method !== 'POST') {
                jsonResponse(['ok' => false, 'error' => 'Method not allowed.'], 405);
            }
            $folderId = isset($input['folder_id']) && $input['folder_id'] !== '' ? (int)$input['folder_id'] : null;
            $name     = (string)($input['name'] ?? '');
            $type     = (string)($input['type'] ?? 'docx');
            $created  = OnlyOffice::createOfficeDocument($userId, $folderId, $name, $type);
            jsonResponse(['ok' => true, 'file' => $created]);

        case 'current_user':
            jsonResponse([
                'ok'   => true,
                'user' => [
                    'id'           => $user['id'],
                    'username'     => $user['username'],
                    'display_name' => $user['display_name'],
                    'used_bytes'   => $user['used_bytes'],
                    'quota_bytes'  => $user['quota_bytes'],
                ],
            ]);

        case 'sync_manifest':
            $manifest = FileManager::getSyncManifest($userId);
            jsonResponse([
                'ok'   => true,
                'data' => $manifest,
                'user' => [
                    'id'           => $user['id'],
                    'username'     => $user['username'],
                    'display_name' => $user['display_name'],
                    'used_bytes'   => $user['used_bytes'],
                    'quota_bytes'  => $user['quota_bytes'],
                ],
            ]);
        case 'list':
            $view     = (string)($_GET['view'] ?? 'files');
            $folderId = isset($_GET['folder_id']) && $_GET['folder_id'] !== '' ? (int)$_GET['folder_id'] : null;
            $search   = (string)($_GET['search'] ?? '');
            $listing  = FileManager::listView($userId, $folderId, $view, $search);
            $user     = Auth::currentUser();
            jsonResponse([
                'ok'   => true,
                'data' => $listing,
                'user' => [
                    'used_bytes'  => $user['used_bytes'],
                    'quota_bytes' => $user['quota_bytes'],
                ],
                'settings' => [
                    'onlyoffice_enabled'   => OnlyOffice::isEnabled(),
                    'pdf_studio_enabled'   => PdfStudio::isEnabled(),
                    'photo_studio_enabled' => PhotoStudio::isEnabled(),
                ],
            ]);

        case 'folder_tree':
            jsonResponse([
                'ok'      => true,
                'folders' => FileManager::getFolderTree($userId),
            ]);

        case 'office_list_images':
            $pdo = Database::get();
            $stmt = $pdo->prepare("
                SELECT DISTINCT f.id, f.name, f.size_bytes, f.mime_type, f.storage_name, f.updated_at
                FROM files f
                LEFT JOIN user_shares us ON us.item_type = 'file' AND us.item_id = f.id AND us.target_user_id = :uid
                LEFT JOIN group_shares gs ON gs.item_type = 'file' AND gs.item_id = f.id AND gs.target_group_id IN (
                    SELECT group_id FROM group_members WHERE user_id = :uid
                )
                WHERE (f.owner_id = :uid OR us.id IS NOT NULL OR gs.id IS NOT NULL)
                  AND f.deleted_at IS NULL
                  AND f.is_encrypted = 0
                  AND (
                      f.mime_type LIKE 'image/%'
                      OR f.name LIKE '%.png'
                      OR f.name LIKE '%.jpg'
                      OR f.name LIKE '%.jpeg'
                      OR f.name LIKE '%.webp'
                      OR f.name LIKE '%.gif'
                      OR f.name LIKE '%.bmp'
                      OR f.name LIKE '%.svg'
                      OR f.name LIKE '%.heic'
                      OR f.name LIKE '%.heif'
                  )
                ORDER BY f.updated_at DESC
                LIMIT 100
            ");
            $stmt->execute([':uid' => $userId]);
            $images = $stmt->fetchAll(PDO::FETCH_ASSOC);
            jsonResponse([
                'ok' => true,
                'images' => $images,
            ]);

        case 'thumb':
            $versionId = (int)($_GET['version_id'] ?? 0);
            if ($versionId > 0) {
                $pdo = Database::get();
                $vStmt = $pdo->prepare('SELECT v.*, f.name, f.mime_type FROM file_versions v JOIN files f ON f.id = v.file_id WHERE v.id = :vid LIMIT 1');
                $vStmt->execute([':vid' => $versionId]);
                $verRow = $vStmt->fetch();
                if (!$verRow || !FileManager::resolveFileAccess($userId, (int)$verRow['file_id'])) {
                    http_response_code(404);
                    exit;
                }
                FileManager::serveThumbnail([
                    'storage_name' => $verRow['storage_name'],
                    'mime_type'    => $verRow['mime_type'],
                    'name'         => $verRow['name'],
                ]);
                exit;
            }
            $fileId = (int)($_GET['id'] ?? 0);
            $access = FileManager::resolveFileAccess($userId, $fileId);
            if (!$access) {
                http_response_code(404);
                exit;
            }
            $thumbFile = $access['file'];
            if (!empty($thumbFile['alias_target_id'])) {
                $targetAccess = FileManager::resolveFileAccess($userId, (int)$thumbFile['alias_target_id']);
                if ($targetAccess) {
                    $thumbFile = $targetAccess['file'];
                }
            }
            FileManager::serveThumbnail($thumbFile);

        case 'download':
            $fileId = (int)($_GET['id'] ?? $input['id'] ?? 0);
            $inline = !empty($_GET['inline']) || !empty($input['inline']);
            $access = FileManager::resolveFileAccess($userId, $fileId);
            if (!$access) {
                http_response_code(404);
                exit('Datei nicht gefunden oder kein Zugriff.');
            }
            $file = $access['file'];
            if (!empty($file['alias_target_id'])) {
                $targetAccess = FileManager::resolveFileAccess($userId, (int)$file['alias_target_id']);
                if ($targetAccess) {
                    $file['storage_name'] = $targetAccess['file']['storage_name'];
                    $file['is_encrypted'] = $targetAccess['file']['is_encrypted'];
                    $file['mime_type']    = $targetAccess['file']['mime_type'];
                }
            }
            $path = Database::FILES_DIR . '/' . basename($file['storage_name']);

            // If encrypted and a vault_password is supplied, decrypt on the fly
            $vaultPassword = (string)($input['vault_password'] ?? $_GET['vault_password'] ?? '');
            if ((int)$file['is_encrypted'] === 1 && $vaultPassword !== '') {
                Auth::assertNotRateLimited('vault');
                try {
                    $plaintext = CryptoVault::decryptToBytes($path, $vaultPassword);
                } catch (Throwable $ve) {
                    Auth::recordFailedAttempt('vault', 10, 900, 900);
                    throw $ve;
                }
                Auth::clearRateLimit('vault');
                $safeName  = str_replace(['"', "\r", "\n"], '', $file['name']);
                header('Content-Type: ' . $file['mime_type']);
                header('Content-Length: ' . strlen($plaintext));
                header('Content-Disposition: attachment; filename="' . $safeName . '"; filename*=UTF-8\'\'' . rawurlencode($file['name']));
                header('X-Content-Type-Options: nosniff');
                header("Content-Security-Policy: default-src 'none'; sandbox");
                echo $plaintext;
                exit;
            }

            FileManager::streamPhysicalFile($path, $file['name'], $file['mime_type'], $inline);

        case 'download_version':
            $versionId = (int)($_GET['version_id'] ?? $input['version_id'] ?? 0);
            $inline = !empty($_GET['inline']) || !empty($input['inline']);
            FileManager::downloadFileVersion($userId, $versionId, $inline);
            exit;

        case 'read_version_text':
            $versionId = (int)($_GET['version_id'] ?? $input['version_id'] ?? 0);
            $res = FileManager::readVersionText($userId, $versionId);
            jsonResponse(['ok' => true, 'data' => $res]);

        case 'read_text':
            $fileId = (int)($_GET['id'] ?? 0);
            $access = FileManager::resolveFileAccess($userId, $fileId);
            if (!$access) {
                throw new RuntimeException('Kein Zugriff auf diese Datei.');
            }
            $file = $access['file'];
            if ((int)$file['is_encrypted'] === 1) {
                throw new RuntimeException('Diese Datei ist verschlüsselt.');
            }
            if ((int)$file['size_bytes'] > 5 * 1048576) {
                throw new RuntimeException('Datei ist zu groß für den Texteditor (max. 5 MB).');
            }
            $path = Database::FILES_DIR . '/' . basename($file['storage_name']);
            $content = is_file($path) ? (string)file_get_contents($path) : '';
            if ($content !== '' && function_exists('mb_check_encoding') && !mb_check_encoding($content, 'UTF-8')) {
                $content = mb_convert_encoding($content, 'UTF-8', 'Windows-1252, ISO-8859-1, UTF-8');
            }
            jsonResponse([
                'ok'         => true,
                'id'         => (int)$file['id'],
                'name'       => $file['name'],
                'permission' => $access['permission'],
                'content'    => $content,
            ]);

        case 'create_text':
        case 'save_text':
            $folderId = isset($input['folder_id']) && $input['folder_id'] !== '' && $input['folder_id'] !== null ? (int)$input['folder_id'] : null;
            $fileId   = isset($input['file_id']) && $input['file_id'] !== '' && $input['file_id'] !== null ? (int)$input['file_id'] : null;
            $name     = (string)($input['name'] ?? '');
            $content  = (string)($input['content'] ?? '');
            $saved    = FileManager::saveTextFile($userId, $folderId, $fileId, $name, $content);
            jsonResponse([
                'ok'      => true,
                'file'    => $saved,
                'file_id' => $saved['id'] ?? null,
            ]);

        case 'create_folder':
            $parentId = isset($input['parent_id']) && $input['parent_id'] !== '' && $input['parent_id'] !== null ? (int)$input['parent_id'] : null;
            $name     = (string)($input['name'] ?? '');
            $folder   = FileManager::createFolder($userId, $parentId, $name);
            jsonResponse(['ok' => true, 'folder' => $folder]);

        case 'toggle_favorite':
            $type   = (string)($input['type'] ?? $input['item_type'] ?? '');
            $itemId = (int)($input['id'] ?? $input['item_id'] ?? 0);
            if (!in_array($type, ['file', 'folder'], true) || $itemId <= 0) {
                jsonResponse(['ok' => false, 'error' => 'Ungültige Parameter.'], 400);
            }
            $isFav = FileManager::toggleFavorite($userId, $type, $itemId);
            jsonResponse(['ok' => true, 'is_favorite' => $isFav]);

        case 'set_color_tag':
            $items = is_array($input['items'] ?? null) ? $input['items'] : [];
            $color = isset($input['color']) && $input['color'] !== '' ? (string)$input['color'] : null;
            $count = FileManager::setColorTag($userId, $items, $color);
            jsonResponse(['ok' => true, 'count' => $count]);

        case 'set_notes':
            $type = (string)($input['type'] ?? '');
            $id   = (int)($input['id'] ?? 0);
            $notes = (string)($input['notes'] ?? '');
            FileManager::setNotes($userId, $type, $id, $notes);
            jsonResponse(['ok' => true]);

        case 'file_versions':
            $fileId = (int)($_GET['file_id'] ?? $input['file_id'] ?? 0);
            $data   = FileManager::getFileVersions($userId, $fileId);
            jsonResponse(['ok' => true, 'data' => $data]);

        case 'restore_version':
            $versionId = (int)($input['version_id'] ?? 0);
            $restored  = FileManager::restoreFileVersion($userId, $versionId);
            jsonResponse(['ok' => true, 'restored' => $restored]);

        case 'delete_version':
            $versionId = (int)($input['version_id'] ?? 0);
            FileManager::deleteFileVersion($userId, $versionId);
            jsonResponse(['ok' => true]);

        case 'check_upload_conflicts':
            $folderId  = isset($input['folder_id']) && $input['folder_id'] !== '' && $input['folder_id'] !== null ? (int)$input['folder_id'] : null;
            $fileNames = is_array($input['file_names'] ?? null) ? $input['file_names'] : [];
            $conflicts = FileManager::checkUploadConflicts($userId, $folderId, $fileNames);
            jsonResponse(['ok' => true, 'conflicts' => $conflicts]);

        case 'rename':
            FileManager::renameItem(
                $userId,
                (string)($input['type'] ?? ''),
                (int)($input['id'] ?? 0),
                (string)($input['name'] ?? '')
            );
            jsonResponse(['ok' => true]);

        case 'batch_rename':
            $renames = is_array($input['renames'] ?? null) ? $input['renames'] : [];
            $res = FileManager::batchRename($userId, $renames);
            jsonResponse(['ok' => true, 'renamed' => $res['renamed']]);

        case 'move':
            $items    = is_array($input['items'] ?? null) ? $input['items'] : [];
            $targetId = isset($input['target_folder_id']) && $input['target_folder_id'] !== '' && $input['target_folder_id'] !== null
                ? (int)$input['target_folder_id']
                : null;
            $undoMoves = [];
            $moved = FileManager::moveItems($userId, $items, $targetId, $undoMoves);
            jsonResponse(['ok' => true, 'moved' => $moved, 'undo_moves' => $undoMoves]);

        case 'undo_moves':
            $moves    = is_array($input['moves'] ?? null) ? $input['moves'] : [];
            $restored = FileManager::undoMoves($userId, $moves);
            jsonResponse(['ok' => true, 'restored' => $restored]);

        case 'copy':
            $items    = is_array($input['items'] ?? null) ? $input['items'] : [];
            $targetId = isset($input['target_folder_id']) && $input['target_folder_id'] !== '' && $input['target_folder_id'] !== null
                ? (int)$input['target_folder_id']
                : null;
            $createdItems = [];
            $copied = FileManager::copyItems($userId, $items, $targetId, $createdItems);
            jsonResponse(['ok' => true, 'copied' => $copied, 'created_items' => $createdItems]);

        case 'trash':
            $items = is_array($input['items'] ?? null) ? $input['items'] : [];
            $count = FileManager::trashItems($userId, $items);
            jsonResponse(['ok' => true, 'count' => $count]);

        case 'restore':
            $items = is_array($input['items'] ?? null) ? $input['items'] : [];
            $count = FileManager::restoreItems($userId, $items);
            jsonResponse(['ok' => true, 'count' => $count]);

        case 'delete_permanent':
            $items = is_array($input['items'] ?? null) ? $input['items'] : [];
            $count = FileManager::deletePermanently($userId, $items);
            jsonResponse(['ok' => true, 'count' => $count]);

        case 'empty_trash':
            $count = FileManager::emptyTrash($userId);
            jsonResponse(['ok' => true, 'count' => $count]);

        case 'upload_chunk':
            if (empty($_FILES['chunk']['tmp_name']) || !is_uploaded_file($_FILES['chunk']['tmp_name'])) {
                throw new RuntimeException('Kein gültiger Datei-Chunk empfangen.');
            }
            $folderId    = isset($_POST['folder_id']) && $_POST['folder_id'] !== '' ? (int)$_POST['folder_id'] : null;
            $uploadId    = (string)($_POST['upload_id'] ?? '');
            $chunkIndex  = (int)($_POST['chunk_index'] ?? 0);
            $totalChunks = max(1, (int)($_POST['total_chunks'] ?? 1));
            $fileName    = (string)($_POST['file_name'] ?? 'upload.bin');
            $totalSize   = (int)($_POST['total_size'] ?? 0);
            $relPath     = (string)($_POST['relative_path'] ?? '');

            $res = FileManager::handleChunkUpload(
                $userId,
                $folderId,
                $uploadId,
                $chunkIndex,
                $totalChunks,
                $fileName,
                $totalSize,
                $_FILES['chunk']['tmp_name'],
                $relPath
            );
            jsonResponse(['ok' => true] + $res);

        case 'zip_inspect':
            $fileId = (int)($_GET['id'] ?? 0);
            $info   = FileManager::inspectZip($userId, $fileId);
            jsonResponse(['ok' => true] + $info);

        case 'zip_stream_entry':
            $fileId    = (int)($_GET['id'] ?? 0);
            $entryName = (string)($_GET['entry'] ?? '');
            $download  = !empty($_GET['download']);
            FileManager::streamZipEntry($userId, $fileId, $entryName, $download);
            break;

        case 'zip_extract_single':
            $fileId    = (int)($input['file_id'] ?? 0);
            $entryName = (string)($input['entry'] ?? '');
            $targetId  = isset($input['target_folder_id']) && $input['target_folder_id'] !== '' && $input['target_folder_id'] !== null
                ? (int)$input['target_folder_id']
                : null;
            $res = FileManager::extractSingleZipEntry($userId, $fileId, $entryName, $targetId);
            jsonResponse(['ok' => true] + $res);

        case 'zip_extract':
            $fileId   = (int)($input['file_id'] ?? 0);
            $targetId = isset($input['target_folder_id']) && $input['target_folder_id'] !== '' && $input['target_folder_id'] !== null
                ? (int)$input['target_folder_id']
                : null;
            $res = FileManager::extractZip($userId, $fileId, $targetId);
            jsonResponse(['ok' => true] + $res);

        case 'download_zip':
            $rawItems = $input['items'] ?? ($_GET['items'] ?? '[]');
            $items    = is_string($rawItems) ? (json_decode($rawItems, true) ?: []) : (is_array($rawItems) ? $rawItems : []);
            if (empty($items)) {
                throw new RuntimeException('Keine Elemente ausgewählt.');
            }
            $tmpZip = FileManager::buildMultiItemZip($userId, $items);
            register_shutdown_function(function () use ($tmpZip) {
                if (is_file($tmpZip)) {
                    @unlink($tmpZip);
                }
            });
            $dlName = count($items) === 1 && !empty($items[0]['name'])
                ? preg_replace('/[^a-zA-Z0-9._-]/', '_', (string)$items[0]['name']) . '.zip'
                : 'cloud-export-' . date('Ymd-His') . '.zip';
            FileManager::streamPhysicalFile($tmpZip, $dlName, 'application/zip', false);

        case 'vault_encrypt':
            $fileId   = (int)($input['file_id'] ?? 0);
            $password = (string)($input['password'] ?? '');
            $access   = FileManager::resolveFileAccess($userId, $fileId);
            if (!$access || !in_array($access['permission'], ['owner', 'write'], true)) {
                throw new RuntimeException('Keine Berechtigung zum Verschlüsseln dieser Datei.');
            }
            $file = $access['file'];
            $path = Database::FILES_DIR . '/' . basename($file['storage_name']);
            $newSize = CryptoVault::encryptFileInPlace($path, $password);
            FileManager::purgeThumbnail($file['storage_name']);
            Database::get()->prepare("
                UPDATE files SET is_encrypted = 1, size_bytes = :s, sha256 = '', updated_at = datetime('now') WHERE id = :id
            ")->execute([':s' => $newSize, ':id' => $fileId]);
            jsonResponse(['ok' => true, 'size_bytes' => $newSize]);

        case 'vault_decrypt':
            Auth::assertNotRateLimited('vault');
            $fileId   = (int)($input['file_id'] ?? 0);
            $password = (string)($input['password'] ?? '');
            $access   = FileManager::resolveFileAccess($userId, $fileId);
            if (!$access || !in_array($access['permission'], ['owner', 'write'], true)) {
                throw new RuntimeException('Keine Berechtigung zum Entschlüsseln dieser Datei.');
            }
            $file = $access['file'];
            $path = Database::FILES_DIR . '/' . basename($file['storage_name']);
            try {
                $newSize = CryptoVault::decryptFileInPlace($path, $password);
            } catch (Throwable $ve) {
                Auth::recordFailedAttempt('vault', 10, 900, 900);
                throw $ve;
            }
            Auth::clearRateLimit('vault');
            $sha256  = hash_file('sha256', $path) ?: '';
            Database::get()->prepare("
                UPDATE files SET is_encrypted = 0, size_bytes = :s, sha256 = :sha, updated_at = datetime('now') WHERE id = :id
            ")->execute([':s' => $newSize, ':sha' => $sha256, ':id' => $fileId]);
            jsonResponse(['ok' => true, 'size_bytes' => $newSize]);

        case 'vault_encrypt_folder':
            $folderId = (int)($input['folder_id'] ?? 0);
            $password = (string)($input['password'] ?? '');
            $res      = FileManager::encryptFolderTree($userId, $folderId, $password);
            jsonResponse(['ok' => true] + $res);

        case 'vault_encrypt_items':
            $items    = is_array($input['items'] ?? null) ? $input['items'] : [];
            $password = (string)($input['password'] ?? '');
            $count    = FileManager::encryptItemsBatch($userId, $items, $password);
            jsonResponse(['ok' => true, 'encrypted_count' => $count]);

        case 'vault_decrypt_folder':
            Auth::assertNotRateLimited('vault');
            $folderId = (int)($input['folder_id'] ?? 0);
            $password = (string)($input['password'] ?? '');
            try {
                $res = FileManager::decryptFolderTree($userId, $folderId, $password);
            } catch (Throwable $ve) {
                Auth::recordFailedAttempt('vault', 10, 900, 900);
                throw $ve;
            }
            Auth::clearRateLimit('vault');
            jsonResponse(['ok' => true] + $res);

        case 'item_shares':
            $itemType = (string)($_GET['item_type'] ?? '');
            $itemId   = (int)($_GET['item_id'] ?? 0);
            $data     = ShareManager::getItemShares($userId, $itemType, $itemId);
            jsonResponse(['ok' => true] + $data);

        case 'my_shares':
            $data = ShareManager::listMyOutboundShares($userId);
            jsonResponse(['ok' => true] + $data);

        case 'create_public_share':
            $res = ShareManager::createPublicShare(
                $userId,
                (string)($input['item_type'] ?? ''),
                (int)($input['item_id'] ?? 0),
                (string)($input['mode'] ?? 'download'),
                isset($input['password']) ? (string)$input['password'] : null,
                isset($input['expires_at']) ? (string)$input['expires_at'] : null,
                isset($input['max_downloads']) && $input['max_downloads'] !== '' ? (int)$input['max_downloads'] : null,
                (string)($input['label'] ?? '')
            );
            jsonResponse(['ok' => true] + $res);

        case 'delete_public_share':
            ShareManager::deletePublicShare($userId, (int)($input['share_id'] ?? 0));
            jsonResponse(['ok' => true]);

        case 'set_user_share':
            ShareManager::setUserShare(
                $userId,
                (string)($input['item_type'] ?? ''),
                (int)($input['item_id'] ?? 0),
                (int)($input['target_user_id'] ?? 0),
                (string)($input['permission'] ?? 'read')
            );
            jsonResponse(['ok' => true]);

        case 'delete_user_share':
            ShareManager::deleteUserShare($userId, (int)($input['share_id'] ?? 0));
            jsonResponse(['ok' => true]);

        case 'set_group_share':
            ShareManager::setGroupShare(
                $userId,
                (string)($input['item_type'] ?? ''),
                (int)($input['item_id'] ?? 0),
                (int)($input['target_group_id'] ?? 0),
                (string)($input['permission'] ?? 'read')
            );
            jsonResponse(['ok' => true]);

        case 'delete_group_share':
            ShareManager::deleteGroupShare($userId, (int)($input['share_id'] ?? 0));
            jsonResponse(['ok' => true]);

        case 'change_password':
            UserManager::changeOwnPassword(
                $userId,
                (string)($input['current_password'] ?? ''),
                (string)($input['new_password'] ?? ''),
                (string)($input['display_name'] ?? ''),
                (string)($input['email'] ?? '')
            );
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case '2fa_status':
            $curr = Auth::currentUser();
            jsonResponse([
                'ok'                   => true,
                'email'                => $curr['email'] ?? '',
                'totp_enabled'         => !empty($curr['totp_enabled']),
                'email_2fa_enabled'    => !empty($curr['email_2fa_enabled']),
                'passkey_2fa_enabled'  => !empty($curr['passkey_2fa_enabled']),
                'passkeys'             => TwoFactor::listPasskeys($userId),
            ]);

        case 'totp_setup':
            $secret  = TwoFactor::generateTotpSecret(32);
            $_SESSION['pending_totp_secret'] = $secret;
            $appName = Database::getSettings()['app_name'] ?? 'PureCloud';
            $uri     = TwoFactor::buildOtpAuthUri($appName, $user['username'], $secret);
            $qrSvg   = TwoFactor::renderQrCodeSvg($uri, 180);
            jsonResponse([
                'ok'     => true,
                'secret' => $secret,
                'uri'    => $uri,
                'qr_svg' => $qrSvg,
            ]);

        case 'totp_enable':
            $secret = (string)($_SESSION['pending_totp_secret'] ?? '');
            $code   = (string)($input['code'] ?? '');
            if ($secret === '') {
                throw new RuntimeException('Bitte starten Sie zuerst die TOTP-Einrichtung.');
            }
            if (!TwoFactor::verifyTotpCode($secret, $code)) {
                throw new RuntimeException('Der eingegebene 6-stellige Code ist ungültig. Bitte prüfen Sie die Uhrzeit Ihres Smartphones.');
            }
            unset($_SESSION['pending_totp_secret']);
            Database::get()->prepare('UPDATE users SET totp_secret = :s, totp_enabled = 1 WHERE id = :id')
                ->execute([':s' => $secret, ':id' => $userId]);
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'totp_disable':
            Database::get()->prepare("UPDATE users SET totp_secret = '', totp_enabled = 0 WHERE id = :id")
                ->execute([':id' => $userId]);
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'email_2fa_setup':
            $curr = Auth::currentUser();
            if (trim((string)($curr['email'] ?? '')) === '') {
                throw new RuntimeException('Bitte hinterlegen Sie zuerst im Reiter „👤 Profil“ Ihre E-Mail-Adresse.');
            }
            $masked = TwoFactor::sendEmailCode($userId);
            jsonResponse(['ok' => true, 'masked_email' => $masked]);

        case 'email_2fa_enable':
            $code = (string)($input['code'] ?? '');
            if (!TwoFactor::verifyEmailCode($userId, $code)) {
                throw new RuntimeException('Ungültiger oder abgelaufener 6-stelliger E-Mail-Code.');
            }
            Database::get()->prepare('UPDATE users SET email_2fa_enabled = 1 WHERE id = :id')
                ->execute([':id' => $userId]);
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'email_2fa_disable':
            Database::get()->prepare('UPDATE users SET email_2fa_enabled = 0 WHERE id = :id')
                ->execute([':id' => $userId]);
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'toggle_2fa_flags':
            $passkey2fa = !empty($input['passkey_2fa_enabled']) ? 1 : 0;
            $curr       = Auth::currentUser();
            if ($passkey2fa === 1 && (int)($curr['passkey_count'] ?? 0) === 0) {
                throw new RuntimeException('Bitte registrieren Sie zuerst mindestens einen Passkey / Biometrie-Schlüssel.');
            }
            Database::get()->prepare('UPDATE users SET passkey_2fa_enabled = :p WHERE id = :id')
                ->execute([':p' => $passkey2fa, ':id' => $userId]);
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'passkey_register_options':
            $opts = TwoFactor::getPasskeyRegisterOptions($user);
            jsonResponse(['ok' => true] + $opts);

        case 'passkey_register_verify':
            $pk = TwoFactor::registerPasskey($userId, $input);
            jsonResponse(['ok' => true, 'passkey' => $pk, 'user' => Auth::currentUser()]);

        case 'passkey_delete':
            TwoFactor::deletePasskey($userId, (int)($input['passkey_id'] ?? 0));
            $curr = Auth::currentUser();
            if ((int)($curr['passkey_count'] ?? 0) === 0) {
                Database::get()->prepare('UPDATE users SET passkey_2fa_enabled = 0 WHERE id = :id')
                    ->execute([':id' => $userId]);
            }
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'generate_webdav_token':
            $parts = [];
            for ($i = 0; $i < 4; $i++) {
                $parts[] = bin2hex(random_bytes(2));
            }
            $appPass = implode('-', $parts);
            Database::get()->prepare('UPDATE users SET webdav_token_hash = :h WHERE id = :id')
                ->execute([':h' => password_hash($appPass, PASSWORD_DEFAULT), ':id' => $userId]);
            jsonResponse(['ok' => true, 'app_password' => $appPass, 'user' => Auth::currentUser()]);

        case 'revoke_webdav_token':
            Database::get()->prepare('UPDATE users SET webdav_token_hash = NULL WHERE id = :id')
                ->execute([':id' => $userId]);
            jsonResponse(['ok' => true, 'user' => Auth::currentUser()]);

        case 'admin_users':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            jsonResponse([
                'ok'             => true,
                'users'          => UserManager::listUsers(),
                'groups'         => UserManager::listGroups(),
                'group_folders'  => UserManager::listGroupFolders(),
                'settings'       => Database::getSettings(),
                'ldap_available' => LdapAuth::isAvailable(),
            ]);

        case 'admin_save_group_folder':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $fid = UserManager::saveGroupFolder(
                $userId,
                isset($input['id']) && $input['id'] !== '' ? (int)$input['id'] : null,
                (string)($input['name'] ?? ''),
                is_array($input['group_ids'] ?? null) ? $input['group_ids'] : [],
                (string)($input['permission'] ?? 'write')
            );
            jsonResponse(['ok' => true, 'id' => $fid]);

        case 'admin_delete_group_folder':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            UserManager::deleteGroupFolder((int)($input['id'] ?? 0));
            jsonResponse(['ok' => true]);

        case 'admin_save_group':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $gid = UserManager::saveGroup(
                isset($input['id']) && $input['id'] !== '' ? (int)$input['id'] : null,
                (string)($input['name'] ?? ''),
                is_array($input['member_ids'] ?? null) ? $input['member_ids'] : []
            );
            jsonResponse(['ok' => true, 'id' => $gid]);

        case 'admin_delete_group':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            UserManager::deleteGroup((int)($input['id'] ?? 0));
            jsonResponse(['ok' => true]);

        case 'admin_create_user':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $id = UserManager::createUser(
                (string)($input['username'] ?? ''),
                (string)($input['display_name'] ?? ''),
                (string)($input['password'] ?? ''),
                (string)($input['role'] ?? 'user'),
                (int)($input['quota_mb'] ?? 5120)
            );
            jsonResponse(['ok' => true, 'id' => $id]);

        case 'admin_update_user':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            UserManager::updateUser(
                $userId,
                (int)($input['id'] ?? 0),
                (string)($input['display_name'] ?? ''),
                (string)($input['role'] ?? 'user'),
                (int)($input['quota_mb'] ?? 5120),
                !empty($input['is_active']),
                isset($input['new_password']) ? (string)$input['new_password'] : null
            );
            jsonResponse(['ok' => true]);

        case 'admin_delete_user':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            UserManager::deleteUser($userId, (int)($input['id'] ?? 0));
            jsonResponse(['ok' => true]);

        case 'admin_save_settings':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            if (isset($input['app_name']) && trim((string)$input['app_name']) !== '') {
                Database::setSetting('app_name', trim((string)$input['app_name']));
            }
            if (isset($input['enable_webdav'])) {
                Database::setSetting('enable_webdav', !empty($input['enable_webdav']) ? '1' : '0');
            }
            if (isset($input['onlyoffice_enabled'])) {
                Database::setSetting('onlyoffice_enabled', !empty($input['onlyoffice_enabled']) ? '1' : '0');
            }
            if (isset($input['onlyoffice_url']) && trim((string)$input['onlyoffice_url']) !== '') {
                Database::setSetting('onlyoffice_url', rtrim(trim((string)$input['onlyoffice_url']), '/'));
            }
            if (isset($input['onlyoffice_jwt_secret']) && trim((string)$input['onlyoffice_jwt_secret']) !== '') {
                Database::setSetting('onlyoffice_jwt_secret', trim((string)$input['onlyoffice_jwt_secret']));
            }
            if (isset($input['pdf_studio_enabled'])) {
                Database::setSetting('pdf_studio_enabled', !empty($input['pdf_studio_enabled']) ? '1' : '0');
            }
            if (isset($input['pdf_studio_url']) && trim((string)$input['pdf_studio_url']) !== '') {
                Database::setSetting('pdf_studio_url', rtrim(trim((string)$input['pdf_studio_url']), '/'));
            }
            if (isset($input['photo_studio_enabled'])) {
                Database::setSetting('photo_studio_enabled', !empty($input['photo_studio_enabled']) ? '1' : '0');
            }
            if (isset($input['photo_studio_url']) && trim((string)$input['photo_studio_url']) !== '') {
                Database::setSetting('photo_studio_url', rtrim(trim((string)$input['photo_studio_url']), '/'));
            }
            if (isset($input['github_repo']) && trim((string)$input['github_repo']) !== '') {
                Database::setSetting('github_repo', trim((string)$input['github_repo']));
            }
            if (isset($input['github_branch']) && trim((string)$input['github_branch']) !== '') {
                Database::setSetting('github_branch', trim((string)$input['github_branch']));
            }
            if (isset($input['trash_auto_purge_days'])) {
                Database::setSetting('trash_auto_purge_days', (string)max(0, (int)$input['trash_auto_purge_days']));
            }
            if (isset($input['max_file_versions'])) {
                $maxV = max(0, min(100, (int)$input['max_file_versions']));
                Database::setSetting('max_file_versions', (string)$maxV);
                FileManager::pruneAllFileVersionsOverLimit($maxV);
            }
            if (isset($input['password_min_length'])) {
                Database::setSetting('password_min_length', (string)max(6, min(32, (int)$input['password_min_length'])));
            }
            if (isset($input['password_max_age_days'])) {
                Database::setSetting('password_max_age_days', (string)max(0, (int)$input['password_max_age_days']));
            }
            if (isset($input['password_require_mixed'])) {
                Database::setSetting('password_require_mixed', !empty($input['password_require_mixed']) ? '1' : '0');
            }
            if (isset($input['password_require_numbers'])) {
                Database::setSetting('password_require_numbers', !empty($input['password_require_numbers']) ? '1' : '0');
            }
            if (isset($input['password_require_special'])) {
                Database::setSetting('password_require_special', !empty($input['password_require_special']) ? '1' : '0');
            }
            if (isset($input['enforce_2fa'])) {
                Database::setSetting('enforce_2fa', !empty($input['enforce_2fa']) ? '1' : '0');
            }
            if (isset($input['ldap_enabled'])) {
                Database::setSetting('ldap_enabled', !empty($input['ldap_enabled']) ? '1' : '0');
            }
            if (isset($input['ldap_host'])) {
                Database::setSetting('ldap_host', trim((string)$input['ldap_host']));
            }
            if (isset($input['ldap_port'])) {
                Database::setSetting('ldap_port', (string)max(1, min(65535, (int)$input['ldap_port'])));
            }
            if (isset($input['ldap_encryption'])) {
                $enc = strtolower(trim((string)$input['ldap_encryption']));
                Database::setSetting('ldap_encryption', in_array($enc, ['none', 'tls', 'ssl'], true) ? $enc : 'none');
            }
            if (isset($input['ldap_bind_dn'])) {
                Database::setSetting('ldap_bind_dn', trim((string)$input['ldap_bind_dn']));
            }
            if (isset($input['ldap_bind_password']) && trim((string)$input['ldap_bind_password']) !== '') {
                Database::setSetting('ldap_bind_password', (string)$input['ldap_bind_password']);
            }
            if (isset($input['ldap_base_dn'])) {
                Database::setSetting('ldap_base_dn', trim((string)$input['ldap_base_dn']));
            }
            if (isset($input['ldap_user_filter'])) {
                Database::setSetting('ldap_user_filter', trim((string)$input['ldap_user_filter']));
            }
            if (isset($input['ldap_username_attr'])) {
                Database::setSetting('ldap_username_attr', trim((string)$input['ldap_username_attr']));
            }
            if (isset($input['ldap_display_name_attr'])) {
                Database::setSetting('ldap_display_name_attr', trim((string)$input['ldap_display_name_attr']));
            }
            if (isset($input['ldap_email_attr'])) {
                Database::setSetting('ldap_email_attr', trim((string)$input['ldap_email_attr']));
            }
            if (isset($input['ldap_sync_groups'])) {
                Database::setSetting('ldap_sync_groups', !empty($input['ldap_sync_groups']) ? '1' : '0');
            }
            if (isset($input['ldap_group_base_dn'])) {
                Database::setSetting('ldap_group_base_dn', trim((string)$input['ldap_group_base_dn']));
            }
            if (isset($input['ldap_group_attr'])) {
                Database::setSetting('ldap_group_attr', trim((string)$input['ldap_group_attr']));
            }
            if (isset($input['ldap_admin_group'])) {
                Database::setSetting('ldap_admin_group', trim((string)$input['ldap_admin_group']));
            }
            if (isset($input['ldap_default_quota_mb'])) {
                Database::setSetting('ldap_default_quota_mb', (string)max(0, (int)$input['ldap_default_quota_mb']));
            }
            AuditLogger::log('settings.update', 'Systemeinstellungen durch Administrator geändert.', severity: AuditLogger::SEVERITY_INFO);
            jsonResponse(['ok' => true, 'settings' => Database::getSettings()]);

        case 'quick_search':
            $q = trim((string)($input['q'] ?? $_GET['q'] ?? ''));
            jsonResponse([
                'ok'   => true,
                'data' => FileManager::quickSearch($userId, $q),
            ]);

        case 'share_qr':
            $url = trim((string)($input['url'] ?? $_GET['url'] ?? ''));
            if ($url === '') {
                throw new RuntimeException('Keine URL übergeben.');
            }
            $svg = TwoFactor::renderQrCodeSvg($url, 220);
            jsonResponse([
                'ok'     => true,
                'url'    => $url,
                'qr_svg' => $svg,
            ]);

        case 'storage_analysis':
            jsonResponse([
                'ok'   => true,
                'data' => FileManager::getStorageAnalysis($userId),
            ]);

        case 'toggle_lock':
            $type = (string)($input['type'] ?? 'file');
            $id   = (int)($input['id'] ?? 0);
            $isLocked = FileManager::toggleLock($userId, $type, $id);
            jsonResponse(['ok' => true, 'is_locked' => $isLocked]);

        case 'get_exif':
            $id = (int)($_GET['id'] ?? $input['id'] ?? 0);
            $data = FileManager::getExifData($userId, $id);
            jsonResponse(['ok' => true, 'data' => $data]);

        case 'strip_exif':
            $id = (int)($input['id'] ?? 0);
            $replace = !empty($input['replace']);
            $res = FileManager::stripExif($userId, $id, $replace);
            jsonResponse(['ok' => true, 'result' => $res]);

        case 'create_alias':
            $targetType = (string)($input['target_type'] ?? 'file');
            $targetId   = (int)($input['target_id'] ?? 0);
            $targetFolderId = isset($input['target_folder_id']) && $input['target_folder_id'] !== ''
                ? (int)$input['target_folder_id']
                : null;
            $name = isset($input['name']) && trim((string)$input['name']) !== '' ? trim((string)$input['name']) : null;
            $alias = FileManager::createAlias($userId, $targetType, $targetId, $targetFolderId, $name);
            jsonResponse(['ok' => true, 'alias' => $alias]);

        case 'toggle_pin':
            $type = (string)($input['type'] ?? 'file');
            $id   = (int)($input['id'] ?? 0);
            $isPinned = FileManager::togglePin($userId, $type, $id);
            jsonResponse(['ok' => true, 'is_pinned' => $isPinned]);

        case 'get_pinned':
            $items = FileManager::getPinnedItems($userId);
            jsonResponse(['ok' => true, 'items' => $items]);

        case 'shred':
            $type = (string)($input['type'] ?? 'file');
            $id   = (int)($input['id'] ?? 0);
            $res  = FileManager::shredItem($userId, $type, $id);
            jsonResponse(['ok' => true, 'result' => $res]);

        case 'get_bundles':
            $bundles = FileManager::getBundles($userId);
            jsonResponse(['ok' => true, 'bundles' => $bundles]);

        case 'create_bundle':
            $name = (string)($input['name'] ?? 'Neue Sammelmappe');
            $desc = isset($input['description']) ? (string)$input['description'] : null;
            $fileIds = is_array($input['file_ids'] ?? null) ? $input['file_ids'] : [];
            $res = FileManager::createBundle($userId, $name, $desc, $fileIds);
            jsonResponse(['ok' => true, 'bundle' => $res]);

        case 'get_bundle':
            $id = (int)($_GET['id'] ?? $input['id'] ?? 0);
            $res = FileManager::getBundleDetails($userId, $id);
            jsonResponse(['ok' => true, 'data' => $res]);

        case 'add_to_bundle':
            $bundleId = (int)($input['bundle_id'] ?? 0);
            $fileIds = is_array($input['file_ids'] ?? null) ? $input['file_ids'] : [];
            $added = FileManager::addFilesToBundle($userId, $bundleId, $fileIds);
            jsonResponse(['ok' => true, 'added' => $added]);

        case 'remove_from_bundle':
            $bundleId = (int)($input['bundle_id'] ?? 0);
            $fileId   = (int)($input['file_id'] ?? 0);
            $res = FileManager::removeFileFromBundle($userId, $bundleId, $fileId);
            jsonResponse(['ok' => true, 'removed' => $res]);

        case 'delete_bundle':
            $bundleId = (int)($input['id'] ?? 0);
            $res = FileManager::deleteBundle($userId, $bundleId);
            jsonResponse(['ok' => true, 'deleted' => $res]);

        case 'admin_find_duplicates':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            jsonResponse([
                'ok'   => true,
                'data' => FileManager::findDuplicates($userId, true),
            ]);

        case 'pdf_merge':
            $fileIds = $input['file_ids'] ?? [];
            if (!is_array($fileIds) || count($fileIds) < 2) {
                throw new RuntimeException('Bitte mindestens 2 PDF-Dateien auswählen.');
            }
            $targetFolderId = isset($input['target_folder_id']) && $input['target_folder_id'] !== ''
                ? (int)$input['target_folder_id']
                : null;
            $targetName = (string)($input['name'] ?? '');
            $res = FileManager::mergePdfs($userId, $fileIds, $targetFolderId, $targetName);
            jsonResponse(['ok' => true, 'file' => $res]);

        case 'pdf_rotate':
            $fileId = (int)($input['file_id'] ?? 0);
            $angle  = (int)($input['angle'] ?? 90);
            $res    = FileManager::rotatePdf($userId, $fileId, $angle);
            jsonResponse(['ok' => true, 'result' => $res]);

        case 'admin_check_update':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            jsonResponse(['ok' => true, 'data' => AppUpdater::checkUpdate()]);

        case 'admin_perform_update':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $result = AppUpdater::performUpdate();
            jsonResponse(['ok' => true, 'result' => $result]);

        case 'admin_test_ldap':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $cfg = LdapAuth::getConfig();
            // Allow testing with unsaved input values from the test dialog
            if (isset($input['host'])) {
                $cfg['host'] = trim((string)$input['host']);
            }
            if (isset($input['port'])) {
                $cfg['port'] = (int)$input['port'];
            }
            if (isset($input['encryption'])) {
                $cfg['encryption'] = strtolower(trim((string)$input['encryption']));
            }
            if (isset($input['bind_dn'])) {
                $cfg['bind_dn'] = trim((string)$input['bind_dn']);
            }
            if (isset($input['bind_password']) && $input['bind_password'] !== '') {
                $cfg['bind_password'] = (string)$input['bind_password'];
            }
            if (isset($input['base_dn'])) {
                $cfg['base_dn'] = trim((string)$input['base_dn']);
            }
            if (isset($input['user_filter'])) {
                $cfg['user_filter'] = trim((string)$input['user_filter']);
            }
            if (isset($input['username_attr'])) {
                $cfg['username_attr'] = trim((string)$input['username_attr']);
            }
            if (isset($input['display_name_attr'])) {
                $cfg['display_name_attr'] = trim((string)$input['display_name_attr']);
            }
            if (isset($input['email_attr'])) {
                $cfg['email_attr'] = trim((string)$input['email_attr']);
            }
            $res = LdapAuth::testConnection($cfg);
            jsonResponse($res);

        case 'admin_selftest':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            jsonResponse(['ok' => true, 'report' => SelfTest::runAll($userId)]);

        case 'admin_run_functional_tests':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            jsonResponse(['ok' => true, 'report' => FunctionalTestSuite::run()]);

        case 'notifications':
            jsonResponse([
                'ok'           => true,
                'unread_count' => NotificationManager::getUnreadCount($userId),
                'items'        => NotificationManager::getRecent($userId, 25),
            ]);

        case 'notifications_mark_read':
            $nid = isset($_POST['id']) ? (int)$_POST['id'] : null;
            NotificationManager::markAsRead($userId, $nid);
            jsonResponse([
                'ok'           => true,
                'unread_count' => NotificationManager::getUnreadCount($userId),
            ]);

        case 'notifications_delete':
            $nid = (int)($_POST['id'] ?? 0);
            NotificationManager::delete($userId, $nid);
            jsonResponse(['ok' => true]);

        case 'admin_download_backup':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $zipPath = BackupManager::createBackup();
            BackupManager::streamBackup($zipPath);
            exit;

        case 'admin_audit_logs':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $filters = [
                'severity'     => (string)($_GET['severity'] ?? ''),
                'audit_action' => (string)($_GET['audit_action'] ?? ''),
                'search'       => (string)($_GET['search'] ?? ''),
            ];
            $limit  = (int)($_GET['limit'] ?? 50);
            $offset = (int)($_GET['offset'] ?? 0);
            jsonResponse(array_merge(['ok' => true], AuditLogger::query($filters, $limit, $offset)));

        case 'admin_export_audit_csv':
            if ($user['role'] !== 'admin') {
                throw new RuntimeException('Nur für Administratoren.');
            }
            $filters = [
                'severity' => (string)($_GET['severity'] ?? ''),
                'search'   => (string)($_GET['search'] ?? ''),
            ];
            AuditLogger::exportCsv($filters);
            exit;

        default:
            jsonResponse(['ok' => false, 'error' => 'Unbekannte Aktion: ' . $action], 400);
    }
} catch (Throwable $e) {
    jsonResponse(['ok' => false, 'error' => $e->getMessage()], 400);
}
