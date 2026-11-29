<?php
declare(strict_types=1);

require_once __DIR__ . '/src/bootstrap.php';

use Cloud\Auth;
use Cloud\Database;
use Cloud\FileManager;
use Cloud\OnlyOffice;
use Cloud\ShareManager;

Auth::startSession();
Auth::sendSecurityHeaders();

$shareToken = trim((string)($_GET['share_token'] ?? ''));
$file = null;
$canEdit = false;
$userId = 0;
$userName = '';

if ($shareToken !== '') {
    $resolved = ShareManager::resolvePublicToken($shareToken);
    if (!$resolved) {
        http_response_code(404);
        die('Freigabe-Link ungültig oder abgelaufen.');
    }
    $share = $resolved['share'];
    $rootItem = $resolved['item'];
    $sessionKey = 'pub_share_ok_' . $share['token'];
    if ($share['password_hash'] !== null && empty($_SESSION[$sessionKey])) {
        header('Location: share.php?t=' . urlencode($shareToken));
        exit;
    }

    $fileIdParam = isset($_GET['file_id']) ? (int)$_GET['file_id'] : 0;
    if ($share['item_type'] === 'file') {
        $file = $rootItem;
    } elseif ($share['item_type'] === 'folder' && $fileIdParam > 0) {
        $pdo = Database::get();
        $stmt = $pdo->prepare('SELECT * FROM files WHERE id = :id AND owner_id = :uid AND deleted_at IS NULL LIMIT 1');
        $stmt->execute([':id' => $fileIdParam, ':uid' => (int)$share['owner_id']]);
        $file = $stmt->fetch();
    }

    if (!$file) {
        http_response_code(404);
        die('Datei nicht gefunden.');
    }

    $canEdit = ($share['mode'] === 'readwrite');
    $userId = 999000 + (int)$share['id'];
    if (isset($_GET['guest_name']) && trim((string)$_GET['guest_name']) !== '') {
        $_SESSION['guest_name_' . $share['id']] = mb_substr(strip_tags(trim((string)$_GET['guest_name'])), 0, 40);
    }
    $userName = $_SESSION['guest_name_' . $share['id']] ?? ('Gast ' . substr(session_id(), 0, 4));
} else {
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
    $canEdit = in_array($access['permission'], ['owner', 'write'], true);
    $userName = (string)($user['display_name'] ?: $user['username']);
}

if ((int)$file['is_encrypted'] === 1) {
    http_response_code(400);
    die('Verschlüsselte Dateien müssen vor dem Bearbeiten entschlüsselt werden.');
}

