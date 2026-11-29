<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';

use Cloud\Auth;
use Cloud\FileManager;
use Cloud\PhotoStudio;

Auth::startSession();
Auth::sendSecurityHeaders();

$user = Auth::currentUser();
if (!$user) {
    header('Location: index.php');
    exit;
}

if (!PhotoStudio::isEnabled()) {
    http_response_code(403);
    die('Die Photo-Werkstatt ist derzeit in den Administrator-Einstellungen deaktiviert.');
}

$fileId = isset($_GET['id']) ? (int)$_GET['id'] : 0;
if ($fileId <= 0) {
    http_response_code(400);
    die('Ungültige Datei-ID.');
}

$userId = (int)$user['id'];
$access = FileManager::resolveFileAccess($userId, $fileId);
if (!$access || !$access['file']) {
    http_response_code(404);
    die('Datei nicht gefunden oder kein Zugriff.');
}

$file = $access['file'];
if ((int)($file['is_encrypted'] ?? 0) === 1) {
    http_response_code(400);
    die('Verschlüsselte Tresor-Dateien können nicht direkt an die Photo-Werkstatt übergeben werden.');
}

if (!PhotoStudio::isSupportedFile((string)$file['name'])) {
    http_response_code(400);
    die('Dieser Dateityp wird von der Photo-Werkstatt nicht unterstützt.');
}

$canWrite = in_array($access['permission'] ?? '', ['owner', 'write'], true);

$targetUrl = PhotoStudio::buildHandoffUrl(
    $userId,
    (string)$user['username'],
    (string)($user['display_name'] ?? $user['username']),
    $file,
    $canWrite
);

session_write_close();
header('Location: ' . $targetUrl);
exit;
