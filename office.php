<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';

use Cloud\Auth;
use Cloud\FileManager;
use Cloud\OnlyOffice;

Auth::startSession();
Auth::sendSecurityHeaders();

$user = Auth::currentUser();
if (!$user) {
    header('Location: index.php');
    exit;
}

$userId = (int)$user['id'];
$fileId = isset($_GET['id']) ? (int)$_GET['id'] : 0;
if ($fileId <= 0) {
    http_response_code(400);
    die('Ungültige Datei-ID.');
}

$access = FileManager::resolveFileAccess($userId, $fileId);
if (!$access) {
    http_response_code(403);
    die('Zugriff verweigert.');
}

$file = $access['file'];
if ((int)$file['is_encrypted'] === 1) {
    http_response_code(400);
    die('Verschlüsselte Dateien müssen vor dem Bearbeiten entschlüsselt werden.');
}

if (!OnlyOffice::isSupportedFile((string)$file['name'])) {
    http_response_code(400);
    die('Dieser Dateityp wird vom Weboffice nicht unterstützt.');
}

$canEdit = in_array($access['permission'], ['owner', 'write'], true);
$userName = (string)($user['display_name'] ?: $user['username']);
$editorData = OnlyOffice::buildEditorConfig($userId, $userName, $file, $canEdit);
?>
<!DOCTYPE html>
<html lang="de">
<head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
    <title><?= htmlspecialchars($file['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?> — Weboffice</title>
    <link rel="icon" type="image/png" href="manifest.php?icon=192">
    <style>
        html, body {
            height: 100%;
            margin: 0;
            padding: 0;
            overflow: hidden;
            background-color: #1e1e1e;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        #loading {
            position: absolute;
            inset: 0;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            color: #e2e8f0;
            background: #0f172a;
            z-index: 10;
            transition: opacity 0.3s ease;
        }
        .spinner {
            width: 44px;
            height: 44px;
            border: 3px solid rgba(255, 255, 255, 0.15);
            border-top-color: #38bdf8;
            border-radius: 50%;
            animation: spin 0.8s linear infinite;
        }
        @keyframes spin {
            to { transform: rotate(360deg); }
        }
        #editor-container {
            width: 100%;
            height: 100%;
        }
    </style>
    <script type="text/javascript" src="<?= htmlspecialchars($editorData['api_url'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?>"></script>
</head>
<body>
    <div id="loading">
        <div class="spinner"></div>
        <p style="margin-top: 1rem; font-size: 0.95rem; font-weight: 500;">Weboffice wird geladen…</p>
        <p style="font-size: 0.8rem; color: #94a3b8; margin: 0;"><?= htmlspecialchars($file['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?></p>
    </div>
    <div id="editor-container"></div>
    <script>
        const config = <?= json_encode($editorData['config'], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) ?>;
        config.events = config.events || {};
        config.events.onAppReady = function() {
            const loader = document.getElementById('loading');
            if (loader) {
                loader.style.opacity = '0';
                setTimeout(() => loader.remove(), 350);
            }
        };
        config.events.onError = function(event) {
            console.error('OnlyOffice Error:', event);
            alert('Fehler im Weboffice: ' + (event.data?.message || 'Dokument konnte nicht geladen werden'));
        };
        const docEditor = new DocsAPI.DocEditor("editor-container", config);
    </script>
</body>
</html>
