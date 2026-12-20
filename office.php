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

$versionId = isset($_GET['version_id']) ? (int)$_GET['version_id'] : 0;
$version = null;
if ($versionId > 0) {
    $pdo = Database::get();
    $vStmt = $pdo->prepare('SELECT * FROM file_versions WHERE id = :vid AND file_id = :fid LIMIT 1');
    $vStmt->execute([':vid' => $versionId, ':fid' => (int)$file['id']]);
    $version = $vStmt->fetch();
    if (!$version) {
        http_response_code(404);
        die('Gewünschte Dateiversion nicht gefunden.');
    }
    $canEdit = false;
}

$editorData = OnlyOffice::buildEditorConfig($userId, $userName, $file, $canEdit, $version);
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
            background-color: #0f172a;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        #loading {
            position: absolute;
            inset: 40px 0 0 0;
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
            position: absolute;
            top: 40px;
            left: 0;
            right: 0;
            bottom: 0;
            width: 100%;
            height: calc(100% - 40px);
        }
        .picker-img-card {
            border: 1px solid #334155;
            border-radius: 8px;
            padding: 6px;
            background: #0f172a;
            cursor: pointer;
            transition: all 0.15s ease;
            text-align: center;
        }
        .picker-img-card:hover {
            border-color: #38bdf8;
            transform: translateY(-2px);
            box-shadow: 0 4px 14px rgba(0,0,0,0.4);
            background: #1e293b;
        }
    </style>
    <script type="text/javascript" src="<?= htmlspecialchars($editorData['api_url'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?>"></script>