if (!OnlyOffice::isSupportedFile((string)$file['name'])) {
    http_response_code(400);
    die('Dieser Dateityp wird vom Weboffice nicht unterstützt.');
}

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

    <!-- Drag & Drop Overlay for PureCloud Files & Images -->
    <div id="drop-overlay" style="display:none;position:fixed;inset:0;background:rgba(15,23,42,0.85);backdrop-filter:blur(6px);z-index:9999;flex-direction:column;align-items:center;justify-content:center;color:#ffffff;border:3px dashed #38bdf8;">
        <div style="background:#1e293b;padding:2rem 2.5rem;border-radius:16px;text-align:center;box-shadow:0 20px 40px rgba(0,0,0,0.5);border:1px solid rgba(255,255,255,0.15);max-width:440px;">
            <div id="drop-icon" style="font-size:3.5rem;margin-bottom:0.75rem;">📥</div>
            <h3 id="drop-title" style="margin:0 0 0.4rem;font-size:1.25rem;font-weight:700;">Datei hier ablegen</h3>
            <p id="drop-desc" style="margin:0;color:#94a3b8;font-size:0.88rem;line-height:1.4;">
                Bilder werden an der Cursor-Position eingefügt.<br>Office-Dokumente werden direkt im Weboffice geöffnet.
            </p>
        </div>
    </div>

    <!-- Floating Toast Notification in Weboffice -->
    <div id="office-toast" style="display:none;position:fixed;bottom:24px;left:50%;transform:translateX(-50%);background:#0f172a;color:#ffffff;padding:10px 22px;border-radius:30px;box-shadow:0 10px 30px rgba(0,0,0,0.4);border:1px solid rgba(255,255,255,0.2);z-index:10000;font-size:0.9rem;font-weight:500;align-items:center;gap:8px;">
        <span id="office-toast-icon">ℹ️</span>
        <span id="office-toast-msg">Meldung</span>
    </div>

    <script>
        const config = <?= json_encode($editorData['config'], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;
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

        // Toast Helper
        function showOfficeToast(msg, icon = 'ℹ️', duration = 3500) {
            const toast = document.getElementById('office-toast');
            const iconEl = document.getElementById('office-toast-icon');
            const msgEl = document.getElementById('office-toast-msg');
            if (!toast || !msgEl) return;
            iconEl.textContent = icon;
            msgEl.textContent = msg;
            toast.style.display = 'flex';
            clearTimeout(toast._t);
            toast._t = setTimeout(() => { toast.style.display = 'none'; }, duration);
        }

        // Drag & Drop Listener for PureCloud tab-to-tab transfers
        const dropOverlay = document.getElementById('drop-overlay');
        let dragDepth = 0;

        window.addEventListener('dragenter', (e) => {
            dragDepth++;
            if (dropOverlay) dropOverlay.style.display = 'flex';
        });

        window.addEventListener('dragleave', (e) => {
            dragDepth--;
            if (dragDepth <= 0) {
                dragDepth = 0;
                if (dropOverlay) dropOverlay.style.display = 'none';
            }
        });

        window.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        });

        window.addEventListener('drop', async (e) => {
            e.preventDefault();
            dragDepth = 0;
            if (dropOverlay) dropOverlay.style.display = 'none';

            const dt = e.dataTransfer;
            if (!dt) return;

            let pureCloudImage = null;
            try {
                const rawImg = dt.getData('application/x-purecloud-image');
                if (rawImg) pureCloudImage = JSON.parse(rawImg);
            } catch (_) {}

            let pureCloudOffice = null;
            try {
                const rawOff = dt.getData('application/x-purecloud-office');
                if (rawOff) pureCloudOffice = JSON.parse(rawOff);
            } catch (_) {}

            let cloudItems = null;
            try {
                const rawItems = dt.getData('application/x-cloud-item');
                if (rawItems) cloudItems = JSON.parse(rawItems);
            } catch (_) {}

            // Handle PureCloud Office File -> Switch document
            if (pureCloudOffice && pureCloudOffice.id) {
                showOfficeToast(`Öffne Dokument „${pureCloudOffice.name}“…`, '📂');
                setTimeout(() => {
                    window.location.href = `office.php?id=${pureCloudOffice.id}`;
                }, 400);
                return;
            }

            if (cloudItems && cloudItems.length > 0) {
                const item = cloudItems[0];
                const ext = (item.name.split('.').pop() || '').toLowerCase();
                const officeExts = ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'csv'];

                if (officeExts.includes(ext)) {
                    showOfficeToast(`Öffne Dokument „${item.name}“…`, '📂');
                    setTimeout(() => {
                        window.location.href = `office.php?id=${item.id}`;
                    }, 400);
                    return;
                }

                const imgExts = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg'];
                if (imgExts.includes(ext) || item.category === 'image') {
                    pureCloudImage = { id: item.id, name: item.name, ext: ext };
                }
            }

            // Handle Image Insert into Active Document
            if (pureCloudImage && pureCloudImage.id) {
                try {
                    showOfficeToast(`Füge Bild „${pureCloudImage.name}“ ein…`, '⏳');
                    const resp = await fetch(`api.php?action=office_get_image_url&id=${pureCloudImage.id}`);
                    const data = await resp.json();
                    if (!data.ok) {
                        showOfficeToast(data.error || 'Konnte Bild nicht laden.', '⚠️');
                        return;
                    }

                    if (docEditor && typeof docEditor.insertImage === 'function') {
                        docEditor.insertImage({
                            fileType: data.fileType || 'png',
                            url: data.url
                        });
                        showOfficeToast(`Bild „${pureCloudImage.name}“ erfolgreich eingefügt!`, '✅');
                    } else {
                        showOfficeToast('Editor unterstützt das direkte Einfügen gerade nicht.', '⚠️');
                    }
                } catch (err) {
                    console.error('Image Insert Error:', err);
                    showOfficeToast('Fehler beim Einfügen: ' + err.message, '❌');
                }
                return;
            }

            if (dt.files && dt.files.length > 0) {
                showOfficeToast(`Datei „${dt.files[0].name}“ erkannt.`, '📄');
            }
        });
    </script>
</body>
</html>