</head>
<body>
    <!-- Top Bar with Back Link, Cloud Image Insertion & Drag Target -->
    <header id="office-topbar" style="position:fixed;top:0;left:0;right:0;height:40px;background:#0f172a;border-bottom:1px solid #334155;display:flex;align-items:center;justify-content:space-between;padding:0 14px;z-index:100;color:#f8fafc;font-size:13px;user-select:none;">
        <div style="display:flex;align-items:center;gap:12px;">
            <a href="index.php" style="color:#38bdf8;text-decoration:none;display:inline-flex;align-items:center;gap:5px;font-weight:600;" title="Zurück zur Dateiübersicht">
                <span>← Zurück zur Cloud</span>
            </a>
            <span style="color:#475569;">|</span>
            <span style="font-weight:600;color:#f8fafc;max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><?= htmlspecialchars($file['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?></span>
            <?php if ($version !== null): ?>
                <span style="background:#f59e0b;color:#0f172a;font-size:11px;font-weight:700;padding:2px 7px;border-radius:4px;letter-spacing:0.3px;">VORVERSION <?= (int)$version['version_num'] ?></span>
                <span style="font-size:12px;color:#94a3b8;">(<?= htmlspecialchars(substr(str_replace('T', ' ', (string)$version['created_at']), 0, 16), ENT_QUOTES, 'UTF-8') ?> — Schreibgeschützt)</span>
            <?php endif; ?>
        </div>
        <div style="display:flex;align-items:center;gap:10px;">
            <?php if ($version !== null): ?>
                <button type="button" id="btn-restore-office-version" style="background:#10b981;color:#ffffff;border:none;padding:5px 14px;border-radius:6px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background 0.15s ease;" title="Diese ältere Version als aktuelle Datei wiederherstellen">
                    <span>♻️ Diese Version wiederherstellen</span>
                </button>
            <?php else: ?>
                <button type="button" id="btn-insert-cloud-image" style="background:#2563eb;color:#ffffff;border:none;padding:5px 14px;border-radius:6px;font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:6px;transition:background 0.15s ease;" title="Bilder aus PureCloud auswählen und einfügen">
                    <span>🖼️ Bild aus PureCloud einfügen</span>
                </button>
                <div id="drop-target-pill" style="border:2px dashed #64748b;border-radius:6px;padding:3px 12px;font-size:11.5px;color:#94a3b8;display:inline-flex;align-items:center;gap:5px;transition:all 0.15s ease;background:rgba(255,255,255,0.03);" title="Ziehen Sie ein Bild oder Dokument hierher">
                    <span>📥 Bild / Dokument hier ablegen</span>
                </div>
            <?php endif; ?>
        </div>
    </header>

    <div id="loading">
        <div class="spinner"></div>
        <p style="margin-top: 1rem; font-size: 0.95rem; font-weight: 500;">Weboffice wird geladen…</p>
        <p style="font-size: 0.8rem; color: #94a3b8; margin: 0;"><?= htmlspecialchars($file['name'], ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?></p>
    </div>

    <div id="editor-container"></div>

    <!-- Drag & Drop Fullscreen Overlay -->
    <div id="drop-overlay" style="display:none;position:fixed;inset:0;background:rgba(15,23,42,0.92);backdrop-filter:blur(6px);z-index:99999;flex-direction:column;align-items:center;justify-content:center;color:#ffffff;border:4px dashed #38bdf8;pointer-events:auto;">
        <div style="background:#1e293b;padding:2.5rem 3rem;border-radius:20px;text-align:center;box-shadow:0 25px 50px rgba(0,0,0,0.6);border:1px solid rgba(255,255,255,0.2);max-width:480px;pointer-events:none;">
            <div style="font-size:4rem;margin-bottom:0.75rem;">📥</div>
            <h2 style="margin:0 0 0.5rem;font-size:1.4rem;font-weight:700;color:#ffffff;">Hier ablegen</h2>
            <p style="margin:0;color:#cbd5e1;font-size:0.95rem;line-height:1.4;">
                <strong>Bilder:</strong> Werden direkt in das geöffnete Dokument eingefügt.<br>
                <strong>Office-Dateien:</strong> Werden sofort im Weboffice geöffnet.
            </p>
        </div>
    </div>

    <!-- PureCloud Image Picker Modal -->
    <div id="image-picker-modal" style="display:none;position:fixed;inset:0;background:rgba(0,0,0,0.75);backdrop-filter:blur(4px);z-index:99998;align-items:center;justify-content:center;padding:1rem;">
        <div style="background:#1e293b;border:1px solid rgba(255,255,255,0.15);border-radius:16px;width:100%;max-width:720px;max-height:85vh;display:flex;flex-direction:column;box-shadow:0 25px 60px rgba(0,0,0,0.6);color:#f8fafc;overflow:hidden;">
            <div style="display:flex;align-items:center;justify-content:space-between;padding:1rem 1.25rem;border-bottom:1px solid #334155;">
                <h3 style="margin:0;font-size:1.15rem;font-weight:700;display:flex;align-items:center;gap:8px;">
                    <span>🖼️ Bild aus PureCloud auswählen</span>
                </h3>
                <button type="button" id="btn-close-image-picker" style="background:transparent;border:none;color:#94a3b8;font-size:1.5rem;cursor:pointer;padding:0 4px;line-height:1;">✕</button>
            </div>
            <div id="image-picker-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:12px;padding:1.25rem;overflow-y:auto;flex:1;min-height:220px;">
                <div style="grid-column:1/-1;text-align:center;padding:2rem;color:#94a3b8;">Lade Fotos aus Ihrer Cloud…</div>
            </div>
            <div style="padding:0.75rem 1.25rem;border-top:1px solid #334155;background:#0f172a;display:flex;justify-content:flex-end;">
                <button type="button" id="btn-cancel-image-picker" style="background:#334155;color:#f8fafc;border:none;padding:6px 16px;border-radius:6px;font-size:13px;font-weight:600;cursor:pointer;">Schließen</button>
            </div>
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

        let activeInsertContext = 'add';

        // Connect OnlyOffice native "Image from Storage" ribbon button
        config.events.onRequestInsertImage = function(event) {
            activeInsertContext = event.data?.c || 'add';
            openCloudImagePicker();
        };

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

        // Real-Time Cross-Tab Notification to PureCloud
        function notifyPureCloudFileChanged() {
            const send = () => {
                const msg = { type: 'file_updated', file_id: <?= (int)$file['id'] ?>, time: Date.now() };
                try {
                    const bc = new BroadcastChannel('purecloud_channel');
                    bc.postMessage(msg);
                    bc.close();
                } catch (_) {}
                try {
                    localStorage.setItem('purecloud_file_event', JSON.stringify(msg));
                } catch (_) {}
            };
            send();
            setTimeout(send, 800);
            setTimeout(send, 2500);
        }

        config.events.onDocumentStateChange = function(event) {
            if (event.data === false) {
                notifyPureCloudFileChanged();
            }
        };

        config.events.onSave = function() {
            notifyPureCloudFileChanged();
        };

        window.addEventListener('beforeunload', notifyPureCloudFileChanged);
        window.addEventListener('pagehide', notifyPureCloudFileChanged);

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

        // Insert Image through OnlyOffice DocsAPI
        async function insertImageIntoDocument(imageId, imageName) {
            showOfficeToast(`Füge Bild „${imageName}“ ein…`, '⏳');
            try {
                const resp = await fetch(`api.php?action=office_get_image_url&id=${imageId}`);
                const data = await resp.json();
                if (!data.ok) {
                    showOfficeToast(data.error || 'Fehler beim Laden des Bildes.', '⚠️');
                    return;
                }

                if (docEditor && typeof docEditor.insertImage === 'function') {
                    docEditor.insertImage({
                        c: activeInsertContext || 'add',
                        images: [{
                            fileType: data.fileType || 'png',
                            url: data.url
                        }]
                    });
                    showOfficeToast(`Bild „${imageName}“ erfolgreich eingefügt!`, '✅');
                } else {
                    showOfficeToast('Editor unterstützt das direkte Einfügen gerade nicht.', '⚠️');
                }
            } catch (err) {
                console.error('Insert Image Error:', err);
                showOfficeToast('Fehler: ' + err.message, '❌');
            }
        }

        // PureCloud Image Picker Modal
        const pickerModal = document.getElementById('image-picker-modal');
        const pickerGrid = document.getElementById('image-picker-grid');
        const btnInsertImage = document.getElementById('btn-insert-cloud-image');
        const btnClosePicker = document.getElementById('btn-close-image-picker');
        const btnCancelPicker = document.getElementById('btn-cancel-image-picker');

        async function openCloudImagePicker() {
            if (!pickerModal || !pickerGrid) return;
            pickerModal.style.display = 'flex';
            pickerGrid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:2rem;color:#94a3b8;">Lade Fotos aus Ihrer Cloud…</div>';

            try {
                const resp = await fetch('api.php?action=office_list_images');
                const data = await resp.json();
                if (!data.ok || !data.images || data.images.length === 0) {
                    pickerGrid.innerHTML = '<div style="grid-column:1/-1;text-align:center;padding:2rem;color:#94a3b8;">Keine Fotos in PureCloud gefunden.</div>';
                    return;
                }

                pickerGrid.innerHTML = data.images.map(img => `
                    <div class="picker-img-card" data-img-id="${img.id}" data-img-name="${img.name}">
                        <div style="height:90px;display:flex;align-items:center;justify-content:center;overflow:hidden;border-radius:4px;background:#000;">
                            <img src="api.php?action=thumb&id=${img.id}" alt="${img.name}" style="max-height:100%;max-width:100%;object-fit:cover;" loading="lazy">
                        </div>
                        <div style="margin-top:6px;font-size:11px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#cbd5e1;" title="${img.name}">${img.name}</div>
                    </div>
                `).join('');

                pickerGrid.querySelectorAll('.picker-img-card').forEach(card => {
                    card.addEventListener('click', () => {
                        const id = card.dataset.imgId;
                        const name = card.dataset.imgName;
                        pickerModal.style.display = 'none';
                        insertImageIntoDocument(id, name);
                    });
                });
            } catch (err) {
                pickerGrid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:2rem;color:#f87171;">Fehler beim Laden: ${err.message}</div>`;
            }
        }

        if (btnInsertImage) btnInsertImage.addEventListener('click', () => {
            activeInsertContext = 'add';
            openCloudImagePicker();
        });
        if (btnClosePicker) btnClosePicker.addEventListener('click', () => { pickerModal.style.display = 'none'; });
        if (btnCancelPicker) btnCancelPicker.addEventListener('click', () => { pickerModal.style.display = 'none'; });

        <?php if ($version !== null): ?>
        const btnRestoreOfficeVersion = document.getElementById('btn-restore-office-version');
        if (btnRestoreOfficeVersion) {
            btnRestoreOfficeVersion.addEventListener('click', async () => {
                if (!confirm('Möchten Sie Version <?= (int)$version["version_num"] ?> wirklich wiederherstellen? Die aktuelle Datei wird als neue Vorversion archiviert.')) return;
                try {
                    showOfficeToast('Stelle Version wieder her…', '⏳');
                    const resp = await fetch('api.php?action=restore_version', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ version_id: <?= (int)$version["id"] ?> })
                    });
                    const data = await resp.json();
                    if (data.ok) {
                        showOfficeToast('Version wiederhergestellt! Lade Dokument…', '✅');
                        setTimeout(() => {
                            window.location.href = 'office.php?id=<?= (int)$file["id"] ?>';
                        }, 800);
                    } else {
                        showOfficeToast(data.error || 'Fehler beim Wiederherstellen.', '❌');
                    }
                } catch (err) {
                    showOfficeToast('Fehler: ' + err.message, '❌');
                }
            });
        }
        <?php endif; ?>

        // Drag & Drop: Fullscreen Drop Zone for Document
        const dropOverlay = document.getElementById('drop-overlay');
        const dropTargetPill = document.getElementById('drop-target-pill');
        const topbar = document.getElementById('office-topbar');
        let dragCounter = 0;

        const activateDropOverlay = (e) => {
            e.preventDefault();
            if (dropOverlay) dropOverlay.style.display = 'flex';
        };

        window.addEventListener('dragenter', (e) => {
            dragCounter++;
            activateDropOverlay(e);
        });

        window.addEventListener('dragleave', (e) => {
            dragCounter--;
            if (dragCounter <= 0) {
                dragCounter = 0;
                if (dropOverlay) dropOverlay.style.display = 'none';
            }
        });

        topbar?.addEventListener('dragenter', activateDropOverlay);
        topbar?.addEventListener('dragover', activateDropOverlay);
        dropTargetPill?.addEventListener('dragenter', activateDropOverlay);
        dropTargetPill?.addEventListener('dragover', activateDropOverlay);

        dropOverlay?.addEventListener('dragover', (e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        });

        dropOverlay?.addEventListener('drop', async (e) => {
            e.preventDefault();
            dragCounter = 0;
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

            // Handle Office File Drop -> Open in Weboffice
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

                const imgExts = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'heic', 'heif'];
                if (imgExts.includes(ext) || item.category === 'image') {
                    pureCloudImage = { id: item.id, name: item.name, ext: ext };
                }
            }

            // Handle Image Drop -> Insert into Document
            if (pureCloudImage && pureCloudImage.id) {
                activeInsertContext = 'add';
                insertImageIntoDocument(pureCloudImage.id, pureCloudImage.name);
                return;
            }

            if (dt.files && dt.files.length > 0) {
                showOfficeToast(`Datei „${dt.files[0].name}“ erkannt.`, '📄');
            }
        });
    </script>
</body>
</html>
