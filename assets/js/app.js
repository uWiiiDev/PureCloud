(() => {
    'use strict';

    const CHUNK_SIZE = 2 * 1024 * 1024; // 2 MB per chunk for universal shared-hosting compatibility

    const state = {
        appName: window.CLOUD_BOOT?.app_name || 'PureCloud',
        user: window.CLOUD_BOOT?.user || null,
        csrfToken: window.CLOUD_BOOT?.csrf_token || '',
        baseUrl: window.CLOUD_BOOT?.base_url || '',
        webdavUrl: window.CLOUD_BOOT?.webdav_url || '',
        view: 'files',          // 'files' | 'shared' | 'my_shares' | 'vault' | 'trash'
        currentFolderId: null,
        permission: 'owner',
        search: '',
        layout: localStorage.getItem('cloud_layout') || 'list', // 'list' | 'grid' | 'split'
        theme: localStorage.getItem('cloud_theme') || 'dark',
        breadcrumbs: [],
        folders: [],
        files: [],
        selected: new Map(),    // key: "folder:1" or "file:5" -> {type, id, name, pane}
        // Right pane state for Split-View ('split')
        rightFolderId: null,
        rightBreadcrumbs: [],
        rightFolders: [],
        rightFiles: [],
        splitDropMode: 'move',  // 'move' | 'copy'
        clipboard: null,        // { mode: 'copy' | 'cut', items: [{type, id, name}] }
        undoStack: [],          // Stack of undoable file operations
        sortBy: 'name',         // 'name' | 'size' | 'date'
        sortDir: 'asc',         // 'asc' | 'desc'
        filterType: 'all',      // 'all' | 'folder' | 'doc' | 'image' | 'video' | 'audio' | 'zip' | 'encrypted' | 'shared'
        filterText: '',         // Substring filter on item name
        filterMenuOpen: false,
    };

    // Apply saved theme immediately
    document.documentElement.setAttribute('data-theme', state.theme);

    // DOM Helpers
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

    function esc(str) {
        const div = document.createElement('div');
        div.textContent = str ?? '';
        return div.innerHTML;
    }

    function formatBytes(bytes) {
        const b = Number(bytes) || 0;
        if (b <= 0) return '0 B';
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), units.length - 1);
        const val = b / Math.pow(1024, i);
        return (i > 1 ? val.toFixed(2) : Math.round(val)) + ' ' + units[i];
    }

    function toast(msg, type = 'success') {
        const container = $('#toast-container');
        if (!container) return;
        const el = document.createElement('div');
        el.className = `toast toast-${type}`;
        el.innerHTML = `<span>${type === 'error' ? '⚠️' : '✅'}</span><span>${esc(msg)}</span>`;
        container.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            setTimeout(() => el.remove(), 250);
        }, 3600);
    }

    async function parseJsonResponse(res) {
        const text = await res.text();
        try {
            return JSON.parse(text);
        } catch (_) {
            if (res.status === 404 && window.location.pathname.startsWith('/files')) {
                window.location.href = '/';
                throw new Error('Weiterleitung auf Hauptdomain…');
            }
            throw new Error(`Server-Antwort ungültig (HTTP ${res.status}). Bitte Seite neu laden.`);
        }
    }

    async function apiGet(params) {
        const qs = new URLSearchParams(params).toString();
        const res = await fetch(`api.php?${qs}`, {
            credentials: 'same-origin',
            headers: { 'Accept': 'application/json' },
        });
        const data = await parseJsonResponse(res);
        if (!res.ok || !data.ok) {
            if (data.auth_required) {
                showAuthScreen();
            }
            throw new Error(data.error || 'Anfrage fehlgeschlagen.');
        }
        return data;
    }

    function summarizeItemsDetail(list) {
        if (!Array.isArray(list) || list.length === 0) return '';
        if (list.length === 1 && list[0].name) return `„${list[0].name}“`;
        if (list[0]?.name) return `„${list[0].name}“ (+${list.length - 1})`;
        return `${list.length} Element(e)`;
    }

    function pushUndo(entry) {
        const now = new Date();
        const timeStr = now.toTimeString().slice(0, 5);
        state.undoStack.push({
            uid: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            time: timeStr,
            ...entry,
        });
        if (state.undoStack.length > 20) {
            state.undoStack.shift();
        }
        updateUndoButton();
    }

    function updateUndoButton() {
        const btn = $('#btn-undo');
        const menu = $('#undo-history-menu');
        if (!btn) return;
        const hasUndo = state.undoStack.length > 0;
        btn.disabled = !hasUndo;
        btn.style.opacity = hasUndo ? '1' : '0.4';
        if (hasUndo) {
            const top = state.undoStack[state.undoStack.length - 1];
            btn.title = `Verlauf (${state.undoStack.length}) – Letzte Aktion: ${top.label} ${top.detail || ''} (Strg+Z)`;
        } else {
            btn.title = 'Keine Aktion zum Rückgängigmachen (Strg+Z)';
            menu?.classList.add('hidden');
        }
        if (menu && !menu.classList.contains('hidden')) {
            renderUndoHistoryMenu();
        }
    }

    function renderUndoHistoryMenu() {
        const menu = $('#undo-history-menu');
        if (!menu) return;
        if (state.undoStack.length === 0) {
            menu.classList.add('hidden');
            return;
        }

        // Show newest first, allow clicking ANY entry independently of chronology
        const reversed = [...state.undoStack].reverse();
        const rows = reversed.map((e) => `
            <button type="button" class="dropdown-item" data-undo-uid="${esc(e.uid)}" style="justify-content:space-between;gap:0.6rem">
                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
                    ${e.icon || '↩️'} <strong>${esc(e.label)}</strong>
                    <span class="muted small">${esc(e.detail || '')}</span>
                </span>
                <span class="muted small" style="flex-shrink:0">↩️</span>
            </button>
        `).join('');

        menu.innerHTML = `
            <div class="context-menu-header" style="display:flex;justify-content:space-between;align-items:center">
                <span>Rückgängig machen (${state.undoStack.length})</span>
                <button type="button" class="btn btn-ghost btn-sm" id="btn-clear-undo-stack" style="padding:0.1rem 0.4rem;font-size:0.72rem">Leeren</button>
            </div>
            <div style="max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:0.15rem">
                ${rows}
            </div>
        `;

        $$('[data-undo-uid]', menu).forEach((itemBtn) => {
            itemBtn.addEventListener('click', (ev) => {
                ev.stopPropagation();
                const uid = itemBtn.getAttribute('data-undo-uid');
                executeUndoByUid(uid);
            });
        });

        $('#btn-clear-undo-stack', menu)?.addEventListener('click', (ev) => {
            ev.stopPropagation();
            state.undoStack = [];
            updateUndoButton();
        });
    }

    async function executeUndoByUid(uid) {
        const idx = state.undoStack.findIndex((x) => x.uid === uid);
        if (idx === -1) return;
        const [entry] = state.undoStack.splice(idx, 1);
        updateUndoButton();

        try {
            if (entry.type === 'move') {
                await apiPost('undo_moves', { moves: entry.moves, _skip_undo: true });
            } else if (entry.type === 'trash') {
                await apiPost('restore', { items: entry.items, _skip_undo: true });
            } else if (entry.type === 'copy') {
                await apiPost('delete_permanent', { items: entry.created_items, _skip_undo: true });
            } else if (entry.type === 'rename') {
                await apiPost('rename', {
                    type: entry.item_type,
                    id: entry.id,
                    name: entry.old_name,
                    _skip_undo: true,
                });
            }
            toast(`↩️ Rückgängig: ${entry.label} ${entry.detail || ''}`);
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    async function executeUndo() {
        if (state.undoStack.length === 0) return;
        const newest = state.undoStack[state.undoStack.length - 1];
        await executeUndoByUid(newest.uid);
    }

    $('#btn-undo')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (state.undoStack.length === 0) return;
        $('#new-action-menu')?.classList.add('hidden');
        const menu = $('#undo-history-menu');
        if (!menu) return;
        const willOpen = menu.classList.contains('hidden');
        if (willOpen) {
            renderUndoHistoryMenu();
            menu.classList.remove('hidden');
        } else {
            menu.classList.add('hidden');
        }
    });

    async function apiPost(action, payload = {}) {
        const res = await fetch(`api.php?action=${encodeURIComponent(action)}`, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'Accept': 'application/json',
                'X-CSRF-Token': state.csrfToken,
            },
            body: JSON.stringify({ action, ...payload }),
        });
        const data = await parseJsonResponse(res);
        if (!res.ok || !data.ok) {
            if (data.auth_required) {
                showAuthScreen();
            }
            throw new Error(data.error || 'Aktion fehlgeschlagen.');
        }

        // Automatically record undoable file operations
        if (!payload._skip_undo) {
            if (action === 'move' && Array.isArray(data.undo_moves) && data.undo_moves.length > 0) {
                pushUndo({
                    type: 'move',
                    icon: '✂️',
                    moves: data.undo_moves,
                    label: 'Verschoben',
                    detail: summarizeItemsDetail(data.undo_moves),
                });
            } else if (action === 'trash' && Array.isArray(payload.items) && payload.items.length > 0 && data.count > 0) {
                pushUndo({
                    type: 'trash',
                    icon: '🗑️',
                    items: payload.items,
                    label: 'Gelöscht',
                    detail: summarizeItemsDetail(payload.items),
                });
            } else if (action === 'copy' && Array.isArray(data.created_items) && data.created_items.length > 0) {
                pushUndo({
                    type: 'copy',
                    icon: '📋',
                    created_items: data.created_items,
                    label: 'Kopiert',
                    detail: summarizeItemsDetail(data.created_items),
                });
            } else if (action === 'rename' && payload.old_name && payload.old_name !== payload.name) {
                pushUndo({
                    type: 'rename',
                    icon: '✏️',
                    item_type: payload.type,
                    id: payload.id,
                    old_name: payload.old_name,
                    label: 'Umbenannt',
                    detail: `„${payload.old_name}“ → „${payload.name}“`,
                });
            }
        }

        return data;
    }

    // Modal System & Browser History Integration
    let lastHistoryState = null;
    let isRestoringHistory = false;
    let activeUploadCount = 0;

    function buildNavigationUrl(view, folderId, search) {
        const params = new URLSearchParams();
        if (view && view !== 'files') {
            params.set('view', view);
        }
        if (folderId !== null && folderId !== undefined && Number(folderId) > 0) {
            params.set('folder', String(folderId));
        }
        if (search && String(search).trim() !== '') {
            params.set('search', String(search).trim());
        }
        const qs = params.toString();
        return qs ? `index.php?${qs}` : 'index.php';
    }

    function pushNavigationState() {
        if (!state.user || isRestoringHistory) return;

        const curFolder = state.currentFolderId;
        const curView = state.view;
        const curSearch = state.search || '';

        if (lastHistoryState && lastHistoryState.view === curView && lastHistoryState.folderId === curFolder && lastHistoryState.search === curSearch) {
            return;
        }

        const newState = {
            view: curView,
            folderId: curFolder,
            search: curSearch,
            modal: false,
        };

        const targetUrl = buildNavigationUrl(curView, curFolder, curSearch);
        history.pushState(newState, '', targetUrl);
        lastHistoryState = newState;

        try {
            sessionStorage.setItem('purecloud_last_view', curView);
            sessionStorage.setItem('purecloud_last_folder', curFolder !== null ? String(curFolder) : '');
            sessionStorage.setItem('purecloud_last_search', curSearch);
        } catch (_) {}
    }

    function restoreInitialNavigation() {
        try {
            const urlParams = new URLSearchParams(window.location.search);
            const urlView = urlParams.get('view');
            const urlFolder = urlParams.get('folder');
            const urlSearch = urlParams.get('search');

            if (urlView) {
                state.view = urlView;
            } else {
                const savedView = sessionStorage.getItem('purecloud_last_view');
                if (savedView && ['files', 'shared', 'my_shares', 'bundles', 'favorites', 'vault', 'trash'].includes(savedView)) {
                    state.view = savedView;
                }
            }

            if (urlFolder !== null && urlFolder !== '') {
                const parsedFid = Number(urlFolder);
                if (!isNaN(parsedFid) && parsedFid > 0) {
                    state.currentFolderId = parsedFid;
                }
            } else if (!urlParams.has('view') && !urlParams.has('search')) {
                const savedFolder = sessionStorage.getItem('purecloud_last_folder');
                if (savedFolder) {
                    const parsedFid = Number(savedFolder);
                    if (!isNaN(parsedFid) && parsedFid > 0) {
                        state.currentFolderId = parsedFid;
                    }
                }
            }

            if (urlSearch) {
                state.search = urlSearch;
                const searchInp = $('#search-input');
                if (searchInp) searchInp.value = urlSearch;
            }
        } catch (_) {}
    }

    function initBrowserHistory() {
        if (!state.user) return;
        const curUrl = buildNavigationUrl(state.view, state.currentFolderId, state.search);
        // 1. Initial trap state at the base to intercept accidental browser back exits
        history.replaceState({ isRootTrap: true, view: 'files', folderId: null, search: '' }, '', 'index.php');
        // 2. Active state with deep URL
        const initState = {
            view: state.view || 'files',
            folderId: state.currentFolderId || null,
            search: state.search || '',
            modal: false,
        };
        history.pushState(initState, '', curUrl);
        lastHistoryState = initState;
    }

    function openModal(title, htmlContent, large = false) {
        const backdrop = $('#modal-backdrop');
        const dialog = $('#modal-dialog');
        const wasHidden = backdrop.classList.contains('hidden');

        $('#modal-title').textContent = title;
        $('#modal-body').innerHTML = htmlContent;
        dialog.classList.toggle('modal-lg', large === true || large === 'lg');
        dialog.classList.toggle('modal-xl', large === 'xl');
        dialog.classList.toggle('modal-fullscreen', large === 'fullscreen');
        backdrop.classList.remove('hidden');

        if (wasHidden && state.user) {
            history.pushState({ ...(lastHistoryState || { view: state.view, folderId: state.currentFolderId, search: '' }), modal: true }, '');
        }
    }

    let activeOcrWorker = null;
    let activeVoiceStream = null;

    function closeModal(fromHistory = false) {
        const backdrop = $('#modal-backdrop');
        const dialog = $('#modal-dialog');
        if (backdrop.classList.contains('hidden')) return;

        if (activeOcrWorker) {
            activeOcrWorker.terminate().catch(() => {});
            activeOcrWorker = null;
        }

        if (activeVoiceStream) {
            try { activeVoiceStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
            activeVoiceStream = null;
        }

        const wasFullscreen = dialog?.classList.contains('modal-fullscreen');
        if (dialog) {
            dialog.classList.remove('modal-fullscreen', 'modal-lg', 'modal-xl');
        }

        backdrop.classList.add('hidden');
        $('#modal-body').innerHTML = '';

        if (wasFullscreen) {
            loadCurrentView();
        }

        if (!fromHistory && history.state?.modal) {
            history.back();
        }
    }

    $('#modal-close')?.addEventListener('click', () => closeModal());
    $('#modal-backdrop')?.addEventListener('click', (e) => {
        if (e.target.id === 'modal-backdrop') closeModal();
    });
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            openSpotlight();
            return;
        }
        if (e.key === 'F1') {
            e.preventDefault();
            openHelpModal();
            return;
        }
        if (e.key === 'Escape' && !$('#modal-backdrop').classList.contains('hidden')) {
            closeModal();
        }
    });

    window.addEventListener('popstate', (e) => {
        // 0. Close spotlight if open
        if (spotlightEl && !spotlightEl.classList.contains('hidden')) {
            closeSpotlight();
            if (lastHistoryState) history.pushState(lastHistoryState, '');
            return;
        }

        // 1. Close mobile sidebar if open
        if ($('#sidebar')?.classList.contains('open')) {
            setMobileSidebarOpen(false);
            if (lastHistoryState) history.pushState(lastHistoryState, '');
            return;
        }

        // 2. Close context menu if open
        if (!$('#context-menu')?.classList.contains('hidden')) {
            closeContextMenu();
            if (lastHistoryState) history.pushState(lastHistoryState, '');
            return;
        }

        // 3. Close open modal if active
        const modalBackdrop = $('#modal-backdrop');
        if (modalBackdrop && !modalBackdrop.classList.contains('hidden')) {
            closeModal(true);
            return;
        }

        // 4. Base root trap reached: prevent leaving the cloud accidentally!
        if (!e.state || e.state.isRootTrap) {
            if (state.view !== 'files' || state.currentFolderId !== null || (state.search || '') !== '') {
                // Navigate back to main files root
                isRestoringHistory = true;
                state.view = 'files';
                state.currentFolderId = null;
                state.search = '';
                $('#search-input').value = '';
                setActiveNavView('files');
                try {
                    sessionStorage.setItem('purecloud_last_view', 'files');
                    sessionStorage.setItem('purecloud_last_folder', '');
                    sessionStorage.setItem('purecloud_last_search', '');
                } catch (_) {}
                loadCurrentView().finally(() => {
                    isRestoringHistory = false;
                    const rootState = { view: 'files', folderId: null, search: '', modal: false };
                    history.pushState(rootState, '', 'index.php');
                    lastHistoryState = rootState;
                });
            } else {
                // Already on root level -> show informative toast and stay safely in PureCloud
                toast('Sie befinden sich bereits auf der obersten Ebene von PureCloud.', 'info');
                const stayState = { view: 'files', folderId: null, search: '', modal: false };
                history.pushState(stayState, '', 'index.php');
                lastHistoryState = stayState;
            }
            return;
        }

        // 5. Restore view / folder / search from history state
        const targetView = e.state.view || 'files';
        const targetFolder = e.state.folderId !== undefined ? e.state.folderId : null;
        const targetSearch = e.state.search || '';

        if (targetView !== state.view || targetFolder !== state.currentFolderId || targetSearch !== (state.search || '')) {
            isRestoringHistory = true;
            state.view = targetView;
            state.currentFolderId = targetFolder;
            state.search = targetSearch;
            $('#search-input').value = targetSearch;
            setActiveNavView(state.view);
            try {
                sessionStorage.setItem('purecloud_last_view', state.view);
                sessionStorage.setItem('purecloud_last_folder', state.currentFolderId !== null ? String(state.currentFolderId) : '');
                sessionStorage.setItem('purecloud_last_search', state.search);
            } catch (_) {}
            lastHistoryState = { view: state.view, folderId: state.currentFolderId, search: state.search, modal: false };
            loadCurrentView().finally(() => {
                isRestoringHistory = false;
            });
        }
    });

    // Warn before closing tab or navigating away while uploads are running
    window.addEventListener('beforeunload', (e) => {
        if (activeUploadCount > 0) {
            e.preventDefault();
            e.returnValue = '';
            return '';
        }
    });

    // Spotlight Quick Search (Strg + K)
    let spotlightEl = null;
    let spotlightActiveIdx = -1;
    let spotlightItems = [];

    function openSpotlight() {
        if (!state.user) return;
        closeContextMenu();
        if (spotlightEl) {
            spotlightEl.classList.remove('hidden');
            const inp = $('#spotlight-input', spotlightEl);
            if (inp) {
                inp.value = '';
                inp.focus();
            }
            renderSpotlightResults({ folders: [], files: [] });
            return;
        }

        spotlightEl = document.createElement('div');
        spotlightEl.className = 'spotlight-backdrop';
        spotlightEl.innerHTML = `
            <div class="spotlight-dialog" onclick="event.stopPropagation()">
                <div class="spotlight-input-wrap">
                    <span style="font-size:1.15rem">🔍</span>
                    <input type="text" id="spotlight-input" class="spotlight-input" placeholder="Schnellsuche nach Dateien, Ordnern, Notizen…" autocomplete="off">
                    <kbd class="search-kbd" id="btn-spotlight-esc" style="cursor:pointer;pointer-events:auto">Esc</kbd>
                </div>
                <div class="spotlight-results" id="spotlight-results">
                    <p class="muted small" style="padding:1rem;text-align:center;margin:0">Tippen Sie einen Begriff ein, um blitzschnell zu suchen…</p>
                </div>
                <div class="spotlight-footer">
                    <span>Navigation: <strong>↑</strong> <strong>↓</strong> · Auswählen: <strong>Enter</strong></span>
                    <span>PureCloud Schnellsuche</span>
                </div>
            </div>
        `;
        document.body.appendChild(spotlightEl);

        spotlightEl.addEventListener('click', (e) => {
            if (e.target === spotlightEl) closeSpotlight();
        });
        $('#btn-spotlight-esc', spotlightEl)?.addEventListener('click', closeSpotlight);

        const inp = $('#spotlight-input', spotlightEl);
        let debounceTimer = null;

        inp.addEventListener('input', () => {
            clearTimeout(debounceTimer);
            const q = inp.value.trim();
            if (q.length === 0) {
                $('#spotlight-results', spotlightEl).innerHTML = '<p class="muted small" style="padding:1rem;text-align:center;margin:0">Tippen Sie einen Begriff ein, um blitzschnell zu suchen…</p>';
                spotlightItems = [];
                spotlightActiveIdx = -1;
                return;
            }
            debounceTimer = setTimeout(async () => {
                try {
                    const res = await apiGet({ action: 'quick_search', q });
                    renderSpotlightResults(res.data, q);
                } catch (err) {
                    console.warn('Quick search failed:', err);
                }
            }, 100);
        });

        inp.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                closeSpotlight();
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                navigateSpotlight(1);
            } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                navigateSpotlight(-1);
            } else if (e.key === 'Enter') {
                e.preventDefault();
                executeSpotlightSelection();
            }
        });

        inp.focus();
    }

    function closeSpotlight() {
        if (spotlightEl) {
            spotlightEl.classList.add('hidden');
        }
    }

    function renderSpotlightResults(data, query = '') {
        const resultsBox = $('#spotlight-results', spotlightEl);
        if (!resultsBox) return;

        const folders = data.folders || [];
        const files = data.files || [];
        spotlightItems = [
            ...folders.map((f) => ({ ...f, itemType: 'folder' })),
            ...files.map((fl) => ({ ...fl, itemType: 'file' })),
        ];
        spotlightActiveIdx = spotlightItems.length > 0 ? 0 : -1;

        if (spotlightItems.length === 0) {
            resultsBox.innerHTML = query.trim().length === 0
                ? '<p class="muted small" style="padding:1rem;text-align:center;margin:0">Tippen Sie einen Begriff ein, um blitzschnell zu suchen…</p>'
                : '<p class="muted small" style="padding:1rem;text-align:center;margin:0">Keine passenden Einträge gefunden.</p>';
            return;
        }

        resultsBox.innerHTML = spotlightItems.map((it, idx) => {
            const isF = it.itemType === 'folder';
            const icon = isF ? '📁' : fileIcon(it);
            const sub = isF
                ? `Ordnerpfad: ${esc(it.path || it.name)}`
                : `${formatBytes(it.size_bytes)} · in ${esc(it.folder_name || 'Hauptverzeichnis')}`;
            return `
                <div class="spotlight-item ${idx === 0 ? 'active' : ''}" data-sp-idx="${idx}">
                    <div class="spotlight-item-icon">${icon}</div>
                    <div class="spotlight-item-text">
                        <div class="spotlight-item-name">
                            ${it.color_tag ? `<span class="color-tag-dot color-${esc(it.color_tag)}"></span>` : ''}
                            <span>${esc(it.name)}</span>
                            ${it.notes ? '<span class="item-note-icon">📝</span>' : ''}
                        </div>
                        <div class="spotlight-item-sub">${sub}</div>
                    </div>
                </div>
            `;
        }).join('');

        $$('[data-sp-idx]', resultsBox).forEach((el) => {
            el.addEventListener('click', () => {
                spotlightActiveIdx = Number(el.dataset.spIdx);
                executeSpotlightSelection();
            });
        });
    }

    function navigateSpotlight(delta) {
        if (spotlightItems.length === 0) return;
        spotlightActiveIdx = (spotlightActiveIdx + delta + spotlightItems.length) % spotlightItems.length;
        $$('.spotlight-item', spotlightEl).forEach((el, idx) => {
            el.classList.toggle('active', idx === spotlightActiveIdx);
            if (idx === spotlightActiveIdx) el.scrollIntoView({ block: 'nearest' });
        });
    }

    function executeSpotlightSelection() {
        if (spotlightActiveIdx < 0 || spotlightActiveIdx >= spotlightItems.length) return;
        const it = spotlightItems[spotlightActiveIdx];
        closeSpotlight();
        if (it.itemType === 'folder') {
            state.view = 'files';
            state.currentFolderId = it.id;
            state.search = '';
            $('#search-input').value = '';
            setActiveNavView('files');
            loadCurrentView();
        } else {
            openFileModal(it);
        }
    }

    // QR-Code Modal Helper
    async function showQrModal(url, title = '📱 QR-Code für Freigabe') {
        try {
            const res = await apiGet({ action: 'share_qr', url });
            openModal(title, `
                <div style="text-align:center;padding:0.75rem 0">
                    <div style="display:inline-block;padding:12px;background:#ffffff;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,0.12)">
                        ${res.qr_svg}
                    </div>
                    <p class="small muted" style="margin:1rem auto 0.75rem;max-width:320px">
                        Scannen Sie diesen Code mit der Smartphone-Kamera, um die Datei direkt auf Ihrem Mobilgerät zu öffnen.
                    </p>
                    <div class="form-row" style="max-width:360px;margin:0 auto">
                        <input type="text" class="input small" value="${esc(url)}" readonly onclick="this.select()" style="text-align:center">
                        <button type="button" class="btn btn-primary btn-sm" id="btn-qr-copy">Kopieren</button>
                    </div>
                </div>
            `);
            $('#btn-qr-copy')?.addEventListener('click', () => {
                navigator.clipboard?.writeText(url);
                toast('Link kopiert!');
            });
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // Floating Audio Dock Player with Automatic Folder Playlist
    function playDockAudio(file) {
        let dock = $('#audio-dock');
        if (!dock) {
            dock = document.createElement('div');
            dock.id = 'audio-dock';
            dock.className = 'audio-dock-player';
            document.body.appendChild(dock);
        }

        const audioFiles = (state.files || []).filter((f) => f.category === 'audio' && !f.is_encrypted);
        const currentIdx = audioFiles.findIndex((f) => f.id === file.id);
        const hasPrev = currentIdx > 0;
        const hasNext = currentIdx !== -1 && currentIdx < audioFiles.length - 1;
        const countText = audioFiles.length > 1 && currentIdx !== -1 ? `${currentIdx + 1} / ${audioFiles.length}` : '';

        const streamUrl = `api.php?action=download&id=${file.id}&inline=1`;
        dock.innerHTML = `
            <div class="audio-dock-inner">
                <div class="audio-dock-header">
                    <div class="audio-dock-title" title="${esc(file.name)}">
                        <span>🎵</span>
                        <span class="audio-dock-name">${esc(file.name)}</span>
                        ${countText ? `<span class="audio-dock-counter" title="Titel ${countText}">${countText}</span>` : ''}
                    </div>
                    <div class="audio-dock-actions">
                        ${audioFiles.length > 1 ? `
                            <button type="button" class="audio-dock-ctrl" id="btn-audio-dock-prev" title="Vorheriger Titel (⏮)" ${hasPrev ? '' : 'disabled'}>⏮</button>
                            <button type="button" class="audio-dock-ctrl" id="btn-audio-dock-next" title="Nächster Titel (⏭)" ${hasNext ? '' : 'disabled'}>⏭</button>
                        ` : ''}
                        <button type="button" class="audio-dock-close" id="btn-audio-dock-close" title="Schließen">✕</button>
                    </div>
                </div>
                <audio id="audio-dock-element" controls autoplay src="${streamUrl}"></audio>
            </div>
        `;
        dock.classList.remove('hidden');

        const audioEl = $('#audio-dock-element', dock);

        // Auto-advance to next audio track in folder when current track finishes
        audioEl?.addEventListener('ended', () => {
            if (hasNext) {
                playDockAudio(audioFiles[currentIdx + 1]);
            }
        });

        // Skip to previous track
        $('#btn-audio-dock-prev', dock)?.addEventListener('click', () => {
            if (hasPrev) {
                playDockAudio(audioFiles[currentIdx - 1]);
            }
        });

        // Skip to next track
        $('#btn-audio-dock-next', dock)?.addEventListener('click', () => {
            if (hasNext) {
                playDockAudio(audioFiles[currentIdx + 1]);
            }
        });

        $('#btn-audio-dock-close', dock)?.addEventListener('click', () => {
            if (audioEl) audioEl.pause();
            dock.classList.add('hidden');
        });
    }

    // Auth & Boot
    let active2faMethod = 'totp';
    let pending2faMaskedEmail = '';

    function b64urlToUint8Array(base64url) {
        const padding = '='.repeat((4 - (base64url.length % 4)) % 4);
        const base64 = (base64url + padding).replace(/-/g, '+').replace(/_/g, '/');
        const raw = window.atob(base64);
        const out = new Uint8Array(raw.length);
        for (let i = 0; i < raw.length; i++) {
            out[i] = raw.charCodeAt(i);
        }
        return out;
    }

    function bufferToB64url(buffer) {
        const bytes = new Uint8Array(buffer);
        let bin = '';
        for (let i = 0; i < bytes.byteLength; i++) {
            bin += String.fromCharCode(bytes[i]);
        }
        return window.btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    function showAuthScreen() {
        state.user = null;
        lastHistoryState = null;
        $('#app-shell')?.classList.add('hidden');
        const auth = $('#auth-screen');
        if (auth) {
            auth.style.display = '';
            auth.classList.remove('hidden');
        }
        $('#setup-card')?.classList.add('hidden');
        $('#twofactor-card')?.classList.add('hidden');
        $('#login-card')?.classList.remove('hidden');
    }

    function enterAppShell() {
        $('#auth-screen').classList.add('hidden');
        $('#twofactor-card')?.classList.add('hidden');
        $('#app-shell').classList.remove('hidden');
        updateUserSidebar();
        restoreInitialNavigation();
        setActiveNavView(state.view);
        initBrowserHistory();
        loadCurrentView();
        initNotifications();
        setupCrossTabSync();
    }

    let crossTabSyncInitialized = false;
    function setupCrossTabSync() {
        if (crossTabSyncInitialized) return;
        crossTabSyncInitialized = true;

        const handleFileChange = () => {
            if (!state.user) return;
            loadCurrentView();
        };

        if (typeof BroadcastChannel !== 'undefined') {
            try {
                const channel = new BroadcastChannel('purecloud_channel');
                channel.addEventListener('message', (e) => {
                    if (e.data && (e.data.type === 'file_updated' || e.data.type === 'refresh_view')) {
                        handleFileChange();
                    }
                });
            } catch (_) {}
        }

        window.addEventListener('storage', (e) => {
            if (e.key === 'purecloud_file_event' && e.newValue) {
                handleFileChange();
            }
        });

        // Auto-refresh when tab/window regains focus or visibility (e.g. returning from Weboffice tab)
        let lastFocusReload = 0;
        const onTabActive = () => {
            if (!state.user) return;
            const now = Date.now();
            if (now - lastFocusReload > 2500) {
                lastFocusReload = now;
                loadCurrentView();
            }
        };

        window.addEventListener('focus', onTabActive);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                onTabActive();
            }
        });
    }

    async function initNotifications() {
        await refreshNotifications();
        if (!state.notifInterval) {
            state.notifInterval = setInterval(refreshNotifications, 60000);
        }
        $('#btn-notifications')?.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleNotificationsMenu();
        });
    }

    async function refreshNotifications() {
        if (!state.user) return;
        try {
            const res = await apiGet({ action: 'notifications' });
            state.notifications = res.items || [];
            const badge = $('#notif-badge');
            if (badge) {
                if (res.unread_count > 0) {
                    badge.textContent = res.unread_count > 99 ? '99+' : String(res.unread_count);
                    badge.classList.remove('hidden');
                } else {
                    badge.classList.add('hidden');
                }
            }
        } catch (_) {}
    }

    function toggleNotificationsMenu() {
        const menu = $('#notifications-menu');
        if (!menu) return;
        const isHidden = menu.classList.contains('hidden');
        $('#new-action-menu')?.classList.add('hidden');
        $('#undo-history-menu')?.classList.add('hidden');
        if (isHidden) {
            renderNotificationsMenu();
            menu.classList.remove('hidden');
        } else {
            menu.classList.add('hidden');
        }
    }

    function renderNotificationsMenu() {
        const menu = $('#notifications-menu');
        if (!menu) return;
        const items = state.notifications || [];
        const unreadCount = items.filter((n) => !n.is_read).length;

        menu.innerHTML = `
            <div class="notif-header">
                <span>🔔 Benachrichtigungen ${unreadCount > 0 ? `(${unreadCount} neu)` : ''}</span>
                ${unreadCount > 0 ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-mark-all-read" style="font-size:0.75rem;padding:0.15rem 0.4rem">Alle gelesen</button>` : ''}
            </div>
            ${items.length === 0 ? `
                <div class="notif-empty">
                    <div style="font-size:1.5rem;margin-bottom:0.25rem">📭</div>
                    Keine Benachrichtigungen vorhanden
                </div>
            ` : items.map((n) => `
                <div class="notif-item ${n.is_read ? '' : 'unread'}" data-notif-id="${n.id}" data-notif-link="${esc(n.link || '')}">
                    <div class="notif-title">
                        ${n.type === 'share_upload' ? '📤' : 'ℹ️'}
                        <span>${esc(n.title)}</span>
                    </div>
                    <div class="notif-msg">${esc(n.message)}</div>
                    <div class="notif-time">${esc(n.created_at)} UTC</div>
                </div>
            `).join('')}
        `;

        $('#btn-mark-all-read', menu)?.addEventListener('click', async (e) => {
            e.stopPropagation();
            try {
                await apiPost('notifications_mark_read');
                await refreshNotifications();
                renderNotificationsMenu();
            } catch (_) {}
        });

        $$('[data-notif-id]', menu).forEach((el) => {
            el.addEventListener('click', async () => {
                const id = Number(el.dataset.notifId);
                const link = el.dataset.notifLink;
                try {
                    await apiPost('notifications_mark_read', { id });
                    await refreshNotifications();
                } catch (_) {}
                menu.classList.add('hidden');
                if (link && link.startsWith('?folder=')) {
                    const fId = Number(link.replace('?folder=', ''));
                    if (!isNaN(fId)) {
                        openFolder(fId);
                    }
                }
            });
        });
    }

    function showTwoFactorCard(res) {
        const methods = res.methods || ['totp'];
        active2faMethod = res.default_method || methods[0] || 'totp';
        pending2faMaskedEmail = res.masked_email || '';

        $('#login-card').classList.add('hidden');
        $('#twofactor-card').classList.remove('hidden');
        $('#twofactor-error').classList.add('hidden');

        const tabsWrap = $('#twofactor-method-tabs');
        const labels = {
            totp: '📱 Authenticator',
            passkey: '🔑 Biometrie',
            email: '✉️ E-Mail',
        };
        tabsWrap.innerHTML = methods.map((m) => `
            <button type="button" class="tab-btn ${m === active2faMethod ? 'active' : ''}" data-2fa-m="${m}">
                ${labels[m] || m}
            </button>
        `).join('');

        $$('[data-2fa-m]', tabsWrap).forEach((btn) => {
            btn.addEventListener('click', () => {
                active2faMethod = btn.getAttribute('data-2fa-m') || 'totp';
                $$('[data-2fa-m]', tabsWrap).forEach((b) => b.classList.toggle('active', b === btn));
                updateTwoFactorMethodUI();
            });
        });

        updateTwoFactorMethodUI();
    }

    function updateTwoFactorMethodUI() {
        const isPasskey = active2faMethod === 'passkey';
        const isEmail = active2faMethod === 'email';

        $('#twofactor-code-form').classList.toggle('hidden', isPasskey);
        $('#twofactor-passkey-box').classList.toggle('hidden', !isPasskey);
        $('#btn-resend-email-2fa').classList.toggle('hidden', !isEmail);

        if (isPasskey) {
            $('#twofactor-subtitle').textContent = 'Bestätigen Sie Ihre Identität per Fingerabdruck, FaceID oder Sicherheitsschlüssel.';
        } else if (isEmail) {
            $('#twofactor-subtitle').textContent = pending2faMaskedEmail
                ? `Geben Sie den 6-stelligen Code ein, der an ${pending2faMaskedEmail} gesendet wurde.`
                : 'Fordern Sie einen 6-stelligen Einmalcode per E-Mail an.';
            $('#twofactor-code-label').textContent = '6-stelliger E-Mail-Code';
            $('#twofactor-code-input').value = '';
            $('#twofactor-code-input').focus();
        } else {
            $('#twofactor-subtitle').textContent = 'Geben Sie den 6-stelligen Code aus Ihrer Authenticator-App ein.';
            $('#twofactor-code-label').textContent = '6-stelliger Authenticator-Code (TOTP)';
            $('#twofactor-code-input').value = '';
            $('#twofactor-code-input').focus();
        }
    }

    function updateUserSidebar() {
        if (!state.user) return;
        $('#user-display-name').textContent = state.user.display_name || state.user.username;
        $('#user-role-badge').textContent = state.user.role === 'admin' ? 'Administrator' : 'Benutzer';
        $('#user-avatar').textContent = (state.user.display_name || state.user.username || 'U').charAt(0).toUpperCase();
        $('#btn-admin-modal')?.classList.toggle('hidden', state.user.role !== 'admin');
        updateQuotaBar(state.user.used_bytes, state.user.quota_bytes);
    }

    function updateQuotaBar(usedBytes, quotaBytes) {
        const used = Number(usedBytes) || 0;
        const quota = Number(quotaBytes) || 0;
        if (quota <= 0) {
            $('#quota-text').textContent = `${formatBytes(used)} / ∞`;
            $('#quota-fill').style.width = '8%';
        } else {
            const pct = Math.min(100, Math.round((used / quota) * 100));
            $('#quota-text').textContent = `${formatBytes(used)} / ${formatBytes(quota)}`;
            $('#quota-fill').style.width = `${pct}%`;
            $('#quota-fill').style.background = pct > 90 ? 'var(--danger)' : 'var(--primary)';
        }
    }

    // Setup Form
    $('#setup-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const errBox = $('#setup-error');
        errBox.classList.add('hidden');
        try {
            const res = await apiPost('setup_admin', Object.fromEntries(fd.entries()));
            state.user = res.user;
            state.csrfToken = res.csrf_token;
            enterAppShell();
            toast('Willkommen! Ihr Administrator-Konto wurde eingerichtet.');
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        }
    });

    function handleLoginSuccess(res) {
        state.user = res.user;
        state.csrfToken = res.csrf_token;
        $('#login-form')?.reset();
        enterAppShell();

        if (res.failed_login_warning) {
            const w = res.failed_login_warning;
            const timeText = w.last_at ? ` (letzter Versuch: ${w.last_at} UTC)` : '';
            toast(`⚠️ Sicherheitshinweis: Vor dieser Anmeldung gab es ${w.count} Fehlversuch(e)${timeText}.`, 'warning', 9000);
        }

        if (res.password_expired) {
            setTimeout(() => {
                openExpiredPasswordModal();
            }, 500);
        } else if (res.setup_2fa_required) {
            setTimeout(() => {
                openProfileModal('tab-2fa');
                toast('🛡️ Sicherheitsrichtlinie: 2FA ist für alle Benutzer verpflichtend. Bitte richten Sie jetzt einen zweiten Faktor ein.', 'warning', 10000);
            }, 500);
        }
    }

    function openExpiredPasswordModal() {
        openModal('🔒 Passwort abgelaufen', `
            <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;background:var(--bg);margin-bottom:1rem">
                <h4 style="margin:0 0 0.4rem;color:#f59e0b">⚠️ Passwort-Gültigkeit abgelaufen</h4>
                <p class="small muted" style="margin:0">Gemäß den Sicherheitsrichtlinien muss Ihr Passwort regelmäßig erneuert werden. Bitte vergeben Sie ein neues Passwort.</p>
            </div>
            <form id="expired-pw-form">
                <div class="form-group">
                    <label class="small muted">Aktuelles Passwort</label>
                    <input type="password" name="current_password" class="input" required placeholder="Bisheriges Passwort">
                </div>
                <div class="form-group">
                    <label class="small muted">Neues Passwort</label>
                    <input type="password" name="new_password" class="input" required minlength="6" placeholder="Neues sicheres Passwort">
                </div>
                <div class="form-group">
                    <label class="small muted">Neues Passwort bestätigen</label>
                    <input type="password" name="confirm_password" class="input" required minlength="6" placeholder="Wiederholen">
                </div>
                <button type="submit" class="btn btn-primary btn-block">Neues Passwort aktivieren</button>
            </form>
        `);

        $('#expired-pw-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            const cur = fd.get('current_password');
            const np = fd.get('new_password');
            const conf = fd.get('confirm_password');
            if (np !== conf) {
                toast('Die neuen Passwörter stimmen nicht überein.', 'error');
                return;
            }
            try {
                await apiPost('change_password', {
                    current_password: cur,
                    new_password: np,
                    display_name: state.user.display_name,
                    email: state.user.email || '',
                });
                closeModal();
                toast('Ihr Passwort wurde erfolgreich aktualisiert.');
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // Login Form
    $('#login-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const errBox = $('#login-error');
        errBox.classList.add('hidden');
        try {
            const res = await apiPost('login', Object.fromEntries(fd.entries()));
            if (res.two_factor_required) {
                showTwoFactorCard(res);
                return;
            }
            handleLoginSuccess(res);
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        }
    });

    // 2FA Verification Form (TOTP / Email)
    $('#twofactor-code-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = $('#twofactor-error');
        errBox.classList.add('hidden');
        try {
            const code = $('#twofactor-code-input').value.trim();
            const res = await apiPost('verify_2fa', { method: active2faMethod, code });
            handleLoginSuccess(res);
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        }
    });

    $('#btn-resend-email-2fa')?.addEventListener('click', async () => {
        try {
            const res = await apiPost('send_email_2fa');
            pending2faMaskedEmail = res.masked_email || pending2faMaskedEmail;
            updateTwoFactorMethodUI();
            toast(`Neuer Sicherheitscode an ${pending2faMaskedEmail} gesendet.`);
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('#btn-cancel-2fa')?.addEventListener('click', () => {
        showAuthScreen();
    });

    // Biometric / Passkey Login (Direct or as 2FA step)
    async function executePasskeyLogin(usernameHint = '') {
        if (!window.PublicKeyCredential) {
            throw new Error('Ihr Browser oder Gerät unterstützt keine WebAuthn-Biometrie / Passkeys.');
        }
        const opts = await apiPost('passkey_login_options', { username: usernameHint });
        const publicKey = {
            challenge: b64urlToUint8Array(opts.challengeB64),
            rpId: opts.rpId,
            userVerification: 'preferred',
            timeout: 60000,
        };
        if (opts.allowCredentials && opts.allowCredentials.length > 0) {
            publicKey.allowCredentials = opts.allowCredentials.map((c) => ({
                type: 'public-key',
                id: b64urlToUint8Array(c.id),
            }));
        }

        const assertion = await navigator.credentials.get({ publicKey });
        if (!assertion) {
            throw new Error('Biometrie-Anmeldung abgebrochen.');
        }

        const res = await apiPost('passkey_login_verify', {
            credential_id: bufferToB64url(assertion.rawId),
            client_data_json: bufferToB64url(assertion.response.clientDataJSON),
            authenticator_data: bufferToB64url(assertion.response.authenticatorData),
            signature: bufferToB64url(assertion.response.signature),
            remember: !!$('#login-remember-chk')?.checked,
        });

        handleLoginSuccess(res);
        toast('Per Biometrie / Passkey angemeldet!');
    }

    $('#btn-passkey-direct-login')?.addEventListener('click', async () => {
        const errBox = $('#login-error');
        errBox.classList.add('hidden');
        try {
            const uname = $('#login-username-input')?.value.trim() || '';
            await executePasskeyLogin(uname);
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        }
    });

    $('#btn-verify-passkey-2fa')?.addEventListener('click', async () => {
        const errBox = $('#twofactor-error');
        errBox.classList.add('hidden');
        try {
            await executePasskeyLogin('');
        } catch (err) {
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        }
    });

    // Logout
    $('#btn-logout')?.addEventListener('click', async () => {
        try {
            await apiPost('logout');
        } catch (_) {}
        showAuthScreen();
    });

    // Theme Toggle
    $('#btn-theme-toggle')?.addEventListener('click', () => {
        state.theme = state.theme === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', state.theme);
        localStorage.setItem('cloud_theme', state.theme);
    });

    // Mobile Sidebar Toggle & Close
    function setMobileSidebarOpen(open) {
        $('#sidebar')?.classList.toggle('open', open);
        $('#sidebar-backdrop')?.classList.toggle('hidden', !open);
    }

    $('#btn-mobile-sidebar')?.addEventListener('click', () => {
        const isOpen = $('#sidebar')?.classList.contains('open');
        setMobileSidebarOpen(!isOpen);
    });

    $('#btn-close-sidebar')?.addEventListener('click', () => setMobileSidebarOpen(false));
    $('#sidebar-backdrop')?.addEventListener('click', () => setMobileSidebarOpen(false));

    // Layout Toggle (List vs Grid vs Split)
    function updateLayoutButtons() {
        $('#btn-layout-list').classList.toggle('active', state.layout === 'list');
        $('#btn-layout-grid').classList.toggle('active', state.layout === 'grid');
        $('#btn-layout-split')?.classList.toggle('active', state.layout === 'split');
    }
    updateLayoutButtons();

    $('#btn-layout-list')?.addEventListener('click', () => {
        state.layout = 'list';
        localStorage.setItem('cloud_layout', 'list');
        updateLayoutButtons();
        loadCurrentView();
    });

    $('#btn-layout-grid')?.addEventListener('click', () => {
        state.layout = 'grid';
        localStorage.setItem('cloud_layout', 'grid');
        updateLayoutButtons();
        loadCurrentView();
    });

    $('#btn-layout-split')?.addEventListener('click', () => {
        state.layout = 'split';
        localStorage.setItem('cloud_layout', 'split');
        if (state.view !== 'files') {
            state.view = 'files';
            $$('.sidebar-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === 'files'));
        }
        updateLayoutButtons();
        loadCurrentView();
    });

    function setActiveNavView(viewName) {
        $$('.sidebar-nav .nav-item').forEach((b) => {
            b.classList.toggle('active', (b.dataset.view || 'files') === viewName);
        });
    }

    // Sidebar Navigation & Drag-and-Drop Targets (Tresor, Papierkorb, Hauptordner)
    $$('.sidebar-nav .nav-item').forEach((btn) => {
        const navView = btn.dataset.view || 'files';

        btn.addEventListener('click', () => {
            setActiveNavView(navView);
            state.view = navView;
            state.currentFolderId = null;
            state.search = '';
            $('#search-input').value = '';
            setMobileSidebarOpen(false);
            loadCurrentView();
        });

        if (['vault', 'trash', 'files', 'favorites'].includes(navView)) {
            btn.addEventListener('dragover', (e) => {
                if (e.dataTransfer.types.includes('application/x-cloud-item')) {
                    e.preventDefault();
                    btn.classList.add('drag-over');
                }
            });
            btn.addEventListener('dragleave', () => btn.classList.remove('drag-over'));
            btn.addEventListener('drop', async (e) => {
                btn.classList.remove('drag-over');
                const raw = e.dataTransfer.getData('application/x-cloud-item');
                if (!raw) return;
                e.preventDefault();
                e.stopPropagation();

                const items = JSON.parse(raw);
                if (!items || items.length === 0) return;

                if (navView === 'vault') {
                    openBatchVaultModal(items);
                } else if (navView === 'favorites') {
                    try {
                        for (const it of items) {
                            await apiPost('toggle_favorite', { type: it.type, id: it.id });
                        }
                        toast(`${items.length} Element(e) zu Favoriten hinzugefügt.`);
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                } else if (navView === 'trash') {
                    try {
                        const res = await apiPost('trash', { items });
                        toast(`${res.count} Element(e) in den Papierkorb verschoben.`);
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                } else if (navView === 'files') {
                    try {
                        const res = await apiPost('move', { items, target_folder_id: null });
                        toast(`${res.moved} Element(e) in den Hauptordner verschoben.`);
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                }
            });
        }
    });

    function openBatchVaultModal(items) {
        if (items.length === 1 && items[0].type === 'folder') {
            openVaultModal({ type: 'folder', id: items[0].id, name: items[0].name });
            return;
        }
        const namesList = items.slice(0, 5).map((x) => `${x.type === 'folder' ? '📁' : '📄'} ${esc(x.name)}`).join('<br>');
        const moreText = items.length > 5 ? `<br><span class="muted">… und ${items.length - 5} weitere</span>` : '';

        openModal(`🔒 Im Tresor verschlüsseln (${items.length} Element${items.length > 1 ? 'e' : ''})`, `
            <p class="muted small" style="margin-top:0">
                Folgende Elemente (inkl. etwaiger Unterordner) werden mit <strong>AES-256-GCM</strong> (Zero-Knowledge) verschlüsselt:
            </p>
            <div class="code-box small" style="margin-bottom:0.9rem">${namesList}${moreText}</div>
            <form id="batch-vault-form">
                <div class="form-group">
                    <label>Tresor-Passwort festlegen (mind. 4 Zeichen)</label>
                    <input type="password" name="password" class="input" placeholder="Tresor-Passwort…" required minlength="4">
                </div>
                <div class="form-group">
                    <label>Passwort wiederholen</label>
                    <input type="password" name="password2" class="input" placeholder="Passwort bestätigen…" required minlength="4">
                </div>
                <button type="submit" class="btn btn-primary btn-block">🔒 Jetzt im Tresor verschlüsseln</button>
            </form>
        `);
        $('#batch-vault-form')?.querySelector('input')?.focus();
        $('#batch-vault-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const pw1 = e.target.password.value;
            const pw2 = e.target.password2.value;
            if (pw1 !== pw2) {
                toast('Die Passwörter stimmen nicht überein.', 'error');
                return;
            }
            const btn = e.target.querySelector('button[type="submit"]');
            btn.disabled = true;
            btn.textContent = 'Verschlüssele…';
            try {
                const res = await apiPost('vault_encrypt_items', { items, password: pw1 });
                closeModal();
                toast(`${res.encrypted_count} Datei(en) erfolgreich im Tresor verschlüsselt!`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
                btn.disabled = false;
                btn.textContent = '🔒 Jetzt im Tresor verschlüsseln';
            }
        });
    }

    // Search Input (Debounced)
    let searchTimer = null;
    $('#search-input')?.addEventListener('input', (e) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.search = e.target.value.trim();
            if (state.view === 'my_shares') {
                state.view = 'files';
                $$('.sidebar-nav .nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === 'files'));
            }
            loadCurrentView();
        }, 250);
    });

    // Main View Loader
    async function loadCurrentView() {
        state.selected.clear();
        updateBulkToolbar();

        if (state.view === 'my_shares') {
            await loadMySharesView();
            return;
        }

        if (state.view === 'bundles') {
            await loadBundlesView();
            return;
        }

        try {
            const params = {
                action: 'list',
                view: state.view,
            };
            if (state.currentFolderId !== null) {
                params.folder_id = state.currentFolderId;
            }
            if (state.search !== '') {
                params.search = state.search;
            }

            const isSplit = state.layout === 'split' && state.view === 'files' && state.search === '';
            const rightPromise = isSplit
                ? apiGet({
                    action: 'list',
                    view: 'files',
                    ...(state.rightFolderId !== null ? { folder_id: state.rightFolderId } : {}),
                }).catch(() => {
                    state.rightFolderId = null;
                    return apiGet({ action: 'list', view: 'files' });
                })
                : Promise.resolve(null);

            const [res, rightRes] = await Promise.all([apiGet(params), rightPromise]);
            const data = res.data;
            if (res.settings) {
                state.onlyofficeEnabled = Boolean(res.settings.onlyoffice_enabled);
                state.pdfStudioEnabled = Boolean(res.settings.pdf_studio_enabled);
                state.photoStudioEnabled = Boolean(res.settings.photo_studio_enabled);
            }
            state.permission = data.permission || 'owner';
            state.isGroupTree = Boolean(data.is_group_tree);
            state.breadcrumbs = data.breadcrumbs || [];
            state.folders = data.folders || [];
            state.files = data.files || [];

            if (rightRes && rightRes.data) {
                state.rightBreadcrumbs = rightRes.data.breadcrumbs || [];
                state.rightFolders = rightRes.data.folders || [];
                state.rightFiles = rightRes.data.files || [];
            }

            if (res.user) {
                state.user.used_bytes = res.user.used_bytes;
                state.user.quota_bytes = res.user.quota_bytes;
                updateQuotaBar(res.user.used_bytes, res.user.quota_bytes);
            }

            const canWriteHere = (state.view === 'files' || (state.view === 'shared' && state.currentFolderId !== null))
                && ['owner', 'write'].includes(state.permission)
                && state.search === '';

            $('#folder-write-actions').classList.toggle('hidden', !canWriteHere);
            $('#trash-toolbar').classList.toggle('hidden', state.view !== 'trash' || (state.folders.length === 0 && state.files.length === 0));

            renderBreadcrumbs();
            renderItems();
            renderPinnedBar(data.pinned_items || []);
            checkAndRenderFolderReadme(state.files);
            pushNavigationState();
        } catch (err) {
            if (state.currentFolderId !== null) {
                state.currentFolderId = null;
                pushNavigationState();
                loadCurrentView();
                return;
            }
            toast(err.message, 'error');
        }
    }

    function renderBreadcrumbs() {
        const nav = $('#breadcrumbs');
        nav.innerHTML = '';
        state.breadcrumbs.forEach((crumb, idx) => {
            if (idx > 0) {
                const sep = document.createElement('span');
                sep.className = 'crumb-sep';
                sep.textContent = '/';
                nav.appendChild(sep);
            }
            const span = document.createElement('span');
            span.className = 'crumb' + (idx === state.breadcrumbs.length - 1 ? ' active' : '');
            span.dataset.crumbId = crumb.id === null ? '' : String(crumb.id);
            span.dataset.crumbName = crumb.name;
            span.textContent = crumb.name;
            span.addEventListener('click', () => {
                state.currentFolderId = crumb.id;
                state.search = '';
                $('#search-input').value = '';
                loadCurrentView();
            });

            // Allow dropping items onto a breadcrumb to move them up!
            if (state.view === 'files') {
                span.addEventListener('dragover', (e) => {
                    if (e.dataTransfer.types.includes('application/x-cloud-item')) {
                        e.preventDefault();
                        span.classList.add('drag-over');
                    }
                });
                span.addEventListener('dragleave', () => span.classList.remove('drag-over'));
                span.addEventListener('drop', async (e) => {
                    span.classList.remove('drag-over');
                    const raw = e.dataTransfer.getData('application/x-cloud-item');
                    if (!raw) return;
                    e.preventDefault();
                    try {
                        const items = JSON.parse(raw);
                        await apiPost('move', { items, target_folder_id: crumb.id });
                        toast('Verschoben.');
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            }

            nav.appendChild(span);
        });
    }

    function fileIcon(file) {
        if (file.is_encrypted) return '🔒';
        switch (file.category) {
            case 'image': return '🖼️';
            case 'video': return '🎬';
            case 'audio': return '🎵';
            case 'pdf':   return '📕';
            case 'zip':   return '📦';
            case 'text':  return '📝';
            default:      return '📄';
        }
    }

    function filterLabel(ft) {
        switch (ft) {
            case 'favorite':   return '⭐ Favoriten';
            case 'has_tag':    return '🎨 Mit Tag';
            case 'tag_red':    return '🔴 Tag: Rot';
            case 'tag_orange': return '🟠 Tag: Orange';
            case 'tag_yellow': return '🟡 Tag: Gelb';
            case 'tag_green':  return '🟢 Tag: Grün';
            case 'tag_blue':   return '🔵 Tag: Blau';
            case 'tag_purple': return '🟣 Tag: Lila';
            case 'has_note':   return '📝 Mit Notiz';
            case 'folder':     return '📁 Ordner';
            case 'doc':        return '📄 Dokumente';
            case 'image':      return '🖼️ Bilder';
            case 'video':      return '🎬 Videos';
            case 'audio':      return '🎵 Audio';
            case 'zip':        return '📦 ZIP';
            case 'encrypted':  return '🔒 Tresor';
            case 'shared':     return '🔗 Geteilt';
            default:           return 'Filter';
        }
    }

    function activeFilterSummary() {
        const ft = state.filterType || 'all';
        const q = (state.filterText || '').trim();
        if (ft !== 'all' && q !== '') {
            return `${filterLabel(ft)} · „${q}“`;
        }
        if (q !== '') {
            return `🔍 „${q}“`;
        }
        return filterLabel(ft);
    }

    function hasActiveFilter() {
        return (state.filterType && state.filterType !== 'all') || (state.filterText || '').trim() !== '';
    }

    function filterAndSortItems(folders, files) {
        const ft = state.filterType || 'all';
        const q = (state.filterText || '').trim().toLowerCase();
        const matchItem = (it) => {
            if (q !== '' && !String(it.name || '').toLowerCase().includes(q)) {
                return false;
            }
            if (ft === 'all') return true;
            if (ft === 'favorite') return Boolean(it.is_favorite);
            if (ft === 'has_tag') return Boolean(it.color_tag);
            if (ft.startsWith('tag_')) return it.color_tag === ft.slice(4);
            if (ft === 'has_note') return Boolean(it.notes && it.notes.trim() !== '');
            if (ft === 'folder') return it.type === 'folder';
            if (ft === 'encrypted') return Boolean(it.is_encrypted || it.encrypted_count > 0);
            if (ft === 'shared') return Boolean(it.share_count > 0 || it.group_name);
            if (it.type === 'folder') return false;
            if (ft === 'doc') return ['pdf', 'text', 'other'].includes(it.category);
            return it.category === ft;
        };

        const dir = state.sortDir === 'desc' ? -1 : 1;
        const cmp = (a, b) => {
            if (a.is_group_root && !b.is_group_root) return -1;
            if (!a.is_group_root && b.is_group_root) return 1;
            if (state.sortBy === 'size' && a.type === 'file' && b.type === 'file') {
                const diff = (Number(a.size_bytes || 0) - Number(b.size_bytes || 0)) * dir;
                if (diff !== 0) return diff;
            } else if (state.sortBy === 'date') {
                const da = String(a.updated_at || '');
                const db = String(b.updated_at || '');
                const diff = da.localeCompare(db) * dir;
                if (diff !== 0) return diff;
            } else if (state.sortBy === 'tag') {
                const ta = String(a.color_tag || '');
                const tb = String(b.color_tag || '');
                if (ta !== '' && tb === '') return -1 * dir;
                if (ta === '' && tb !== '') return 1 * dir;
                const diff = ta.localeCompare(tb) * dir;
                if (diff !== 0) return diff;
            }
            return String(a.name || '').localeCompare(String(b.name || ''), 'de', { numeric: true, sensitivity: 'base' }) * dir;
        };

        const sortedFolders = folders.filter(matchItem).slice().sort(cmp);
        const sortedFiles = files.filter(matchItem).slice().sort(cmp);
        return [...sortedFolders, ...sortedFiles];
    }

    function renderItems() {
        const container = $('#items-container');
        if (state.layout === 'split' && state.view === 'files' && state.search === '') {
            renderSplitView(container);
            return;
        }

        const rawTotal = state.folders.length + state.files.length;
        const allItems = filterAndSortItems(state.folders, state.files);

        if (rawTotal === 0) {
            const emptyMsg = state.view === 'trash'
                ? 'Der Papierkorb ist leer.'
                : state.view === 'vault'
                    ? 'Keine verschlüsselten Dateien im Tresor. Sie können jede Datei über das 🔒-Symbol mit AES-256 verschlüsseln.'
                    : state.view === 'favorites'
                        ? 'Keine Favoriten vorhanden. Klicken Sie bei beliebigen Ordnern oder Dateien auf das Stern-Symbol (⭐), um sie hier schnell griffbereit zu haben.'
                        : state.view === 'shared'
                            ? 'Noch keine Dateien oder Ordner für Sie freigegeben.'
                            : 'Dieser Ordner ist leer. Ziehen Sie Dateien oder ganze Ordner per Drag & Drop hierher!';
            container.innerHTML = `
                <div class="empty-state">
                    <div class="empty-state-icon">${state.view === 'trash' ? '🗑️' : state.view === 'vault' ? '🔒' : state.view === 'favorites' ? '⭐' : '📂'}</div>
                    <h3>Keine Einträge</h3>
                    <p class="muted">${esc(emptyMsg)}</p>
                </div>
            `;
            return;
        }

        if (state.layout === 'grid') {
            renderGridView(container, allItems);
        } else {
            renderListView(container, allItems);
        }
        bindHeicThumbFallbacks(container);
    }

    function populateDataTransfer(e, item, dragList) {
        // 1. Internal PureCloud operations (drag into folder, split view)
        e.dataTransfer.setData('application/x-cloud-item', JSON.stringify(dragList));
        e.dataTransfer.effectAllowed = 'copyMove';

        if (item.type === 'file') {
            const origin = window.location.origin;
            const inlineUrl = `${origin}/api.php?action=download&id=${item.id}&inline=1`;
            const dlUrl = `${origin}/api.php?action=download&id=${item.id}`;
            const ext = (item.name.split('.').pop() || '').toLowerCase();
            const mime = item.mime_type || 'application/octet-stream';
            const officeExts = ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'csv'];

            // 2. Specific PureCloud Office Document metadata (for Weboffice tab-to-tab)
            if (officeExts.includes(ext)) {
                try {
                    e.dataTransfer.setData('application/x-purecloud-office', JSON.stringify({
                        id: item.id,
                        name: item.name,
                        ext: ext,
                        url: `${origin}/office.php?id=${item.id}`
                    }));
                } catch (_) {}
            }

            // 3. Specific PureCloud Image metadata (for inserting into Weboffice / Photo-Werkstatt)
            if (item.category === 'image' || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'heic', 'heif', 'avif'].includes(ext)) {
                try {
                    e.dataTransfer.setData('application/x-purecloud-image', JSON.stringify({
                        id: item.id,
                        name: item.name,
                        ext: ext,
                        url: inlineUrl
                    }));
                } catch (_) {}
            }
        }
    }

    function renderSplitView(container) {
        const leftItems = filterAndSortItems(state.folders, state.files);
        const rightItems = filterAndSortItems(state.rightFolders, state.rightFiles);

        const renderPaneCrumbs = (crumbs, side) => crumbs.map((c, idx) => `
            ${idx > 0 ? '<span class="crumb-sep">/</span>' : ''}
            <span class="crumb ${idx === crumbs.length - 1 ? 'active' : ''}" data-split-crumb="${side}" data-folder-id="${c.id ?? ''}">${esc(c.name)}</span>
        `).join('');

        const renderPaneRows = (items, side) => {
            if (items.length === 0) {
                return `<tr><td colspan="4" class="empty-cell">Ordner ist leer – Dateien hierher ziehen</td></tr>`;
            }
            return items.map((item) => {
                const key = `${item.type}:${item.id}`;
                const isSel = state.selected.has(key);
                const isFolder = item.type === 'folder';
                const hasThumb = !isFolder && item.category === 'image' && !item.is_encrypted;
                const isHeic = hasThumb && isHeicFile(item.name, item.mime_type);
                return `
                    <tr data-split-side="${side}" data-key="${key}" data-type="${item.type}" data-id="${item.id}" draggable="${!item.is_group_folder}" class="${isSel ? 'selected' : ''}">
                        <td style="width:32px">
                            <input type="checkbox" class="row-chk" data-side="${side}" data-key="${key}" ${isSel ? 'checked' : ''}>
                        </td>
                        <td>
                            <div class="item-cell" data-split-open="${key}" data-side="${side}" style="min-width:140px">
                                ${hasThumb
                                    ? `<img class="item-thumb" loading="lazy" src="api.php?action=thumb&id=${item.id}"${isHeic ? ` data-heic="1" data-heic-url="api.php?action=thumb&id=${item.id}"` : ''} alt="">`
                                    : `<div class="item-icon">${isFolder ? '📁' : fileIcon(item)}</div>`
                                }
                                <div class="item-name-wrap">
                                    <span class="item-name">${esc(item.name)}</span>
                                    ${item.is_encrypted || item.encrypted_count > 0 ? '<span class="badge badge-vault">🔒</span>' : ''}
                                    ${item.share_count > 0 ? '<span class="badge badge-shared">🔗</span>' : ''}
                                    ${item.group_name ? `<span class="badge badge-shared" title="Gruppenordner">👪 ${esc(item.group_name)}</span>` : ''}
                                </div>
                            </div>
                        </td>
                        <td class="muted small" style="width:90px;text-align:right;white-space:nowrap">${isFolder ? '—' : formatBytes(item.size_bytes)}</td>
                        <td style="width:36px;text-align:center;padding:0">
                            <button type="button" class="btn-item-more" data-split-side="${side}" data-action-key="${key}" title="Aktionen">⋮</button>
                        </td>
                    </tr>
                `;
            }).join('');
        };

        container.innerHTML = `
            <div class="split-workspace">
                <!-- Pane 1 -->
                <section class="split-pane" data-pane-side="left" data-pane-folder="${state.currentFolderId ?? ''}">
                    <header class="split-pane-header">
                        <div class="split-pane-crumbs">${renderPaneCrumbs(state.breadcrumbs, 'left')}</div>
                        <button type="button" class="btn btn-ghost btn-sm" data-split-new-folder="left" title="Neuer Ordner">➕ Ordner</button>
                    </header>
                    <div class="file-table-wrap">
                        <table class="file-table">
                            <thead>
                                <tr>
                                    <th style="width:32px"></th>
                                    <th>Name</th>
                                    <th style="text-align:right">Größe</th>
                                    <th style="width:36px"></th>
                                </tr>
                            </thead>
                            <tbody>${renderPaneRows(leftItems, 'left')}</tbody>
                        </table>
                    </div>
                </section>

                <!-- Pane 2 -->
                <section class="split-pane" data-pane-side="right" data-pane-folder="${state.rightFolderId ?? ''}">
                    <header class="split-pane-header">
                        <div class="split-pane-crumbs">${renderPaneCrumbs(state.rightBreadcrumbs, 'right')}</div>
                        <button type="button" class="btn btn-ghost btn-sm" data-split-new-folder="right" title="Neuer Ordner">➕ Ordner</button>
                    </header>
                    <div class="file-table-wrap">
                        <table class="file-table">
                            <thead>
                                <tr>
                                    <th style="width:32px"></th>
                                    <th>Name</th>
                                    <th style="text-align:right">Größe</th>
                                    <th style="width:36px"></th>
                                </tr>
                            </thead>
                            <tbody>${renderPaneRows(rightItems, 'right')}</tbody>
                        </table>
                    </div>
                </section>
            </div>
        `;

        bindSplitViewEvents(container, leftItems, rightItems);
    }

    function bindSplitViewEvents(container, leftItems, rightItems) {
        const itemMap = new Map([...leftItems, ...rightItems].map((it) => [`${it.type}:${it.id}`, it]));

        async function executeSplitTransfer(items, targetFolderId, forceCopy = false) {
            if (!items || items.length === 0) {
                toast('Bitte zuerst Dateien oder Ordner auswählen.', 'error');
                return;
            }
            const action = forceCopy ? 'copy' : 'move';
            try {
                const res = await apiPost(action, { items, target_folder_id: targetFolderId });
                const count = action === 'copy' ? res.copied : res.moved;
                toast(`${count} Element(e) ${action === 'copy' ? 'kopiert' : 'verschoben'}.`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        }

        // Breadcrumb clicks & drop targets in both panes
        $$('[data-split-crumb]', container).forEach((el) => {
            const side = el.dataset.splitCrumb;
            const rawId = el.dataset.folderId;
            const folderId = rawId === '' ? null : Number(rawId);

            el.addEventListener('click', () => {
                if (side === 'left') {
                    state.currentFolderId = folderId;
                } else {
                    state.rightFolderId = folderId;
                }
                loadCurrentView();
            });

            el.addEventListener('dragover', (e) => {
                if (e.dataTransfer.types.includes('application/x-cloud-item')) {
                    e.preventDefault();
                    el.classList.add('drag-over');
                }
            });
            el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
            el.addEventListener('drop', async (e) => {
                el.classList.remove('drag-over');
                const raw = e.dataTransfer.getData('application/x-cloud-item');
                if (!raw) return;
                e.preventDefault();
                e.stopPropagation();
                await executeSplitTransfer(JSON.parse(raw), folderId, e.ctrlKey || e.altKey || e.metaKey);
            });
        });

        // New folder button per pane
        $$('[data-split-new-folder]', container).forEach((btn) => {
            btn.addEventListener('click', () => {
                const side = btn.dataset.splitNewFolder;
                const parentId = side === 'left' ? state.currentFolderId : state.rightFolderId;
                openModal(`Neuer Ordner (${side === 'left' ? 'Linkes Fenster' : 'Rechtes Fenster'})`, `
                    <form id="split-new-folder-form">
                        <div class="form-group">
                            <label>Ordnername</label>
                            <input type="text" name="name" class="input" placeholder="Ordnername…" required>
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">Ordner erstellen</button>
                    </form>
                `);
                $('#split-new-folder-form').querySelector('input').focus();
                $('#split-new-folder-form').addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const name = e.target.name.value.trim();
                    try {
                        await apiPost('create_folder', { parent_id: parentId, name });
                        closeModal();
                        toast(`Ordner "${name}" erstellt.`);
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });
        });

        // Checkboxes
        $$('.row-chk', container).forEach((chk) => {
            chk.addEventListener('click', (e) => e.stopPropagation());
            chk.addEventListener('change', () => {
                const key = chk.dataset.key;
                const it = itemMap.get(key);
                if (!it) return;
                if (chk.checked) {
                    state.selected.set(key, it);
                } else {
                    state.selected.delete(key);
                }
                $$(`[data-key="${key}"]`, container).forEach((r) => r.classList.toggle('selected', chk.checked));
                updateBulkToolbar();
            });
        });

        // 3-dots action button in split view
        $$('.btn-item-more', container).forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                const key = btn.dataset.actionKey;
                const it = itemMap.get(key);
                if (!it) return;
                const rect = btn.getBoundingClientRect();
                const side = btn.dataset.splitSide || 'left';
                openContextMenu(it, rect.left, rect.bottom + 4, side);
            });
        });

        // Open folder in the respective pane or open file modal
        $$('[data-split-open]', container).forEach((el) => {
            el.addEventListener('click', (e) => {
                const row = el.closest('[data-key]');
                if (Date.now() < suppressItemClickUntil || row?.dataset.longPressed === '1') {
                    if (row) row.dataset.longPressed = '0';
                    e.preventDefault();
                    return;
                }
                const item = itemMap.get(el.dataset.splitOpen);
                const side = el.dataset.side;
                if (!item) return;
                if (item.type === 'folder') {
                    if (side === 'left') {
                        state.currentFolderId = item.id;
                    } else {
                        state.rightFolderId = item.id;
                    }
                    loadCurrentView();
                } else {
                    openFileModal(item);
                }
            });
        });

        // Drag start, context menu (right-click & long-touch) & folder row drop targets
        $$('tr[data-key]', container).forEach((row) => {
            const key = row.dataset.key;
            const item = itemMap.get(key);
            if (!item) return;

            bindContextMenuEvents(row, item, row.dataset.splitSide || 'left');

            row.addEventListener('dragstart', (e) => {
                let dragList = [{ type: item.type, id: item.id, name: item.name }];
                if (state.selected.has(key)) {
                    dragList = Array.from(state.selected.values()).map((x) => ({ type: x.type, id: x.id, name: x.name }));
                }
                populateDataTransfer(e, item, dragList);
            });

            if (item.type === 'folder') {
                row.addEventListener('dragover', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    row.classList.add('drag-over');
                    const lbl = $('#drop-target-label');
                    if (lbl) lbl.textContent = `In Ordner „${item.name}“ ablegen`;
                });
                row.addEventListener('dragleave', () => {
                    row.classList.remove('drag-over');
                    const lbl = $('#drop-target-label');
                    if (lbl) lbl.textContent = 'Dateien hier ablegen (oder direkt auf einen Ordner ziehen)';
                });
                row.addEventListener('drop', async (e) => {
                    row.classList.remove('drag-over');
                    const raw = e.dataTransfer.getData('application/x-cloud-item');
                    if (raw) {
                        e.preventDefault();
                        e.stopPropagation();
                        await executeSplitTransfer(JSON.parse(raw), item.id, e.ctrlKey || e.altKey || e.metaKey);
                        return;
                    }
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        const entries = await extractDroppedFileEntries(e.dataTransfer);
                        await uploadFileEntries(entries, item.id);
                    }
                });
            }
        });

        // Dropping anywhere onto Left Pane or Right Pane
        $$('.split-pane', container).forEach((pane) => {
            const rawFolder = pane.dataset.paneFolder;
            const paneFolderId = rawFolder === '' ? null : Number(rawFolder);

            pane.addEventListener('dragover', (e) => {
                if (e.dataTransfer.types.includes('application/x-cloud-item') || e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    pane.classList.add('pane-drop-target');
                }
            });
            pane.addEventListener('dragleave', (e) => {
                if (!pane.contains(e.relatedTarget)) {
                    pane.classList.remove('pane-drop-target');
                }
            });
            pane.addEventListener('drop', async (e) => {
                pane.classList.remove('pane-drop-target');
                const raw = e.dataTransfer.getData('application/x-cloud-item');
                if (raw) {
                    e.preventDefault();
                    e.stopPropagation();
                    await executeSplitTransfer(JSON.parse(raw), paneFolderId, e.ctrlKey || e.altKey || e.metaKey);
                    return;
                }
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    const entries = await extractDroppedFileEntries(e.dataTransfer);
                    await uploadFileEntries(entries, paneFolderId);
                }
            });
        });
        bindHeicThumbFallbacks(container);
    }

    function renderListView(container, allItems) {
        const isTrash = state.view === 'trash';
        const arrow = (col) => state.sortBy === col ? `<span class="th-sort-arrow">${state.sortDir === 'asc' ? '▲' : '▼'}</span>` : '';
        const isFiltered = hasActiveFilter();
        const filterOpts = [
            { id: 'all',        label: '✦ Alle Typen' },
            { id: 'favorite',   label: '⭐ Nur Favoriten' },
            { id: 'has_tag',    label: '🎨 Mit Farb-Tag' },
            { id: 'tag_red',    label: '🔴 Tag: Rot' },
            { id: 'tag_orange', label: '🟠 Tag: Orange' },
            { id: 'tag_yellow', label: '🟡 Tag: Gelb' },
            { id: 'tag_green',  label: '🟢 Tag: Grün' },
            { id: 'tag_blue',   label: '🔵 Tag: Blau' },
            { id: 'tag_purple', label: '🟣 Tag: Lila' },
            { id: 'has_note',   label: '📝 Mit Notiz' },
            { id: 'folder',     label: '📁 Nur Ordner' },
            { id: 'doc',        label: '📄 Dokumente & PDF' },
            { id: 'image',      label: '🖼️ Bilder' },
            { id: 'video',      label: '🎬 Videos' },
            { id: 'audio',      label: '🎵 Audio' },
            { id: 'zip',        label: '📦 ZIP-Archive' },
            { id: 'encrypted',  label: '🔒 Verschlüsselt (Tresor)' },
            { id: 'shared',     label: '🔗 Geteilt / Gruppenordner' },
        ];
        const filterMenuHtml = `
            <div style="padding:0.25rem 0.25rem 0.45rem;border-bottom:1px solid var(--border);margin-bottom:0.25rem">
                <input type="text" id="th-filter-text-inp" class="input small" placeholder="🔍 Dateiname enthält…" value="${esc(state.filterText)}" autocomplete="off" style="padding:0.35rem 0.55rem;font-size:0.82rem">
            </div>
        ` + filterOpts.map((o) => `
            <button type="button" class="dropdown-item ${state.filterType === o.id ? 'active' : ''}" data-filter-opt="${o.id}">
                ${o.label}
            </button>
        `).join('');

        const colorTagNames = {
            red: 'Rot',
            orange: 'Orange',
            yellow: 'Gelb',
            green: 'Grün',
            blue: 'Blau',
            purple: 'Lila',
        };

        let html = `
            <div class="file-table-wrap">
                <table class="file-table">
                    <thead>
                        <tr>
                            <th style="width:36px"><input type="checkbox" id="select-all-chk"></th>
                            <th>
                                <div class="th-sort-wrap">
                                    <span class="th-sort-btn ${state.sortBy === 'name' ? 'active' : ''}" data-sort-col="name" title="Nach Name sortieren">
                                        Name ${arrow('name')}
                                    </span>
                                    <button type="button" class="th-filter-btn ${isFiltered ? 'active' : ''}" id="btn-th-filter" title="Nach Name oder Typ filtern">
                                        ▾ ${esc(activeFilterSummary())}
                                    </button>
                                    ${isFiltered ? `<button type="button" class="th-filter-btn active" id="btn-th-filter-reset" title="Filter zurücksetzen">✕</button>` : ''}
                                    <div id="th-filter-menu" class="th-filter-menu ${state.filterMenuOpen ? '' : 'hidden'}">${filterMenuHtml}</div>
                                </div>
                            </th>
                            <th class="th-col-tag" style="width:48px;text-align:center">
                                <span class="th-sort-btn ${state.sortBy === 'tag' ? 'active' : ''}" data-sort-col="tag" title="Nach Farb-Tag sortieren">
                                    Tag ${arrow('tag')}
                                </span>
                            </th>
                            <th style="width:110px">
                                <span class="th-sort-btn ${state.sortBy === 'size' ? 'active' : ''}" data-sort-col="size" title="Nach Dateigröße sortieren">
                                    Größe ${arrow('size')}
                                </span>
                            </th>
                            <th class="hide-mobile" style="width:155px">
                                <span class="th-sort-btn ${state.sortBy === 'date' ? 'active' : ''}" data-sort-col="date" title="Nach Änderungsdatum sortieren">
                                    Geändert ${arrow('date')}
                                </span>
                            </th>
                            <th class="th-col-actions" style="width:40px;text-align:center" title="Aktionen"></th>
                        </tr>
                    </thead>
                    <tbody>
        `;

        if (allItems.length === 0) {
            html += `
                <tr>
                    <td colspan="6" class="empty-cell">
                        Keine Einträge für den Filter <strong>${esc(activeFilterSummary())}</strong> gefunden.
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-empty-filter-reset" style="margin-left:0.5rem">Filter zurücksetzen</button>
                    </td>
                </tr>
            `;
        }

        for (const item of allItems) {
            const key = `${item.type}:${item.id}`;
            const isSel = state.selected.has(key);
            const isFolder = item.type === 'folder';
            const hasThumb = !isFolder && item.category === 'image' && !item.is_encrypted && !isTrash;
            const isHeic = hasThumb && isHeicFile(item.name, item.mime_type);

            let badges = '';
            if (item.is_encrypted || item.encrypted_count > 0) {
                badges += `<span class="badge badge-vault" title="AES-256-GCM verschlüsselt">🔒 Tresor</span>`;
            }
            if (item.share_count > 0) {
                badges += `<span class="badge badge-shared" title="Aktiv geteilt">🔗 Geteilt</span>`;
            }
            if (item.group_name) {
                badges += `<span class="badge badge-shared" title="Gruppenordner">👪 ${esc(item.group_name)}</span>`;
            }
            if (item.owner_name) {
                badges += `<span class="badge">👤 ${esc(item.owner_name)}</span>`;
            }

            html += `
                <tr data-key="${key}" data-type="${item.type}" data-id="${item.id}" draggable="${!isTrash && !item.is_group_folder}" class="${isSel ? 'selected' : ''}">
                    <td>
                        <input type="checkbox" class="row-chk" data-key="${key}" ${isSel ? 'checked' : ''}>
                    </td>
                    <td>
                        <div class="item-cell-wrap">
                            ${!isTrash && !item.is_group_root ? `
                                <button type="button" class="btn-fav ${item.is_favorite ? 'is-fav' : ''}" data-fav-type="${item.type}" data-fav-id="${item.id}" title="${item.is_favorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}">
                                    ${item.is_favorite ? '★' : '☆'}
                                </button>
                            ` : ''}
                            <div class="item-cell" data-open="${key}">
                                ${hasThumb
                                    ? `<img class="item-thumb" loading="lazy" src="api.php?action=thumb&id=${item.id}"${isHeic ? ` data-heic="1" data-heic-url="api.php?action=thumb&id=${item.id}"` : ''} alt="">`
                                    : `<div class="item-icon">${isFolder ? '📁' : fileIcon(item)}</div>`
                                }
                                <div class="item-name-wrap">
                                    <span class="item-name">${esc(item.name)}</span>
                                    ${item.is_locked ? '<span class="item-locked-badge" title="Schreibgeschützt / Gesperrt">🔒</span>' : ''}
                                    ${item.alias_target_id ? '<span class="item-alias-badge" title="Verknüpfung / Alias">↗️</span>' : ''}
                                    ${item.version_count > 0 ? `<span class="item-version-badge" data-action="versions" title="Revisionsverlauf (${item.version_count} Vorversionen)">v${item.version_count + 1}</span>` : ''}
                                    ${item.notes ? `<span class="item-note-icon" data-action="note" title="Notiz: ${esc(item.notes)}">📝</span>` : ''}
                                    ${badges}
                                </div>
                                ${item.folder_path ? `
                                    <div class="item-location-subline" data-goto-folder="${item.type === 'folder' ? (item.parent_id !== null && item.parent_id !== undefined ? item.parent_id : '') : (item.folder_id !== null && item.folder_id !== undefined ? item.folder_id : '')}" title="In Ordner: ${esc(item.folder_path)} (Klicken zum Öffnen)">
                                        📂 ${esc(item.folder_path)}
                                    </div>
                                ` : ''}
                            </div>
                        </div>
                    </td>
                    <td class="cell-tag" style="text-align:center">
                        ${item.color_tag ? `<span class="color-tag-dot color-${esc(item.color_tag)}" title="Tag: ${esc(colorTagNames[item.color_tag] || item.color_tag)}"></span>` : ''}
                    </td>
                    <td class="muted" style="white-space:nowrap">${isFolder ? '—' : formatBytes(item.size_bytes)}</td>
                    <td class="muted small hide-mobile">${esc((item.updated_at || '').replace('T', ' ').slice(0, 16))}</td>
                    <td class="cell-actions" style="width:40px;text-align:center;padding:0 2px">
                        <button type="button" class="btn-item-more" data-action-key="${key}" title="Aktionen" aria-label="Aktionen für ${esc(item.name)}">⋮</button>
                    </td>
                </tr>
            `;
        }

        html += `</tbody></table></div>`;
        container.innerHTML = html;

        // Bind sort & filter header controls
        $$('[data-sort-col]', container).forEach((el) => {
            el.addEventListener('click', () => {
                const col = el.dataset.sortCol;
                if (state.sortBy === col) {
                    state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    state.sortBy = col;
                    state.sortDir = col === 'name' ? 'asc' : 'desc';
                }
                renderItems();
            });
        });

        $('#btn-th-filter', container)?.addEventListener('click', (e) => {
            e.stopPropagation();
            state.filterMenuOpen = !state.filterMenuOpen;
            const menu = $('#th-filter-menu', container);
            menu?.classList.toggle('hidden', !state.filterMenuOpen);
            if (state.filterMenuOpen) {
                $('#th-filter-text-inp', container)?.focus();
            }
        });

        $('#th-filter-menu', container)?.addEventListener('click', (e) => {
            e.stopPropagation();
        });

        $('#th-filter-text-inp', container)?.addEventListener('input', (e) => {
            const pos = e.target.selectionStart ?? e.target.value.length;
            state.filterText = e.target.value;
            state.filterMenuOpen = true;
            renderItems();
            const inp = $('#th-filter-text-inp');
            if (inp) {
                inp.focus();
                try { inp.setSelectionRange(pos, pos); } catch (_) {}
            }
        });

        $('#th-filter-text-inp', container)?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                state.filterMenuOpen = false;
                $('#th-filter-menu', container)?.classList.add('hidden');
            }
        });

        $$('[data-filter-opt]', container).forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                state.filterType = btn.dataset.filterOpt;
                state.filterMenuOpen = false;
                renderItems();
            });
        });

        $('#btn-th-filter-reset', container)?.addEventListener('click', (e) => {
            e.stopPropagation();
            state.filterType = 'all';
            state.filterText = '';
            state.filterMenuOpen = false;
            renderItems();
        });

        $('#btn-empty-filter-reset', container)?.addEventListener('click', () => {
            state.filterType = 'all';
            state.filterText = '';
            state.filterMenuOpen = false;
            renderItems();
        });

        bindItemEvents(container, allItems);
    }

    function renderGridView(container, allItems) {
        const isTrash = state.view === 'trash';
        let html = `<div class="file-grid">`;

        for (const item of allItems) {
            const key = `${item.type}:${item.id}`;
            const isSel = state.selected.has(key);
            const isFolder = item.type === 'folder';
            const hasThumb = !isFolder && item.category === 'image' && !item.is_encrypted && !isTrash;
            const isHeic = hasThumb && isHeicFile(item.name, item.mime_type);

            html += `
                <div class="grid-card ${isSel ? 'selected' : ''}" data-key="${key}" data-type="${item.type}" data-id="${item.id}" draggable="${!isTrash && !item.is_group_folder}">
                    <div class="grid-card-top">
                        <input type="checkbox" class="row-chk" data-key="${key}" ${isSel ? 'checked' : ''}>
                        <div style="display:flex;align-items:center;gap:0.35rem">
                            ${!isTrash && !item.is_group_root ? `
                                <button type="button" class="btn-fav ${item.is_favorite ? 'is-fav' : ''}" data-fav-type="${item.type}" data-fav-id="${item.id}" title="${item.is_favorite ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}">
                                    ${item.is_favorite ? '★' : '☆'}
                                </button>
                            ` : ''}
                            <span>${item.is_encrypted || item.encrypted_count > 0 ? '🔒' : (item.group_name ? '👪' : (item.share_count > 0 ? '🔗' : ''))}</span>
                            <button type="button" class="btn-item-more" data-action-key="${key}" title="Aktionen" aria-label="Aktionen für ${esc(item.name)}">⋮</button>
                        </div>
                    </div>
                    <div class="grid-preview" data-open="${key}">
                        ${hasThumb
                            ? `<img loading="lazy" src="api.php?action=thumb&id=${item.id}"${isHeic ? ` data-heic="1" data-heic-url="api.php?action=thumb&id=${item.id}"` : ''} alt="">`
                            : `<span>${isFolder ? '📁' : fileIcon(item)}</span>`
                        }
                        ${item.is_locked ? '<span class="grid-locked-corner" title="Schreibgeschützt / Gesperrt">🔒</span>' : ''}
                    </div>
                    <div class="grid-title" data-open="${key}" title="${esc(item.name)}">
                        ${item.color_tag ? `<span class="color-tag-dot color-${esc(item.color_tag)}" title="Tag: ${esc(item.color_tag)}"></span>` : ''}
                        <span>${esc(item.name)}</span>
                        ${item.is_locked ? '<span class="item-locked-badge" title="Schreibgeschützt / Gesperrt">🔒</span>' : ''}
                        ${item.alias_target_id ? '<span class="item-alias-badge" title="Verknüpfung / Alias">↗️</span>' : ''}
                        ${item.notes ? `<span class="item-note-icon" data-action="note" title="Notiz: ${esc(item.notes)}">📝</span>` : ''}
                    </div>
                    <div class="grid-meta">
                        <span>${isFolder ? 'Ordner' : formatBytes(item.size_bytes)}</span>
                        ${item.version_count > 0 ? `<span class="item-version-badge" data-action="versions" title="Revisionsverlauf (${item.version_count} Vorversionen)">v${item.version_count + 1}</span>` : ''}
                    </div>
                    ${item.folder_path ? `
                        <div class="grid-location-subline" data-goto-folder="${item.type === 'folder' ? (item.parent_id !== null && item.parent_id !== undefined ? item.parent_id : '') : (item.folder_id !== null && item.folder_id !== undefined ? item.folder_id : '')}" title="In Ordner: ${esc(item.folder_path)} (Klicken zum Öffnen)">
                            📂 ${esc(item.folder_path)}
                        </div>
                    ` : ''}
                </div>
            `;
        }

        html += `</div>`;
        container.innerHTML = html;
        bindItemEvents(container, allItems);
    }

    // Context Menu (Right-Click on Desktop / Long-Touch on Mobile)
    let contextMenuOpenedAt = 0;
    let suppressItemClickUntil = 0;

    function closeContextMenu() {
        $('#context-menu')?.classList.add('hidden');
        $('#context-menu-backdrop')?.classList.add('hidden');
    }

    $('#context-menu-backdrop')?.addEventListener('click', (e) => {
        if (Date.now() - contextMenuOpenedAt < 250) {
            e.preventDefault();
            e.stopPropagation();
            return;
        }
        closeContextMenu();
    });
    $('#context-menu-backdrop')?.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (Date.now() - contextMenuOpenedAt < 250) {
            return;
        }
        closeContextMenu();
    });
    window.addEventListener('scroll', (e) => {
        if (Date.now() - contextMenuOpenedAt < 500) return;
        if (e.target && (e.target.id === 'context-menu' || e.target.closest?.('#context-menu'))) {
            return;
        }
        closeContextMenu();
    }, true);

    // Clipboard (Copy / Cut / Paste) Management
    function setClipboard(mode, items) {
        if (!items || items.length === 0) return;
        state.clipboard = {
            mode: mode === 'cut' ? 'cut' : 'copy',
            items: items.map((x) => ({ type: x.type, id: x.id, name: x.name })),
        };
        updateClipboardToolbar();
        const label = state.clipboard.mode === 'cut' ? 'ausgeschnitten' : 'kopiert';
        toast(`${items.length} Element(e) ${label} – im Zielordner „Einfügen“ wählen.`);
    }

    function clearClipboard() {
        state.clipboard = null;
        updateClipboardToolbar();
    }

    function updateClipboardToolbar() {
        const bar = $('#clipboard-toolbar');
        const btn = $('#btn-clipboard-paste');
        if (!bar || !btn) return;
        if (!state.clipboard || !state.clipboard.items?.length || state.view === 'trash') {
            bar.classList.add('hidden');
            return;
        }
        const count = state.clipboard.items.length;
        const modeText = state.clipboard.mode === 'cut' ? 'Ausschneiden' : 'Kopieren';
        btn.textContent = `📥 Hier einfügen (${count} · ${modeText})`;
        bar.classList.remove('hidden');
    }

    async function pasteClipboard(targetFolderId) {
        if (!state.clipboard || !state.clipboard.items?.length) return;
        const isCut = state.clipboard.mode === 'cut';
        const action = isCut ? 'move' : 'copy';
        const items = state.clipboard.items;
        try {
            const res = await apiPost(action, { items, target_folder_id: targetFolderId });
            const count = isCut ? res.moved : res.copied;
            if (isCut) {
                clearClipboard();
            }
            toast(`${count} Element(e) ${isCut ? 'verschoben' : 'eingefügt'}.`);
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    $('#btn-clipboard-paste')?.addEventListener('click', () => {
        pasteClipboard(state.currentFolderId);
    });
    $('#btn-clipboard-clear')?.addEventListener('click', () => {
        clearClipboard();
        toast('Zwischenablage geleert.');
    });

    function openContextMenu(item, clientX, clientY, splitSide = 'left') {
        const menu = $('#context-menu');
        const backdrop = $('#context-menu-backdrop');
        if (!menu || !backdrop) return;

        contextMenuOpenedAt = Date.now();
        suppressItemClickUntil = Date.now() + 650;

        const isTrash = state.view === 'trash';
        const isFolder = item.type === 'folder';
        const icon = isFolder ? '📁' : fileIcon(item);
        const activePaneFolderId = (state.layout === 'split' && splitSide === 'right')
            ? state.rightFolderId
            : state.currentFolderId;

        const key = `${item.type}:${item.id}`;
        const targetItems = state.selected.has(key)
            ? Array.from(state.selected.values())
            : [item];
        const countSuffix = targetItems.length > 1 ? ` (${targetItems.length})` : '';

        let itemsHtml = `
            <div class="context-menu-header">
                <span class="context-menu-title">${icon} ${esc(item.name)}</span>
                <button type="button" class="context-menu-close-btn" id="btn-context-menu-close" title="Schließen" aria-label="Schließen">✕</button>
            </div>
        `;

        if (isTrash) {
            itemsHtml += `
                <button type="button" class="dropdown-item" data-ctx-act="restore">♻️ Wiederherstellen</button>
                <button type="button" class="dropdown-item dropdown-item-danger" data-ctx-act="purge">❌ Endgültig löschen</button>
            `;
        } else if (item.is_group_root) {
            itemsHtml += `
                <button type="button" class="dropdown-item" data-ctx-act="open">📂 Gruppenordner öffnen</button>
            `;
        } else {
            // 1. Primary Actions
            itemsHtml += `
                <button type="button" class="dropdown-item" data-ctx-act="open">
                    ${isFolder ? '📂 Ordner öffnen' : '👁️ Öffnen / Vorschau'}
                </button>
            `;

            if (!isFolder && isOfficeFile(item.name)) {
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="weboffice">
                        📝 Im Weboffice bearbeiten
                    </button>
                `;
            }

            if (!isFolder && isPdfStudioFile(item.name)) {
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="pdfstudio">
                        📑 In PDF-Werkstatt bearbeiten
                    </button>
                `;
            }

            if (!isFolder && isPhotoStudioFile(item.name) && !item.is_encrypted) {
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="photostudio">
                        📸 In Photo-Werkstatt bearbeiten
                    </button>
                `;
            }

            // Open location if in search or if item has folder_path
            if (item.folder_path || (state.search && state.search.trim() !== '')) {
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="open_location" title="Speicherort öffnen (${esc(item.folder_path || 'Hauptverzeichnis')})">
                        📂 Speicherort öffnen
                    </button>
                `;
            }

            if (state.permission === 'owner' || item.is_group_folder || state.isGroupTree) {
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="share">
                        ${(item.is_group_folder || state.isGroupTree) ? '🔗 Teilen (Öffentlicher Link)' : '🔗 Teilen (Link / Benutzer)'}
                    </button>
                `;
            }

            itemsHtml += `
                <button type="button" class="dropdown-item" data-ctx-act="download">
                    ${targetItems.length > 1 ? `📦 Als ZIP herunterladen (${targetItems.length})` : (isFolder ? '📦 Als ZIP herunterladen' : '⬇️ Herunterladen')}
                </button>
            `;

            // Paste options when clipboard has items
            if (state.clipboard && state.clipboard.items?.length > 0 && ['owner', 'write'].includes(state.permission)) {
                const clipCount = state.clipboard.items.length;
                if (isFolder) {
                    itemsHtml += `
                        <button type="button" class="dropdown-item" data-ctx-act="paste_into">
                            📥 In „${esc(item.name)}“ einfügen (${clipCount})
                        </button>
                    `;
                }
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="paste_here">
                        📥 Im aktuellen Ordner einfügen (${clipCount})
                    </button>
                `;
            }

            itemsHtml += `
                <div class="dropdown-divider"></div>
                <button type="button" class="dropdown-item" data-ctx-act="copy">
                    📋 Kopieren${countSuffix}
                </button>
            `;
            if (['owner', 'write'].includes(state.permission) && !item.is_group_folder) {
                itemsHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="cut">
                        ✂️ Ausschneiden${countSuffix}
                    </button>
                `;
            }

            // Color tag bar
            if (['owner', 'write'].includes(state.permission) && !item.is_group_folder) {
                itemsHtml += `
                    <div class="color-picker-bar">
                        <span class="muted small" style="margin-right:auto">Tag:</span>
                        <button type="button" class="color-dot-btn btn-clear-color" data-color="" title="Keine Markierung">✕</button>
                        <button type="button" class="color-dot-btn" data-color="red" style="background:#ef4444" title="Rot"></button>
                        <button type="button" class="color-dot-btn" data-color="orange" style="background:#f97316" title="Orange"></button>
                        <button type="button" class="color-dot-btn" data-color="yellow" style="background:#eab308" title="Gelb"></button>
                        <button type="button" class="color-dot-btn" data-color="green" style="background:#22c55e" title="Grün"></button>
                        <button type="button" class="color-dot-btn" data-color="blue" style="background:#3b82f6" title="Blau"></button>
                        <button type="button" class="color-dot-btn" data-color="purple" style="background:#a855f7" title="Lila"></button>
                    </div>
                `;
            }

            itemsHtml += `<div class="dropdown-divider"></div>`;

            // -------------------------------------------------------------
            // SUBMENU 1: 🛠️ Werkzeuge & Bearbeiten (Dateispezifische Tools)
            // -------------------------------------------------------------
            let toolsHtml = '';
            if (!isFolder && item.category === 'zip' && !item.is_encrypted) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="inspect_zip">🔍 Archiv durchsuchen (Inspektor)</button>`;
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="unzip">📂 ZIP hier entpacken</button>`;
            }
            if (!isFolder && !item.is_encrypted && (item.name.toLowerCase().endsWith('.csv') || item.mime_type === 'text/csv')) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="csv_chart">📊 Diagramm erstellen (Chart Builder)</button>`;
            }
            if (!isFolder && item.category === 'pdf' && !item.is_encrypted && ['owner', 'write'].includes(state.permission)) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="sign_pdf">✍️ Unterschreiben / Signieren</button>`;
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="rotate_pdf">🔄 Seiten um 90° drehen</button>`;
            }
            if (!isFolder && (item.category === 'image' || item.category === 'pdf') && !item.is_encrypted) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="ocr">🔍 Text erkennen (OCR)</button>`;
            }
            if (!isFolder && item.category === 'image' && !item.is_encrypted && ['owner', 'write'].includes(state.permission)) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="optimize_image">🗜️ Bild optimieren (WebP)</button>`;
            }
            if (!isFolder && item.category === 'image') {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="exif_data">🧭 EXIF & GPS-Daten</button>`;
            }
            if (!isFolder && item.category === 'audio') {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="play_audio">🎵 Im Hintergrund abspielen</button>`;
                if (!isTrash) {
                    toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="speech_dictate">🗣️ Audio transkribieren</button>`;
                }
            }
            if (!isFolder && item.category === 'text' && !isTrash) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="save_as_template">📄 Als Vorlage merken</button>`;
            }
            if (isFolder && !isTrash) {
                toolsHtml += `<button type="button" class="dropdown-item" data-ctx-act="storage_radar">📊 Speicherplatz-Radar</button>`;
            }

            if (toolsHtml) {
                itemsHtml += `
                    <div class="ctx-submenu-item">
                        <div class="dropdown-item ctx-submenu-trigger">
                            <span>🛠️ Werkzeuge</span>
                            <span class="ctx-submenu-arrow">▸</span>
                        </div>
                        <div class="ctx-submenu">
                            ${toolsHtml}
                        </div>
                    </div>
                `;
            }

            // -------------------------------------------------------------
            // SUBMENU 2: 📁 Organisieren & Verknüpfen
            // -------------------------------------------------------------
            let orgHtml = `
                <button type="button" class="dropdown-item" data-ctx-act="toggle_favorite">
                    ${item.is_favorite ? '★ Aus Favoriten entfernen' : '⭐ Zu Favoriten hinzufügen'}
                </button>
            `;
            if (!isTrash && !item.is_group_folder) {
                orgHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="toggle_pin">
                        ${item.is_pinned ? '📌 Nicht mehr anheften' : '📌 Oben anheften'}
                    </button>
                `;
            }
            if (!isTrash && !isFolder) {
                orgHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="add_to_bundle">
                        📦 In Sammelmappe ablegen
                    </button>
                `;
            }
            if (!isTrash && !item.is_group_folder && ['owner', 'write'].includes(state.permission)) {
                orgHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="create_alias">
                        🔗 Verknüpfung erstellen
                    </button>
                `;
            }
            if (['owner', 'write'].includes(state.permission) && !item.is_group_folder) {
                orgHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="notes">
                        📝 ${item.notes ? 'Notiz bearbeiten' : 'Notiz hinzufügen'}
                    </button>
                `;
            }
            if (!isFolder) {
                orgHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="versions">
                        🕒 Revisionsverlauf ${item.version_count > 0 ? `(${item.version_count + 1})` : ''}
                    </button>
                `;
            }

            itemsHtml += `
                <div class="ctx-submenu-item">
                    <div class="dropdown-item ctx-submenu-trigger">
                        <span>📁 Organisieren</span>
                        <span class="ctx-submenu-arrow">▸</span>
                    </div>
                    <div class="ctx-submenu">
                        ${orgHtml}
                    </div>
                </div>
            `;

            // -------------------------------------------------------------
            // SUBMENU 3: 🛡️ Sicherheit & Tresor
            // -------------------------------------------------------------
            let secHtml = '';
            if (!isTrash && !item.is_group_folder && ['owner', 'write'].includes(state.permission)) {
                secHtml += `
                    <button type="button" class="dropdown-item" data-ctx-act="toggle_lock">
                        ${item.is_locked ? '🔓 Schreibschutz aufheben' : '🔒 Schreibschutz aktivieren'}
                    </button>
                `;
            }
            if (['owner', 'write'].includes(state.permission)) {
                if (isFolder) {
                    secHtml += `
                        <button type="button" class="dropdown-item" data-ctx-act="vault">
                            ${item.encrypted_count > 0 ? '🔓 Tresor ver-/entschlüsseln' : '🔒 Im Tresor verschlüsseln (AES-256)'}
                        </button>
                    `;
                } else {
                    secHtml += `
                        <button type="button" class="dropdown-item" data-ctx-act="vault">
                            ${item.is_encrypted ? '🔓 Tresor entschlüsseln' : '🔒 Im Tresor verschlüsseln (AES-256)'}
                        </button>
                    `;
                }
            }

            if (secHtml) {
                itemsHtml += `
                    <div class="ctx-submenu-item">
                        <div class="dropdown-item ctx-submenu-trigger">
                            <span>🛡️ Sicherheit</span>
                            <span class="ctx-submenu-arrow">▸</span>
                        </div>
                        <div class="ctx-submenu">
                            ${secHtml}
                        </div>
                    </div>
                `;
            }

            // -------------------------------------------------------------
            // Rename & Danger Zone (Papierkorb & Shredder)
            // -------------------------------------------------------------
            if (['owner', 'write'].includes(state.permission) && !item.is_group_folder) {
                itemsHtml += `<div class="dropdown-divider"></div>`;
                if (targetItems.length > 1) {
                    itemsHtml += `<button type="button" class="dropdown-item" data-ctx-act="batch_rename">🏷️ Massen-Umbenennung (${targetItems.length})</button>`;
                } else {
                    itemsHtml += `<button type="button" class="dropdown-item" data-ctx-act="rename">✏️ Umbenennen</button>`;
                }
                itemsHtml += `<button type="button" class="dropdown-item" data-ctx-act="prefix_date">📅 Datumsstempel voranstellen (YYYYMMDD)</button>`;
                itemsHtml += `<button type="button" class="dropdown-item dropdown-item-danger" data-ctx-act="trash">🗑️ In den Papierkorb</button>`;
                itemsHtml += `<button type="button" class="dropdown-item text-danger" data-ctx-act="shred">💥 Sicher vernichten (Shredder)</button>`;
            }
        }

        menu.innerHTML = itemsHtml;
        backdrop.classList.remove('hidden');
        menu.classList.remove('hidden');

        $('#btn-context-menu-close', menu)?.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            closeContextMenu();
        });

        // Submenu hover & click logic
        $$('.ctx-submenu-item', menu).forEach((itemEl) => {
            const sub = itemEl.querySelector('.ctx-submenu');
            const trigger = itemEl.querySelector('.ctx-submenu-trigger');
            if (!sub || !trigger) return;

            const adjustFlip = () => {
                const itemRect = itemEl.getBoundingClientRect();
                if (itemRect.right + 220 > window.innerWidth) {
                    sub.classList.add('flip-left');
                } else {
                    sub.classList.remove('flip-left');
                }
            };

            itemEl.addEventListener('mouseenter', adjustFlip);

            trigger.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                const wasOpen = itemEl.classList.contains('open');
                $$('.ctx-submenu-item', menu).forEach(el => el.classList.remove('open'));
                if (!wasOpen) {
                    itemEl.classList.add('open');
                    adjustFlip();
                }
            });
        });

        // Position near cursor on desktop (CSS media query overrides to bottom sheet on mobile <= 768px)
        const rect = menu.getBoundingClientRect();
        const x = Math.min(clientX, Math.max(12, window.innerWidth - rect.width - 12));
        const y = Math.min(clientY, Math.max(12, window.innerHeight - rect.height - 12));
        menu.style.left = `${x}px`;
        menu.style.top = `${y}px`;

        $$('.color-dot-btn', menu).forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                closeContextMenu();
                const col = btn.dataset.color || null;
                try {
                    await apiPost('set_color_tag', {
                        items: targetItems.map((x) => ({ type: x.type, id: x.id })),
                        color: col,
                    });
                    toast(col ? 'Farb-Tag zugewiesen.' : 'Farb-Tag entfernt.');
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });

        $$('[data-ctx-act]', menu).forEach((btn) => {
            btn.addEventListener('click', () => {
                const act = btn.dataset.ctxAct;
                closeContextMenu();
                if (act === 'open') {
                    if (isFolder) {
                        if (state.layout === 'split' && splitSide === 'right') {
                            state.rightFolderId = item.id;
                        } else {
                            state.currentFolderId = item.id;
                        }
                        state.search = '';
                        $('#search-input').value = '';
                        loadCurrentView();
                    } else {
                        openFileModal(item);
                    }
                } else if (act === 'copy') {
                    setClipboard('copy', targetItems);
                } else if (act === 'cut') {
                    setClipboard('cut', targetItems);
                } else if (act === 'paste_into') {
                    pasteClipboard(item.id);
                } else if (act === 'paste_here') {
                    pasteClipboard(activePaneFolderId);
                } else {
                    handleItemAction(act, item);
                }
            });
        });
    }

    // Background Context Menu (Right-click or Long-touch on empty folder space)
    function openBackgroundContextMenu(clientX, clientY, targetFolderId) {
        if (state.view !== 'files' && state.view !== 'shared') return;
        if (!['owner', 'write'].includes(state.permission)) return;

        const menu = $('#context-menu');
        const backdrop = $('#context-menu-backdrop');
        if (!menu || !backdrop) return;

        contextMenuOpenedAt = Date.now();
        suppressItemClickUntil = Date.now() + 650;
        const hasClip = state.clipboard && state.clipboard.items?.length > 0;
        const clipCount = hasClip ? state.clipboard.items.length : 0;

        let html = `
            <div class="context-menu-header">
                <span class="context-menu-title">📂 Aktueller Ordner</span>
                <button type="button" class="context-menu-close-btn" id="btn-context-menu-close" title="Schließen" aria-label="Schließen">✕</button>
            </div>
        `;
        if (hasClip) {
            html += `
                <button type="button" class="dropdown-item" data-bg-act="paste">
                    📥 Hier einfügen (${clipCount} Element${clipCount > 1 ? 'e' : ''})
                </button>
                <div class="dropdown-divider"></div>
            `;
        }
        html += `
            <button type="button" class="dropdown-item" data-bg-act="new_folder">📁 Neuer Ordner</button>
            <button type="button" class="dropdown-item" data-bg-act="new_office_docx">📘 Neues Word-Dokument</button>
            <button type="button" class="dropdown-item" data-bg-act="new_office_xlsx">📗 Neue Excel-Tabelle</button>
            <button type="button" class="dropdown-item" data-bg-act="new_office_pptx">📙 Neue Präsentation</button>
            <button type="button" class="dropdown-item" data-bg-act="new_text">📝 Neue Textdatei</button>
            <button type="button" class="dropdown-item" data-bg-act="new_template">📄 Aus Vorlage erstellen…</button>
            <button type="button" class="dropdown-item" data-bg-act="voice_memo">🎙️ Sprachnotiz aufnehmen</button>
            <button type="button" class="dropdown-item" data-bg-act="speech_dictate">🗣️ Sprach-Diktat (Text sprechen)</button>
            <button type="button" class="dropdown-item" data-bg-act="upload">⬆️ Dateien hochladen</button>
        `;

        menu.innerHTML = html;
        backdrop.classList.remove('hidden');
        menu.classList.remove('hidden');

        $('#btn-context-menu-close', menu)?.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            closeContextMenu();
        });

        const rect = menu.getBoundingClientRect();
        menu.style.left = `${Math.min(clientX, Math.max(12, window.innerWidth - rect.width - 12))}px`;
        menu.style.top = `${Math.min(clientY, Math.max(12, window.innerHeight - rect.height - 12))}px`;

        $$('[data-bg-act]', menu).forEach((btn) => {
            btn.addEventListener('click', () => {
                const act = btn.dataset.bgAct;
                closeContextMenu();
                if (act === 'paste') {
                    pasteClipboard(targetFolderId);
                } else if (act === 'new_folder') {
                    $('#btn-new-folder')?.click();
                } else if (act === 'new_office_docx') {
                    openCreateOfficeModal('docx', targetFolderId);
                } else if (act === 'new_office_xlsx') {
                    openCreateOfficeModal('xlsx', targetFolderId);
                } else if (act === 'new_office_pptx') {
                    openCreateOfficeModal('pptx', targetFolderId);
                } else if (act === 'new_text') {
                    $('#btn-new-text')?.click();
                } else if (act === 'new_template') {
                    openTemplatesModal();
                } else if (act === 'voice_memo') {
                    openVoiceMemoModal();
                } else if (act === 'speech_dictate') {
                    openSpeechDictationModal();
                } else if (act === 'upload') {
                    $('#file-input-multi')?.click();
                }
            });
        });
    }

    // Bind background right-click & long-touch on #file-viewport
    (() => {
        const vp = $('#file-viewport');
        if (!vp) return;
        vp.addEventListener('contextmenu', (e) => {
            if (e.target.closest('[data-key]')) return;
            e.preventDefault();
            const pane = e.target.closest('.split-pane');
            const folderId = pane
                ? (pane.dataset.paneFolder === '' ? null : Number(pane.dataset.paneFolder))
                : state.currentFolderId;
            openBackgroundContextMenu(e.clientX, e.clientY, folderId);
        });

        let bgTimer = null;
        let bgX = 0;
        let bgY = 0;
        vp.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1 || e.target.closest('[data-key]') || e.target.closest('button, a, input, .btn-item-more')) return;
            bgX = e.touches[0].clientX;
            bgY = e.touches[0].clientY;
            const pane = e.target.closest('.split-pane');
            const folderId = pane
                ? (pane.dataset.paneFolder === '' ? null : Number(pane.dataset.paneFolder))
                : state.currentFolderId;
            bgTimer = setTimeout(() => {
                if (navigator.vibrate) {
                    try { navigator.vibrate(25); } catch (_) {}
                }
                openBackgroundContextMenu(bgX, bgY, folderId);
            }, 400);
        }, { passive: true });
        vp.addEventListener('touchmove', (e) => {
            if (!bgTimer || e.touches.length !== 1) return;
            if (Math.abs(e.touches[0].clientX - bgX) > 22 || Math.abs(e.touches[0].clientY - bgY) > 22) {
                clearTimeout(bgTimer);
                bgTimer = null;
            }
        }, { passive: true });
        vp.addEventListener('touchend', () => { if (bgTimer) { clearTimeout(bgTimer); bgTimer = null; } }, { passive: true });
        vp.addEventListener('touchcancel', () => { if (bgTimer) { clearTimeout(bgTimer); bgTimer = null; } }, { passive: true });
    })();

    function getOrCreateTouchGhost() {
        let g = $('#touch-drag-ghost');
        if (!g) {
            g = document.createElement('div');
            g.id = 'touch-drag-ghost';
            g.className = 'touch-drag-ghost hidden';
            document.body.appendChild(g);
        }
        return g;
    }

    function bindContextMenuEvents(el, item, splitSide = 'left') {
        // 1. Native Right-Click / Context Menu (Desktop & mobile native long-press)
        el.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            suppressItemClickUntil = Date.now() + 650;
            el.dataset.longPressed = '1';
            if (touchTimer) {
                clearTimeout(touchTimer);
                touchTimer = null;
            }
            el.classList.remove('touch-armed');
            openContextMenu(item, e.clientX || lastX, e.clientY || lastY, splitSide);
        });

        // Intercept synthetic ghost clicks after long touch
        el.addEventListener('click', (e) => {
            if (Date.now() < suppressItemClickUntil || el.dataset.longPressed === '1') {
                el.dataset.longPressed = '0';
                e.preventDefault();
                e.stopPropagation();
            }
        }, true); // capturing phase!

        // 2. Mobile Long-Touch (~380ms)
        let touchTimer = null;
        let startX = 0;
        let startY = 0;
        let lastX = 0;
        let lastY = 0;
        let longPressTriggered = false;

        el.addEventListener('touchstart', (e) => {
            if (e.touches.length !== 1) return;
            // Don't trigger long press if touching checkboxes, buttons, or links
            if (e.target.closest('input, button, a, .btn-fav, .btn-item-more')) return;

            startX = e.touches[0].clientX;
            startY = e.touches[0].clientY;
            lastX = startX;
            lastY = startY;
            longPressTriggered = false;
            el.dataset.touchActive = '1';

            if (touchTimer) clearTimeout(touchTimer);
            touchTimer = setTimeout(() => {
                touchTimer = null;
                longPressTriggered = true;
                el.dataset.longPressed = '1';
                suppressItemClickUntil = Date.now() + 650;
                el.classList.add('touch-armed');
                if (navigator.vibrate) {
                    try { navigator.vibrate(28); } catch (_) {}
                }
                // Open Context Menu immediately while finger is held
                openContextMenu(item, lastX, lastY, splitSide);
                setTimeout(() => {
                    el.classList.remove('touch-armed');
                }, 350);
            }, 380);
        }, { passive: true });

        el.addEventListener('touchmove', (e) => {
            if (e.touches.length !== 1) return;
            const tx = e.touches[0].clientX;
            const ty = e.touches[0].clientY;
            lastX = tx;
            lastY = ty;
            const dx = Math.abs(tx - startX);
            const dy = Math.abs(ty - startY);

            if (!longPressTriggered) {
                // If the finger moves more than 22px, the user is scrolling the page -> cancel long-touch
                if (dx > 22 || dy > 22) {
                    if (touchTimer) {
                        clearTimeout(touchTimer);
                        touchTimer = null;
                    }
                    el.classList.remove('touch-armed');
                }
                return;
            }

            if (e.cancelable) e.preventDefault();
        }, { passive: false });

        const finishTouch = () => {
            if (touchTimer) {
                clearTimeout(touchTimer);
                touchTimer = null;
            }
            el.classList.remove('touch-armed');
            if (longPressTriggered) {
                suppressItemClickUntil = Math.max(suppressItemClickUntil, Date.now() + 650);
                el.dataset.longPressed = '1';
            }
            setTimeout(() => {
                el.dataset.touchActive = '0';
            }, 400);
        };

        el.addEventListener('touchend', finishTouch, { passive: true });
        el.addEventListener('touchcancel', finishTouch, { passive: true });
    }

    function bindItemEvents(container, allItems) {
        const itemMap = new Map(allItems.map((it) => [`${it.type}:${it.id}`, it]));

        // Select All checkbox
        const selectAll = $('#select-all-chk', container);
        if (selectAll) {
            selectAll.checked = allItems.length > 0 && state.selected.size === allItems.length;
            selectAll.addEventListener('change', () => {
                if (selectAll.checked) {
                    allItems.forEach((it) => state.selected.set(`${it.type}:${it.id}`, it));
                } else {
                    state.selected.clear();
                }
                renderItems();
                updateBulkToolbar();
            });
        }

        // Row Checkboxes
        $$('.row-chk', container).forEach((chk) => {
            chk.addEventListener('click', (e) => e.stopPropagation());
            chk.addEventListener('change', () => {
                const key = chk.dataset.key;
                const it = itemMap.get(key);
                if (!it) return;
                if (chk.checked) {
                    state.selected.set(key, it);
                } else {
                    state.selected.delete(key);
                }
                const row = chk.closest('[data-key]');
                if (row) row.classList.toggle('selected', chk.checked);
                updateBulkToolbar();
            });
        });

        // Favorite Star button
        $$('.btn-fav', container).forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                e.preventDefault();
                const type = btn.dataset.favType;
                const id = parseInt(btn.dataset.favId, 10);
                await toggleFavoriteItem(type, id, btn);
            });
        });

        // 3-dots action button (opens context menu directly on click / tap)
        $$('.btn-item-more', container).forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                const key = btn.dataset.actionKey;
                const it = itemMap.get(key);
                if (!it) return;
                const rect = btn.getBoundingClientRect();
                openContextMenu(it, rect.left, rect.bottom + 4);
            });
        });

        // Click on Location Subline -> Jump to Folder
        $$('[data-goto-folder]', container).forEach((el) => {
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                const raw = el.dataset.gotoFolder;
                const fid = (raw === '' || raw === null || raw === undefined) ? null : parseInt(raw, 10);
                state.search = '';
                const sinp = $('#search-input');
                if (sinp) sinp.value = '';
                state.currentFolderId = fid;
                loadCurrentView();
            });
        });

        // Click to Open Folder or File Preview
        $$('[data-open]', container).forEach((el) => {
            el.addEventListener('click', (e) => {
                const row = el.closest('[data-key]');
                if (Date.now() < suppressItemClickUntil || row?.dataset.longPressed === '1') {
                    if (row) row.dataset.longPressed = '0';
                    e.preventDefault();
                    e.stopPropagation();
                    return;
                }
                const key = el.dataset.open;
                const item = itemMap.get(key);
                if (!item) return;

                const noteBtn = e.target.closest('[data-action="note"]');
                if (noteBtn) {
                    e.stopPropagation();
                    openNotesModal(item);
                    return;
                }
                const verBtn = e.target.closest('[data-action="versions"]');
                if (verBtn) {
                    e.stopPropagation();
                    openVersionsModal(item);
                    return;
                }

                if (state.view === 'trash') {
                    openContextMenu(item, e.clientX || 120, e.clientY || 120);
                    return;
                }
                if (item.type === 'folder') {
                    state.currentFolderId = item.id;
                    state.search = '';
                    $('#search-input').value = '';
                    loadCurrentView();
                } else {
                    openFileModal(item);
                }
            });
        });

        // Context Menu & Internal Drag & Drop (move items into folders)
        $$('[data-key]', container).forEach((row) => {
            const key = row.dataset.key;
            const item = itemMap.get(key);
            if (!item) return;

            bindContextMenuEvents(row, item, 'left');

            row.addEventListener('dragstart', (e) => {
                let dragList = [{ type: item.type, id: item.id, name: item.name }];
                if (state.selected.has(key)) {
                    dragList = Array.from(state.selected.values()).map((x) => ({ type: x.type, id: x.id, name: x.name }));
                }
                populateDataTransfer(e, item, dragList);
            });

            if (item.type === 'folder' && state.view !== 'trash') {
                row.addEventListener('dragover', (e) => {
                    e.preventDefault();
                    row.classList.add('drag-over');
                    const lbl = $('#drop-target-label');
                    if (lbl) lbl.textContent = `In Ordner „${item.name}“ ablegen`;
                });
                row.addEventListener('dragleave', () => {
                    row.classList.remove('drag-over');
                    const lbl = $('#drop-target-label');
                    if (lbl) lbl.textContent = 'Dateien hier ablegen (oder direkt auf einen Ordner ziehen)';
                });
                row.addEventListener('drop', async (e) => {
                    row.classList.remove('drag-over');
                    const internalData = e.dataTransfer.getData('application/x-cloud-item');
                    if (internalData) {
                        e.preventDefault();
                        e.stopPropagation();
                        try {
                            const items = JSON.parse(internalData);
                            const res = await apiPost('move', { items, target_folder_id: item.id });
                            if (res.moved > 0) {
                                toast(`In "${item.name}" verschoben.`);
                                loadCurrentView();
                            }
                        } catch (err) {
                            toast(err.message, 'error');
                        }
                        return;
                    }

                    // External files dropped directly onto a subfolder row!
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        const entries = await extractDroppedFileEntries(e.dataTransfer);
                        await uploadFileEntries(entries, item.id);
                    }
                });
            }
        });
    }

    function updateBulkToolbar() {
        updateClipboardToolbar();
        const count = state.selected.size;
        const bar = $('#bulk-toolbar');
        if (count === 0) {
            bar.classList.add('hidden');
            return;
        }
        bar.classList.remove('hidden');
        $('#bulk-count').textContent = `${count} ausgewählt`;

        const isTrash = state.view === 'trash';
        const selectedList = Array.from(state.selected.values());
        const allPdfs = selectedList.length >= 2 && selectedList.every((it) => it.type === 'file' && (it.mime_type === 'application/pdf' || it.name.toLowerCase().endsWith('.pdf')));
        const canRename = !isTrash && count >= 2 && ['owner', 'write'].includes(state.permission);
        const fileOnlySelected = selectedList.filter((it) => it.type === 'file');
        $('#btn-bulk-bundle')?.classList.toggle('hidden', isTrash || fileOnlySelected.length === 0);
        $('#btn-bulk-rename')?.classList.toggle('hidden', !canRename);
        $('#btn-bulk-merge-pdf')?.classList.toggle('hidden', isTrash || !allPdfs);
        $('#btn-bulk-copy')?.classList.toggle('hidden', isTrash);
        $('#btn-bulk-cut')?.classList.toggle('hidden', isTrash);
        $('#btn-bulk-download').classList.toggle('hidden', isTrash);
        $('#btn-bulk-trash').classList.toggle('hidden', isTrash);
        $('#btn-bulk-restore').classList.toggle('hidden', !isTrash);
        $('#btn-bulk-purge').classList.toggle('hidden', !isTrash);
    }

    $('#btn-bulk-rename')?.addEventListener('click', () => {
        const items = Array.from(state.selected.values());
        if (items.length >= 2) {
            openBatchRenameModal(items);
        }
    });

    $('#btn-bulk-bundle')?.addEventListener('click', () => {
        const items = Array.from(state.selected.values()).filter((it) => it.type === 'file');
        if (items.length > 0) {
            openAddToBundleModal(items);
        }
    });

    $('#btn-storage-radar')?.addEventListener('click', () => openStorageAnalysisModal());
    $('#btn-quota-radar')?.addEventListener('click', () => openStorageAnalysisModal());

    $('#btn-bulk-merge-pdf')?.addEventListener('click', async () => {
        const items = Array.from(state.selected.values()).filter((it) => it.type === 'file');
        if (items.length < 2) return;
        const defaultName = items[0].name.replace(/\.pdf$/i, '') + '_zusammengefuehrt.pdf';
        const name = prompt('Name für die zusammengeführte PDF-Datei:', defaultName);
        if (!name) return;

        try {
            toast('Führe PDFs zusammen…');
            const res = await apiPost('pdf_merge', {
                file_ids: items.map((it) => it.id),
                name: name.trim(),
                target_folder_id: state.currentFolderId,
            });
            toast(`PDF „${res.file.name}“ erfolgreich erstellt!`);
            state.selected.clear();
            updateBulkToolbar();
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    // Individual Row Actions
    async function handleItemAction(act, item) {
        switch (act) {
            case 'weboffice':
                openOfficeEditorModal(item);
                break;

            case 'pdfstudio':
                openPdfStudio(item);
                break;

            case 'photostudio':
                openPhotoStudio(item);
                break;

            case 'download':
                const targetKey = `${item.type}:${item.id}`;
                const targetItems = state.selected.has(targetKey) ? Array.from(state.selected.values()) : [item];
                if (targetItems.length > 1 || item.type === 'folder') {
                    triggerZipDownload(targetItems);
                } else if (item.is_encrypted) {
                    openVaultModal(item);
                } else {
                    window.location.href = `api.php?action=download&id=${item.id}`;
                }
                break;

            case 'open_location':
                const rawFid = item.type === 'folder'
                    ? (item.parent_id !== undefined && item.parent_id !== null ? item.parent_id : null)
                    : (item.folder_id !== undefined && item.folder_id !== null ? item.folder_id : null);
                state.search = '';
                const searchInp = $('#search-input');
                if (searchInp) searchInp.value = '';
                state.currentFolderId = rawFid;
                loadCurrentView();
                toast(item.folder_path ? `Speicherort „${item.folder_path}“ geöffnet.` : 'Speicherort geöffnet.');
                break;

            case 'inspect_zip':
                openZipModal(item);
                break;

            case 'csv_chart':
                openCsvChartModal(item);
                break;

            case 'rotate_pdf':
                try {
                    await apiPost('pdf_rotate', { file_id: item.id, angle: 90 });
                    toast('PDF-Seiten erfolgreich um 90° gedreht.');
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'play_audio':
                playDockAudio(item);
                break;

            case 'ocr':
                openOcrModal(item);
                break;

            case 'optimize_image':
                openImageOptimizeModal(item);
                break;

            case 'batch_rename':
                const batchItems = state.selected.size > 1 ? Array.from(state.selected.values()) : [item];
                openBatchRenameModal(batchItems);
                break;

            case 'storage_radar':
                openStorageAnalysisModal();
                break;

            case 'toggle_lock':
                try {
                    const res = await apiPost('toggle_lock', { type: item.type, id: item.id });
                    toast(res.is_locked
                        ? (item.type === 'folder' ? 'Schreibschutz für Ordner und alle Inhalte aktiviert.' : 'Schreibschutz aktiviert.')
                        : (item.type === 'folder' ? 'Schreibschutz für Ordner und alle Inhalte aufgehoben.' : 'Schreibschutz aufgehoben.')
                    );
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'toggle_pin':
                try {
                    const res = await apiPost('toggle_pin', { type: item.type, id: item.id });
                    toast(res.is_pinned ? 'Element oben angeheftet.' : 'Nicht mehr angeheftet.');
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'add_to_bundle':
                openAddToBundleModal([item]);
                break;

            case 'save_as_template':
                await saveFileAsTemplate(item);
                break;

            case 'speech_dictate':
                openSpeechDictationModal(item);
                break;

            case 'shred':
                openShredModal(item);
                break;

            case 'create_alias':
                try {
                    const aliasRes = await apiPost('create_alias', {
                        target_type: item.type,
                        target_id: item.id,
                        target_folder_id: state.currentFolderId,
                    });
                    toast(`Verknüpfung „${aliasRes.alias.name}“ erstellt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'exif_data':
                openExifModal(item);
                break;

            case 'sign_pdf':
                openPdfSignModal(item);
                break;

            case 'rename':
                openRenameModal(item);
                break;

            case 'prefix_date': {
                const now = new Date();
                const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
                const targets = state.selected.size > 1 ? Array.from(state.selected.values()) : [item];
                let renamedCount = 0;
                try {
                    for (const t of targets) {
                        if (new RegExp(`^${ymd}[_\\- ]`).test(t.name)) continue;
                        const newName = `${ymd}_${t.name}`;
                        await apiPost('rename', { type: t.type, id: t.id, name: newName, old_name: t.name });
                        renamedCount++;
                    }
                    if (renamedCount > 0) {
                        toast(`Datumsstempel ${ymd}_ vorangestellt (${renamedCount}).`);
                        loadCurrentView();
                    } else {
                        toast(`Datumsstempel ${ymd}_ ist bereits vorhanden.`);
                    }
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;
            }

            case 'trash':
                try {
                    await apiPost('trash', { items: [{ type: item.type, id: item.id, name: item.name }] });
                    toast(`"${item.name}" in den Papierkorb verschoben.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'restore':
                try {
                    await apiPost('restore', { items: [{ type: item.type, id: item.id }] });
                    toast(`"${item.name}" wiederhergestellt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'purge':
                if (!confirm(`"${item.name}" wirklich unwiderruflich löschen?`)) return;
                try {
                    await apiPost('delete_permanent', { items: [{ type: item.type, id: item.id }] });
                    toast(`"${item.name}" endgültig gelöscht.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
                break;

            case 'vault':
                openVaultModal(item);
                break;

            case 'toggle_favorite':
                await toggleFavoriteItem(item.type, item.id);
                break;

            case 'unzip':
                openZipModal(item);
                break;

            case 'share':
                openShareModal(item);
                break;

            case 'notes':
                openNotesModal(item);
                break;

            case 'versions':
                openVersionsModal(item);
                break;
        }
    }

    async function toggleFavoriteItem(type, id, btnElement = null) {
        try {
            const res = await apiPost('toggle_favorite', { type, id });
            const isFav = Boolean(res.is_favorite);
            const list = type === 'folder' ? state.folders : state.files;
            const item = list.find((x) => x.id === id);
            if (item) {
                item.is_favorite = isFav;
            }
            if (state.view === 'favorites' && !isFav) {
                loadCurrentView();
                toast('Aus Favoriten entfernt.');
                return;
            }
            if (btnElement) {
                btnElement.classList.toggle('is-fav', isFav);
                btnElement.textContent = isFav ? '★' : '☆';
                btnElement.title = isFav ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen';
            } else {
                renderItems();
            }
            toast(isFav ? 'Zu Favoriten hinzugefügt.' : 'Aus Favoriten entfernt.');
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // Bulk Toolbar Actions
    $('#btn-bulk-copy')?.addEventListener('click', () => {
        setClipboard('copy', Array.from(state.selected.values()));
    });

    $('#btn-bulk-cut')?.addEventListener('click', () => {
        setClipboard('cut', Array.from(state.selected.values()));
    });

    // Keyboard shortcuts: Ctrl+C (Copy), Ctrl+X (Cut), Ctrl+V (Paste)
    document.addEventListener('keydown', (e) => {
        if (!state.user || !$('#modal-backdrop').classList.contains('hidden')) return;
        const tag = (e.target?.tagName || '').toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable) return;

        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && state.selected.size > 0 && state.view !== 'trash') {
            e.preventDefault();
            setClipboard('copy', Array.from(state.selected.values()));
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'x' && state.selected.size > 0 && state.view !== 'trash') {
            e.preventDefault();
            setClipboard('cut', Array.from(state.selected.values()));
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && state.clipboard?.items?.length > 0 && state.view === 'files') {
            e.preventDefault();
            pasteClipboard(state.currentFolderId);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && state.undoStack.length > 0) {
            e.preventDefault();
            executeUndo();
        }
    });

    $('#btn-bulk-download')?.addEventListener('click', () => {
        const items = Array.from(state.selected.values());
        if (items.length === 1 && items[0].type === 'file' && !items[0].is_encrypted) {
            window.location.href = `api.php?action=download&id=${items[0].id}`;
        } else {
            triggerZipDownload(items);
        }
    });

    function triggerZipDownload(items) {
        const minimal = items.map((x) => ({ type: x.type, id: x.id, name: x.name }));
        const url = `api.php?action=download_zip&items=${encodeURIComponent(JSON.stringify(minimal))}`;
        window.location.href = url;
    }

    $('#btn-bulk-trash')?.addEventListener('click', async () => {
        const items = Array.from(state.selected.values()).map((x) => ({ type: x.type, id: x.id, name: x.name }));
        try {
            await apiPost('trash', { items });
            toast(`${items.length} Element(e) in den Papierkorb verschoben.`);
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('#btn-bulk-restore')?.addEventListener('click', async () => {
        const items = Array.from(state.selected.values()).map((x) => ({ type: x.type, id: x.id }));
        try {
            await apiPost('restore', { items });
            toast(`${items.length} Element(e) wiederhergestellt.`);
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('#btn-bulk-purge')?.addEventListener('click', async () => {
        const items = Array.from(state.selected.values()).map((x) => ({ type: x.type, id: x.id }));
        if (!confirm(`${items.length} Element(e) wirklich endgültig löschen?`)) return;
        try {
            await apiPost('delete_permanent', { items });
            toast(`${items.length} Element(e) endgültig gelöscht.`);
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('#btn-empty-trash')?.addEventListener('click', async () => {
        if (!confirm('Gesamten Papierkorb unwiderruflich leeren?')) return;
        try {
            await apiPost('empty_trash');
            toast('Papierkorb geleert.');
            loadCurrentView();
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    $('#btn-bulk-move')?.addEventListener('click', async () => {
        const items = Array.from(state.selected.values()).map((x) => ({ type: x.type, id: x.id }));
        try {
            const res = await apiGet({ action: 'folder_tree' });
            const folders = res.folders || [];
            let opts = `<option value="">📁 Meine Dateien (Hauptordner)</option>`;
            for (const f of folders) {
                opts += `<option value="${f.id}">📁 ${esc(f.name)}</option>`;
            }
            openModal('Auswahl verschieben', `
                <form id="move-modal-form">
                    <div class="form-group">
                        <label>Zielordner auswählen</label>
                        <select name="target_folder_id" class="input">${opts}</select>
                    </div>
                    <button type="submit" class="btn btn-primary btn-block">Hierhin verschieben</button>
                </form>
            `);
            $('#move-modal-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const targetId = e.target.target_folder_id.value;
                try {
                    await apiPost('move', { items, target_folder_id: targetId === '' ? null : Number(targetId) });
                    closeModal();
                    toast('Elemente verschoben.');
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        } catch (err) {
            toast(err.message, 'error');
        }
    });

    // Create Folder Modal
    $('#btn-new-folder')?.addEventListener('click', () => {
        openModal('Neuer Ordner', `
            <form id="new-folder-form">
                <div class="form-group">
                    <label>Ordnername</label>
                    <input type="text" name="name" class="input" placeholder="z. B. Rechnungen 2026" required autofocus>
                </div>
                <button type="submit" class="btn btn-primary btn-block">Ordner erstellen</button>
            </form>
        `);
        $('#new-folder-form').querySelector('input').focus();
        $('#new-folder-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = e.target.name.value.trim();
            try {
                await apiPost('create_folder', { parent_id: state.currentFolderId, name });
                closeModal();
                toast(`Ordner "${name}" erstellt.`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    });

    // Rename Modal
    function openRenameModal(item) {
        openModal('Umbenennen', `
            <form id="rename-form">
                <div class="form-group">
                    <label>Neuer Name</label>
                    <input type="text" name="name" class="input" value="${esc(item.name)}" required>
                </div>
                <button type="submit" class="btn btn-primary btn-block">Speichern</button>
            </form>
        `);
        const inp = $('#rename-form').querySelector('input');
        inp.focus();
        inp.select();
        $('#rename-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                await apiPost('rename', { type: item.type, id: item.id, name: inp.value.trim(), old_name: item.name });
                closeModal();
                toast('Umbenannt.');
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // Notes Modal (Files and Folders)
    function openNotesModal(item) {
        openModal(`📝 Notiz für „${esc(item.name)}“`, `
            <div style="display:flex;flex-direction:column;gap:0.75rem">
                <p class="muted small" style="margin:0">
                    Fügen Sie eine Notiz oder Beschreibung hinzu. Diese wird mit einem 📝-Symbol direkt neben dem Namen angezeigt.
                </p>
                <textarea id="modal-notes-textarea" class="input" rows="5" placeholder="Notiz hier eingeben…" style="resize:vertical;font-family:inherit">${esc(item.notes || '')}</textarea>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.4rem">
                    ${item.notes ? `<button type="button" class="btn btn-ghost btn-sm text-danger" id="btn-delete-note">Notiz entfernen</button>` : '<span></span>'}
                    <div style="display:flex;gap:0.5rem">
                        <button type="button" class="btn btn-ghost" onclick="closeModal()">Abbrechen</button>
                        <button type="button" class="btn btn-primary" id="btn-save-note">Speichern</button>
                    </div>
                </div>
            </div>
        `);

        setTimeout(() => {
            const ta = $('#modal-notes-textarea');
            if (ta) {
                ta.focus();
                ta.setSelectionRange(ta.value.length, ta.value.length);
            }
        }, 60);

        $('#btn-save-note')?.addEventListener('click', async () => {
            const notes = ($('#modal-notes-textarea')?.value || '').trim();
            try {
                await apiPost('set_notes', {
                    type: item.type,
                    id: item.id,
                    notes: notes,
                });
                closeModal();
                toast(notes ? 'Notiz gespeichert.' : 'Notiz entfernt.');
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        $('#btn-delete-note')?.addEventListener('click', async () => {
            try {
                await apiPost('set_notes', {
                    type: item.type,
                    id: item.id,
                    notes: '',
                });
                closeModal();
                toast('Notiz entfernt.');
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // File Versions Modal
    // File Versions Modal
    async function openVersionsModal(item) {
        openModal(`🕒 Revisionsverlauf – „${esc(item.name)}“`, `
            <div style="text-align:center;padding:1.5rem" id="versions-loading">
                <span class="spinner"></span> Lade Revisionsverlauf…
            </div>
            <div id="versions-content" class="hidden"></div>
        `);

        try {
            const res = await apiGet({ action: 'file_versions', file_id: item.id });
            const data = res.data;
            const versions = data.versions || [];

            const loading = $('#versions-loading');
            const content = $('#versions-content');
            if (loading) loading.classList.add('hidden');
            if (!content) return;
            content.classList.remove('hidden');

            let html = `
                <div style="margin-bottom:0.85rem">
                    <div class="version-list-item is-current">
                        <div>
                            <strong>Aktuelle Version</strong>
                            <div class="muted small">
                                📅 ${esc((data.current_date || '').replace('T', ' ').slice(0, 16))} · 📦 ${formatBytes(data.current_size)}
                                ${data.current_sha ? `· <span title="SHA-256: ${esc(data.current_sha)}">🔒 ${esc(data.current_sha.slice(0, 8))}…</span>` : ''}
                            </div>
                        </div>
                        <div style="display:flex;gap:0.35rem;align-items:center">
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-view-current-file" title="Aktuelle Datei öffnen / ansehen">
                                👁️ Vorschau
                            </button>
                            <span class="badge" style="background:var(--primary);color:#fff">Aktiv</span>
                        </div>
                    </div>
                </div>
            `;

            if (versions.length === 0) {
                html += `
                    <p class="muted small" style="text-align:center;padding:1rem 0">
                        Noch keine früheren Versionen vorhanden.<br>
                        ${data.max_versions > 0
                            ? `Sobald die Datei überschrieben oder im Editor gespeichert wird, entsteht hier automatisch ein Revisionsverlauf (bis zu ${data.max_versions} Versionen).`
                            : `Die automatische Versionierung ist aktuell in den Admin-Einstellungen deaktiviert.`}
                    </p>
                `;
            } else {
                html += `
                    <div style="font-size:0.82rem;font-weight:600;margin-bottom:0.45rem;color:var(--text-muted);display:flex;justify-content:space-between;align-items:center">
                        <span>Frühere Versionen (${versions.length}${data.max_versions > 0 ? ` / max. ${data.max_versions}` : ''}):</span>
                        <span class="small muted">Vor Wiederherstellung ansehen & prüfen</span>
                    </div>
                `;
                html += `<div style="display:flex;flex-direction:column;gap:0.45rem;max-height:280px;overflow-y:auto">`;
                for (const ver of versions) {
                    html += `
                        <div class="version-list-item">
                            <div>
                                <strong>Version ${ver.version_num}</strong>
                                <div class="muted small">
                                    📅 ${esc((ver.created_at || '').replace('T', ' ').slice(0, 16))} · 📦 ${formatBytes(ver.size_bytes)}
                                    ${ver.sha256 ? `· <span title="SHA-256: ${esc(ver.sha256)}">🔒 ${esc(ver.sha256.slice(0, 8))}…</span>` : ''}
                                </div>
                            </div>
                            <div style="display:flex;gap:0.35rem;align-items:center">
                                <button type="button" class="btn btn-ghost btn-sm" data-view-ver="${ver.id}" title="Diese Version öffnen und Vorschau ansehen">
                                    👁️ Vorschau
                                </button>
                                <a href="api.php?action=download_version&version_id=${ver.id}" class="btn btn-ghost btn-sm" title="Version herunterladen" download>
                                    ⬇️
                                </a>
                                <button type="button" class="btn btn-ghost btn-sm" data-restore-ver="${ver.id}" title="Diese Version als aktuelle Datei wiederherstellen">
                                    ♻️
                                </button>
                                <button type="button" class="btn btn-ghost btn-sm text-danger" data-delete-ver="${ver.id}" title="Diese Version löschen">
                                    🗑️
                                </button>
                            </div>
                        </div>
                    `;
                }
                html += `</div>`;
            }

            content.innerHTML = html;

            $('#btn-view-current-file', content)?.addEventListener('click', () => {
                openFileModal(item);
            });

            $$('[data-view-ver]', content).forEach((btn) => {
                btn.addEventListener('click', () => {
                    const vid = Number(btn.dataset.viewVer);
                    const targetVer = versions.find(v => Number(v.id) === vid);
                    if (targetVer) {
                        openVersionPreviewModal(item, targetVer, data);
                    }
                });
            });

            $$('[data-restore-ver]', content).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const vid = btn.dataset.restoreVer;
                    if (!confirm('Möchten Sie diese ältere Version wirklich wiederherstellen? Die aktuelle Datei wird als neue Vorversion gesichert.')) return;
                    try {
                        await apiPost('restore_version', { version_id: Number(vid) });
                        closeModal();
                        toast('Version erfolgreich wiederhergestellt.');
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

            $$('[data-delete-ver]', content).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const vid = btn.dataset.deleteVer;
                    if (!confirm('Diese Version endgültig löschen?')) return;
                    try {
                        await apiPost('delete_version', { version_id: Number(vid) });
                        toast('Version gelöscht.');
                        openVersionsModal(item);
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

        } catch (err) {
            toast(err.message, 'error');
            closeModal();
        }
    }

    // Helper: Determine file category
    function getFileCategory(name, mime = '') {
        if (mime.startsWith('image/')) return 'image';
        if (mime.startsWith('video/')) return 'video';
        if (mime.startsWith('audio/')) return 'audio';
        if (mime === 'application/pdf') return 'pdf';
        const ext = (name || '').split('.').pop().toLowerCase();
        if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'heic', 'heif', 'avif'].includes(ext)) return 'image';
        if (['mp4', 'webm', 'mov', 'mkv', 'ogv', 'm4v'].includes(ext)) return 'video';
        if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus'].includes(ext)) return 'audio';
        if (ext === 'pdf') return 'pdf';
        if (['txt', 'md', 'csv', 'json', 'xml', 'html', 'css', 'js', 'ts', 'php', 'py', 'sh', 'sql', 'ini', 'yaml', 'yml', 'log'].includes(ext) || mime.startsWith('text/')) return 'text';
        return 'other';
    }

    // Version Preview Modal (Opens file versions directly with preview / editor)
    async function openVersionPreviewModal(item, ver, versionsData = {}) {
        // Office documents: open in OnlyOffice Weboffice in view mode
        if (isOfficeFile(item.name)) {
            window.open(`office.php?id=${item.id}&version_id=${ver.id}`, '_blank');
            return;
        }

        const category = item.category || versionsData.category || getFileCategory(item.name, item.mime_type || versionsData.mime_type);
        const streamUrl = `api.php?action=download_version&version_id=${ver.id}&inline=1`;
        const dateStr = (ver.created_at || '').replace('T', ' ').slice(0, 16);
        const titleText = `👁️ Vorschau: „${esc(item.name)}“ (Version ${ver.version_num})`;

        let bodyHtml = '';

        if (category === 'image') {
            bodyHtml = `
                <div class="preview-media-wrap gallery-zoom-container" id="ver-gallery-wrap">
                    <div class="gallery-stage" id="ver-gallery-stage">
                        <img src="${streamUrl}" alt="${esc(item.name)} v${ver.version_num}" id="ver-current-img" draggable="false">
                    </div>
                    <div class="gallery-zoom-toolbar" id="ver-zoom-toolbar">
                        <button type="button" class="gallery-zoom-btn" id="btn-ver-zoom-out" title="Verkleinern (− / Mausrad)">−</button>
                        <span class="gallery-zoom-label" id="btn-ver-zoom-label" title="Zoom-Stufe">100%</span>
                        <button type="button" class="gallery-zoom-btn" id="btn-ver-zoom-in" title="Vergrößern (+ / Mausrad)">+</button>
                        <button type="button" class="gallery-zoom-btn" id="btn-ver-zoom-reset" title="Zurücksetzen (100% / Doppelklick)">↺</button>
                    </div>
                </div>
            `;
        } else if (category === 'pdf') {
            bodyHtml = `
                <div style="width:100%;height:68vh;border-radius:6px;overflow:hidden;border:1px solid var(--border)">
                    <iframe src="${streamUrl}" style="width:100%;height:100%;border:none"></iframe>
                </div>
            `;
        } else if (category === 'video') {
            bodyHtml = `
                <div class="preview-media-wrap" style="text-align:center">
                    <video controls autoplay src="${streamUrl}" style="max-width:100%;max-height:65vh;border-radius:6px"></video>
                </div>
            `;
        } else if (category === 'audio') {
            bodyHtml = `
                <div style="padding:2.5rem 1rem;text-align:center">
                    <div style="font-size:3rem;margin-bottom:1rem">🎵</div>
                    <audio controls autoplay src="${streamUrl}" style="width:100%;max-width:420px"></audio>
                </div>
            `;
        } else if (category === 'text') {
            bodyHtml = `
                <div style="text-align:center;padding:1.5rem" id="ver-text-loading">
                    <span class="spinner"></span> Lade Textinhalt von Version ${ver.version_num}…
                </div>
                <pre id="ver-text-content" class="hidden" style="max-height:60vh;overflow:auto;background:var(--bg);color:var(--text);padding:1rem;border-radius:6px;border:1px solid var(--border);font-family:monospace;white-space:pre-wrap;font-size:0.86rem;line-height:1.45;user-select:text;"></pre>
            `;
        } else {
            bodyHtml = `
                <div class="empty-state" style="padding:2.5rem 1rem">
                    <div class="empty-state-icon">📄</div>
                    <p style="font-weight:600;margin:0.5rem 0 0.2rem">Direkte Vorschau für dieses Dateiformat nicht im Browser darstellbar.</p>
                    <p class="muted small">${esc(ver.name || item.name)} · ${formatBytes(ver.size_bytes)}</p>
                </div>
            `;
        }

        const footerHtml = `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.85rem;padding-top:0.75rem;border-top:1px solid var(--border);flex-wrap:wrap;gap:0.5rem">
                <div class="muted small">
                    📅 Version ${ver.version_num} vom ${esc(dateStr)} · 📦 ${formatBytes(ver.size_bytes)}
                </div>
                <div style="display:flex;gap:0.4rem;align-items:center">
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-ver-back-to-list">
                        ← Revisionsverlauf
                    </button>
                    <a href="api.php?action=download_version&version_id=${ver.id}" class="btn btn-ghost btn-sm" download title="Diese Version herunterladen">
                        ⬇️ Herunterladen
                    </a>
                    <button type="button" class="btn btn-primary btn-sm" id="btn-ver-do-restore">
                        ♻️ Diese Version wiederherstellen
                    </button>
                </div>
            </div>
        `;

        openModal(titleText, bodyHtml + footerHtml);

        $('#btn-ver-back-to-list')?.addEventListener('click', () => {
            openVersionsModal(item);
        });

        $('#btn-ver-do-restore')?.addEventListener('click', async () => {
            if (!confirm(`Möchten Sie Version ${ver.version_num} wirklich wiederherstellen? Die aktuelle Datei wird als neue Vorversion gesichert.`)) return;
            try {
                await apiPost('restore_version', { version_id: Number(ver.id) });
                closeModal();
                toast(`Version ${ver.version_num} erfolgreich wiederhergestellt.`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        if (category === 'text') {
            try {
                const textRes = await apiGet({ action: 'read_version_text', version_id: ver.id });
                const loadingEl = $('#ver-text-loading');
                const contentEl = $('#ver-text-content');
                if (loadingEl) loadingEl.classList.add('hidden');
                if (contentEl) {
                    contentEl.textContent = textRes.data.content;
                    contentEl.classList.remove('hidden');
                }
            } catch (err) {
                const loadingEl = $('#ver-text-loading');
                if (loadingEl) loadingEl.innerHTML = `<span class="text-danger">Fehler beim Laden: ${esc(err.message)}</span>`;
            }
        }

        if (category === 'image') {
            if (isHeicFile(item.name, item.mime_type || versionsData.mime_type)) {
                const verImgEl = document.getElementById('ver-current-img');
                if (verImgEl) {
                    attachHeicFallback(verImgEl, streamUrl);
                }
            }
            setupVersionImageZoom();
        }
    }

    function setupVersionImageZoom() {
        const wrapEl = document.getElementById('ver-gallery-wrap');
        const stageEl = document.getElementById('ver-gallery-stage');
        const imgEl = document.getElementById('ver-current-img');
        const zoomLabel = document.getElementById('btn-ver-zoom-label');
        if (!wrapEl || !stageEl || !imgEl) return;

        let scale = 1;
        let translateX = 0;
        let translateY = 0;
        let isDragging = false;
        let dragStartX = 0;
        let dragStartY = 0;
        let initialTx = 0;
        let initialTy = 0;

        const clamp = () => {
            if (scale <= 1) {
                translateX = 0;
                translateY = 0;
                return;
            }
            const stageW = stageEl.clientWidth || wrapEl.clientWidth;
            const stageH = stageEl.clientHeight || wrapEl.clientHeight;
            const maxTx = Math.max(0, (stageW * (scale - 1)) / 2);
            const maxTy = Math.max(0, (stageH * (scale - 1)) / 2);
            translateX = Math.min(maxTx, Math.max(-maxTx, translateX));
            translateY = Math.min(maxTy, Math.max(-maxTy, translateY));
        };

        const renderTransform = (animate = false) => {
            imgEl.style.transition = animate ? 'transform 0.2s cubic-bezier(0.2, 0.8, 0.2, 1)' : 'none';
            imgEl.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
            if (scale > 1) {
                imgEl.style.cursor = isDragging ? 'grabbing' : 'grab';
            } else {
                imgEl.style.cursor = 'zoom-in';
            }
            if (zoomLabel) zoomLabel.textContent = `${Math.round(scale * 100)}%`;
        };

        const setZoom = (newScale, animate = true) => {
            scale = Math.min(5, Math.max(1, Math.round(newScale * 10) / 10));
            clamp();
            renderTransform(animate);
        };

        document.getElementById('btn-ver-zoom-in')?.addEventListener('click', (e) => {
            e.stopPropagation();
            setZoom(scale + 0.35);
        });
        document.getElementById('btn-ver-zoom-out')?.addEventListener('click', (e) => {
            e.stopPropagation();
            setZoom(scale - 0.35);
        });
        document.getElementById('btn-ver-zoom-reset')?.addEventListener('click', (e) => {
            e.stopPropagation();
            setZoom(1);
        });

        wrapEl.addEventListener('wheel', (e) => {
            e.preventDefault();
            const step = e.deltaY < 0 ? 0.25 : -0.25;
            setZoom(scale + step);
        }, { passive: false });

        imgEl.addEventListener('dblclick', (e) => {
            e.preventDefault();
            if (scale > 1.05) setZoom(1);
            else setZoom(2.5);
        });

        imgEl.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || scale <= 1) return;
            e.preventDefault();
            isDragging = true;
            dragStartX = e.clientX;
            dragStartY = e.clientY;
            initialTx = translateX;
            initialTy = translateY;
            renderTransform(false);
        });

        const onMouseMove = (e) => {
            if (!isDragging) return;
            translateX = initialTx + (e.clientX - dragStartX);
            translateY = initialTy + (e.clientY - dragStartY);
            clamp();
            renderTransform(false);
        };

        const onMouseUp = () => {
            if (isDragging) {
                isDragging = false;
                renderTransform(true);
            }
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onMouseUp);
    }

    // Create Office & Text File Modals
    $('#btn-new-office-docx')?.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        openCreateOfficeModal('docx', state.currentFolderId);
    });
    $('#btn-new-office-xlsx')?.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        openCreateOfficeModal('xlsx', state.currentFolderId);
    });
    $('#btn-new-office-pptx')?.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        openCreateOfficeModal('pptx', state.currentFolderId);
    });

    $('#btn-new-text')?.addEventListener('click', () => {
        openTextEditorModal(null, 'notiz.md', '');
    });

    $('#btn-new-voice-memo')?.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        openVoiceMemoModal();
    });

    $('#btn-new-from-template')?.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        openTemplatesModal();
    });

    $('#btn-new-speech-dictate')?.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        openSpeechDictationModal();
    });

    function detectCodeLanguage(fileName) {
        const ext = (fileName.split('.').pop() || '').toLowerCase();
        const map = {
            'js': 'javascript', 'mjs': 'javascript', 'cjs': 'javascript', 'jsx': 'jsx',
            'ts': 'typescript', 'tsx': 'tsx',
            'json': 'json',
            'html': 'markup', 'htm': 'markup', 'xml': 'markup', 'svg': 'markup',
            'css': 'css', 'scss': 'scss', 'less': 'less',
            'php': 'php',
            'py': 'python',
            'sql': 'sql',
            'sh': 'bash', 'bash': 'bash', 'zsh': 'bash',
            'md': 'markdown', 'markdown': 'markdown',
            'yaml': 'yaml', 'yml': 'yaml',
            'ini': 'ini', 'conf': 'ini', 'env': 'bash',
            'c': 'c', 'h': 'c', 'cpp': 'cpp', 'hpp': 'cpp',
            'cs': 'csharp', 'java': 'java', 'go': 'go', 'rs': 'rust',
            'dockerfile': 'docker',
            'txt': 'none', 'log': 'none',
        };
        return map[ext] || 'none';
    }

    function isCodeMinified(text) {
        if (!text || text.length < 160) return false;
        const lines = text.split('\n');
        if (lines.length <= 2 && text.length > 250) return true;
        for (const l of lines.slice(0, 8)) {
            if (l.length > 350) return true;
        }
        return false;
    }

    async function formatCodeContent(code, lang) {
        const cleanLang = (lang || '').toLowerCase();
        // 1. JSON
        if (cleanLang === 'json') {
            try {
                const parsed = JSON.parse(code);
                return JSON.stringify(parsed, null, 2);
            } catch (err) {
                throw new Error(`Ungültiges JSON-Format: ${err.message}`);
            }
        }

        // 2. CSS / SCSS
        if (['css', 'scss', 'less'].includes(cleanLang)) {
            await ensureBeautifier();
            if (window.css_beautify) {
                return window.css_beautify(code, {
                    indent_size: 2,
                    indent_char: ' ',
                    max_preserve_newlines: 2,
                    preserve_newlines: true,
                });
            }
        }

        // 3. HTML / XML / SVG
        if (['markup', 'html', 'xml', 'svg'].includes(cleanLang)) {
            await ensureBeautifier();
            if (window.html_beautify) {
                return window.html_beautify(code, {
                    indent_size: 2,
                    indent_char: ' ',
                    max_preserve_newlines: 2,
                    preserve_newlines: true,
                    indent_inner_html: true,
                });
            }
        }

        // 4. JS / TS / PHP / Python / Bash / SQL / general scripts
        await ensureBeautifier();
        if (window.js_beautify) {
            return window.js_beautify(code, {
                indent_size: 4,
                indent_char: ' ',
                max_preserve_newlines: 2,
                preserve_newlines: true,
                space_in_paren: false,
                jslint_happy: true,
            });
        }

        return code;
    }

    function openTextEditorModal(fileId, fileName, content, readOnly = false) {
        let currentLang = detectCodeLanguage(fileName);
        let activeMode = fileId ? 'preview' : 'edit';
        let isWrapped = false;
        let currentContent = content;

        const langOptions = [
            { id: 'javascript', name: 'JavaScript (.js)' },
            { id: 'typescript', name: 'TypeScript (.ts)' },
            { id: 'json', name: 'JSON (.json)' },
            { id: 'html', name: 'HTML / XML (.html, .xml)' },
            { id: 'css', name: 'CSS / SCSS (.css)' },
            { id: 'php', name: 'PHP (.php)' },
            { id: 'python', name: 'Python (.py)' },
            { id: 'sql', name: 'SQL (.sql)' },
            { id: 'bash', name: 'Shell / Bash (.sh, .env)' },
            { id: 'markdown', name: 'Markdown (.md)' },
            { id: 'yaml', name: 'YAML (.yml)' },
            { id: 'ini', name: 'INI / Config (.ini)' },
            { id: 'c', name: 'C / C++ (.c, .cpp)' },
            { id: 'java', name: 'Java (.java)' },
            { id: 'go', name: 'Go (.go)' },
            { id: 'rust', name: 'Rust (.rs)' },
            { id: 'none', name: 'Reiner Text (Plain Text)' },
        ];

        const showMinifiedAlert = fileId && isCodeMinified(currentContent);

        openModal(fileId ? `📄 ${esc(fileName)}` : '📝 Neue Datei erstellen', `
            <form id="text-editor-form">
                ${!fileId ? `
                <div class="form-group" style="margin-bottom:0.65rem">
                    <label style="font-size:0.8rem;font-weight:600;display:block;margin-bottom:0.25rem">Dateiname</label>
                    <input type="text" name="name" class="input" value="${esc(fileName)}" placeholder="z. B. script.js, config.json, note.md" required>
                </div>` : ''}

                <!-- Code Toolbar -->
                <div class="code-editor-header-bar">
                    <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap">
                        <div class="code-mode-pills">
                            <button type="button" class="code-mode-btn ${activeMode === 'preview' ? 'active' : ''}" id="btn-mode-preview">👁️ Vorschau</button>
                            <button type="button" class="code-mode-btn ${activeMode === 'edit' ? 'active' : ''}" id="btn-mode-edit">✏️ Bearbeiten</button>
                        </div>
                        <select id="code-sel-lang" class="input" style="height:28px;font-size:0.78rem;padding:0.15rem 0.5rem">
                            ${langOptions.map(l => `<option value="${l.id}" ${l.id === currentLang ? 'selected' : ''}>${l.name}</option>`).join('')}
                        </select>
                    </div>

                    <div style="display:flex;align-items:center;gap:0.35rem;flex-wrap:wrap">
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-code-format" title="Code automatisch einrücken & formatieren">✨ Formatieren</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-code-wrap" title="Zeilenumbruch umschalten">↩ Umbruch</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-code-copy" title="Code in Zwischenablage kopieren">📋 Kopieren</button>
                        <span class="muted small" id="code-stats-info" style="margin-left:0.35rem"></span>
                    </div>
                </div>

                ${showMinifiedAlert ? `
                <div id="code-minified-alert" class="code-minified-banner">
                    <span>⚡ Diese Datei scheint minifiziert oder einzeilig zu sein.</span>
                    <button type="button" class="btn btn-sm btn-primary" id="btn-auto-beautify">✨ Jetzt lesbar formatieren</button>
                </div>` : ''}

                <!-- Code Viewport: Preview Pane vs Edit Pane -->
                <div id="code-preview-pane" class="code-preview-pane ${activeMode === 'preview' ? '' : 'hidden'}">
                    <pre id="code-pre-box" class="line-numbers language-${currentLang}"><code id="code-block" class="language-${currentLang}"></code></pre>
                </div>

                <div id="code-edit-pane" class="code-edit-pane ${activeMode === 'edit' ? '' : 'hidden'}" style="margin-bottom:0.75rem">
                    <textarea id="code-textarea" name="content" class="code-editor-textarea" spellcheck="false" ${readOnly ? 'readonly' : ''}>${esc(currentContent)}</textarea>
                </div>

                <!-- Footer Actions -->
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem">
                    <div style="display:flex;gap:0.5rem;align-items:center">
                        ${fileId ? `<a class="btn btn-ghost btn-sm" href="api.php?action=download&id=${fileId}">⬇️ Herunterladen</a>` : ''}
                        ${fileName.toLowerCase().endsWith('.csv') ? `<button type="button" class="btn btn-ghost btn-sm" id="btn-switch-to-chart">📊 Als Diagramm visualisieren</button>` : ''}
                    </div>
                    ${!readOnly ? `<button type="submit" class="btn btn-primary" id="btn-save-code">💾 Speichern</button>` : '<span class="muted small">Schreibgeschützt</span>'}
                </div>
            </form>
        `, 'lg');

        const textarea = $('#code-textarea');
        const preBox = $('#code-pre-box');
        const codeBlock = $('#code-block');
        const previewPane = $('#code-preview-pane');
        const editPane = $('#code-edit-pane');
        const btnModePreview = $('#btn-mode-preview');
        const btnModeEdit = $('#btn-mode-edit');
        const btnFormat = $('#btn-code-format');
        const btnAutoBeautify = $('#btn-auto-beautify');
        const btnWrap = $('#btn-code-wrap');
        const btnCopy = $('#btn-code-copy');
        const selLang = $('#code-sel-lang');
        const statsInfo = $('#code-stats-info');

        function updateStats() {
            const txt = textarea ? textarea.value : currentContent;
            const lines = txt.split('\n').length;
            const chars = txt.length;
            if (statsInfo) {
                statsInfo.textContent = `${lines} Zeile${lines === 1 ? '' : 'n'} · ${chars.toLocaleString('de-DE')} Z.`;
            }
        }

        async function updatePrismPreview(text, lang) {
            await ensurePrism();
            if (!preBox || !codeBlock) return;
            preBox.className = `line-numbers language-${lang} ${isWrapped ? 'code-wrap' : ''}`;
            codeBlock.className = `language-${lang}`;
            codeBlock.textContent = text;
            if (window.Prism) {
                window.Prism.highlightElement(codeBlock);
            }
        }

        async function setMode(mode) {
            activeMode = mode;
            if (mode === 'preview') {
                btnModePreview?.classList.add('active');
                btnModeEdit?.classList.remove('active');
                currentContent = textarea.value;
                await updatePrismPreview(currentContent, currentLang);
                previewPane?.classList.remove('hidden');
                editPane?.classList.add('hidden');
            } else {
                btnModeEdit?.classList.add('active');
                btnModePreview?.classList.remove('active');
                previewPane?.classList.add('hidden');
                editPane?.classList.remove('hidden');
                textarea?.focus();
            }
        }

        async function doFormat() {
            if (btnFormat) {
                btnFormat.disabled = true;
                btnFormat.textContent = 'Formatiere…';
            }
            try {
                const textToFormat = textarea.value;
                const formatted = await formatCodeContent(textToFormat, currentLang);
                textarea.value = formatted;
                currentContent = formatted;
                $('#code-minified-alert')?.remove();
                updateStats();
                if (activeMode === 'preview') {
                    await updatePrismPreview(formatted, currentLang);
                }
                toast('Code sauber formatiert und eingerückt.');
            } catch (err) {
                toast(err.message, 'error');
            } finally {
                if (btnFormat) {
                    btnFormat.disabled = false;
                    btnFormat.textContent = '✨ Formatieren';
                }
            }
        }

        // Initialize preview if activeMode is preview
        if (activeMode === 'preview') {
            updatePrismPreview(currentContent, currentLang);
        }
        updateStats();

        // Mode switch events
        btnModePreview?.addEventListener('click', () => setMode('preview'));
        btnModeEdit?.addEventListener('click', () => setMode('edit'));

        // Format actions
        btnFormat?.addEventListener('click', doFormat);
        btnAutoBeautify?.addEventListener('click', doFormat);

        // Word wrap toggle
        btnWrap?.addEventListener('click', () => {
            isWrapped = !isWrapped;
            preBox?.classList.toggle('code-wrap', isWrapped);
            textarea?.classList.toggle('code-wrap', isWrapped);
            toast(isWrapped ? 'Zeilenumbruch aktiviert.' : 'Zeilenumbruch deaktiviert.');
        });

        // Copy to clipboard
        btnCopy?.addEventListener('click', () => {
            const txt = textarea ? textarea.value : currentContent;
            navigator.clipboard?.writeText(txt).then(() => {
                toast('Code in die Zwischenablage kopiert.');
            });
        });

        // Language selection
        selLang?.addEventListener('change', async () => {
            currentLang = selLang.value;
            if (activeMode === 'preview') {
                await updatePrismPreview(textarea.value, currentLang);
            }
        });

        // Tab key support in textarea (inserts 4 spaces instead of losing focus)
        textarea?.addEventListener('keydown', (e) => {
            if (e.key === 'Tab') {
                e.preventDefault();
                const start = textarea.selectionStart;
                const end = textarea.selectionEnd;
                textarea.value = textarea.value.substring(0, start) + '    ' + textarea.value.substring(end);
                textarea.selectionStart = textarea.selectionEnd = start + 4;
                updateStats();
            }
        });

        textarea?.addEventListener('input', updateStats);

        $('#btn-switch-to-chart')?.addEventListener('click', () => {
            const val = textarea?.value || currentContent;
            closeModal();
            openCsvChartModal({ id: fileId, name: fileName }, val);
        });

        $('#text-editor-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = fileId ? fileName : e.target.name.value.trim();
            const text = textarea ? textarea.value : currentContent;
            try {
                await apiPost('save_text', {
                    folder_id: state.currentFolderId,
                    file_id: fileId,
                    name,
                    content: text,
                });
                closeModal();
                toast('Datei erfolgreich gespeichert.');
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    function isOfficeFile(fileName) {
        if (!fileName) return false;
        if (state.onlyofficeEnabled === false) return false;
        const ext = fileName.split('.').pop().toLowerCase();
        return ['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt', 'odt', 'ods', 'odp', 'rtf'].includes(ext);
    }

    function openOfficeEditorModal(file) {
        window.open(`office.php?id=${file.id}`, '_blank');
    }

    function isPdfStudioFile(fileName) {
        if (!fileName) return false;
        if (state.pdfStudioEnabled === false) return false;
        const ext = fileName.split('.').pop().toLowerCase();
        return ext === 'pdf';
    }

    function openPdfStudio(file) {
        window.open(`pdf_studio.php?id=${file.id}`, '_blank', 'noopener,noreferrer');
    }

    function isPhotoStudioFile(fileName) {
        if (!fileName) return false;
        if (state.photoStudioEnabled === false) return false;
        const ext = fileName.split('.').pop().toLowerCase();
        return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'tiff', 'tif', 'avif', 'heic', 'heif', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'pef'].includes(ext);
    }

    function openPhotoStudio(file) {
        window.open(`photo_studio.php?id=${file.id}`, '_blank', 'noopener,noreferrer');
    }

    function openCreateOfficeModal(type, targetFolderId) {
        const titleMap = {
            docx: 'Neues Word-Dokument',
            xlsx: 'Neue Excel-Tabelle',
            pptx: 'Neue PowerPoint-Präsentation',
        };
        const defaultNameMap = {
            docx: 'Neues Dokument',
            xlsx: 'Neue Tabelle',
            pptx: 'Neue Präsentation',
        };
        const title = titleMap[type] || 'Neues Weboffice-Dokument';
        const defaultName = defaultNameMap[type] || 'Neues Dokument';

        openModal(title, `
            <form id="create-office-form">
                <div class="form-group" style="margin-bottom:1rem">
                    <label style="display:block;font-size:0.85rem;font-weight:600;margin-bottom:0.35rem">Dateiname</label>
                    <div style="display:flex;align-items:center;gap:0.4rem">
                        <input type="text" name="name" class="input" value="${defaultName}" placeholder="${defaultName}" required autofocus style="flex:1">
                        <span class="muted small" style="font-weight:600">.${type}</span>
                    </div>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:0.5rem">
                    <button type="button" class="btn btn-ghost" id="btn-cancel-create-office">Abbrechen</button>
                    <button type="submit" class="btn btn-primary">Erstellen & im Vollbild öffnen</button>
                </div>
            </form>
        `);

        $('#btn-cancel-create-office')?.addEventListener('click', () => closeModal());
        $('#create-office-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const name = e.target.name.value.trim();
            try {
                const res = await apiPost('create_office_document', {
                    folder_id: targetFolderId,
                    name,
                    type,
                });
                closeModal();
                toast(`„${res.file.name}“ erstellt.`);
                loadCurrentView();
                window.open(`office.php?id=${res.file.id}`, '_blank');
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // File Preview Modal (Images, Video, Audio, PDF, Text, ZIP, Vault)
    async function openFileModal(file) {
        if (file.is_encrypted) {
            openVaultModal(file);
            return;
        }

        if (isOfficeFile(file.name)) {
            openOfficeEditorModal(file);
            return;
        }

        if (file.category === 'zip') {
            openZipModal(file);
            return;
        }

        if (file.category === 'text') {
            try {
                const res = await apiGet({ action: 'read_text', id: file.id });
                const readOnly = !['owner', 'write'].includes(res.permission);
                openTextEditorModal(file.id, res.name, res.content, readOnly);
            } catch (err) {
                toast(err.message, 'error');
            }
            return;
        }

        if (file.category === 'audio') {
            playDockAudio(file);
            return;
        }

        const streamUrl = `api.php?action=download&id=${file.id}&inline=1`;
        const dlUrl = `api.php?action=download&id=${file.id}`;
        let previewHtml = '';

        let galleryPrev = null;
        let galleryNext = null;
        let galleryCounter = '';

        if (file.category === 'image') {
            const imageFiles = (state.files || []).filter((f) => f.category === 'image' && !f.is_encrypted);
            const currentImgIdx = imageFiles.findIndex((f) => f.id === file.id);
            if (imageFiles.length > 1 && currentImgIdx !== -1) {
                galleryPrev = imageFiles[(currentImgIdx - 1 + imageFiles.length) % imageFiles.length];
                galleryNext = imageFiles[(currentImgIdx + 1) % imageFiles.length];
                galleryCounter = `Bild ${currentImgIdx + 1} von ${imageFiles.length}`;
            }

            previewHtml = `
                <div class="preview-media-wrap gallery-zoom-container" id="gallery-media-wrap">
                    ${galleryPrev ? `<button type="button" class="gallery-nav-btn gallery-prev-btn" id="btn-gallery-prev" title="Vorheriges Bild (Pfeil links)">❮</button>` : ''}
                    <div class="gallery-stage" id="gallery-stage">
                        <img src="${streamUrl}" alt="${esc(file.name)}" id="gallery-current-img" draggable="false">
                    </div>
                    ${galleryNext ? `<button type="button" class="gallery-nav-btn gallery-next-btn" id="btn-gallery-next" title="Nächstes Bild (Pfeil rechts)">❯</button>` : ''}
                    <div class="gallery-zoom-toolbar" id="gallery-zoom-toolbar">
                        <button type="button" class="gallery-zoom-btn" id="btn-gallery-zoom-out" title="Verkleinern (− / Scrollen)">−</button>
                        <span class="gallery-zoom-label" id="gallery-zoom-label" title="Zoom-Stufe">100%</span>
                        <button type="button" class="gallery-zoom-btn" id="btn-gallery-zoom-in" title="Vergrößern (+ / Scrollen)">+</button>
                        <button type="button" class="gallery-zoom-btn" id="btn-gallery-zoom-reset" title="Zurücksetzen (100% / Doppelklick)">↺</button>
                    </div>
                    ${galleryCounter ? `<div class="gallery-counter">${galleryCounter}</div>` : ''}
                </div>
            `;
        } else if (file.category === 'video') {
            previewHtml = `<div class="preview-media-wrap"><video controls autoplay src="${streamUrl}"></video></div>`;
        } else if (file.category === 'pdf') {
            previewHtml = `<iframe class="preview-pdf-frame" src="${streamUrl}"></iframe>`;
        } else {
            previewHtml = `
                <div class="empty-state" style="margin-bottom:1rem">
                    <div class="empty-state-icon">📄</div>
                    <p class="muted">${esc(file.mime_type)} · ${formatBytes(file.size_bytes)}</p>
                </div>
            `;
        }

        const noteBox = file.notes ? `
            <div style="background:var(--bg-card);border:1px solid var(--border);border-left:3px solid var(--primary);border-radius:4px;padding:0.5rem 0.75rem;margin:0.75rem 0;font-size:0.84rem;display:flex;justify-content:space-between;align-items:flex-start;gap:0.5rem">
                <div>
                    <div style="font-weight:600;font-size:0.75rem;color:var(--text-muted);margin-bottom:0.15rem">📝 Notiz:</div>
                    <div style="white-space:pre-wrap">${esc(file.notes)}</div>
                </div>
                <button type="button" class="btn btn-ghost btn-sm" id="modal-btn-edit-note" title="Notiz bearbeiten">✏️</button>
            </div>
        ` : '';

        openModal(file.name, `
            ${previewHtml}
            ${noteBox}
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.75rem;flex-wrap:wrap;gap:0.5rem">
                <div class="muted small" style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap">
                    <span>${formatBytes(file.size_bytes)} · ${esc(file.mime_type)}</span>
                    ${file.color_tag ? `<span class="color-tag-dot color-${esc(file.color_tag)}" title="Tag: ${esc(file.color_tag)}"></span>` : ''}
                    ${file.sha256 ? `<span class="muted" style="cursor:pointer" id="btn-copy-sha" title="SHA-256 in die Zwischenablage kopieren (Klick)">🔒 ${esc(file.sha256.slice(0, 10))}…</span>` : ''}
                </div>
                <div style="display:flex;gap:0.35rem;align-items:center">
                    ${(!file.is_encrypted && (file.category === 'image' || file.category === 'pdf')) ? `<button type="button" class="btn btn-ghost btn-sm" id="modal-btn-ocr">🔍 Text erkennen (OCR)</button>` : ''}
                    ${(!file.is_encrypted && file.category === 'image' && ['owner', 'write'].includes(state.permission)) ? `<button type="button" class="btn btn-ghost btn-sm" id="modal-btn-optimize">🗜️ Optimieren</button>` : ''}
                    ${(!file.is_encrypted && (file.category === 'image' || isPhotoStudioFile(file.name)) && state.photoStudioEnabled) ? `<button type="button" class="btn btn-ghost btn-sm" id="modal-btn-photo-studio" title="In der Photo-Werkstatt bearbeiten (Freistellen, Retusche, Zensur, Filter)">📸 Photo-Werkstatt</button>` : ''}
                    ${(file.category === 'image') ? `<button type="button" class="btn btn-ghost btn-sm" id="modal-btn-exif">🧭 EXIF</button>` : ''}
                    ${(!file.is_encrypted && file.category === 'pdf' && ['owner', 'write'].includes(state.permission)) ? `<button type="button" class="btn btn-ghost btn-sm" id="modal-btn-sign">✍️ Signieren</button>` : ''}
                    ${(!file.is_encrypted && file.category === 'pdf' && state.pdfStudioEnabled) ? `<button type="button" class="btn btn-ghost btn-sm" id="modal-btn-pdf-studio" title="In der PDF-Werkstatt bearbeiten (Vollbild)">📑 PDF-Werkstatt</button>` : ''}
                    <button type="button" class="btn btn-ghost btn-sm" id="modal-btn-note">📝 ${file.notes ? 'Notiz' : '+ Notiz'}</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="modal-btn-versions">🕒 Versionen ${file.version_count > 0 ? `(${file.version_count + 1})` : ''}</button>
                    <button type="button" class="btn btn-ghost btn-sm" id="modal-btn-vault">🔒 Verschlüsseln</button>
                    <a class="btn btn-primary btn-sm" href="${dlUrl}">⬇️ Herunterladen</a>
                </div>
            </div>
        `, file.category === 'pdf' || file.category === 'image' || file.category === 'video');

        if (file.category === 'image') {
            const wrapEl = $('#gallery-media-wrap');
            const imgEl = $('#gallery-current-img');
            const zoomLabel = $('#gallery-zoom-label');
            if (imgEl && isHeicFile(file.name, file.mime_type)) {
                let heicLoader = null;
                attachHeicFallback(imgEl, streamUrl, {
                    onStart: () => {
                        if (!wrapEl) return;
                        heicLoader = document.createElement('div');
                        heicLoader.style.cssText = 'position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:0.5rem;background:rgba(15,23,42,0.72);color:#f8fafc;font-size:0.9rem;z-index:5;pointer-events:none';
                        heicLoader.innerHTML = '<span class="spinner"></span> HEIC-Bild wird dekodiert…';
                        wrapEl.appendChild(heicLoader);
                    },
                    onDone: (ok) => {
                        if (heicLoader) {
                            heicLoader.remove();
                            heicLoader = null;
                        }
                        if (!ok) {
                            toast('HEIC-Bild konnte im Browser nicht dekodiert werden. Sie können es direkt herunterladen.', 'error');
                        }
                    },
                });
            }
            let scale = 1;
            let translateX = 0;
            let translateY = 0;
            let isDragging = false;
            let dragStartX = 0;
            let dragStartY = 0;
            let initialTx = 0;
            let initialTy = 0;

            const clamp = () => {
                if (scale <= 1) {
                    translateX = 0;
                    translateY = 0;
                    return;
                }
                const maxTx = Math.max(0, (imgEl.offsetWidth * (scale - 1)) / 2 + 100);
                const maxTy = Math.max(0, (imgEl.offsetHeight * (scale - 1)) / 2 + 100);
                translateX = Math.min(maxTx, Math.max(-maxTx, translateX));
                translateY = Math.min(maxTy, Math.max(-maxTy, translateY));
            };

            const renderTransform = (animate = true) => {
                if (!imgEl) return;
                imgEl.style.transition = animate ? 'transform 0.15s ease-out' : 'none';
                imgEl.style.transform = `translate(${translateX}px, ${translateY}px) scale(${scale})`;
                if (scale > 1) {
                    imgEl.style.cursor = isDragging ? 'grabbing' : 'grab';
                } else {
                    imgEl.style.cursor = 'zoom-in';
                }
                if (zoomLabel) zoomLabel.textContent = `${Math.round(scale * 100)}%`;
            };

            const setZoom = (newScale, animate = true) => {
                scale = Math.min(5, Math.max(1, Math.round(newScale * 10) / 10));
                clamp();
                renderTransform(animate);
            };

            $('#btn-gallery-zoom-in')?.addEventListener('click', (e) => {
                e.stopPropagation();
                setZoom(scale + 0.35);
            });
            $('#btn-gallery-zoom-out')?.addEventListener('click', (e) => {
                e.stopPropagation();
                setZoom(scale - 0.35);
            });
            $('#btn-gallery-zoom-reset')?.addEventListener('click', (e) => {
                e.stopPropagation();
                setZoom(1);
            });

            // Wheel Zoom
            wrapEl?.addEventListener('wheel', (e) => {
                e.preventDefault();
                const step = e.deltaY < 0 ? 0.25 : -0.25;
                setZoom(scale + step);
            }, { passive: false });

            // Double Click Toggle (2.5x vs 1x)
            imgEl?.addEventListener('dblclick', (e) => {
                e.preventDefault();
                if (scale > 1.05) {
                    setZoom(1);
                } else {
                    setZoom(2.5);
                }
            });

            // Mouse Pan / Drag
            const onMouseDown = (e) => {
                if (e.button !== 0 || scale <= 1) return;
                e.preventDefault();
                isDragging = true;
                dragStartX = e.clientX;
                dragStartY = e.clientY;
                initialTx = translateX;
                initialTy = translateY;
                renderTransform(false);
            };

            const onMouseMove = (e) => {
                if (!isDragging) return;
                translateX = initialTx + (e.clientX - dragStartX);
                translateY = initialTy + (e.clientY - dragStartY);
                clamp();
                renderTransform(false);
            };

            const onMouseUp = () => {
                if (isDragging) {
                    isDragging = false;
                    renderTransform(true);
                }
            };

            imgEl?.addEventListener('mousedown', onMouseDown);
            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('mouseup', onMouseUp);

            // Touch Gestures: Pinch-to-zoom & Pan when zoomed, Swipe when scale === 1
            let touchStartX = 0;
            let touchStartY = 0;
            let pinchStartDist = 0;
            let pinchStartScale = 1;

            const getTouchDist = (t1, t2) => Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);

            wrapEl?.addEventListener('touchstart', (e) => {
                if (e.touches.length === 2) {
                    pinchStartDist = getTouchDist(e.touches[0], e.touches[1]);
                    pinchStartScale = scale;
                } else if (e.touches.length === 1) {
                    touchStartX = e.touches[0].clientX;
                    touchStartY = e.touches[0].clientY;
                    initialTx = translateX;
                    initialTy = translateY;
                    if (scale > 1) {
                        isDragging = true;
                    }
                }
            }, { passive: true });

            wrapEl?.addEventListener('touchmove', (e) => {
                if (e.touches.length === 2 && pinchStartDist > 0) {
                    const dist = getTouchDist(e.touches[0], e.touches[1]);
                    const ratio = dist / pinchStartDist;
                    setZoom(pinchStartScale * ratio, false);
                } else if (e.touches.length === 1 && isDragging && scale > 1) {
                    translateX = initialTx + (e.touches[0].clientX - touchStartX);
                    translateY = initialTy + (e.touches[0].clientY - touchStartY);
                    clamp();
                    renderTransform(false);
                }
            }, { passive: true });

            wrapEl?.addEventListener('touchend', (e) => {
                if (e.touches.length < 2) pinchStartDist = 0;
                if (isDragging) {
                    isDragging = false;
                    renderTransform(true);
                }
                if (scale <= 1 && e.changedTouches.length === 1) {
                    const diffX = e.changedTouches[0].clientX - touchStartX;
                    const diffY = e.changedTouches[0].clientY - touchStartY;
                    if (Math.abs(diffX) > 50 && Math.abs(diffY) < 60) {
                        if (diffX > 0 && galleryPrev) {
                            cleanupImageListeners();
                            openFileModal(galleryPrev);
                        } else if (diffX < 0 && galleryNext) {
                            cleanupImageListeners();
                            openFileModal(galleryNext);
                        }
                    }
                }
            }, { passive: true });

            // Keyboard Shortcuts: Zoom (+ / - / 0) and Gallery Navigation (ArrowLeft / ArrowRight)
            const onGalleryKey = (e) => {
                if (['input', 'textarea'].includes(document.activeElement?.tagName?.toLowerCase())) return;
                if (e.key === 'ArrowLeft' && galleryPrev && scale <= 1) {
                    e.preventDefault();
                    cleanupImageListeners();
                    openFileModal(galleryPrev);
                } else if (e.key === 'ArrowRight' && galleryNext && scale <= 1) {
                    e.preventDefault();
                    cleanupImageListeners();
                    openFileModal(galleryNext);
                } else if (e.key === '+' || e.key === '=') {
                    e.preventDefault();
                    setZoom(scale + 0.35);
                } else if (e.key === '-') {
                    e.preventDefault();
                    setZoom(scale - 0.35);
                } else if (e.key === '0') {
                    e.preventDefault();
                    setZoom(1);
                }
            };
            window.addEventListener('keydown', onGalleryKey);

            function cleanupImageListeners() {
                window.removeEventListener('mousemove', onMouseMove);
                window.removeEventListener('mouseup', onMouseUp);
                window.removeEventListener('keydown', onGalleryKey);
            }

            if (galleryPrev) {
                $('#btn-gallery-prev')?.addEventListener('click', (e) => {
                    e.stopPropagation();
                    cleanupImageListeners();
                    openFileModal(galleryPrev);
                });
            }
            if (galleryNext) {
                $('#btn-gallery-next')?.addEventListener('click', (e) => {
                    e.stopPropagation();
                    cleanupImageListeners();
                    openFileModal(galleryNext);
                });
            }

            const modalEl = $('#modal-container');
            if (modalEl) {
                const observer = new MutationObserver(() => {
                    if (modalEl.classList.contains('hidden')) {
                        cleanupImageListeners();
                        observer.disconnect();
                    }
                });
                observer.observe(modalEl, { attributes: true, attributeFilter: ['class'] });
            }
        }

        $('#modal-btn-ocr')?.addEventListener('click', () => {
            openOcrModal(file);
        });
        $('#modal-btn-optimize')?.addEventListener('click', () => {
            openImageOptimizeModal(file);
        });
        $('#modal-btn-photo-studio')?.addEventListener('click', () => {
            closeModal();
            openPhotoStudio(file);
        });
        $('#modal-btn-exif')?.addEventListener('click', () => {
            openExifModal(file);
        });
        $('#modal-btn-sign')?.addEventListener('click', () => {
            openPdfSignModal(file);
        });
        $('#modal-btn-pdf-studio')?.addEventListener('click', () => {
            closeModal();
            openPdfStudio(file);
        });
        $('#modal-btn-vault')?.addEventListener('click', () => {
            openVaultModal(file);
        });
        $('#modal-btn-note')?.addEventListener('click', () => {
            openNotesModal(file);
        });
        $('#modal-btn-edit-note')?.addEventListener('click', () => {
            openNotesModal(file);
        });
        $('#modal-btn-versions')?.addEventListener('click', () => {
            openVersionsModal(file);
        });
        $('#btn-copy-sha')?.addEventListener('click', () => {
            if (file.sha256) {
                navigator.clipboard?.writeText(file.sha256).then(() => {
                    toast('SHA-256 Prüfsumme in die Zwischenablage kopiert.');
                });
            }
        });
    }

    // OCR Text Recognition (Client-side via Tesseract.js & PDF.js)
    async function loadScriptOnce(src) {
        return new Promise((resolve, reject) => {
            if (document.querySelector(`script[src="${src}"]`)) {
                return resolve();
            }
            const s = document.createElement('script');
            s.src = src;
            s.async = true;
            s.onload = () => resolve();
            s.onerror = () => reject(new Error(`Fehler beim Laden von ${src}`));
            document.head.appendChild(s);
        });
    }

    function loadCssOnce(href) {
        if (document.querySelector(`link[href="${href}"]`)) return;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.appendChild(link);
    }

    async function ensurePrism() {
        loadCssOnce('https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/themes/prism-tomorrow.min.css');
        loadCssOnce('https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/plugins/line-numbers/prism-line-numbers.min.css');
        if (!window.Prism) {
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/prism.min.js');
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/plugins/autoloader/prism-autoloader.min.js');
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/plugins/line-numbers/prism-line-numbers.min.js');
            if (window.Prism?.plugins?.autoloader) {
                window.Prism.plugins.autoloader.languages_path = 'https://cdnjs.cloudflare.com/ajax/libs/prism/1.29.0/components/';
            }
        }
        return window.Prism;
    }

    async function ensureBeautifier() {
        if (!window.js_beautify) {
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/js-beautify/1.14.9/beautify.min.js');
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/js-beautify/1.14.9/beautify-css.min.js');
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/js-beautify/1.14.9/beautify-html.min.js');
        }
        return {
            js: window.js_beautify,
            css: window.css_beautify,
            html: window.html_beautify,
        };
    }

    async function ensureTesseract() {
        if (!window.Tesseract) {
            await loadScriptOnce('https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js');
        }
        return window.Tesseract;
    }

    async function ensurePdfJs() {
        if (!window.pdfjsLib) {
            await loadScriptOnce('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
            window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        }
        return window.pdfjsLib;
    }

    async function ensurePdfLib() {
        if (!window.PDFLib) {
            await loadScriptOnce('https://cdn.jsdelivr.net/npm/pdf-lib/dist/pdf-lib.min.js');
        }
        return window.PDFLib;
    }

    async function ensureChartJs() {
        if (!window.Chart) {
            await loadScriptOnce('https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js');
        }
        return window.Chart;
    }

    // HEIC/HEIF Client-Side Fallback Decoder (for browsers without native HEIC support when server has no libheif)
    function isHeicFile(name = '', mime = '') {
        const ext = (name || '').split('.').pop().toLowerCase();
        if (ext === 'heic' || ext === 'heif') return true;
        const m = (mime || '').toLowerCase().split(';')[0].trim();
        return m === 'image/heic' || m === 'image/heif' || m === 'image/heic-sequence' || m === 'image/heif-sequence';
    }

    const heicBlobUrlCache = new Map();
    const heicInFlight = new Map();

    async function ensureHeicConverter() {
        if (window.HeicTo && typeof window.HeicTo.heicTo === 'function') {
            return async (blob) => window.HeicTo.heicTo({ blob, type: 'image/jpeg', quality: 0.88 });
        }
        if (typeof window.heic2any === 'function') {
            return async (blob) => {
                const res = await window.heic2any({ blob, toType: 'image/jpeg', quality: 0.88 });
                return Array.isArray(res) ? res[0] : res;
            };
        }
        try {
            await loadScriptOnce('https://cdn.jsdelivr.net/npm/heic-to/dist/iife/heic-to.js');
            if (window.HeicTo && typeof window.HeicTo.heicTo === 'function') {
                return async (blob) => window.HeicTo.heicTo({ blob, type: 'image/jpeg', quality: 0.88 });
            }
        } catch (_) {}
        await loadScriptOnce('https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js');
        if (typeof window.heic2any === 'function') {
            return async (blob) => {
                const res = await window.heic2any({ blob, toType: 'image/jpeg', quality: 0.88 });
                return Array.isArray(res) ? res[0] : res;
            };
        }
        throw new Error('HEIC-Konverter konnte nicht geladen werden.');
    }

    async function convertHeicUrlToObjectUrl(url) {
        if (heicBlobUrlCache.has(url)) {
            return heicBlobUrlCache.get(url);
        }
        if (heicInFlight.has(url)) {
            return heicInFlight.get(url);
        }
        const promise = (async () => {
            const resp = await fetch(url, { credentials: 'same-origin' });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const blob = await resp.blob();
            if (blob.type && /^image\/(jpeg|png|webp|gif)$/i.test(blob.type)) {
                const directUrl = URL.createObjectURL(blob);
                heicBlobUrlCache.set(url, directUrl);
                return directUrl;
            }
            const convert = await ensureHeicConverter();
            const jpegBlob = await convert(blob);
            const objUrl = URL.createObjectURL(jpegBlob);
            heicBlobUrlCache.set(url, objUrl);
            return objUrl;
        })();
        heicInFlight.set(url, promise);
        try {
            return await promise;
        } finally {
            heicInFlight.delete(url);
        }
    }

    function attachHeicFallback(imgEl, url, opts = {}) {
        if (!imgEl || !url) return;
        const cached = heicBlobUrlCache.get(url);
        if (cached) {
            imgEl.src = cached;
            return;
        }
        let attempted = false;
        const handleErr = async () => {
            if (attempted) return;
            attempted = true;
            if (typeof opts.onStart === 'function') opts.onStart();
            try {
                const objUrl = await convertHeicUrlToObjectUrl(url);
                imgEl.src = objUrl;
                if (typeof opts.onDone === 'function') opts.onDone(true);
            } catch (err) {
                if (typeof opts.onDone === 'function') opts.onDone(false, err);
            }
        };
        imgEl.addEventListener('error', handleErr, { once: true });
        if (imgEl.complete && imgEl.naturalWidth === 0) {
            handleErr();
        }
    }

    function bindHeicThumbFallbacks(container) {
        if (!container) return;
        container.querySelectorAll('img[data-heic="1"]').forEach((imgEl) => {
            const url = imgEl.dataset.heicUrl || imgEl.getAttribute('src');
            if (url) {
                attachHeicFallback(imgEl, url);
            }
        });
    }

    async function openOcrModal(file) {
        if (activeOcrWorker) {
            try { await activeOcrWorker.terminate(); } catch (_) {}
            activeOcrWorker = null;
        }

        const isPdf = file.category === 'pdf';
        const streamUrl = `api.php?action=download&id=${file.id}&inline=1`;

        openModal(`🔍 Text erkennen (OCR) – ${esc(file.name)}`, `
            <div style="display:flex;flex-direction:column;gap:0.75rem">
                <!-- Toolbar -->
                <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0.5rem;padding:0.5rem 0.75rem;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px">
                    <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap">
                        <label for="ocr-lang-select" style="font-size:0.82rem;font-weight:600;color:var(--text-muted)">Sprache:</label>
                        <select id="ocr-lang-select" class="input input-sm" style="width:auto;min-width:140px;padding:0.25rem 0.5rem;font-size:0.84rem">
                            <option value="deu" selected>🇩🇪 Deutsch</option>
                            <option value="eng">🇬🇧 Englisch</option>
                            <option value="deu+eng">🇩🇪+🇬🇧 Deu + Eng</option>
                            <option value="fra">🇫🇷 Französisch</option>
                            <option value="spa">🇪🇸 Spanisch</option>
                            <option value="ita">🇮🇹 Italienisch</option>
                        </select>
                        <button type="button" class="btn btn-primary btn-sm" id="btn-ocr-run">▶ Erkennung starten</button>
                    </div>
                    <div id="ocr-status-badge" style="font-size:0.82rem;display:flex;align-items:center;gap:0.4rem;color:var(--text-muted)">
                        <span id="ocr-status-icon">⚪</span> <span id="ocr-status-text">Bereit</span>
                    </div>
                </div>

                <!-- Progress Bar -->
                <div id="ocr-progress-box" class="hidden" style="display:flex;flex-direction:column;gap:0.25rem">
                    <div style="display:flex;justify-content:space-between;font-size:0.78rem;color:var(--text-muted)">
                        <span id="ocr-progress-msg">Initialisiere...</span>
                        <span id="ocr-progress-pct">0%</span>
                    </div>
                    <div style="height:6px;width:100%;background:var(--border);border-radius:3px;overflow:hidden">
                        <div id="ocr-progress-bar" style="height:100%;width:0%;background:var(--primary);transition:width 0.2s ease"></div>
                    </div>
                </div>

                <!-- Split Workspace -->
                <div class="ocr-split-view">
                    <!-- Left: Preview -->
                    <div class="ocr-panel">
                        <div class="ocr-panel-header">
                            <span>Vorschau</span>
                            <span id="ocr-preview-info">${isPdf ? 'PDF Dokument' : 'Bild'}</span>
                        </div>
                        <div class="ocr-panel-body" id="ocr-preview-container">
                            ${isPdf 
                                ? `<canvas id="ocr-canvas" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,0.2)"></canvas>`
                                : `<img id="ocr-img" src="${streamUrl}" alt="${esc(file.name)}" style="max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;box-shadow:0 1px 3px rgba(0,0,0,0.2)" />`
                            }
                        </div>
                    </div>

                    <!-- Right: Recognized Text -->
                    <div class="ocr-panel">
                        <div class="ocr-panel-header">
                            <span>Erkannter Text</span>
                            <span id="ocr-stats">0 Zeichen · 0 Wörter</span>
                        </div>
                        <div class="ocr-panel-body" style="padding:0">
                            <textarea id="ocr-text-result" class="ocr-textarea" placeholder="Der erkannte Text erscheint hier…"></textarea>
                        </div>
                    </div>
                </div>

                <!-- Actions Footer -->
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:0.5rem;padding-top:0.4rem;border-top:1px solid var(--border)">
                    <div style="display:flex;gap:0.4rem;flex-wrap:wrap">
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-ocr-copy" disabled>📋 In Zwischenablage</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-ocr-save-txt" disabled>📝 Als .txt speichern</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-ocr-save-note" disabled>📌 Als Notiz anfügen</button>
                    </div>
                    <button type="button" class="btn btn-ghost" id="btn-ocr-close">Schließen</button>
                </div>
            </div>
        `, true);

        const statusIcon = $('#ocr-status-icon');
        const statusText = $('#ocr-status-text');
        const progressBox = $('#ocr-progress-box');
        const progressMsg = $('#ocr-progress-msg');
        const progressPct = $('#ocr-progress-pct');
        const progressBar = $('#ocr-progress-bar');
        const textResult = $('#ocr-text-result');
        const statsEl = $('#ocr-stats');
        const btnRun = $('#btn-ocr-run');
        const btnCopy = $('#btn-ocr-copy');
        const btnSaveTxt = $('#btn-ocr-save-txt');
        const btnSaveNote = $('#btn-ocr-save-note');
        const btnClose = $('#btn-ocr-close');
        const langSelect = $('#ocr-lang-select');
        const previewInfo = $('#ocr-preview-info');

        if (!isPdf && isHeicFile(file.name, file.mime_type)) {
            const ocrImgEl = $('#ocr-img');
            if (ocrImgEl) attachHeicFallback(ocrImgEl, streamUrl);
        }

        let isRunning = false;
        let isCanceled = false;

        function updateStats() {
            const val = textResult?.value || '';
            const chars = val.length;
            const words = val.trim() ? val.trim().split(/\s+/).length : 0;
            if (statsEl) statsEl.textContent = `${chars} Zeichen · ${words} Wörter`;
            const hasText = chars > 0;
            if (btnCopy) btnCopy.disabled = !hasText;
            if (btnSaveTxt) btnSaveTxt.disabled = !hasText;
            if (btnSaveNote) btnSaveNote.disabled = !hasText;
        }

        textResult?.addEventListener('input', updateStats);

        function setStatus(text, icon = '⚪') {
            if (statusIcon) statusIcon.textContent = icon;
            if (statusText) statusText.textContent = text;
        }

        function setProgress(msg, percent) {
            if (progressBox) progressBox.classList.remove('hidden');
            if (progressMsg) progressMsg.textContent = msg;
            const p = Math.max(0, Math.min(100, Math.round(percent)));
            if (progressPct) progressPct.textContent = `${p}%`;
            if (progressBar) progressBar.style.width = `${p}%`;
        }

        function translateStatus(s, lang) {
            switch (s) {
                case 'loading tesseract core': return 'Lade OCR-Kern...';
                case 'loaded tesseract core': return 'OCR-Kern geladen';
                case 'loading language traineddata': return `Lade Sprachmodell (${lang})...`;
                case 'loaded language traineddata': return 'Sprachmodell geladen';
                case 'initializing api': return 'Initialisiere OCR-Engine...';
                case 'initialized api': return 'OCR-Engine bereit';
                case 'recognizing text': return 'Analysiere Bild und erkenne Text...';
                default: return s;
            }
        }

        async function runOcr() {
            if (isRunning) return;
            isRunning = true;
            isCanceled = false;
            if (btnRun) btnRun.disabled = true;
            const selectedLang = langSelect?.value || 'deu';

            setStatus('Initialisiere...', '⏳');
            setProgress('Lade OCR-Bibliothek...', 5);

            try {
                const Tesseract = await ensureTesseract();

                if (isPdf) {
                    const pdfjsLib = await ensurePdfJs();
                    setStatus('Lade PDF...', '⏳');
                    setProgress('Lade PDF-Dokument...', 10);

                    const resp = await fetch(streamUrl);
                    if (!resp.ok) throw new Error(`Download fehlgeschlagen (${resp.status})`);
                    const arrayBuffer = await resp.arrayBuffer();

                    const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
                    const pdfDoc = await loadingTask.promise;
                    const numPages = pdfDoc.numPages;

                    setProgress(`PDF geladen (${numPages} Seiten). Initialisiere OCR...`, 20);

                    const langs = selectedLang.includes('+') ? selectedLang.split('+') : selectedLang;
                    let currentPage = 1;

                    activeOcrWorker = await Tesseract.createWorker(langs, 1, {
                        logger: (m) => {
                            if (m.status === 'recognizing text') {
                                const basePct = 20 + ((currentPage - 1) / numPages) * 75;
                                const pageProgress = (m.progress || 0) * (75 / numPages);
                                setProgress(`Seite ${currentPage}/${numPages}: Erkenne Text...`, basePct + pageProgress);
                            }
                        }
                    });

                    let fullText = '';

                    for (let p = 1; p <= numPages; p++) {
                        if (isCanceled) break;
                        currentPage = p;
                        if (previewInfo) previewInfo.textContent = `Seite ${p} von ${numPages}`;
                        setProgress(`Verarbeite Seite ${p} von ${numPages}...`, 20 + ((p - 1) / numPages) * 75);

                        const page = await pdfDoc.getPage(p);

                        // Render to canvas
                        const canvas = $('#ocr-canvas');
                        if (canvas) {
                            const viewport = page.getViewport({ scale: 1.8 });
                            canvas.width = viewport.width;
                            canvas.height = viewport.height;
                            const ctx = canvas.getContext('2d');
                            await page.render({ canvasContext: ctx, viewport }).promise;
                        }

                        // Check if digital text is already embedded in PDF
                        const textContent = await page.getTextContent();
                        const rawText = textContent.items.map((it) => it.str).join(' ').trim();

                        let pageExtracted = '';
                        if (rawText.length > 60) {
                            pageExtracted = rawText;
                        } else if (canvas) {
                            const result = await activeOcrWorker.recognize(canvas);
                            pageExtracted = (result?.data?.text || '').trim();
                        }

                        if (pageExtracted) {
                            fullText += (p > 1 ? '\n\n' : '') + `--- [Seite ${p}/${numPages}] ---\n` + pageExtracted;
                            if (textResult) {
                                textResult.value = fullText;
                                updateStats();
                            }
                        }
                    }

                    if (activeOcrWorker) {
                        await activeOcrWorker.terminate();
                        activeOcrWorker = null;
                    }

                } else {
                    // Image OCR
                    setStatus('Erkenne Bildtext...', '⏳');
                    const langs = selectedLang.includes('+') ? selectedLang.split('+') : selectedLang;

                    activeOcrWorker = await Tesseract.createWorker(langs, 1, {
                        logger: (m) => {
                            const trans = translateStatus(m.status, selectedLang);
                            const pct = Math.round((m.progress || 0) * 100);
                            setProgress(trans, pct);
                        }
                    });

                    const imgEl = $('#ocr-img');
                    let ocrSource = imgEl || streamUrl;
                    if (isHeicFile(file.name, file.mime_type) && (!imgEl || !imgEl.naturalWidth)) {
                        const convertedUrl = await convertHeicUrlToObjectUrl(streamUrl);
                        if (imgEl) imgEl.src = convertedUrl;
                        ocrSource = convertedUrl;
                    }
                    const res = await activeOcrWorker.recognize(ocrSource);
                    const recognized = (res?.data?.text || '').trim();

                    if (textResult) {
                        textResult.value = recognized;
                        updateStats();
                    }

                    if (activeOcrWorker) {
                        await activeOcrWorker.terminate();
                        activeOcrWorker = null;
                    }
                }

                if (!isCanceled) {
                    setProgress('Fertig!', 100);
                    setStatus('Abgeschlossen', '✅');
                    toast('Texterkennung erfolgreich abgeschlossen!');
                }
            } catch (err) {
                console.error(err);
                setStatus('Fehler', '❌');
                toast(`OCR-Fehler: ${err.message}`, 'error');
            } finally {
                isRunning = false;
                if (btnRun) btnRun.disabled = false;
            }
        }

        btnRun?.addEventListener('click', runOcr);
        langSelect?.addEventListener('change', () => {
            if (!isRunning) runOcr();
        });

        btnCopy?.addEventListener('click', () => {
            const text = textResult?.value || '';
            if (!text) return;
            navigator.clipboard?.writeText(text).then(() => {
                toast('Text in die Zwischenablage kopiert!');
            }).catch(() => {
                toast('Kopieren fehlgeschlagen.', 'error');
            });
        });

        btnSaveTxt?.addEventListener('click', async () => {
            const text = textResult?.value || '';
            if (!text) return;
            const dotIdx = file.name.lastIndexOf('.');
            const base = dotIdx > 0 ? file.name.substring(0, dotIdx) : file.name;
            const defaultName = `${base}_ocr.txt`;
            const fileName = prompt('Name für die Textdatei:', defaultName);
            if (!fileName || !fileName.trim()) return;

            try {
                await apiPost('save_text', {
                    folder_id: state.currentFolderId,
                    name: fileName.trim(),
                    content: text,
                });
                toast(`Datei „${fileName.trim()}“ im Ordner gespeichert!`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        btnSaveNote?.addEventListener('click', async () => {
            const text = textResult?.value || '';
            if (!text) return;
            const existing = (file.notes || '').trim();
            const combined = existing 
                ? `${existing}\n\n[OCR-Text]:\n${text}` 
                : text;

            try {
                await apiPost('set_notes', {
                    type: 'file',
                    id: file.id,
                    notes: combined,
                });
                file.notes = combined;
                toast('OCR-Text als Notiz an die Datei angeheftet!');
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        btnClose?.addEventListener('click', () => {
            isCanceled = true;
            if (activeOcrWorker) {
                activeOcrWorker.terminate().catch(() => {});
                activeOcrWorker = null;
            }
            closeModal();
        });

        // Auto-run OCR upon modal opening
        setTimeout(() => {
            runOcr();
        }, 150);
    }

    // Batch Rename Modal
    function openBatchRenameModal(items) {
        if (!items || items.length === 0) return;

        openModal(`🏷️ Massen-Umbenennung (${items.length} Elemente)`, `
            <div style="display:flex;flex-direction:column;gap:0.85rem">
                <!-- Mode Tabs -->
                <div class="rename-mode-nav">
                    <button type="button" class="btn btn-sm btn-primary" data-rename-mode="numbering">🔢 Nummerierung</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-rename-mode="replace">🔍 Suchen & Ersetzen</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-rename-mode="affix">➕ Präfix / Suffix</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-rename-mode="case">🔤 Schreibweise</button>
                </div>

                <!-- Mode 1: Numbering & Pattern -->
                <div id="rename-box-numbering" class="form-group-wrap" style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem">
                    <div class="form-group" style="grid-column:1 / -1">
                        <label class="small text-muted">Muster-Name (Basis)</label>
                        <input type="text" id="rename-base-name" class="input" placeholder="z. B. Urlaub_Kreta" value="Element">
                    </div>
                    <div class="form-group">
                        <label class="small text-muted">Zählerformat</label>
                        <select id="rename-counter-digits" class="input">
                            <option value="1">1, 2, 3 …</option>
                            <option value="2" selected>01, 02, 03 …</option>
                            <option value="3">001, 002, 003 …</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label class="small text-muted">Startwert</label>
                        <input type="number" id="rename-start-num" class="input" value="1" min="0">
                    </div>
                </div>

                <!-- Mode 2: Search & Replace -->
                <div id="rename-box-replace" class="form-group-wrap hidden" style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem">
                    <div class="form-group">
                        <label class="small text-muted">Suchen nach</label>
                        <input type="text" id="rename-search-str" class="input" placeholder="z. B. IMG_">
                    </div>
                    <div class="form-group">
                        <label class="small text-muted">Ersetzen durch</label>
                        <input type="text" id="rename-replace-str" class="input" placeholder="z. B. Foto_">
                    </div>
                    <div style="grid-column:1 / -1">
                        <label class="checkbox-label small">
                            <input type="checkbox" id="rename-case-sensitive"> Groß-/Kleinschreibung beachten
                        </label>
                    </div>
                </div>

                <!-- Mode 3: Affix (Prefix & Suffix) -->
                <div id="rename-box-affix" class="form-group-wrap hidden" style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem">
                    <div class="form-group">
                        <label class="small text-muted">Präfix (voranstellen)</label>
                        <input type="text" id="rename-prefix-str" class="input" placeholder="z. B. 2026-11-21_">
                    </div>
                    <div class="form-group">
                        <label class="small text-muted">Suffix (anhängen)</label>
                        <input type="text" id="rename-suffix-str" class="input" placeholder="z. B. _bearbeitet">
                    </div>
                </div>

                <!-- Mode 4: Case -->
                <div id="rename-box-case" class="form-group-wrap hidden">
                    <label class="small text-muted">Groß-/Kleinschreibung anpassen</label>
                    <select id="rename-case-select" class="input">
                        <option value="lower">kleinbuchstaben (foto_01.jpg)</option>
                        <option value="upper">GROSSBUCHSTABEN (FOTO_01.JPG)</option>
                        <option value="title">Wortanfänge Groß (Foto_01.Jpg)</option>
                    </select>
                </div>

                <!-- Preview Area -->
                <div style="border:1px solid var(--border);border-radius:6px;overflow:hidden;background:var(--bg-main)">
                    <div style="padding:0.4rem 0.65rem;background:var(--bg-secondary);border-bottom:1px solid var(--border);display:flex;justify-content:space-between;font-size:0.75rem;font-weight:600;color:var(--text-muted)">
                        <span>Vorschau der Umbenennung</span>
                        <span id="rename-conflict-warning" style="color:#ef4444;font-weight:700"></span>
                    </div>
                    <div style="max-height:190px;overflow-y:auto">
                        <table class="batch-rename-table">
                            <thead>
                                <tr><th>Original</th><th></th><th>Neuer Name</th></tr>
                            </thead>
                            <tbody id="rename-preview-tbody"></tbody>
                        </table>
                    </div>
                </div>

                <!-- Actions -->
                <div style="display:flex;justify-content:space-between;gap:0.5rem;align-items:center;padding-top:0.4rem;border-top:1px solid var(--border)">
                    <button type="button" class="btn btn-ghost" onclick="closeModal()">Abbrechen</button>
                    <button type="button" class="btn btn-primary" id="btn-submit-batch-rename">💾 Alle ${items.length} umbenennen</button>
                </div>
            </div>
        `, true);

        let activeMode = 'numbering';

        $$('[data-rename-mode]').forEach((btn) => {
            btn.addEventListener('click', () => {
                activeMode = btn.dataset.renameMode;
                $$('[data-rename-mode]').forEach((b) => {
                    b.classList.toggle('btn-primary', b === btn);
                    b.classList.toggle('btn-ghost', b !== btn);
                });
                ['numbering', 'replace', 'affix', 'case'].forEach((m) => {
                    $(`#rename-box-${m}`)?.classList.toggle('hidden', m !== activeMode);
                });
                updatePreview();
            });
        });

        function computeNewName(originalName, index, isFolder) {
            let ext = '';
            let base = originalName;
            if (!isFolder && originalName.includes('.')) {
                const dot = originalName.lastIndexOf('.');
                ext = originalName.substring(dot);
                base = originalName.substring(0, dot);
            }

            if (activeMode === 'numbering') {
                const pattern = ($('#rename-base-name')?.value || '').trim() || 'Element';
                const digits = Number($('#rename-counter-digits')?.value || 2);
                const start = Number($('#rename-start-num')?.value || 1);
                const num = String(start + index).padStart(digits, '0');
                return `${pattern}_${num}${ext}`;
            }

            if (activeMode === 'replace') {
                const search = $('#rename-search-str')?.value || '';
                const replace = $('#rename-replace-str')?.value || '';
                const caseSensitive = $('#rename-case-sensitive')?.checked;
                if (!search) return originalName;

                let newBase = base;
                if (caseSensitive) {
                    newBase = base.split(search).join(replace);
                } else {
                    const reg = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
                    newBase = base.replace(reg, replace);
                }
                return `${newBase}${ext}`;
            }

            if (activeMode === 'affix') {
                const prefix = $('#rename-prefix-str')?.value || '';
                const suffix = $('#rename-suffix-str')?.value || '';
                return `${prefix}${base}${suffix}${ext}`;
            }

            if (activeMode === 'case') {
                const c = $('#rename-case-select')?.value;
                let newBase = base;
                if (c === 'lower') newBase = base.toLowerCase();
                else if (c === 'upper') newBase = base.toUpperCase();
                else if (c === 'title') newBase = base.replace(/\b\w/g, (l) => l.toUpperCase());
                return `${newBase}${ext}`;
            }

            return originalName;
        }

        function updatePreview() {
            const tbody = $('#rename-preview-tbody');
            if (!tbody) return;

            const seen = new Set();
            let hasDuplicates = false;

            tbody.innerHTML = items.map((it, idx) => {
                const newName = computeNewName(it.name, idx, it.type === 'folder');
                const isDup = seen.has(newName.toLowerCase());
                seen.add(newName.toLowerCase());
                if (isDup) hasDuplicates = true;

                return `
                    <tr>
                        <td class="muted" style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(it.name)}">
                            ${it.type === 'folder' ? '📁' : fileIcon(it)} ${esc(it.name)}
                        </td>
                        <td class="rename-arrow">→</td>
                        <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:${isDup ? '#ef4444' : 'var(--text)'}" title="${esc(newName)}">
                            ${esc(newName)} ${isDup ? '<span title="Namenskollision!">⚠️</span>' : ''}
                        </td>
                    </tr>
                `;
            }).join('');

            const warnEl = $('#rename-conflict-warning');
            const submitBtn = $('#btn-submit-batch-rename');
            if (warnEl) warnEl.textContent = hasDuplicates ? '⚠️ Achtung: Mehrere Dateien erhalten denselben Namen!' : '';
            if (submitBtn) submitBtn.disabled = hasDuplicates;
        }

        ['rename-base-name', 'rename-counter-digits', 'rename-start-num',
         'rename-search-str', 'rename-replace-str', 'rename-case-sensitive',
         'rename-prefix-str', 'rename-suffix-str', 'rename-case-select'].forEach((id) => {
            const el = $(`#${id}`);
            el?.addEventListener('input', updatePreview);
            el?.addEventListener('change', updatePreview);
        });

        if (items.length > 0) {
            const f = items[0];
            const dot = f.name.lastIndexOf('.');
            const base = (f.type !== 'folder' && dot > 0) ? f.name.substring(0, dot) : f.name;
            const clean = base.replace(/[\d_-]+$/, '');
            if (clean && $('#rename-base-name')) {
                $('#rename-base-name').value = clean;
            }
        }

        updatePreview();

        $('#btn-submit-batch-rename')?.addEventListener('click', async () => {
            const renames = items.map((it, idx) => ({
                type: it.type,
                id: it.id,
                name: computeNewName(it.name, idx, it.type === 'folder'),
            }));

            try {
                toast('Benenne Elemente um…');
                const res = await apiPost('batch_rename', { renames });
                closeModal();
                toast(`${res.renamed} Elemente erfolgreich umbenannt!`);
                state.selected.clear();
                updateBulkToolbar();
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // Client-side Image Optimizer Modal (WebP, Resize & Compression)
    async function openImageOptimizeModal(file) {
        const streamUrl = `api.php?action=download&id=${file.id}&inline=1`;

        openModal(`🗜️ Bild optimieren – ${esc(file.name)}`, `
            <div style="display:flex;flex-direction:column;gap:0.75rem">
                <!-- Settings Toolbar -->
                <div style="display:flex;flex-wrap:wrap;gap:0.75rem;padding:0.6rem 0.85rem;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;align-items:center;justify-content:space-between">
                    <div style="display:flex;align-items:center;gap:0.5rem;flex-wrap:wrap">
                        <label style="font-size:0.82rem;font-weight:600;color:var(--text-muted)">Format:</label>
                        <select id="opt-format-select" class="input input-sm" style="width:auto">
                            <option value="image/webp" selected>WebP (Klein & modern)</option>
                            <option value="image/jpeg">JPEG (Standard)</option>
                            <option value="image/png">PNG (Verlustfrei)</option>
                        </select>

                        <label style="font-size:0.82rem;font-weight:600;color:var(--text-muted);margin-left:0.5rem">Max. Breite:</label>
                        <select id="opt-res-select" class="input input-sm" style="width:auto">
                            <option value="0" selected>Originalgröße</option>
                            <option value="2560">2K (2560 px)</option>
                            <option value="1920">Full HD (1920 px)</option>
                            <option value="1280">Web / HD (1280 px)</option>
                            <option value="800">Thumbnail (800 px)</option>
                        </select>
                    </div>

                    <div style="display:flex;align-items:center;gap:0.5rem" id="opt-quality-wrap">
                        <label style="font-size:0.82rem;font-weight:600;color:var(--text-muted)">Qualität:</label>
                        <input type="range" id="opt-quality-slider" min="10" max="100" value="82" style="width:110px">
                        <span id="opt-quality-val" style="font-size:0.82rem;font-weight:700;min-width:32px">82%</span>
                    </div>
                </div>

                <!-- Preview & Savings Comparison -->
                <div class="optimize-compare-wrap">
                    <div class="optimize-preview-box">
                        <div style="font-size:0.75rem;font-weight:600;color:var(--text-muted);margin-bottom:0.35rem">
                            Original: <strong>${formatBytes(file.size_bytes)}</strong>
                        </div>
                        <img id="opt-orig-img" src="${streamUrl}" alt="Original">
                    </div>
                    <div class="optimize-preview-box">
                        <div style="font-size:0.75rem;font-weight:600;margin-bottom:0.35rem;display:flex;align-items:center;gap:0.4rem">
                            <span>Neu: <strong id="opt-new-size">Berechne…</strong></span>
                            <span id="opt-savings-pill" class="savings-pill hidden">-0%</span>
                        </div>
                        <img id="opt-preview-img" alt="Optimiert">
                    </div>
                </div>

                <!-- Action Footer -->
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;padding-top:0.4rem;border-top:1px solid var(--border)">
                    <button type="button" class="btn btn-ghost" onclick="closeModal()">Abbrechen</button>
                    <div style="display:flex;gap:0.4rem">
                        <button type="button" class="btn btn-ghost" id="btn-opt-replace">Original ersetzen</button>
                        <button type="button" class="btn btn-primary" id="btn-opt-save-new">Als neue Datei speichern</button>
                    </div>
                </div>
            </div>
        `, true);

        const formatSelect = $('#opt-format-select');
        const resSelect = $('#opt-res-select');
        const qualitySlider = $('#opt-quality-slider');
        const qualityVal = $('#opt-quality-val');
        const qualityWrap = $('#opt-quality-wrap');
        const newSizeLbl = $('#opt-new-size');
        const savingsPill = $('#opt-savings-pill');
        const previewImg = $('#opt-preview-img');
        const btnSaveNew = $('#btn-opt-save-new');
        const btnReplace = $('#btn-opt-replace');

        let currentBlob = null;
        let loadedImg = new Image();
        loadedImg.crossOrigin = 'anonymous';

        toast('Lade Bild für Optimierung…');
        loadedImg.src = streamUrl;

        await new Promise((resolve) => {
            let triedHeic = false;
            loadedImg.onload = resolve;
            loadedImg.onerror = async () => {
                if (!triedHeic && isHeicFile(file.name, file.mime_type)) {
                    triedHeic = true;
                    try {
                        toast('HEIC-Bild wird für Optimierung dekodiert…');
                        loadedImg.src = await convertHeicUrlToObjectUrl(streamUrl);
                        return;
                    } catch (_) {}
                }
                toast('Bild konnte nicht geladen werden.', 'error');
                resolve();
            };
        });

        async function processImage() {
            if (!loadedImg.naturalWidth) return;

            const format = formatSelect?.value || 'image/webp';
            const quality = Number(qualitySlider?.value || 82) / 100;
            const maxW = Number(resSelect?.value || 0);

            if (qualityWrap) qualityWrap.style.display = format === 'image/png' ? 'none' : 'flex';

            let targetW = loadedImg.naturalWidth;
            let targetH = loadedImg.naturalHeight;

            if (maxW > 0 && targetW > maxW) {
                targetH = Math.round((maxW / targetW) * targetH);
                targetW = maxW;
            }

            const canvas = document.createElement('canvas');
            canvas.width = targetW;
            canvas.height = targetH;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(loadedImg, 0, 0, targetW, targetH);

            currentBlob = await new Promise((res) => canvas.toBlob(res, format, quality));
            if (!currentBlob) return;

            const newUrl = URL.createObjectURL(currentBlob);
            if (previewImg) previewImg.src = newUrl;

            if (newSizeLbl) newSizeLbl.textContent = formatBytes(currentBlob.size);

            const origSize = file.size_bytes;
            const newSize = currentBlob.size;
            const savings = origSize > 0 ? Math.round(((origSize - newSize) / origSize) * 100) : 0;

            if (savingsPill) {
                savingsPill.classList.remove('hidden');
                if (savings > 0) {
                    savingsPill.textContent = `-${savings}% kleiner!`;
                    savingsPill.style.background = 'rgba(16, 185, 129, 0.15)';
                    savingsPill.style.color = '#10b981';
                } else {
                    savingsPill.textContent = `+${Math.abs(savings)}%`;
                    savingsPill.style.background = 'rgba(239, 68, 68, 0.15)';
                    savingsPill.style.color = '#ef4444';
                }
            }
        }

        formatSelect?.addEventListener('change', processImage);
        resSelect?.addEventListener('change', processImage);
        qualitySlider?.addEventListener('input', () => {
            if (qualityVal) qualityVal.textContent = `${qualitySlider.value}%`;
            processImage();
        });

        await processImage();

        function getTargetExtension(mime) {
            if (mime === 'image/webp') return '.webp';
            if (mime === 'image/jpeg') return '.jpg';
            if (mime === 'image/png') return '.png';
            return '.webp';
        }

        async function saveOptimized(replace = false) {
            if (!currentBlob) return;

            const format = formatSelect?.value || 'image/webp';
            const ext = getTargetExtension(format);

            let targetName = file.name;
            if (!replace) {
                const dot = file.name.lastIndexOf('.');
                const base = dot > 0 ? file.name.substring(0, dot) : file.name;
                targetName = `${base}_opt${ext}`;
            } else if (!targetName.toLowerCase().endsWith(ext)) {
                const dot = targetName.lastIndexOf('.');
                const base = dot > 0 ? targetName.substring(0, dot) : targetName;
                targetName = `${base}${ext}`;
            }

            const newFile = new File([currentBlob], targetName, { type: format });
            closeModal();
            toast(`Lade optimiertes Bild hoch: „${targetName}“…`);
            await uploadFileEntries([{ file: newFile }], state.currentFolderId);
        }

        btnSaveNew?.addEventListener('click', () => saveOptimized(false));
        btnReplace?.addEventListener('click', () => {
            if (confirm(`Möchten Sie das Original „${file.name}“ wirklich durch die optimierte Version ersetzen? (Das Original wird automatisch als Revision archiviert).`)) {
                saveOptimized(true);
            }
        });
    }

    // Storage Radar Modal (Cumulative folder sizes & category breakdown)
    async function openStorageAnalysisModal() {
        openModal('📊 Speicherplatz-Radar', `
            <div id="storage-radar-loading" style="text-align:center;padding:2rem">
                <span class="spinner"></span> Analysiere Speicherbelegung…
            </div>
            <div id="storage-radar-content" class="hidden"></div>
        `, true);

        try {
            const res = await apiGet({ action: 'storage_analysis' });
            const data = res.data;
            const loadEl = $('#storage-radar-loading');
            const contEl = $('#storage-radar-content');
            if (loadEl) loadEl.classList.add('hidden');
            if (!contEl) return;
            contEl.classList.remove('hidden');

            const totalBytes = data.total_bytes || 0;
            const categories = data.categories || [];
            const largestFolders = data.largest_folders || [];
            const largestFiles = data.largest_files || [];

            const meterSegments = categories.map((c) => `
                <div class="storage-segment" style="width:${c.percent}%;background:${c.color}" title="${c.name}: ${formatBytes(c.bytes)} (${c.percent}%)"></div>
            `).join('');

            const legendHtml = categories.map((c) => `
                <div class="radar-legend-item">
                    <span class="radar-legend-dot" style="background:${c.color}"></span>
                    <span>${c.icon} <strong>${esc(c.name)}</strong>: ${formatBytes(c.bytes)} <span class="muted small">(${c.percent}%)</span></span>
                </div>
            `).join('');

            const folderRows = largestFolders.map((f, idx) => `
                <tr style="cursor:pointer" data-radar-folder="${f.id}" title="Zu diesem Ordner navigieren">
                    <td style="width:28px"><span class="radar-rank-badge">${idx + 1}</span></td>
                    <td>
                        <div>📁 <strong>${esc(f.name)}</strong></div>
                        <div class="muted small">${esc(f.path)}</div>
                    </td>
                    <td style="text-align:right;white-space:nowrap">
                        <strong>${formatBytes(f.bytes)}</strong>
                        <div class="muted small">${f.percent}%</div>
                    </td>
                </tr>
            `).join('');

            const fileRows = largestFiles.map((fl, idx) => `
                <tr style="cursor:pointer" data-radar-file="${fl.id}" title="Datei öffnen / Vorschau">
                    <td style="width:28px"><span class="radar-rank-badge">${idx + 1}</span></td>
                    <td>
                        <div>${fileIcon(fl)} <strong>${esc(fl.name)}</strong></div>
                        <div class="muted small">in ${esc(fl.folder_name)}</div>
                    </td>
                    <td style="text-align:right;white-space:nowrap">
                        <strong>${formatBytes(fl.size_bytes)}</strong>
                    </td>
                </tr>
            `).join('');

            contEl.innerHTML = `
                <!-- Total Header -->
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;padding:0.6rem 0.85rem;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px">
                    <div>
                        <div class="muted small">Gesamter belegter Speicher:</div>
                        <div style="font-size:1.4rem;font-weight:700;color:var(--primary)">${formatBytes(totalBytes)}</div>
                    </div>
                    <div style="text-align:right" class="muted small">
                        <div><strong>${data.total_files.toLocaleString('de-DE')}</strong> Dateien</div>
                        <div><strong>${data.total_folders.toLocaleString('de-DE')}</strong> Ordner</div>
                    </div>
                </div>

                <!-- Storage Meter Bar -->
                <div class="storage-meter">${meterSegments || '<div class="storage-segment" style="width:100%;background:#6b7280"></div>'}</div>

                <!-- Legend -->
                <div class="radar-legend">${legendHtml}</div>

                <!-- Split Cards: Largest Folders & Largest Files -->
                <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem" class="radar-grid-wrap">
                    <!-- Folders Card -->
                    <div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg-card)">
                        <div style="padding:0.45rem 0.75rem;background:var(--bg-secondary);border-bottom:1px solid var(--border);font-size:0.8rem;font-weight:600;display:flex;justify-content:space-between">
                            <span>📁 Größte Ordner</span>
                            <span class="muted small">Klick = Öffnen</span>
                        </div>
                        <div style="max-height:260px;overflow-y:auto">
                            <table class="batch-rename-table">
                                <tbody>${folderRows || '<tr><td colspan="3" class="muted small" style="text-align:center;padding:1rem">Keine Ordner vorhanden.</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>

                    <!-- Files Card -->
                    <div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;background:var(--bg-card)">
                        <div style="padding:0.45rem 0.75rem;background:var(--bg-secondary);border-bottom:1px solid var(--border);font-size:0.8rem;font-weight:600;display:flex;justify-content:space-between">
                            <span>📄 Größte Dateien</span>
                            <span class="muted small">Klick = Vorschau</span>
                        </div>
                        <div style="max-height:260px;overflow-y:auto">
                            <table class="batch-rename-table">
                                <tbody>${fileRows || '<tr><td colspan="3" class="muted small" style="text-align:center;padding:1rem">Keine Dateien vorhanden.</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>
                </div>
            `;

            $$('[data-radar-folder]', contEl).forEach((row) => {
                row.addEventListener('click', () => {
                    const fid = Number(row.dataset.radarFolder);
                    closeModal();
                    state.view = 'files';
                    state.currentFolderId = fid;
                    state.search = '';
                    $('#search-input').value = '';
                    setActiveNavView('files');
                    loadCurrentView();
                });
            });

            $$('[data-radar-file]', contEl).forEach((row) => {
                row.addEventListener('click', () => {
                    const flId = Number(row.dataset.radarFile);
                    const flObj = largestFiles.find((f) => f.id === flId);
                    if (flObj) {
                        closeModal();
                        openFileModal(flObj);
                    }
                });
            });

        } catch (err) {
            toast(`Fehler beim Laden des Radars: ${err.message}`, 'error');
            closeModal();
        }
    }

    // EXIF & GPS Metadata Viewer & Privacy Sanitizer
    async function openExifModal(file) {
        openModal(`🧭 EXIF & Metadaten: ${esc(file.name)}`, `
            <div id="exif-modal-content">
                <div style="text-align:center;padding:2rem">
                    <span class="spinner"></span> Lese Metadaten…
                </div>
            </div>
        `);

        try {
            const res = await apiGet({ action: 'get_exif', id: file.id });
            const contentEl = $('#exif-modal-content');
            if (!contentEl) return;

            const data = res.data;
            if (!data || !data.has_exif) {
                contentEl.innerHTML = `
                    <div style="text-align:center;padding:2rem;color:var(--text-muted)">
                        <div style="font-size:2.5rem;margin-bottom:0.75rem">📷</div>
                        <p style="font-weight:600;margin-bottom:0.35rem">Keine EXIF-Metadaten vorhanden</p>
                        <p class="small">Dieses Bild enthält keine Kamera- oder Standortdaten (möglicherweise bereits bereinigt oder Screenshots/Webgrafiken).</p>
                    </div>
                `;
                return;
            }

            const tags = data.all_tags || {};
            let rowsHtml = '';
            for (const [k, v] of Object.entries(tags)) {
                if (v !== null && v !== undefined && v !== '') {
                    rowsHtml += `<tr><td>${esc(k)}</td><td>${esc(String(v))}</td></tr>`;
                }
            }

            let gpsHtml = '';
            if (data.gps) {
                gpsHtml = `
                    <tr>
                        <td>GPS-Standort</td>
                        <td>
                            <span style="font-family:monospace">${esc(String(data.gps.latitude))}, ${esc(String(data.gps.longitude))}</span>
                            <a href="${esc(data.gps.maps_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-outline btn-xs" style="margin-left:0.5rem;text-decoration:none">
                                🗺️ Auf Karte anzeigen
                            </a>
                        </td>
                    </tr>
                `;
            }

            contentEl.innerHTML = `
                <table class="exif-table">
                    <tbody>
                        ${rowsHtml}
                        ${gpsHtml}
                    </tbody>
                </table>
                <div style="margin-top:1.5rem;padding-top:1rem;border-top:1px solid var(--border)">
                    <div style="font-weight:600;margin-bottom:0.25rem">🛡️ Privacy-Filter / Metadaten bereinigen</div>
                    <div class="muted small" style="margin-bottom:0.75rem">
                        Entfernt alle Kamera-Tags, Zeitstempel und GPS-Koordinaten für maximale Privatsphäre.
                    </div>
                    <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
                        <button type="button" class="btn btn-secondary btn-sm" id="btn-exif-clean-copy">
                            📄 Als bereinigte Kopie speichern
                        </button>
                        ${!file.is_locked ? `
                        <button type="button" class="btn btn-primary btn-sm" id="btn-exif-clean-replace">
                            ✨ Original bereinigen
                        </button>
                        ` : ''}
                    </div>
                </div>
            `;

            const doStrip = async (replace) => {
                try {
                    contentEl.innerHTML = `<div style="text-align:center;padding:2rem"><span class="spinner"></span> Bereinige Metadaten…</div>`;
                    const stripRes = await apiPost('strip_exif', { id: file.id, replace: replace });
                    toast(replace ? 'Metadaten erfolgreich aus dem Original entfernt.' : `Bereinigte Kopie „${stripRes.result.name}“ erstellt.`);
                    closeModal();
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                    closeModal();
                }
            };

            $('#btn-exif-clean-copy')?.addEventListener('click', () => doStrip(false));
            $('#btn-exif-clean-replace')?.addEventListener('click', () => doStrip(true));
        } catch (err) {
            toast(`Fehler beim Lesen der Metadaten: ${err.message}`, 'error');
            closeModal();
        }
    }

    // Voice Memo Recorder Modal
    function openVoiceMemoModal() {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            toast('Mikrofon-Aufnahme wird von diesem Browser nicht unterstützt oder ist blockiert.', 'error');
            return;
        }

        const now = new Date();
        const dateStr = now.toISOString().slice(0, 10);
        const timeStr = `${String(now.getHours()).padStart(2, '0')}-${String(now.getMinutes()).padStart(2, '0')}`;
        const defaultName = `Sprachnotiz_${dateStr}_${timeStr}.webm`;

        openModal('🎙️ Sprachnotiz aufnehmen', `
            <div style="text-align:center;padding:1rem 0 1.5rem">
                <div class="voice-recorder-wrap" style="display:flex;flex-direction:column;align-items:center;gap:1rem">
                    <button type="button" class="record-pulse-btn" id="btn-record-toggle" title="Aufnahme starten">
                        🎙️
                    </button>
                    <div style="font-size:1.5rem;font-weight:700;font-variant-numeric:tabular-nums;color:var(--text-main)" id="record-timer">
                        00:00
                    </div>
                    <div class="muted small" id="record-status">Klicken Sie auf das Mikrofon, um die Aufnahme zu starten.</div>
                </div>

                <audio id="record-audio-preview" controls class="hidden" style="width:100%;max-width:360px;margin:1.25rem auto 0"></audio>

                <div style="margin-top:0.85rem;text-align:left">
                    <label style="display:flex;align-items:center;gap:0.4rem;font-size:0.82rem;font-weight:600;cursor:pointer">
                        <input type="checkbox" id="chk-live-transcribe" checked>
                        <span>🗣️ Gesprochenen Text live mitschreiben (Transkription)</span>
                    </label>
                    <textarea id="record-transcript-box" class="input hidden" style="width:100%;height:65px;font-size:0.82rem;margin-top:0.35rem;line-height:1.4" placeholder="Live-Transkription…"></textarea>
                </div>

                <div style="margin-top:1.25rem;text-align:left">
                    <label style="font-size:0.85rem;font-weight:600;display:block;margin-bottom:0.35rem">Dateiname</label>
                    <input type="text" class="input" id="record-filename" value="${esc(defaultName)}" style="width:100%">
                </div>

                <div style="margin-top:1.25rem;display:flex;justify-content:flex-end;gap:0.5rem">
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-record-cancel">Abbrechen</button>
                    <button type="button" class="btn btn-primary btn-sm" id="btn-record-save" disabled>💾 Sprachnotiz speichern</button>
                </div>
            </div>
        `);

        let mediaRecorder = null;
        let audioChunks = [];
        let audioBlob = null;
        let timerInterval = null;
        let secondsElapsed = 0;
        let isRecording = false;

        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        let recognition = null;
        let liveTranscript = '';
        if (SpeechRec) {
            try {
                recognition = new SpeechRec();
                recognition.continuous = true;
                recognition.interimResults = true;
                recognition.lang = 'de-DE';
                recognition.onresult = (event) => {
                    let interim = '';
                    for (let i = event.resultIndex; i < event.results.length; ++i) {
                        if (event.results[i].isFinal) {
                            liveTranscript += event.results[i][0].transcript + ' ';
                        } else {
                            interim += event.results[i][0].transcript;
                        }
                    }
                    const box = $('#record-transcript-box');
                    if (box) {
                        box.value = (liveTranscript + interim).trim();
                        box.classList.remove('hidden');
                    }
                };
            } catch (_) {}
        }

        const btnToggle = $('#btn-record-toggle');
        const timerEl = $('#record-timer');
        const statusEl = $('#record-status');
        const audioPreview = $('#record-audio-preview');
        const btnSave = $('#btn-record-save');
        const btnCancel = $('#btn-record-cancel');
        const nameInput = $('#record-filename');

        function formatTime(sec) {
            const m = Math.floor(sec / 60).toString().padStart(2, '0');
            const s = (sec % 60).toString().padStart(2, '0');
            return `${m}:${s}`;
        }

        function stopTracks() {
            if (timerInterval) {
                clearInterval(timerInterval);
                timerInterval = null;
            }
            if (activeVoiceStream) {
                activeVoiceStream.getTracks().forEach((t) => t.stop());
                activeVoiceStream = null;
            }
            if (recognition) {
                try { recognition.stop(); } catch (_) {}
            }
        }

        async function startRecording() {
            try {
                activeVoiceStream = await navigator.mediaDevices.getUserMedia({ audio: true });
                let mimeType = 'audio/webm;codecs=opus';
                if (!window.MediaRecorder || !MediaRecorder.isTypeSupported(mimeType)) {
                    mimeType = (window.MediaRecorder && MediaRecorder.isTypeSupported('audio/webm')) ? 'audio/webm' : '';
                }
                mediaRecorder = mimeType ? new MediaRecorder(activeVoiceStream, { mimeType }) : new MediaRecorder(activeVoiceStream);
                audioChunks = [];

                mediaRecorder.ondataavailable = (e) => {
                    if (e.data && e.data.size > 0) audioChunks.push(e.data);
                };

                mediaRecorder.onstop = () => {
                    audioBlob = new Blob(audioChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
                    const url = URL.createObjectURL(audioBlob);
                    audioPreview.src = url;
                    audioPreview.classList.remove('hidden');
                    btnSave.disabled = false;
                    statusEl.textContent = 'Aufnahme beendet. Sie können die Notiz jetzt anhören und speichern.';
                };

                mediaRecorder.start(250);
                isRecording = true;

                if (recognition && $('#chk-live-transcribe')?.checked) {
                    liveTranscript = '';
                    const box = $('#record-transcript-box');
                    if (box) {
                        box.value = '';
                        box.classList.remove('hidden');
                    }
                    try { recognition.start(); } catch (_) {}
                }

                btnToggle.classList.add('recording');
                btnToggle.textContent = '⏹️';
                btnToggle.title = 'Aufnahme beenden';
                statusEl.textContent = 'Aufnahme läuft…';
                secondsElapsed = 0;
                timerEl.textContent = '00:00';
                timerInterval = setInterval(() => {
                    secondsElapsed++;
                    timerEl.textContent = formatTime(secondsElapsed);
                }, 1000);
            } catch (err) {
                toast(`Mikrofon-Zugriff verweigert oder nicht verfügbar: ${err.message}`, 'error');
            }
        }

        function stopRecording() {
            if (mediaRecorder && mediaRecorder.state !== 'inactive') {
                mediaRecorder.stop();
            }
            stopTracks();
            isRecording = false;
            btnToggle.classList.remove('recording');
            btnToggle.textContent = '🎙️';
            btnToggle.title = 'Neue Aufnahme starten';
        }

        btnToggle?.addEventListener('click', () => {
            if (isRecording) {
                stopRecording();
            } else {
                startRecording();
            }
        });

        btnSave?.addEventListener('click', async () => {
            if (!audioBlob) return;
            const filename = (nameInput.value || 'Sprachnotiz.webm').trim();
            stopTracks();
            try {
                btnSave.disabled = true;
                btnSave.textContent = 'Wird gespeichert…';
                const fileObj = new File([audioBlob], filename, { type: audioBlob.type || 'audio/webm' });

                const transcript = $('#record-transcript-box')?.value.trim();
                const saveTranscript = $('#chk-live-transcribe')?.checked && transcript;
                const entriesToUpload = [{ file: fileObj, relativePath: '' }];

                if (saveTranscript) {
                    const dotIdx = filename.lastIndexOf('.');
                    const baseName = dotIdx !== -1 ? filename.slice(0, dotIdx) : filename;
                    const txtName = `${baseName}_transkript.txt`;
                    const txtObj = new File([new Blob([transcript], { type: 'text/plain;charset=utf-8' })], txtName, { type: 'text/plain' });
                    entriesToUpload.push({ file: txtObj, relativePath: '' });
                }

                closeModal();
                await uploadFileEntries(entriesToUpload, state.currentFolderId);
                toast(saveTranscript ? `Sprachnotiz und Transkript gespeichert.` : `Sprachnotiz „${filename}“ erfolgreich gespeichert.`);
            } catch (err) {
                toast(`Fehler beim Speichern der Sprachnotiz: ${err.message}`, 'error');
            }
        });

        btnCancel?.addEventListener('click', () => {
            stopTracks();
            closeModal();
        });
    }

    // PDF Digital Signature Workspace Modal
    async function openPdfSignModal(file) {
        openModal(`✍️ PDF digital signieren: ${esc(file.name)}`, `
            <div id="pdf-sign-container">
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:0.5rem;padding:0.5rem 0.75rem;background:var(--bg-secondary);border:1px solid var(--border);border-radius:8px;margin-bottom:0.75rem">
                    <div style="display:flex;align-items:center;gap:0.4rem">
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-pdf-sig-prev" title="Vorherige Seite">◀</button>
                        <span class="small" style="font-weight:600">Seite <span id="pdf-sig-cur-page">1</span> von <span id="pdf-sig-total-pages">1</span></span>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-pdf-sig-next" title="Nächste Seite">▶</button>
                    </div>
                    <div class="muted small">
                        1. Signatur zeichnen · 2. Signaturfeld an die richtige Stelle ziehen · 3. Speichern
                    </div>
                </div>

                <div style="display:grid;grid-template-columns:1fr 320px;gap:1rem;align-items:start;" class="pdf-sign-layout">
                    <!-- PDF Page Preview Viewport -->
                    <div style="background:var(--bg-card);border:1px solid var(--border);border-radius:8px;padding:0.5rem;display:flex;justify-content:center;overflow:auto;max-height:55vh;">
                        <div id="pdf-sign-viewport" style="position:relative;display:inline-block;box-shadow:0 2px 8px rgba(0,0,0,0.15);background:#fff;user-select:none;">
                            <canvas id="pdf-sign-canvas" style="display:block;max-width:100%;height:auto;"></canvas>
                            <div id="pdf-sig-draggable" class="signature-drag-box hidden" style="position:absolute;left:20px;top:20px;width:160px;height:60px;border:2px dashed #2563eb;background:rgba(37,99,235,0.1);cursor:move;touch-action:none;display:flex;align-items:center;justify-content:center;z-index:10;">
                                <img id="pdf-sig-preview-img" style="max-width:100%;max-height:100%;pointer-events:none;" alt="Unterschrift">
                                <div style="position:absolute;bottom:-18px;left:50%;transform:translateX(-50%);font-size:10px;color:#2563eb;font-weight:700;white-space:nowrap;background:rgba(255,255,255,0.9);padding:1px 4px;border-radius:3px;">✥ Platzieren</div>
                            </div>
                        </div>
                    </div>

                    <!-- Signature Pad Controls -->
                    <div style="display:flex;flex-direction:column;gap:0.75rem">
                        <div>
                            <label style="font-size:0.85rem;font-weight:600;display:block;margin-bottom:0.35rem">Unterschrift zeichnen</label>
                            <div style="border:1px solid var(--border);border-radius:6px;background:#ffffff;overflow:hidden;box-shadow:inset 0 1px 3px rgba(0,0,0,0.05);">
                                <canvas id="pdf-pad-canvas" width="320" height="130" style="display:block;width:100%;height:130px;cursor:crosshair;touch-action:none;background:#ffffff;"></canvas>
                            </div>
                        </div>

                        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem">
                            <div style="display:flex;align-items:center;gap:0.35rem">
                                <button type="button" class="btn btn-xs btn-outline" id="btn-sig-color-navy" style="font-weight:600;color:#0f172a">Dunkelblau</button>
                                <button type="button" class="btn btn-xs btn-ghost" id="btn-sig-color-black" style="font-weight:600;color:#000000">Schwarz</button>
                            </div>
                            <button type="button" class="btn btn-ghost btn-xs text-danger" id="btn-sig-clear">🧹 Löschen</button>
                        </div>

                        <div style="font-size:0.85rem">
                            <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer">
                                <input type="checkbox" id="chk-sig-add-date" checked>
                                <span>Datum automatisch einfügen</span>
                            </label>
                        </div>

                        <div style="margin-top:auto;padding-top:1rem;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:0.5rem">
                            <button type="button" class="btn btn-primary" id="btn-pdf-sig-save" disabled>
                                ✍️ Signierte PDF speichern
                            </button>
                            <button type="button" class="btn btn-secondary btn-sm" id="btn-pdf-sig-cancel">
                                Abbrechen
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        `, true);

        let pdfDoc = null;
        let pdfArrayBuffer = null;
        let currentPdfPage = 1;
        let totalPdfPages = 1;

        // Signature Pad Drawing Logic
        const padCanvas = $('#pdf-pad-canvas');
        if (!padCanvas) return;
        const padCtx = padCanvas.getContext('2d');
        let isDrawing = false;
        let hasDrawn = false;
        let strokeColor = '#0f172a';

        padCtx.lineWidth = 2.5;
        padCtx.lineCap = 'round';
        padCtx.lineJoin = 'round';
        padCtx.strokeStyle = strokeColor;

        function getPadPos(e) {
            const rect = padCanvas.getBoundingClientRect();
            const scaleX = padCanvas.width / rect.width;
            const scaleY = padCanvas.height / rect.height;
            return {
                x: (e.clientX - rect.left) * scaleX,
                y: (e.clientY - rect.top) * scaleY,
            };
        }

        padCanvas.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            padCanvas.setPointerCapture(e.pointerId);
            isDrawing = true;
            const pos = getPadPos(e);
            padCtx.beginPath();
            padCtx.moveTo(pos.x, pos.y);
        });

        padCanvas.addEventListener('pointermove', (e) => {
            if (!isDrawing) return;
            e.preventDefault();
            const pos = getPadPos(e);
            padCtx.lineTo(pos.x, pos.y);
            padCtx.stroke();
            hasDrawn = true;
        });

        function generateSignatureDataUrl() {
            if (!hasDrawn) return null;
            const addDate = $('#chk-sig-add-date')?.checked;
            const offCanvas = document.createElement('canvas');
            const w = padCanvas.width;
            const h = addDate ? padCanvas.height + 25 : padCanvas.height;
            offCanvas.width = w;
            offCanvas.height = h;
            const offCtx = offCanvas.getContext('2d');

            offCtx.drawImage(padCanvas, 0, 0);

            if (addDate) {
                const today = new Date().toLocaleDateString('de-DE');
                offCtx.font = '12px sans-serif';
                offCtx.fillStyle = strokeColor;
                offCtx.fillText(`Datum: ${today}`, 8, padCanvas.height + 18);
            }

            return offCanvas.toDataURL('image/png');
        }

        function updateSignaturePreview() {
            const dataUrl = generateSignatureDataUrl();
            if (!dataUrl) return;
            const dragBox = $('#pdf-sig-draggable');
            const previewImg = $('#pdf-sig-preview-img');
            const btnSave = $('#btn-pdf-sig-save');
            if (dragBox && previewImg) {
                previewImg.src = dataUrl;
                dragBox.classList.remove('hidden');
                if (btnSave) btnSave.disabled = false;
            }
        }

        const finishStroke = (e) => {
            if (!isDrawing) return;
            isDrawing = false;
            try { padCanvas.releasePointerCapture(e.pointerId); } catch (_) {}
            if (hasDrawn) {
                updateSignaturePreview();
            }
        };

        padCanvas.addEventListener('pointerup', finishStroke);
        padCanvas.addEventListener('pointercancel', finishStroke);

        $('#chk-sig-add-date')?.addEventListener('change', () => {
            if (hasDrawn) updateSignaturePreview();
        });

        $('#btn-sig-color-navy')?.addEventListener('click', () => {
            strokeColor = '#0f172a';
            padCtx.strokeStyle = strokeColor;
            $('#btn-sig-color-navy').classList.add('btn-outline');
            $('#btn-sig-color-navy').classList.remove('btn-ghost');
            $('#btn-sig-color-black').classList.remove('btn-outline');
            $('#btn-sig-color-black').classList.add('btn-ghost');
        });

        $('#btn-sig-color-black')?.addEventListener('click', () => {
            strokeColor = '#000000';
            padCtx.strokeStyle = strokeColor;
            $('#btn-sig-color-black').classList.add('btn-outline');
            $('#btn-sig-color-black').classList.remove('btn-ghost');
            $('#btn-sig-color-navy').classList.remove('btn-outline');
            $('#btn-sig-color-navy').classList.add('btn-ghost');
        });

        $('#btn-sig-clear')?.addEventListener('click', () => {
            padCtx.clearRect(0, 0, padCanvas.width, padCanvas.height);
            hasDrawn = false;
            $('#pdf-sig-draggable')?.classList.add('hidden');
            const btnSave = $('#btn-pdf-sig-save');
            if (btnSave) btnSave.disabled = true;
        });

        // Draggable Signature Box in Viewport
        const dragBox = $('#pdf-sig-draggable');
        const viewport = $('#pdf-sign-viewport');
        let isDragging = false;
        let dragStartX = 0, dragStartY = 0;
        let origLeft = 20, origTop = 20;

        dragBox.addEventListener('pointerdown', (e) => {
            e.preventDefault();
            isDragging = true;
            dragBox.setPointerCapture(e.pointerId);
            dragStartX = e.clientX;
            dragStartY = e.clientY;
            origLeft = dragBox.offsetLeft;
            origTop = dragBox.offsetTop;
        });

        dragBox.addEventListener('pointermove', (e) => {
            if (!isDragging) return;
            e.preventDefault();
            const dx = e.clientX - dragStartX;
            const dy = e.clientY - dragStartY;

            const maxLeft = Math.max(0, viewport.clientWidth - dragBox.offsetWidth);
            const maxTop = Math.max(0, viewport.clientHeight - dragBox.offsetHeight);

            const newLeft = Math.max(0, Math.min(maxLeft, origLeft + dx));
            const newTop = Math.max(0, Math.min(maxTop, origTop + dy));

            dragBox.style.left = `${newLeft}px`;
            dragBox.style.top = `${newTop}px`;
        });

        const stopDrag = (e) => {
            if (!isDragging) return;
            isDragging = false;
            try { dragBox.releasePointerCapture(e.pointerId); } catch (_) {}
        };

        dragBox.addEventListener('pointerup', stopDrag);
        dragBox.addEventListener('pointercancel', stopDrag);

        // Load PDF & Render Pages
        async function renderPage(pageNum) {
            if (!pdfDoc) return;
            const page = await pdfDoc.getPage(pageNum);
            const initialVp = page.getViewport({ scale: 1.0 });
            const scale = Math.min(650 / initialVp.width, 1.5);
            const scaledVp = page.getViewport({ scale });

            const pdfCanvas = $('#pdf-sign-canvas');
            if (!pdfCanvas) return;
            const pdfCtx = pdfCanvas.getContext('2d');
            if (!pdfCtx) return;
            pdfCanvas.width = scaledVp.width;
            pdfCanvas.height = scaledVp.height;

            await page.render({
                canvasContext: pdfCtx,
                viewport: scaledVp,
            }).promise;

            $('#pdf-sig-cur-page').textContent = pageNum;
            $('#pdf-sig-total-pages').textContent = totalPdfPages;
            $('#btn-pdf-sig-prev').disabled = pageNum <= 1;
            $('#btn-pdf-sig-next').disabled = pageNum >= totalPdfPages;
        }

        try {
            const pdfjsLib = await ensurePdfJs();
            const resp = await fetch(`api.php?action=download&id=${file.id}`);
            if (!resp.ok) throw new Error(`Download fehlgeschlagen (${resp.status})`);
            pdfArrayBuffer = await resp.arrayBuffer();

            const loadingTask = pdfjsLib.getDocument({ data: pdfArrayBuffer.slice(0) });
            pdfDoc = await loadingTask.promise;
            totalPdfPages = pdfDoc.numPages;
            currentPdfPage = 1;
            await renderPage(1);
        } catch (err) {
            toast(`Fehler beim Laden des PDF-Dokuments: ${err.message}`, 'error');
            closeModal();
            return;
        }

        $('#btn-pdf-sig-prev')?.addEventListener('click', async () => {
            if (currentPdfPage > 1) {
                currentPdfPage--;
                await renderPage(currentPdfPage);
            }
        });

        $('#btn-pdf-sig-next')?.addEventListener('click', async () => {
            if (currentPdfPage < totalPdfPages) {
                currentPdfPage++;
                await renderPage(currentPdfPage);
            }
        });

        $('#btn-pdf-sig-cancel')?.addEventListener('click', () => closeModal());

        // Save Signed PDF using PDF-lib
        $('#btn-pdf-sig-save')?.addEventListener('click', async () => {
            const dataUrl = generateSignatureDataUrl();
            if (!dataUrl || !pdfArrayBuffer) return;

            const btnSave = $('#btn-pdf-sig-save');
            btnSave.disabled = true;
            btnSave.textContent = 'Signiere Dokument…';

            try {
                const PDFLib = await ensurePdfLib();
                const pdfDocLib = await PDFLib.PDFDocument.load(pdfArrayBuffer);

                const pages = pdfDocLib.getPages();
                const targetPage = pages[currentPdfPage - 1];
                const { width: pWidth, height: pHeight } = targetPage.getSize();

                const pdfCanvas = $('#pdf-sign-canvas');
                const cWidth = pdfCanvas.clientWidth || pdfCanvas.width;
                const cHeight = pdfCanvas.clientHeight || pdfCanvas.height;

                const normX = dragBox.offsetLeft / cWidth;
                const normY = dragBox.offsetTop / cHeight;
                const normW = dragBox.offsetWidth / cWidth;
                const normH = dragBox.offsetHeight / cHeight;

                const sigPdfX = normX * pWidth;
                const sigPdfW = normW * pWidth;
                const sigPdfH = normH * pHeight;
                // PDF coordinate system origin is at the bottom-left!
                const sigPdfY = pHeight - (normY * pHeight) - sigPdfH;

                const pngImage = await pdfDocLib.embedPng(dataUrl);
                targetPage.drawImage(pngImage, {
                    x: sigPdfX,
                    y: sigPdfY,
                    width: sigPdfW,
                    height: sigPdfH,
                });

                const savedBytes = await pdfDocLib.save();
                const dotIdx = file.name.lastIndexOf('.');
                const baseName = dotIdx !== -1 ? file.name.slice(0, dotIdx) : file.name;
                const signedFileName = `${baseName}_signiert.pdf`;

                const signedFile = new File([savedBytes], signedFileName, { type: 'application/pdf' });
                closeModal();
                await uploadFileEntries([{ file: signedFile, relativePath: '' }], state.currentFolderId);
                toast(`Signiertes Dokument „${signedFileName}“ erfolgreich gespeichert.`);
            } catch (err) {
                toast(`Fehler beim Signieren: ${err.message}`, 'error');
                btnSave.disabled = false;
                btnSave.textContent = '✍️ Signierte PDF speichern';
            }
        });
    }

    // Markdown To HTML Parser for Folder README & Previews
    function renderMarkdownToHtml(md) {
        if (!md) return '';
        let html = esc(md);
        html = html.replace(/```([\s\S]*?)```/g, (m, p) => `<pre><code>${p.trim()}</code></pre>`);
        html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
        html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
        html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
        html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');
        html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
        html = html.replace(/\[ \]/g, '⬜');
        html = html.replace(/\[x\]/gi, '✅');
        html = html.replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
        html = html.replace(/^\s*[-*]\s+(.*$)/gim, '<li>$1</li>');
        html = html.replace(/(<li>[\s\S]*?<\/li>)/gim, '<ul>$1</ul>');
        html = html.replace(/<\/ul>\s*<ul>/gim, '');
        html = html.replace(/\n\n/g, '<br><br>');
        return html;
    }

    // Check & Render Folder README Banner
    async function checkAndRenderFolderReadme(files) {
        const box = $('#folder-readme-box');
        if (!box) return;

        if (state.view !== 'files') {
            box.classList.add('hidden');
            box.innerHTML = '';
            return;
        }

        const readmeFile = (files || []).find((f) => !f.is_locked_alias && (/^readme\.(md|txt)$/i.test(f.name) || f.name.toLowerCase() === 'notes.txt'));
        if (!readmeFile) {
            box.classList.add('hidden');
            box.innerHTML = '';
            return;
        }

        try {
            const res = await apiGet({ action: 'read_text', id: readmeFile.id });
            const isCollapsed = sessionStorage.getItem(`readme_collapsed_${readmeFile.id}`) === '1';

            box.innerHTML = `
                <div class="folder-readme-header">
                    <div class="folder-readme-title">
                        <span>📑</span>
                        <strong>${esc(readmeFile.name)}</strong>
                    </div>
                    <div style="display:flex;align-items:center;gap:0.35rem">
                        ${['owner', 'write'].includes(state.permission) ? `<button type="button" class="btn btn-ghost btn-xs" id="btn-readme-edit" title="README bearbeiten">✏️ Bearbeiten</button>` : ''}
                        <button type="button" class="btn btn-ghost btn-xs" id="btn-readme-toggle" title="Ausklappen / Zuklappen">${isCollapsed ? '▲' : '▼'}</button>
                    </div>
                </div>
                <div class="folder-readme-content ${isCollapsed ? 'collapsed' : ''}" id="folder-readme-content">
                    ${renderMarkdownToHtml(res.content || '')}
                </div>
            `;
            box.classList.remove('hidden');

            $('#btn-readme-toggle')?.addEventListener('click', () => {
                const cont = $('#folder-readme-content');
                const btn = $('#btn-readme-toggle');
                if (!cont || !btn) return;
                const nowCollapsed = cont.classList.toggle('collapsed');
                btn.textContent = nowCollapsed ? '▲' : '▼';
                sessionStorage.setItem(`readme_collapsed_${readmeFile.id}`, nowCollapsed ? '1' : '0');
            });

            $('#btn-readme-edit')?.addEventListener('click', () => {
                openTextEditorModal(readmeFile.id, readmeFile.name, res.content || '', !['owner', 'write'].includes(state.permission));
            });
        } catch (_) {
            box.classList.add('hidden');
        }
    }

    // Pinned Items Bar
    function renderPinnedBar(pinnedItems) {
        const bar = $('#pinned-bar');
        if (!bar) return;

        if (!pinnedItems || pinnedItems.length === 0 || state.view === 'trash') {
            bar.classList.add('hidden');
            bar.innerHTML = '';
            return;
        }

        let html = `<div class="pinned-bar-label">📌 Angeheftet:</div>`;
        pinnedItems.forEach((item) => {
            const icon = item.type === 'folder' ? '📁' : '📄';
            html += `
                <div class="pinned-chip" data-pin-type="${item.type}" data-pin-id="${item.id}" title="${esc(item.name)} (Klick zum Öffnen)">
                    <span>${icon}</span>
                    <span class="pinned-chip-name">${esc(item.name)}</span>
                    <button type="button" class="pinned-chip-remove" data-unpin-type="${item.type}" data-unpin-id="${item.id}" title="Lösen">×</button>
                </div>
            `;
        });

        bar.innerHTML = html;
        bar.classList.remove('hidden');

        $$('.pinned-chip', bar).forEach((chip) => {
            chip.addEventListener('click', async (e) => {
                if (e.target.classList.contains('pinned-chip-remove')) return;
                const type = chip.dataset.pinType;
                const id = Number(chip.dataset.pinId);
                if (type === 'folder') {
                    state.view = 'files';
                    state.currentFolderId = id;
                    state.search = '';
                    $('#search-input').value = '';
                    setActiveNavView('files');
                    loadCurrentView();
                } else {
                    let fl = (state.files || []).find((f) => f.id === id);
                    if (!fl) {
                        fl = { id: id, name: chip.querySelector('.pinned-chip-name')?.textContent || 'Datei' };
                    }
                    openFileModal(fl);
                }
            });
        });

        $$('.pinned-chip-remove', bar).forEach((btn) => {
            btn.addEventListener('click', async (e) => {
                e.stopPropagation();
                const type = btn.dataset.unpinType;
                const id = Number(btn.dataset.unpinId);
                try {
                    await apiPost('toggle_pin', { type, id });
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });
    }

    // Document Templates Modal
    function openTemplatesModal() {
        const predefined = [
            {
                id: 'meeting',
                icon: '📝',
                title: 'Meeting-Notizen',
                desc: 'Agenda, Teilnehmer, Beschlüsse',
                filename: `Meeting_${new Date().toISOString().slice(0, 10)}.md`,
                content: `# Meeting-Notizen\n**Datum:** ${new Date().toLocaleDateString('de-DE')}\n**Teilnehmer:** \n\n## Agenda\n- Punkt 1\n- Punkt 2\n\n## Beschlüsse & Aufgaben\n- [ ] Aufgabe 1 (@Person)\n- [ ] Aufgabe 2\n`,
            },
            {
                id: 'invoice',
                icon: '🧾',
                title: 'Rechnungsvorlage',
                desc: 'Posten, Beträge, Zahlungsziel',
                filename: `Rechnung_${new Date().getFullYear()}-001.md`,
                content: `# RECHNUNG\n**Rechnungs-Nr.:** RE-${new Date().getFullYear()}-001\n**Datum:** ${new Date().toLocaleDateString('de-DE')}\n**Fällig bis:** 14 Tage\n\n**Empfänger:**\nFirma / Name\nStraße 1\n12345 Stadt\n\n| Pos. | Beschreibung | Menge | Einzelpreis | Gesamt |\n|---|---|---|---|---|\n| 1 | Beratung / Dienstleistung | 1 | 150,00 € | 150,00 € |\n\n**Gesamtbetrag (netto):** 150,00 €\n`,
            },
            {
                id: 'project',
                icon: '🚀',
                title: 'Projekt-Plan & Meilensteine',
                desc: 'Ziele, Phasen, Meilensteine',
                filename: 'Projektplan.md',
                content: `# Projekt: [Projektname]\n**Startdatum:** ${new Date().toLocaleDateString('de-DE')}\n**Status:** In Vorbereitung\n\n## Ziele\n1. Hauptziel definieren\n\n## Meilensteine\n- [ ] Phase 1: Konzeption & Planung\n- [ ] Phase 2: Umsetzung\n- [ ] Phase 3: Testing & Qualitätssicherung\n- [ ] Phase 4: Release & Rollout\n`,
            },
            {
                id: 'todo',
                icon: '📋',
                title: 'Wochenplan & To-Do',
                desc: 'Prioritäten, Aufgabenliste',
                filename: 'Wochenplan.md',
                content: `# Wochenplan KW ${Math.ceil((new Date() - new Date(new Date().getFullYear(), 0, 1)) / 86400000 / 7)}\n\n## Höchste Priorität (Must-Do)\n- [ ] \n\n## Laufende Aufgaben\n- [ ] \n\n## Für später\n- [ ] \n`,
            },
            {
                id: 'env',
                icon: '⚙️',
                title: 'Konfiguration (.env)',
                desc: 'Umgebungsvariablen-Vorlage',
                filename: '.env.example',
                content: `# Environment Configuration\nAPP_NAME=PureCloud\nAPP_ENV=production\nAPP_DEBUG=false\nAPP_URL=https://cloud.example.com\n\nDB_CONNECTION=sqlite\nAPI_KEY=\n`,
            },
            {
                id: 'html',
                icon: '🌐',
                title: 'HTML5 Starterseite',
                desc: 'Moderne HTML5 Boilerplate',
                filename: 'index.html',
                content: `<!DOCTYPE html>\n<html lang="de">\n<head>\n    <meta charset="UTF-8">\n    <meta name="viewport" content="width=device-width, initial-scale=1.0">\n    <title>Meine Webseite</title>\n</head>\n<body>\n    <h1>Willkommen!</h1>\n    <p>Erstellt mit PureCloud Dokument-Vorlagen.</p>\n</body>\n</html>\n`,
            },
        ];

        let custom = [];
        try {
            custom = JSON.parse(localStorage.getItem('purecloud_custom_templates') || '[]');
        } catch (_) {}

        const allTemplates = [...predefined, ...custom];
        let selectedTpl = allTemplates[0];

        const renderTplGrid = () => {
            return allTemplates.map((t) => `
                <div class="template-card ${t.id === selectedTpl.id ? 'active' : ''}" data-tpl-id="${t.id}">
                    <div class="template-card-icon">${t.icon || '📄'}</div>
                    <div class="template-card-title">${esc(t.title)}</div>
                    <div class="template-card-desc">${esc(t.desc || '')}</div>
                </div>
            `).join('');
        };

        openModal('📄 Neues Dokument aus Vorlage erstellen', `
            <div style="display:flex;flex-direction:column;gap:1rem">
                <div class="template-grid" id="tpl-grid">
                    ${renderTplGrid()}
                </div>

                <div class="form-group" style="margin-bottom:0.5rem">
                    <label style="font-weight:600;font-size:0.85rem">Dateiname</label>
                    <input type="text" class="input" id="tpl-filename" value="${esc(selectedTpl.filename)}" required>
                </div>

                <div class="form-group">
                    <label style="font-weight:600;font-size:0.85rem">Vorschau / Inhalt</label>
                    <textarea class="input editor-textarea" id="tpl-content" style="height:150px;font-family:monospace;font-size:0.82rem">${esc(selectedTpl.content)}</textarea>
                </div>

                <div style="display:flex;justify-content:flex-end;gap:0.5rem">
                    <button type="button" class="btn btn-secondary btn-sm" id="btn-tpl-cancel">Abbrechen</button>
                    <button type="button" class="btn btn-primary btn-sm" id="btn-tpl-create">💾 Datei erstellen & öffnen</button>
                </div>
            </div>
        `, true);

        const updateSelection = (t) => {
            selectedTpl = t;
            $$('.template-card').forEach((c) => c.classList.toggle('active', c.dataset.tplId === t.id));
            const fnInp = $('#tpl-filename');
            const contInp = $('#tpl-content');
            if (fnInp) fnInp.value = t.filename;
            if (contInp) contInp.value = t.content;
        };

        $$('.template-card').forEach((card) => {
            card.addEventListener('click', () => {
                const found = allTemplates.find((x) => x.id === card.dataset.tplId);
                if (found) updateSelection(found);
            });
        });

        $('#btn-tpl-cancel')?.addEventListener('click', closeModal);
        $('#btn-tpl-create')?.addEventListener('click', async () => {
            const name = ($('#tpl-filename')?.value || 'Dokument.md').trim();
            const content = $('#tpl-content')?.value || '';
            try {
                closeModal();
                const res = await apiPost('save_text', {
                    folder_id: state.currentFolderId,
                    name: name,
                    content: content,
                });
                toast(`Dokument „${name}“ erfolgreich aus Vorlage erstellt.`);
                loadCurrentView();
                if (res.file_id) {
                    openTextEditorModal(res.file_id, name, content, false);
                }
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    async function saveFileAsTemplate(file) {
        try {
            const res = await apiGet({ action: 'read_text', id: file.id });
            let custom = [];
            try {
                custom = JSON.parse(localStorage.getItem('purecloud_custom_templates') || '[]');
            } catch (_) {}
            custom.push({
                id: 'custom_' + Date.now(),
                icon: '⭐',
                title: file.name,
                desc: 'Eigene benutzerdefinierte Vorlage',
                filename: file.name,
                content: res.content || '',
            });
            localStorage.setItem('purecloud_custom_templates', JSON.stringify(custom));
            toast(`Datei „${file.name}“ als Vorlage gemerkt.`);
        } catch (err) {
            toast(`Fehler beim Speichern der Vorlage: ${err.message}`, 'error');
        }
    }

    // Speech-to-Text Dictation Notepad Modal
    function openSpeechDictationModal(audioFile = null) {
        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRec) {
            toast('Spracherkennung (Web Speech API) wird von diesem Browser nicht unterstützt. Bitte Chrome, Edge oder Safari verwenden.', 'error');
            return;
        }

        const defaultName = `Diktat_${new Date().toISOString().slice(0, 10)}.txt`;

        openModal('🗣️ Sprach-Diktat (Speech-to-Text)', `
            <div style="display:flex;flex-direction:column;gap:1rem">
                ${audioFile ? `
                <div style="padding:0.6rem;background:var(--bg-secondary);border:1px solid var(--border);border-radius:6px;display:flex;align-items:center;gap:0.5rem">
                    <span>🎵</span>
                    <span class="small" style="font-weight:600">${esc(audioFile.name)}</span>
                    <audio controls src="api.php?action=download&id=${audioFile.id}&inline=1" style="height:32px;margin-left:auto"></audio>
                </div>
                ` : ''}

                <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap">
                    <div style="display:flex;align-items:center;gap:0.6rem">
                        <button type="button" class="record-pulse-btn" id="btn-dictate-toggle" title="Diktat starten" style="width:48px;height:48px;font-size:1.3rem">
                            🎙️
                        </button>
                        <div>
                            <div style="font-weight:600;font-size:0.9rem" id="dictate-status">Klicken Sie auf das Mikrofon, um zu diktieren</div>
                            <div class="muted small" id="dictate-sub">Sprache wird in Echtzeit in Text umgewandelt</div>
                        </div>
                    </div>

                    <div style="display:flex;align-items:center;gap:0.35rem">
                        <label class="small muted">Sprache:</label>
                        <select class="input" id="dictate-lang" style="padding:0.25rem 0.5rem;font-size:0.8rem">
                            <option value="de-DE" selected>Deutsch (de-DE)</option>
                            <option value="en-US">English (en-US)</option>
                            <option value="fr-FR">Français (fr-FR)</option>
                            <option value="es-ES">Español (es-ES)</option>
                            <option value="it-IT">Italiano (it-IT)</option>
                        </select>
                    </div>
                </div>

                <div class="form-group">
                    <textarea class="input editor-textarea" id="dictate-textarea" placeholder="Hier erscheint Ihr gesprochener Text…" style="height:180px;font-size:0.95rem;line-height:1.5"></textarea>
                </div>

                <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap">
                    <div style="display:flex;align-items:center;gap:0.5rem">
                        <input type="text" class="input" id="dictate-filename" value="${esc(defaultName)}" style="width:200px">
                    </div>
                    <div style="display:flex;gap:0.5rem">
                        <button type="button" class="btn btn-secondary btn-sm" id="btn-dictate-clear">Text leeren</button>
                        <button type="button" class="btn btn-primary btn-sm" id="btn-dictate-save">💾 Als Textdatei speichern</button>
                    </div>
                </div>
            </div>
        `);

        let isDictating = false;
        let recognition = null;
        let accumulatedText = '';

        const btnToggle = $('#btn-dictate-toggle');
        const statusEl = $('#dictate-status');
        const textarea = $('#dictate-textarea');
        const langSelect = $('#dictate-lang');

        function startDictation() {
            try {
                recognition = new SpeechRec();
                recognition.continuous = true;
                recognition.interimResults = true;
                recognition.lang = langSelect.value || 'de-DE';

                recognition.onstart = () => {
                    isDictating = true;
                    btnToggle.classList.add('recording');
                    btnToggle.textContent = '⏹️';
                    statusEl.textContent = 'Ich höre zu… Bitte sprechen Sie.';
                };

                recognition.onresult = (e) => {
                    let interim = '';
                    for (let i = e.resultIndex; i < e.results.length; ++i) {
                        if (e.results[i].isFinal) {
                            accumulatedText += e.results[i][0].transcript + ' ';
                        } else {
                            interim += e.results[i][0].transcript;
                        }
                    }
                    textarea.value = (accumulatedText + interim).trim();
                };

                recognition.onerror = (e) => {
                    if (e.error !== 'no-speech') {
                        toast(`Spracherkennungs-Fehler: ${e.error}`, 'error');
                    }
                };

                recognition.onend = () => {
                    if (isDictating) {
                        try { recognition.start(); } catch (_) {}
                    } else {
                        btnToggle.classList.remove('recording');
                        btnToggle.textContent = '🎙️';
                        statusEl.textContent = 'Diktat pausiert.';
                    }
                };

                recognition.start();
            } catch (err) {
                toast(`Fehler beim Starten der Spracherkennung: ${err.message}`, 'error');
            }
        }

        function stopDictation() {
            isDictating = false;
            if (recognition) {
                try { recognition.stop(); } catch (_) {}
                recognition = null;
            }
            btnToggle.classList.remove('recording');
            btnToggle.textContent = '🎙️';
            statusEl.textContent = 'Diktat beendet.';
        }

        btnToggle?.addEventListener('click', () => {
            if (isDictating) {
                stopDictation();
            } else {
                startDictation();
            }
        });

        $('#btn-dictate-clear')?.addEventListener('click', () => {
            accumulatedText = '';
            textarea.value = '';
        });

        $('#btn-dictate-save')?.addEventListener('click', async () => {
            const text = textarea.value.trim();
            if (!text) {
                toast('Bitte sprechen Sie zuerst einen Text ein.', 'error');
                return;
            }
            const name = ($('#dictate-filename')?.value || defaultName).trim();
            stopDictation();
            try {
                closeModal();
                await apiPost('save_text', {
                    folder_id: state.currentFolderId,
                    name: name,
                    content: text,
                });
                toast(`Diktat „${name}“ erfolgreich gespeichert.`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // Secure Shredder Modal (3-Pass Forensic Wipe)
    function openShredModal(item) {
        openModal(`💥 Sicher vernichten (Shredder)`, `
            <div style="display:flex;flex-direction:column;gap:1rem;text-align:center;padding:0.5rem 0">
                <div style="font-size:3rem">💥</div>
                <h3 style="margin:0;font-size:1.15rem;font-weight:700">Möchten Sie „${esc(item.name)}“ sicher vernichten?</h3>
                <div class="alert alert-error" style="text-align:left;font-size:0.85rem;line-height:1.5">
                    <strong>⚠️ Warnung vor unwiderruflichem Datenverlust:</strong><br>
                    Diese Aktion löscht nicht nur den Dateieintrag, sondern überschreibt die physikalischen Speicherblöcke auf der Festplatte mehrfach mit Zufallsbytes und binären Nullen (DoD 3-Pass Forensic Wipe). Eine Wiederherstellung ist auch für Datenrettungslabore technisch unmöglich.
                </div>
                <div style="display:flex;justify-content:center;gap:0.75rem;margin-top:0.5rem">
                    <button type="button" class="btn btn-secondary" id="btn-shred-cancel">Abbrechen</button>
                    <button type="button" class="btn btn-danger" id="btn-shred-confirm">💥 Jetzt endgültig vernichten</button>
                </div>
            </div>
        `);

        $('#btn-shred-cancel')?.addEventListener('click', closeModal);
        $('#btn-shred-confirm')?.addEventListener('click', async () => {
            const btn = $('#btn-shred-confirm');
            btn.disabled = true;
            btn.textContent = 'Überschreibe Daten & schreddere…';
            try {
                await apiPost('shred', { type: item.type, id: item.id });
                closeModal();
                toast(`„${item.name}“ wurde sicher vernichtet und physikalisch überschrieben.`);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
                btn.disabled = false;
                btn.textContent = '💥 Jetzt endgültig vernichten';
            }
        });
    }

    // Add To Bundle Modal
    async function openAddToBundleModal(files) {
        if (!files || files.length === 0) return;
        const fileIds = files.map((f) => f.id);

        try {
            const res = await apiGet({ action: 'get_bundles' });
            const bundles = res.bundles || [];

            let optionsHtml = '';
            bundles.forEach((b) => {
                optionsHtml += `<option value="${b.id}">${esc(b.name)} (${b.item_count} Dateien)</option>`;
            });

            openModal(`📦 In Sammelmappe ablegen (${files.length} Datei${files.length > 1 ? 'en' : ''})`, `
                <div style="display:flex;flex-direction:column;gap:1rem">
                    <p class="muted small">
                        Sammelmappen bündeln Dateien aus beliebigen Ordnern für schnellen Zugriff oder gemeinsamen Download, ohne Speicherplatz zu duplizieren.
                    </p>

                    ${bundles.length > 0 ? `
                    <div style="border:1px solid var(--border);border-radius:8px;padding:0.85rem;background:var(--bg-secondary)">
                        <label style="font-weight:600;font-size:0.85rem;display:block;margin-bottom:0.35rem">Zu bestehender Sammelmappe hinzufügen</label>
                        <div style="display:flex;gap:0.5rem">
                            <select class="input" id="sel-existing-bundle" style="flex:1">
                                ${optionsHtml}
                            </select>
                            <button type="button" class="btn btn-primary btn-sm" id="btn-add-existing-bundle">Hinzufügen</button>
                        </div>
                    </div>
                    ` : ''}

                    <div style="border:1px solid var(--border);border-radius:8px;padding:0.85rem;background:var(--bg-secondary)">
                        <label style="font-weight:600;font-size:0.85rem;display:block;margin-bottom:0.35rem">Neue Sammelmappe anlegen</label>
                        <div class="form-group" style="margin-bottom:0.5rem">
                            <input type="text" class="input" id="inp-new-bundle-name" placeholder="Name der Mappe, z. B. Steuererklärung 2026">
                        </div>
                        <div class="form-group" style="margin-bottom:0.75rem">
                            <input type="text" class="input" id="inp-new-bundle-desc" placeholder="Optionale Beschreibung">
                        </div>
                        <button type="button" class="btn btn-primary btn-sm" id="btn-create-new-bundle">Mappe erstellen & Dateien hinzufügen</button>
                    </div>
                </div>
            `);

            $('#btn-add-existing-bundle')?.addEventListener('click', async () => {
                const bId = Number($('#sel-existing-bundle')?.value);
                if (!bId) return;
                try {
                    closeModal();
                    await apiPost('add_to_bundle', { bundle_id: bId, file_ids: fileIds });
                    toast(`${files.length} Datei(en) zur Sammelmappe hinzugefügt.`);
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            $('#btn-create-new-bundle')?.addEventListener('click', async () => {
                const name = ($('#inp-new-bundle-name')?.value || '').trim();
                if (!name) {
                    toast('Bitte vergeben Sie einen Namen für die Sammelmappe.', 'error');
                    return;
                }
                const desc = ($('#inp-new-bundle-desc')?.value || '').trim();
                try {
                    closeModal();
                    await apiPost('create_bundle', { name, description: desc, file_ids: fileIds });
                    toast(`Sammelmappe „${name}“ mit ${files.length} Datei(en) erstellt.`);
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        } catch (err) {
            toast(`Fehler beim Laden der Sammelmappen: ${err.message}`, 'error');
        }
    }

    // Bundles View & Drawer
    async function loadBundlesView() {
        state.view = 'bundles';
        setActiveNavView('bundles');
        $('#pinned-bar')?.classList.add('hidden');
        $('#folder-readme-box')?.classList.add('hidden');
        $('#folder-write-actions')?.classList.add('hidden');
        $('#trash-toolbar')?.classList.add('hidden');

        const breadcrumbsEl = $('#breadcrumbs');
        if (breadcrumbsEl) {
            breadcrumbsEl.innerHTML = `<span class="breadcrumb-item active">📦 Sammelmappen</span>`;
        }

        const container = $('#items-container');
        if (!container) return;
        container.innerHTML = `<div style="text-align:center;padding:2rem"><span class="spinner"></span> Lade Sammelmappen…</div>`;

        try {
            const res = await apiGet({ action: 'get_bundles' });
            const bundles = res.bundles || [];

            if (bundles.length === 0) {
                container.innerHTML = `
                    <div class="empty-state">
                        <div class="empty-icon">📦</div>
                        <h3>Noch keine Sammelmappen angelegt</h3>
                        <p class="muted small">
                            Markieren Sie beliebige Dateien in verschiedenen Ordnern und wählen Sie „In Sammelmappe ablegen“, um eine thematische Sammlung zu erstellen.
                        </p>
                    </div>
                `;
                return;
            }

            let cardsHtml = '';
            bundles.forEach((b) => {
                cardsHtml += `
                    <div class="bundle-card" data-bundle-id="${b.id}">
                        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:0.4rem">
                            <span style="font-size:1.8rem">📦</span>
                            <span class="badge" style="font-size:0.75rem">${b.item_count} Datei${b.item_count == 1 ? '' : 'en'}</span>
                        </div>
                        <div style="font-weight:700;font-size:1rem;margin-bottom:0.25rem">${esc(b.name)}</div>
                        ${b.description ? `<p class="muted small" style="margin-bottom:0.5rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.description)}</p>` : ''}
                        <div class="muted small" style="display:flex;justify-content:space-between;margin-top:0.75rem;padding-top:0.5rem;border-top:1px solid var(--border)">
                            <span>${formatBytes(b.total_bytes || 0)}</span>
                            <span>${esc((b.created_at || '').slice(0, 10))}</span>
                        </div>
                    </div>
                `;
            });

            container.innerHTML = `
                <div style="padding:0.5rem 0">
                    <div class="bundles-grid">${cardsHtml}</div>
                </div>
            `;

            $$('.bundle-card', container).forEach((card) => {
                card.addEventListener('click', () => {
                    const bId = Number(card.dataset.bundleId);
                    openBundleDetailsModal(bId);
                });
            });
        } catch (err) {
            toast(`Fehler beim Laden der Sammelmappen: ${err.message}`, 'error');
        }
    }

    async function openBundleDetailsModal(bundleId) {
        try {
            const res = await apiGet({ action: 'get_bundle', id: bundleId });
            const bundle = res.data.bundle;
            const files = res.data.files || [];

            let rowsHtml = '';
            files.forEach((f) => {
                rowsHtml += `
                    <tr style="border-bottom:1px solid var(--border)">
                        <td style="padding:0.5rem">
                            <span style="cursor:pointer;font-weight:600" data-bundle-open-file="${f.id}">📄 ${esc(f.name)}</span>
                        </td>
                        <td style="padding:0.5rem;text-align:right" class="muted small">${formatBytes(f.size_bytes)}</td>
                        <td style="padding:0.5rem;text-align:right">
                            <button type="button" class="btn btn-ghost btn-xs text-danger" data-bundle-remove-file="${f.id}" title="Aus Mappe entfernen">✕</button>
                        </td>
                    </tr>
                `;
            });

            openModal(`📦 ${esc(bundle.name)}`, `
                <div style="display:flex;flex-direction:column;gap:1rem">
                    ${bundle.description ? `<p class="muted small">${esc(bundle.description)}</p>` : ''}

                    <div style="display:flex;align-items:center;justify-content:space-between;gap:0.5rem;flex-wrap:wrap">
                        <span class="muted small">${files.length} Datei(en) in dieser Mappe</span>
                        <div style="display:flex;gap:0.5rem">
                            ${files.length > 0 ? `
                            <button type="button" class="btn btn-primary btn-sm" id="btn-bundle-download-zip">⬇️ Als ZIP herunterladen</button>
                            ` : ''}
                            <button type="button" class="btn btn-ghost btn-sm text-danger" id="btn-bundle-delete">🗑️ Mappe auflösen</button>
                        </div>
                    </div>

                    <div style="border:1px solid var(--border);border-radius:8px;overflow:hidden;max-height:350px;overflow-y:auto">
                        <table style="width:100%;border-collapse:collapse;font-size:0.88rem">
                            <tbody>
                                ${rowsHtml || '<tr><td colspan="3" style="text-align:center;padding:1.5rem" class="muted">Keine Dateien in dieser Sammelmappe.</td></tr>'}
                            </tbody>
                        </table>
                    </div>
                </div>
            `, true);

            $$('[data-bundle-open-file]').forEach((el) => {
                el.addEventListener('click', () => {
                    const fId = Number(el.dataset.bundleOpenFile);
                    const fileObj = files.find((f) => f.id === fId);
                    if (fileObj) {
                        closeModal();
                        openFileModal(fileObj);
                    }
                });
            });

            $$('[data-bundle-remove-file]').forEach((btn) => {
                btn.addEventListener('click', async () => {
                    const fId = Number(btn.dataset.bundleRemoveFile);
                    try {
                        await apiPost('remove_from_bundle', { bundle_id: bundleId, file_id: fId });
                        toast('Datei aus der Sammelmappe entfernt.');
                        closeModal();
                        openBundleDetailsModal(bundleId);
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

            $('#btn-bundle-download-zip')?.addEventListener('click', () => {
                const minimal = files.map((x) => ({ type: 'file', id: x.id, name: x.name }));
                window.location.href = `api.php?action=download_zip&items=${encodeURIComponent(JSON.stringify(minimal))}`;
            });

            $('#btn-bundle-delete')?.addEventListener('click', async () => {
                if (!confirm(`Sammelmappe „${bundle.name}“ auflösen? Die physischen Dateien bleiben dabei in ihren Ordnern erhalten.`)) return;
                try {
                    await apiPost('delete_bundle', { id: bundleId });
                    closeModal();
                    toast('Sammelmappe aufgelöst.');
                    loadBundlesView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // Helper: Determine icon for ZIP entry
    function zipEntryIcon(name, isDir) {
        if (isDir) return '📁';
        const ext = (name.split('.').pop() || '').toLowerCase();
        if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico', 'heic', 'heif', 'avif'].includes(ext)) return '🖼️';
        if (['mp4', 'webm', 'mov', 'mkv'].includes(ext)) return '🎬';
        if (['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'].includes(ext)) return '🎵';
        if (ext === 'pdf') return '📕';
        if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '🗜️';
        if (['csv', 'tsv'].includes(ext)) return '📊';
        if (['txt', 'md', 'json', 'xml', 'html', 'css', 'js', 'php', 'py', 'sh', 'sql', 'yaml', 'yml', 'log'].includes(ext)) return '📄';
        return '📎';
    }

    function isZipEntryPreviewable(name) {
        const ext = (name.split('.').pop() || '').toLowerCase();
        return ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'heic', 'heif', 'avif', 'pdf', 'mp3', 'wav', 'ogg', 'txt', 'md', 'csv', 'tsv', 'json', 'xml', 'html', 'css', 'js', 'php', 'py', 'sh', 'sql', 'yaml', 'yml', 'log'].includes(ext);
    }

    // ZIP Inspector & Selective Extractor Modal
    async function openZipModal(file) {
        try {
            const res = await apiGet({ action: 'zip_inspect', id: file.id });
            const allEntries = res.entries || [];
            const fileEntriesCount = allEntries.filter(e => !e.is_dir).length;
            const dirEntriesCount = allEntries.filter(e => e.is_dir).length;
            const savings = res.total_uncompressed > 0 && res.file_size
                ? Math.max(0, Math.round((1 - (res.file_size / res.total_uncompressed)) * 100))
                : 0;

            let currentFilter = 'all'; // 'all' | 'files' | 'dirs'
            let currentSearch = '';

            openModal(`🔍 ZIP-Inspektor: ${file.name}`, `
                <div class="zip-stats-bar">
                    <span class="zip-stat-pill">📦 <strong>${res.total_entries}</strong> Einträge (${fileEntriesCount} Dateien, ${dirEntriesCount} Ordner)</span>
                    <span class="zip-stat-pill">💾 Entpackt: <strong>${formatBytes(res.total_uncompressed)}</strong></span>
                    ${res.file_size ? `<span class="zip-stat-pill">🗜️ Archiv: <strong>${formatBytes(res.file_size)}</strong></span>` : ''}
                    ${savings > 0 ? `<span class="zip-stat-pill" style="color:var(--success)">⚡ <strong>${savings}%</strong> Ersparnis</span>` : ''}
                </div>

                <div class="zip-toolbar">
                    <div class="zip-search-box">
                        <span class="search-icon">🔍</span>
                        <input type="text" id="zip-search-input" class="input" placeholder="Im Archiv suchen (z. B. .png, config)...">
                    </div>
                    <div class="zip-filter-chips">
                        <button type="button" class="zip-filter-btn active" data-filter="all">Alle (${allEntries.length})</button>
                        <button type="button" class="zip-filter-btn" data-filter="files">Dateien (${fileEntriesCount})</button>
                        <button type="button" class="zip-filter-btn" data-filter="dirs">Ordner (${dirEntriesCount})</button>
                    </div>
                </div>

                <div id="zip-preview-container" class="zip-preview-panel hidden">
                    <div class="zip-preview-header">
                        <span id="zip-preview-title">Vorschau</span>
                        <div style="display:flex;gap:0.4rem;align-items:center">
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-zip-preview-copy" title="Text in Zwischenablage kopieren">📋 Kopieren</button>
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-zip-preview-close" title="Schließen">✕</button>
                        </div>
                    </div>
                    <div id="zip-preview-content"></div>
                </div>

                <div class="zip-entries-table-wrap">
                    <table class="zip-table">
                        <thead>
                            <tr>
                                <th>Name / Pfad</th>
                                <th style="text-align:right">Größe</th>
                                <th style="text-align:center">Datum</th>
                                <th style="text-align:right">Aktionen</th>
                            </tr>
                        </thead>
                        <tbody id="zip-entries-tbody"></tbody>
                    </table>
                </div>

                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem">
                    <a class="btn btn-ghost" href="api.php?action=download&id=${file.id}">⬇️ Ganzes ZIP herunterladen</a>
                    <button type="button" class="btn btn-primary" id="btn-confirm-unzip">📂 Komplettes Archiv hier entpacken</button>
                </div>
            `, 'xl');

            const tbody = $('#zip-entries-tbody');
            const searchInput = $('#zip-search-input');
            const filterBtns = $$('.zip-filter-btn');
            const previewPanel = $('#zip-preview-container');
            const previewTitle = $('#zip-preview-title');
            const previewContent = $('#zip-preview-content');
            const btnPreviewCopy = $('#btn-zip-preview-copy');
            const btnPreviewClose = $('#btn-zip-preview-close');
            let lastPreviewText = '';

            btnPreviewClose?.addEventListener('click', () => {
                previewPanel.classList.add('hidden');
                previewContent.innerHTML = '';
            });

            btnPreviewCopy?.addEventListener('click', () => {
                if (lastPreviewText) {
                    navigator.clipboard?.writeText(lastPreviewText).then(() => {
                        toast('Inhalt in die Zwischenablage kopiert.');
                    });
                }
            });

            function renderRows() {
                const query = currentSearch.trim().toLowerCase();
                const filtered = allEntries.filter(e => {
                    if (currentFilter === 'files' && e.is_dir) return false;
                    if (currentFilter === 'dirs' && !e.is_dir) return false;
                    if (query && !e.name.toLowerCase().includes(query)) return false;
                    return true;
                });

                if (filtered.length === 0) {
                    tbody.innerHTML = `<tr><td colspan="4" class="empty-cell" style="text-align:center;padding:1.5rem;color:var(--text-muted)">Keine passenden Einträge im Archiv gefunden.</td></tr>`;
                    return;
                }

                tbody.innerHTML = filtered.slice(0, 500).map(e => {
                    const icon = zipEntryIcon(e.name, e.is_dir);
                    const canPreview = !e.is_dir && isZipEntryPreviewable(e.name);
                    const streamUrl = `api.php?action=zip_stream_entry&id=${file.id}&entry=${encodeURIComponent(e.name)}`;
                    const dlUrl = `api.php?action=zip_stream_entry&id=${file.id}&entry=${encodeURIComponent(e.name)}&download=1`;

                    return `
                        <tr>
                            <td>
                                <div class="zip-entry-name">
                                    <span>${icon}</span>
                                    <span title="${esc(e.name)}">${esc(e.name)}</span>
                                </div>
                            </td>
                            <td class="muted" style="text-align:right;white-space:nowrap">
                                ${e.is_dir ? '—' : formatBytes(e.size)}
                            </td>
                            <td class="muted small" style="text-align:center;white-space:nowrap">
                                ${esc(e.mtime || '—')}
                            </td>
                            <td>
                                <div class="zip-entry-actions">
                                    ${canPreview ? `<button type="button" class="btn btn-ghost btn-sm btn-zip-act-preview" data-entry="${esc(e.name)}" title="Vorschau">👁️</button>` : ''}
                                    ${!e.is_dir ? `<a class="btn btn-ghost btn-sm" href="${dlUrl}" title="Einzeldatei herunterladen" download>⬇️</a>` : ''}
                                    ${!e.is_dir && ['owner', 'write'].includes(state.permission) ? `<button type="button" class="btn btn-ghost btn-sm btn-zip-act-extract" data-entry="${esc(e.name)}" title="In aktuellen Ordner entpacken">📥</button>` : ''}
                                </div>
                            </td>
                        </tr>
                    `;
                }).join('');

                // Bind preview clicks
                $$('.btn-zip-act-preview', tbody).forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const entryName = btn.dataset.entry;
                        const ext = (entryName.split('.').pop() || '').toLowerCase();
                        const streamUrl = `api.php?action=zip_stream_entry&id=${file.id}&entry=${encodeURIComponent(entryName)}`;

                        previewTitle.textContent = `👁️ Vorschau: ${entryName}`;
                        previewPanel.classList.remove('hidden');
                        previewPanel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

                        if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'heic', 'heif', 'avif'].includes(ext)) {
                            btnPreviewCopy.classList.add('hidden');
                            previewContent.innerHTML = `<img class="zip-preview-media" src="${streamUrl}" alt="${esc(entryName)}">`;
                            if (isHeicFile(entryName)) {
                                const zipImg = previewContent.querySelector('img');
                                if (zipImg) attachHeicFallback(zipImg, streamUrl);
                            }
                        } else if (ext === 'pdf') {
                            btnPreviewCopy.classList.add('hidden');
                            previewContent.innerHTML = `<iframe style="width:100%;height:320px;border:none;border-radius:6px" src="${streamUrl}"></iframe>`;
                        } else if (['mp3', 'wav', 'ogg'].includes(ext)) {
                            btnPreviewCopy.classList.add('hidden');
                            previewContent.innerHTML = `<audio controls autoplay style="width:100%;margin:1rem auto 0.5rem;display:block" src="${streamUrl}"></audio>`;
                        } else {
                            // Text / Markdown / Code / JSON / CSV
                            btnPreviewCopy.classList.remove('hidden');
                            previewContent.innerHTML = `<div class="muted small" style="padding:1rem;text-align:center">Lade Datei-Inhalt…</div>`;
                            try {
                                const resp = await fetch(streamUrl);
                                const txt = await resp.text();
                                lastPreviewText = txt;
                                previewContent.innerHTML = `<pre class="zip-preview-text">${esc(txt.slice(0, 100000))}${txt.length > 100000 ? '\n\n… (gekürzt)' : ''}</pre>`;
                            } catch (err) {
                                previewContent.innerHTML = `<div class="text-danger small" style="padding:0.75rem">Fehler beim Laden: ${esc(err.message)}</div>`;
                            }
                        }
                    });
                });

                // Bind single extract clicks
                $$('.btn-zip-act-extract', tbody).forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const entryName = btn.dataset.entry;
                        btn.disabled = true;
                        btn.textContent = '…';
                        try {
                            const res = await apiPost('zip_extract_single', {
                                file_id: file.id,
                                entry: entryName,
                                target_folder_id: state.currentFolderId,
                            });
                            toast(`„${res.name}“ erfolgreich in diesen Ordner entpackt.`);
                            btn.textContent = '✓';
                            loadCurrentView();
                        } catch (err) {
                            toast(err.message, 'error');
                            btn.disabled = false;
                            btn.textContent = '📥';
                        }
                    });
                });
            }

            renderRows();

            searchInput?.addEventListener('input', (e) => {
                currentSearch = e.target.value;
                renderRows();
            });

            filterBtns.forEach(btn => {
                btn.addEventListener('click', () => {
                    filterBtns.forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    currentFilter = btn.dataset.filter;
                    renderRows();
                });
            });

            $('#btn-confirm-unzip')?.addEventListener('click', async (e) => {
                e.target.disabled = true;
                e.target.textContent = 'Entpacke alle Dateien…';
                try {
                    const ext = await apiPost('zip_extract', { file_id: file.id, target_folder_id: state.currentFolderId });
                    closeModal();
                    toast(`${ext.extracted_files} Datei(en) erfolgreich entpackt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                    e.target.disabled = false;
                    e.target.textContent = '📂 Komplettes Archiv hier entpacken';
                }
            });
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // ==========================================================================
    // CSV Parsing & No-Code Chart Builder
    // ==========================================================================

    function parseCsvString(csvText, customDelimiter = '') {
        let delimiter = customDelimiter;
        if (!delimiter) {
            const firstLines = csvText.split(/\r?\n/).slice(0, 5).filter(l => l.trim().length > 0);
            const counts = { ';': 0, ',': 0, '\t': 0, '|': 0 };
            for (const line of firstLines) {
                for (const delim of [';', ',', '\t', '|']) {
                    counts[delim] += (line.split(delim).length - 1);
                }
            }
            let maxCount = -1;
            delimiter = ',';
            for (const [delim, count] of Object.entries(counts)) {
                if (count > maxCount) {
                    maxCount = count;
                    delimiter = delim;
                }
            }
            if (maxCount <= 0) delimiter = ',';
        }

        const rows = [];
        let currentRow = [];
        let currentField = '';
        let inQuotes = false;
        let i = 0;
        const len = csvText.length;

        while (i < len) {
            const char = csvText[i];
            const nextChar = csvText[i + 1];

            if (char === '"') {
                if (inQuotes && nextChar === '"') {
                    currentField += '"';
                    i += 2;
                    continue;
                }
                inQuotes = !inQuotes;
                i++;
                continue;
            }

            if (!inQuotes && char === delimiter) {
                currentRow.push(currentField.trim());
                currentField = '';
                i++;
                continue;
            }

            if (!inQuotes && (char === '\r' || char === '\n')) {
                if (char === '\r' && nextChar === '\n') {
                    i++;
                }
                currentRow.push(currentField.trim());
                if (currentRow.length > 0 && currentRow.some(c => c !== '')) {
                    rows.push(currentRow);
                }
                currentRow = [];
                currentField = '';
                i++;
                continue;
            }

            currentField += char;
            i++;
        }

        if (currentField !== '' || currentRow.length > 0) {
            currentRow.push(currentField.trim());
            if (currentRow.some(c => c !== '')) {
                rows.push(currentRow);
            }
        }

        return { delimiter, rows };
    }

    function parseNumericValue(val) {
        if (typeof val === 'number') return val;
        if (!val || typeof val !== 'string') return NaN;
        let s = val.trim();
        s = s.replace(/[$€£¥%]/g, '').trim();
        // European format: 1.234,56
        if (/^-?\d{1,3}(\.\d{3})*(,\d+)?$/.test(s)) {
            s = s.replace(/\./g, '').replace(',', '.');
        } else if (/^-?\d+(,\d+)?$/.test(s)) {
            s = s.replace(',', '.');
        } else if (/^-?\d{1,3}(,\d{3})*(\.\d+)?$/.test(s)) {
            // US format: 1,234.56
            s = s.replace(/,/g, '');
        }
        const num = parseFloat(s);
        return isNaN(num) ? NaN : num;
    }

    let activeCsvChart = null;

    async function openCsvChartModal(file, rawContent = null) {
        let content = rawContent;
        if (content === null) {
            try {
                const res = await apiGet({ action: 'read_text', id: file.id });
                content = res.content || '';
            } catch (err) {
                toast(`Fehler beim Lesen der CSV: ${err.message}`, 'error');
                return;
            }
        }

        let parsed = parseCsvString(content);
        if (!parsed.rows || parsed.rows.length < 2) {
            toast('Die CSV-Datei enthält nicht genügend Datenzeilen für ein Diagramm.', 'error');
            return;
        }

        await ensureChartJs();

        let hasHeader = true;
        let headerRow = parsed.rows[0];
        let dataRows = parsed.rows.slice(1);

        // Find numeric columns
        function getNumericColIndices(rows, numCols) {
            const numeric = [];
            for (let c = 0; c < numCols; c++) {
                let validCount = 0;
                let testedCount = 0;
                for (const row of rows.slice(0, 30)) {
                    if (row[c] !== undefined && row[c] !== '') {
                        testedCount++;
                        if (!isNaN(parseNumericValue(row[c]))) validCount++;
                    }
                }
                if (testedCount > 0 && (validCount / testedCount) >= 0.6) {
                    numeric.push(c);
                }
            }
            return numeric;
        }

        let numCols = headerRow.length;
        let numericCols = getNumericColIndices(dataRows, numCols);

        // Defaults
        let selectedX = 0;
        let selectedY = numericCols.length > 0 ? numericCols[0] : (numCols > 1 ? 1 : 0);
        let selectedType = 'bar'; // 'bar' | 'horizontalBar' | 'line' | 'area' | 'pie' | 'doughnut' | 'polarArea'
        let selectedAgg = 'sum'; // 'sum' | 'avg' | 'count' | 'none'
        let selectedSort = 'val_desc'; // 'val_desc' | 'val_asc' | 'label_asc' | 'none'
        let selectedLimit = '15'; // '10' | '15' | '25' | '50' | 'all'
        let selectedPalette = 'neon'; // 'neon' | 'business' | 'sunset' | 'emerald' | 'rainbow'

        const palettes = {
            neon: ['#3b82f6', '#06b6d4', '#8b5cf6', '#ec4899', '#10b981', '#f59e0b', '#6366f1', '#14b8a6'],
            business: ['#2563eb', '#0d9488', '#475569', '#0284c7', '#d97706', '#4f46e5', '#059669', '#64748b'],
            sunset: ['#f97316', '#ef4444', '#f59e0b', '#ec4899', '#e11d48', '#fb923c', '#fdba74', '#ea580c'],
            emerald: ['#10b981', '#14b8a6', '#059669', '#84cc16', '#22c55e', '#047857', '#a3e635', '#15803d'],
            rainbow: ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#d946ef'],
        };

        openModal(`📊 CSV-Diagramm-Generator: ${file.name}`, `
            <div class="csv-chart-container">
                <div class="csv-chart-controls">
                    <!-- Row 1: Chart Type Selector -->
                    <div>
                        <span class="csv-ctrl-label">Diagramm-Typ</span>
                        <div class="csv-chart-type-bar" id="chart-type-selector">
                            <button type="button" class="chart-type-chip active" data-type="bar">📊 Balken</button>
                            <button type="button" class="chart-type-chip" data-type="horizontalBar">📶 Horiz. Balken</button>
                            <button type="button" class="chart-type-chip" data-type="line">📈 Linien</button>
                            <button type="button" class="chart-type-chip" data-type="area">📉 Fläche</button>
                            <button type="button" class="chart-type-chip" data-type="pie">🥧 Torte</button>
                            <button type="button" class="chart-type-chip" data-type="doughnut">🍩 Donut</button>
                            <button type="button" class="chart-type-chip" data-type="polarArea">🎯 Polar</button>
                        </div>
                    </div>

                    <!-- Row 2: Axes, Aggregation, Sorting, Limits -->
                    <div class="csv-chart-grid-options">
                        <div>
                            <label class="csv-ctrl-label" for="csv-sel-x">X-Achse (Kategorie)</label>
                            <select id="csv-sel-x" class="input" style="height:34px;font-size:0.85rem">
                                ${headerRow.map((col, idx) => `<option value="${idx}" ${idx === selectedX ? 'selected' : ''}>${esc(col || `Spalte ${idx + 1}`)}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="csv-ctrl-label" for="csv-sel-y">Y-Achse (Werte)</label>
                            <select id="csv-sel-y" class="input" style="height:34px;font-size:0.85rem">
                                ${headerRow.map((col, idx) => `<option value="${idx}" ${idx === selectedY ? 'selected' : ''}>${esc(col || `Spalte ${idx + 1}`)}${numericCols.includes(idx) ? ' (Zahlen)' : ''}</option>`).join('')}
                            </select>
                        </div>
                        <div>
                            <label class="csv-ctrl-label" for="csv-sel-agg">Berechnung</label>
                            <select id="csv-sel-agg" class="input" style="height:34px;font-size:0.85rem">
                                <option value="sum" selected>∑ Summe</option>
                                <option value="avg">Ø Durchschnitt</option>
                                <option value="count"># Anzahl Zeilen</option>
                                <option value="none">Rohwerte (keine)</option>
                            </select>
                        </div>
                        <div>
                            <label class="csv-ctrl-label" for="csv-sel-sort">Sortierung & Limit</label>
                            <div style="display:flex;gap:0.35rem">
                                <select id="csv-sel-sort" class="input" style="height:34px;font-size:0.85rem;flex:1">
                                    <option value="val_desc" selected>Höchste zuerst</option>
                                    <option value="val_asc">Niedrigste zuerst</option>
                                    <option value="label_asc">Alphabetisch (A-Z)</option>
                                    <option value="none">Original</option>
                                </select>
                                <select id="csv-sel-limit" class="input" style="height:34px;font-size:0.85rem;width:82px">
                                    <option value="10">Top 10</option>
                                    <option value="15" selected>Top 15</option>
                                    <option value="25">Top 25</option>
                                    <option value="50">Top 50</option>
                                    <option value="all">Alle</option>
                                </select>
                            </div>
                        </div>
                        <div>
                            <label class="csv-ctrl-label" for="csv-sel-palette">Farbschema</label>
                            <select id="csv-sel-palette" class="input" style="height:34px;font-size:0.85rem">
                                <option value="neon" selected>🌌 Cyber Neon</option>
                                <option value="business">💼 Modern Slate</option>
                                <option value="sunset">🌅 Sunset Warm</option>
                                <option value="emerald">🌿 Smaragd Grün</option>
                                <option value="rainbow">🌈 Regenbogen</option>
                            </select>
                        </div>
                    </div>
                </div>

                <!-- Canvas Box -->
                <div class="csv-chart-canvas-wrap">
                    <canvas id="csv-chart-canvas"></canvas>
                </div>

                <!-- Live Stats Bar -->
                <div class="csv-chart-stats-bar">
                    <span id="csv-chart-stats-text">Berechne Diagramm…</span>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-toggle-csv-table">📑 Daten-Tabelle anzeigen</button>
                </div>

                <!-- Collapsible Data Table Drawer -->
                <div id="csv-data-table-wrap" class="csv-data-table-toggle-wrap hidden">
                    <table class="csv-data-table">
                        <thead>
                            <tr>${headerRow.map(h => `<th>${esc(h)}</th>`).join('')}</tr>
                        </thead>
                        <tbody>
                            ${dataRows.slice(0, 50).map(r => `<tr>${r.map(c => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}
                        </tbody>
                    </table>
                </div>

                <!-- Action Toolbar -->
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem;padding-top:0.25rem">
                    <div style="display:flex;gap:0.4rem;align-items:center">
                        <button type="button" class="btn btn-primary btn-sm" id="btn-chart-save-png">💾 In PureCloud speichern</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-chart-download-png">📷 Als PNG herunterladen</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-chart-copy-png">📋 In Zwischenablage kopieren</button>
                    </div>
                    <button type="button" class="btn btn-ghost btn-sm" id="btn-chart-close">Schließen</button>
                </div>
            </div>
        `, 'xl');

        const canvas = $('#csv-chart-canvas');
        const statsText = $('#csv-chart-stats-text');
        const tableWrap = $('#csv-data-table-wrap');
        const btnToggleTable = $('#btn-toggle-csv-table');

        btnToggleTable?.addEventListener('click', () => {
            const isHidden = tableWrap.classList.toggle('hidden');
            btnToggleTable.textContent = isHidden ? '📑 Daten-Tabelle anzeigen' : '📑 Tabelle verbergen';
        });

        function renderChart() {
            if (activeCsvChart) {
                try { activeCsvChart.destroy(); } catch (_) {}
                activeCsvChart = null;
            }

            const xCol = parseInt($('#csv-sel-x').value, 10);
            const yCol = parseInt($('#csv-sel-y').value, 10);
            const agg = $('#csv-sel-agg').value;
            const sortMode = $('#csv-sel-sort').value;
            const limitVal = $('#csv-sel-limit').value;
            const paletteKey = $('#csv-sel-palette').value;
            const colors = palettes[paletteKey] || palettes.neon;

            const xName = headerRow[xCol] || `Spalte ${xCol + 1}`;
            const yName = headerRow[yCol] || `Spalte ${yCol + 1}`;

            // Aggregate data
            let entries = [];
            if (agg === 'none') {
                for (const row of dataRows) {
                    const label = row[xCol] || '';
                    const val = parseNumericValue(row[yCol]);
                    if (!isNaN(val) || label) {
                        entries.push({ label, value: isNaN(val) ? 0 : val });
                    }
                }
            } else {
                const map = new Map();
                for (const row of dataRows) {
                    const label = (row[xCol] || 'Unbekannt').trim();
                    const val = parseNumericValue(row[yCol]);
                    if (!map.has(label)) {
                        map.set(label, { sum: 0, count: 0, validValCount: 0 });
                    }
                    const obj = map.get(label);
                    obj.count++;
                    if (!isNaN(val)) {
                        obj.sum += val;
                        obj.validValCount++;
                    }
                }

                for (const [label, data] of map.entries()) {
                    let finalVal = 0;
                    if (agg === 'sum') finalVal = data.sum;
                    else if (agg === 'avg') finalVal = data.validValCount > 0 ? (data.sum / data.validValCount) : 0;
                    else if (agg === 'count') finalVal = data.count;
                    entries.push({ label, value: Math.round(finalVal * 100) / 100 });
                }
            }

            // Sorting
            if (sortMode === 'val_desc') {
                entries.sort((a, b) => b.value - a.value);
            } else if (sortMode === 'val_asc') {
                entries.sort((a, b) => a.value - b.value);
            } else if (sortMode === 'label_asc') {
                entries.sort((a, b) => a.label.localeCompare(b.label, 'de', { numeric: true }));
            }

            // Limit
            const totalAggCount = entries.length;
            if (limitVal !== 'all') {
                const maxN = parseInt(limitVal, 10);
                entries = entries.slice(0, maxN);
            }

            const labels = entries.map(e => e.label);
            const values = entries.map(e => e.value);
            const totalSum = values.reduce((acc, v) => acc + v, 0);

            statsText.textContent = `Zeilen: ${dataRows.length} · Dargestellt: ${entries.length}${totalAggCount > entries.length ? ` von ${totalAggCount}` : ''} Gruppen · Gesamtwert: ${totalSum.toLocaleString('de-DE')}`;

            const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
            const textColor = isDark ? '#e2e8f0' : '#1e293b';
            const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(0, 0, 0, 0.08)';

            // Background & border colors for charts
            const bgColors = values.map((_, i) => colors[i % colors.length] + 'cc');
            const borderColors = values.map((_, i) => colors[i % colors.length]);

            let chartType = selectedType;
            let indexAxis = 'x';
            let fillArea = false;

            if (selectedType === 'horizontalBar') {
                chartType = 'bar';
                indexAxis = 'y';
            } else if (selectedType === 'area') {
                chartType = 'line';
                fillArea = true;
            }

            const ctx = canvas.getContext('2d');
            activeCsvChart = new window.Chart(ctx, {
                type: chartType,
                data: {
                    labels,
                    datasets: [{
                        label: `${yName} (${agg === 'sum' ? 'Summe' : agg === 'avg' ? 'Durchschnitt' : agg === 'count' ? 'Anzahl' : 'Wert'})`,
                        data: values,
                        backgroundColor: (chartType === 'line' && !fillArea)
                            ? colors[0]
                            : (fillArea ? colors[0] + '33' : bgColors),
                        borderColor: (chartType === 'line' || fillArea) ? colors[0] : borderColors,
                        borderWidth: (chartType === 'line' || fillArea) ? 3 : 1.5,
                        fill: fillArea,
                        tension: 0.35,
                        borderRadius: chartType === 'bar' ? 4 : 0,
                    }],
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    indexAxis,
                    animation: { duration: 400 },
                    plugins: {
                        legend: {
                            display: ['pie', 'doughnut', 'polarArea'].includes(chartType),
                            position: 'bottom',
                            labels: { color: textColor, boxWidth: 12, font: { size: 11 } },
                        },
                        tooltip: {
                            callbacks: {
                                label: (context) => {
                                    const val = context.parsed[indexAxis === 'y' ? 'x' : 'y'] ?? context.raw ?? 0;
                                    return ` ${val.toLocaleString('de-DE')}`;
                                }
                            }
                        }
                    },
                    scales: ['pie', 'doughnut', 'polarArea'].includes(chartType) ? {} : {
                        x: {
                            ticks: { color: textColor, font: { size: 11 }, maxRotation: 45 },
                            grid: { color: gridColor },
                        },
                        y: {
                            ticks: {
                                color: textColor,
                                font: { size: 11 },
                                callback: (v) => v.toLocaleString('de-DE'),
                            },
                            grid: { color: gridColor },
                        }
                    }
                }
            });
        }

        renderChart();

        // Bind control events
        $$('#chart-type-selector .chart-type-chip').forEach(btn => {
            btn.addEventListener('click', () => {
                $$('#chart-type-selector .chart-type-chip').forEach(b => b.classList.remove('active'));
                btn.classList.add('active');
                selectedType = btn.dataset.type;
                renderChart();
            });
        });

        ['#csv-sel-x', '#csv-sel-y', '#csv-sel-agg', '#csv-sel-sort', '#csv-sel-limit', '#csv-sel-palette'].forEach(sel => {
            $(sel)?.addEventListener('change', renderChart);
        });

        // Save & Download PNG Actions
        function getChartBlob() {
            return new Promise((resolve) => {
                if (!canvas) return resolve(null);
                // Create a offscreen canvas with solid background so exported PNG is readable
                const exportCanvas = document.createElement('canvas');
                exportCanvas.width = canvas.width;
                exportCanvas.height = canvas.height;
                const ectx = exportCanvas.getContext('2d');
                const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
                ectx.fillStyle = isDark ? '#0f172a' : '#ffffff';
                ectx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
                ectx.drawImage(canvas, 0, 0);
                exportCanvas.toBlob((blob) => resolve(blob), 'image/png');
            });
        }

        $('#btn-chart-download-png')?.addEventListener('click', async () => {
            const blob = await getChartBlob();
            if (!blob) return;
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `${file.name.replace(/\.csv$/i, '')}_diagramm.png`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast('Diagramm heruntergeladen.');
        });

        $('#btn-chart-copy-png')?.addEventListener('click', async () => {
            const blob = await getChartBlob();
            if (!blob) return;
            try {
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
                toast('Diagramm in die Zwischenablage kopiert.');
            } catch (err) {
                toast(`Kopieren nicht unterstützt: ${err.message}`, 'error');
            }
        });

        $('#btn-chart-save-png')?.addEventListener('click', async () => {
            const blob = await getChartBlob();
            if (!blob) return;
            const pngName = `${file.name.replace(/\.csv$/i, '')}_diagramm.png`;
            const fileObj = new File([blob], pngName, { type: 'image/png' });
            try {
                toast('Speichere Diagramm in PureCloud…');
                await uploadFileEntries([{ file: fileObj, relativePath: '' }], state.currentFolderId);
                toast(`Diagramm „${pngName}“ gespeichert.`);
                loadCurrentView();
            } catch (err) {
                toast(`Fehler beim Speichern: ${err.message}`, 'error');
            }
        });

        $('#btn-chart-close')?.addEventListener('click', () => {
            closeModal();
        });
    }

    // AES-256-GCM Zero-Knowledge Vault Modal (for single File or entire Folder)
    function openVaultModal(item) {
        if (item.type === 'folder') {
            const defaultDec = (item.encrypted_count || 0) > 0;
            openModal(`🔒 Ordner-Tresor (AES-256): ${item.name}`, `
                <div class="tabs">
                    <button type="button" class="tab-btn ${!defaultDec ? 'active' : ''}" data-fv-tab="fv-enc">🔒 Ordner verschlüsseln</button>
                    <button type="button" class="tab-btn ${defaultDec ? 'active' : ''}" data-fv-tab="fv-dec">🔓 Ordner entschlüsseln</button>
                </div>

                <div id="fv-enc" class="${!defaultDec ? '' : 'hidden'}">
                    <p class="muted small">
                        Alle noch unverschlüsselten Dateien in <strong>${esc(item.name)}</strong> (inkl. aller Unterordner) werden mit <strong>AES-256-GCM</strong> verschlüsselt. Das Passwort wird niemals gespeichert.
                    </p>
                    <form id="folder-vault-enc-form">
                        <div class="form-group">
                            <label>Tresor-Passwort festlegen (mind. 4 Zeichen)</label>
                            <input type="password" name="password" class="input" placeholder="Tresor-Passwort…" required minlength="4">
                        </div>
                        <div class="form-group">
                            <label>Passwort wiederholen</label>
                            <input type="password" name="password2" class="input" placeholder="Passwort bestätigen…" required minlength="4">
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">🔒 Alle Dateien im Ordner verschlüsseln</button>
                    </form>
                </div>

                <div id="fv-dec" class="${defaultDec ? '' : 'hidden'}">
                    <p class="muted small">
                        Entschlüsselt alle verschlüsselten Dateien in <strong>${esc(item.name)}</strong> (inkl. Unterordner), die mit diesem Tresor-Passwort geschützt wurden.
                    </p>
                    <form id="folder-vault-dec-form">
                        <div class="form-group">
                            <label>Tresor-Passwort eingeben</label>
                            <input type="password" name="password" class="input" placeholder="Tresor-Passwort…" required>
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">🔓 Alle Dateien im Ordner entschlüsseln</button>
                    </form>
                </div>
            `);

            const body = $('#modal-body');
            $$('[data-fv-tab]', body).forEach((btn) => {
                btn.addEventListener('click', () => {
                    $$('[data-fv-tab]', body).forEach((b) => b.classList.remove('active'));
                    btn.classList.add('active');
                    $('#fv-enc', body).classList.toggle('hidden', btn.dataset.fvTab !== 'fv-enc');
                    $('#fv-dec', body).classList.toggle('hidden', btn.dataset.fvTab !== 'fv-dec');
                });
            });

            $('#folder-vault-enc-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const pw1 = e.target.password.value;
                const pw2 = e.target.password2.value;
                if (pw1 !== pw2) {
                    toast('Die Passwörter stimmen nicht überein.', 'error');
                    return;
                }
                const btn = e.target.querySelector('button[type="submit"]');
                btn.disabled = true;
                btn.textContent = 'Verschlüssele Ordner…';
                try {
                    const res = await apiPost('vault_encrypt_folder', { folder_id: item.id, password: pw1 });
                    closeModal();
                    toast(`${res.encrypted_count} Datei(en) im Ordner verschlüsselt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                    btn.disabled = false;
                    btn.textContent = '🔒 Alle Dateien im Ordner verschlüsseln';
                }
            });

            $('#folder-vault-dec-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const pw = e.target.password.value;
                const btn = e.target.querySelector('button[type="submit"]');
                btn.disabled = true;
                btn.textContent = 'Entschlüssele Ordner…';
                try {
                    const res = await apiPost('vault_decrypt_folder', { folder_id: item.id, password: pw });
                    closeModal();
                    toast(`${res.decrypted_count} Datei(en) im Ordner entschlüsselt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                    btn.disabled = false;
                    btn.textContent = '🔓 Alle Dateien im Ordner entschlüsseln';
                }
            });
            return;
        }

        const file = item;
        if (!file.is_encrypted) {
            openModal(`🔒 Datei verschlüsseln: ${file.name}`, `
                <p class="muted small">
                    Die Datei wird auf dem Server mit <strong>AES-256-GCM</strong> (PBKDF2-HMAC-SHA256, 100.000 Iterationen) verschlüsselt.
                    Das Passwort wird <strong>niemals</strong> gespeichert (Zero-Knowledge).
                </p>
                <form id="vault-encrypt-form">
                    <div class="form-group">
                        <label>Tresor-Passwort festlegen (mind. 4 Zeichen)</label>
                        <input type="password" name="password" class="input" placeholder="Tresor-Passwort…" required minlength="4">
                    </div>
                    <div class="form-group">
                        <label>Passwort wiederholen</label>
                        <input type="password" name="password2" class="input" placeholder="Passwort bestätigen…" required minlength="4">
                    </div>
                    <button type="submit" class="btn btn-primary btn-block">🔒 Jetzt mit AES-256 verschlüsseln</button>
                </form>
            `);
            $('#vault-encrypt-form').querySelector('input').focus();
            $('#vault-encrypt-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                const pw1 = e.target.password.value;
                const pw2 = e.target.password2.value;
                if (pw1 !== pw2) {
                    toast('Die Passwörter stimmen nicht überein.', 'error');
                    return;
                }
                try {
                    await apiPost('vault_encrypt', { file_id: file.id, password: pw1 });
                    closeModal();
                    toast(`"${file.name}" wurde im Tresor verschlüsselt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        } else {
            openModal(`🔓 Verschlüsselte Tresor-Datei: ${file.name}`, `
                <p class="muted small">
                    Diese Datei ist mit <strong>AES-256-GCM</strong> geschützt. Geben Sie das Tresor-Passwort ein, um sie einmalig entschlüsselt herunterzuladen oder dauerhaft im Cloud-Speicher zu entschlüsseln.
                </p>
                <form id="vault-decrypt-form" method="post" action="api.php?action=download&id=${file.id}" target="_blank">
                    <input type="hidden" name="csrf_token" value="${esc(state.csrfToken)}">
                    <div class="form-group">
                        <label>Tresor-Passwort</label>
                        <input type="password" name="vault_password" id="vault-pw-inp" class="input" placeholder="Tresor-Passwort eingeben…" required>
                    </div>
                    <div style="display:flex;gap:0.5rem;flex-wrap:wrap">
                        <button type="submit" class="btn btn-primary" style="flex:1">⬇️ Einmalig entschlüsselt herunterladen</button>
                        <button type="button" class="btn btn-ghost" id="btn-vault-unlock-perm" style="flex:1">🔓 Dauerhaft entschlüsseln</button>
                    </div>
                </form>
            `);
            $('#vault-pw-inp').focus();
            $('#btn-vault-unlock-perm').addEventListener('click', async () => {
                const pw = $('#vault-pw-inp').value;
                if (!pw) {
                    toast('Bitte Tresor-Passwort eingeben.', 'error');
                    return;
                }
                try {
                    await apiPost('vault_decrypt', { file_id: file.id, password: pw });
                    closeModal();
                    toast(`"${file.name}" wurde dauerhaft entschlüsselt.`);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        }
    }

    // Share Modal (Public Links + Internal User Sharing)
    async function openShareModal(item) {
        try {
            const data = await apiGet({ action: 'item_shares', item_type: item.type, item_id: item.id });
            renderShareModalContent(item, data);
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    function renderShareModalContent(item, data) {
        const isFolder = item.type === 'folder';
        const pubRows = (data.public_shares || []).map((ps) => {
            const shareUrl = `${state.baseUrl}/share.php?t=${ps.token}`;
            const modeBadge = ps.mode === 'upload' ? '📤 Nur Upload (File-Drop)' : ps.mode === 'readwrite' ? (ps.item_type === 'file' ? '✏️ Weboffice & Download' : '🔄 Lesen & Upload') : '⬇️ Download';
            return `
                <div style="border:1px solid var(--border);border-radius:8px;padding:0.65rem;margin-bottom:0.5rem;background:var(--bg)">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.4rem">
                        <span class="small">
                            <strong>${modeBadge}</strong>
                            ${ps.has_password ? ' · 🔒 Passwort' : ''}
                            ${ps.expires_at ? ` · 📅 bis ${esc(ps.expires_at)}` : ''}
                            · ${ps.download_count}${ps.max_downloads ? '/' + ps.max_downloads : ''} Abrufe
                        </span>
                        <button type="button" class="btn btn-danger btn-sm" data-del-pub="${ps.id}">Löschen</button>
                    </div>
                    <div class="form-row">
                        <input type="text" class="input small" value="${esc(shareUrl)}" readonly onclick="this.select()">
                        <button type="button" class="btn btn-primary btn-sm" data-copy="${esc(shareUrl)}">Kopieren</button>
                        <button type="button" class="btn btn-ghost btn-sm" data-qr="${esc(shareUrl)}">📱 QR-Code</button>
                    </div>
                </div>
            `;
        }).join('');

        const groupRows = (data.group_shares || []).map((gs) => `
            <tr>
                <td>👪 <strong>${esc(gs.group_name)}</strong> <span class="muted small">(${gs.member_count} Mitgl.)</span></td>
                <td>${gs.permission === 'write' ? '✏️ Lesen & Schreiben' : '👁️ Nur Lesen'}</td>
                <td style="text-align:right">
                    <button type="button" class="btn btn-danger btn-sm" data-del-grp="${gs.id}">Entfernen</button>
                </td>
            </tr>
        `).join('');

        const userRows = (data.user_shares || []).map((us) => `
            <tr>
                <td>👤 <strong>${esc(us.display_name)}</strong> <span class="muted small">(@${esc(us.username)})</span></td>
                <td>${us.permission === 'write' ? '✏️ Lesen & Schreiben' : '👁️ Nur Lesen'}</td>
                <td style="text-align:right">
                    <button type="button" class="btn btn-danger btn-sm" data-del-usr="${us.id}">Entfernen</button>
                </td>
            </tr>
        `).join('');

        const groupOpts = (data.available_groups || []).map((g) => `
            <option value="${g.id}">👪 ${esc(g.name)} (${g.member_count} Mitglieder)</option>
        `).join('');

        const userOpts = (data.available_users || []).map((u) => `
            <option value="${u.id}">👤 ${esc(u.display_name)} (@${esc(u.username)})</option>
        `).join('');

        openModal(`🔗 Teilen: ${item.name}`, `
            <div class="tabs">
                <button type="button" class="tab-btn active" data-tab="tab-public">🌐 Öffentlicher Link</button>
                ${!data.is_group_tree ? `<button type="button" class="tab-btn" data-tab="tab-internal">👥 Benutzer & Gruppen</button>` : ''}
            </div>

            <div id="tab-public">
                ${pubRows || '<p class="muted small">Noch kein öffentlicher Link für dieses Element erstellt.</p>'}
                <hr style="border:none;border-top:1px solid var(--border);margin:1rem 0">
                <form id="create-pub-share-form">
                    <h4 style="margin:0 0 0.75rem">Neuen öffentlichen Link erstellen</h4>
                    <div class="form-group">
                        <label>${isFolder ? 'Ordner-Modus' : 'Berechtigung / Zugriffsmodus'}</label>
                        <select name="mode" class="input">
                            ${isFolder ? `
                                <option value="download">⬇️ Nur Download (Gäste können Dateien ansehen & herunterladen)</option>
                                <option value="upload">📤 Digitaler Briefkasten / File-Drop (Gäste können nur Dateien hochladen)</option>
                                <option value="readwrite">🔄 Lesen & Hochladen (Gäste können herunterladen und hochladen)</option>
                            ` : `
                                <option value="readwrite" selected>✏️ Im Weboffice bearbeiten (Lesen & Schreiben)</option>
                                <option value="download">👁️ Nur ansehen & herunterladen (Schreibgeschützt)</option>
                            `}
                        </select>
                    </div>
                    <div class="form-row" style="margin-bottom:0.75rem">
                        <div style="flex:1">
                            <label class="small muted">Optionales Passwort</label>
                            <input type="password" name="password" class="input" placeholder="Kein Passwort">
                        </div>
                        <div style="flex:1">
                            <label class="small muted">Gültig bis (optional)</label>
                            <input type="date" name="expires_at" class="input">
                        </div>
                        <div style="width:120px">
                            <label class="small muted">Max. Downloads</label>
                            <input type="number" name="max_downloads" class="input" min="1" placeholder="∞">
                        </div>
                    </div>
                    <button type="submit" class="btn btn-primary btn-block">🔗 Link generieren</button>
                </form>
            </div>

            <div id="tab-internal" class="hidden">
                ${groupOpts ? `
                <form id="create-grp-share-form" style="margin-bottom:0.75rem">
                    <label class="small muted" style="display:block;margin-bottom:0.25rem">Für Benutzergruppe freigeben (erscheint bei Mitgliedern unter 👥 Geteilt)</label>
                    <div class="form-row">
                        <select name="target_group_id" class="input" style="flex:2" required>${groupOpts}</select>
                        <select name="permission" class="input" style="flex:1">
                            <option value="write">✏️ Lesen & Schreiben</option>
                            <option value="read">👁️ Nur Lesen</option>
                        </select>
                        <button type="submit" class="btn btn-primary">Gruppe freigeben</button>
                    </div>
                </form>` : ''}

                ${userOpts ? `
                <form id="create-usr-share-form" style="margin-bottom:1rem">
                    <label class="small muted" style="display:block;margin-bottom:0.25rem">Für einzelnen Benutzer freigeben</label>
                    <div class="form-row">
                        <select name="target_user_id" class="input" style="flex:2" required>${userOpts}</select>
                        <select name="permission" class="input" style="flex:1">
                            <option value="read">👁️ Nur Lesen</option>
                            <option value="write">✏️ Lesen & Schreiben</option>
                        </select>
                        <button type="submit" class="btn btn-primary">Freigeben</button>
                    </div>
                </form>` : (!groupOpts ? '<p class="muted small">Keine weiteren Benutzer oder Gruppen vorhanden. Als Admin können Sie unter ⚙️ Admin Benutzer & Gruppen anlegen.</p>' : '')}

                <div class="file-table-wrap">
                    <table class="file-table">
                        <thead><tr><th>Empfänger (Gruppe / Benutzer)</th><th>Berechtigung</th><th style="text-align:right">Aktion</th></tr></thead>
                        <tbody>${(groupRows + userRows) || '<tr><td colspan="3" class="empty-cell">Nicht intern geteilt.</td></tr>'}</tbody>
                    </table>
                </div>
            </div>
        `);

        // Modal Tab Switching
        const body = $('#modal-body');
        $$('.tab-btn', body).forEach((btn) => {
            btn.addEventListener('click', () => {
                $$('.tab-btn', body).forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                $('#tab-public', body).classList.toggle('hidden', btn.dataset.tab !== 'tab-public');
                $('#tab-internal', body).classList.toggle('hidden', btn.dataset.tab !== 'tab-internal');
            });
        });

        $$('[data-copy]', body).forEach((btn) => {
            btn.addEventListener('click', () => {
                navigator.clipboard?.writeText(btn.dataset.copy);
                toast('Link in die Zwischenablage kopiert!');
            });
        });

        $$('[data-qr]', body).forEach((btn) => {
            btn.addEventListener('click', () => {
                showQrModal(btn.dataset.qr);
            });
        });

        $$('[data-del-pub]', body).forEach((btn) => {
            btn.addEventListener('click', async () => {
                await apiPost('delete_public_share', { share_id: Number(btn.dataset.delPub) });
                toast('Link gelöscht.');
                openShareModal(item);
                loadCurrentView();
            });
        });

        $$('[data-del-usr]', body).forEach((btn) => {
            btn.addEventListener('click', async () => {
                await apiPost('delete_user_share', { share_id: Number(btn.dataset.delUsr) });
                toast('Freigabe entfernt.');
                openShareModal(item);
                loadCurrentView();
            });
        });

        $$('[data-del-grp]', body).forEach((btn) => {
            btn.addEventListener('click', async () => {
                await apiPost('delete_group_share', { share_id: Number(btn.dataset.delGrp) });
                toast('Gruppen-Freigabe entfernt.');
                openShareModal(item);
                loadCurrentView();
            });
        });

        $('#create-grp-share-form', body)?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            try {
                await apiPost('set_group_share', {
                    item_type: item.type,
                    item_id: item.id,
                    target_group_id: Number(fd.get('target_group_id')),
                    permission: fd.get('permission'),
                });
                toast('Für Gruppe freigegeben.');
                openShareModal(item);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        $('#create-pub-share-form', body)?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            try {
                await apiPost('create_public_share', {
                    item_type: item.type,
                    item_id: item.id,
                    mode: fd.get('mode') || 'download',
                    password: fd.get('password') || '',
                    expires_at: fd.get('expires_at') || '',
                    max_downloads: fd.get('max_downloads') || '',
                });
                toast('Öffentlicher Link erstellt!');
                openShareModal(item);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });

        $('#create-usr-share-form', body)?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            try {
                await apiPost('set_user_share', {
                    item_type: item.type,
                    item_id: item.id,
                    target_user_id: Number(fd.get('target_user_id')),
                    permission: fd.get('permission'),
                });
                toast('Für Benutzer freigegeben.');
                openShareModal(item);
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // "Meine Freigaben" View
    async function loadMySharesView() {
        $('#folder-write-actions').classList.add('hidden');
        $('#trash-toolbar').classList.add('hidden');
        $('#breadcrumbs').innerHTML = `<span class="crumb active">Meine aktiven Freigaben</span>`;

        try {
            const res = await apiGet({ action: 'my_shares' });
            const pub = res.public_shares || [];
            const usr = res.user_shares || [];
            const grp = res.group_shares || [];
            const container = $('#items-container');

            const pubRows = pub.map((ps) => {
                const url = `${state.baseUrl}/share.php?t=${ps.token}`;
                return `
                    <tr>
                        <td>${ps.item_type === 'folder' ? '📁' : '📄'} <strong>${esc(ps.item_name)}</strong></td>
                        <td>${ps.mode === 'upload' ? '📤 File-Drop' : ps.mode === 'readwrite' ? '🔄 Lesen & Upload' : '⬇️ Download'}${ps.has_password ? ' · 🔒' : ''}</td>
                        <td class="muted small">${ps.expires_at ? esc(ps.expires_at) : 'Unbegrenzt'} (${ps.download_count} Abrufe)</td>
                        <td style="text-align:right;white-space:nowrap">
                            <button type="button" class="btn btn-ghost btn-sm" data-copy-link="${esc(url)}">📋 Link</button>
                            <button type="button" class="btn btn-ghost btn-sm" data-qr-link="${esc(url)}">📱 QR</button>
                            <button type="button" class="btn btn-danger btn-sm" data-revoke-pub="${ps.id}">Löschen</button>
                        </td>
                    </tr>
                `;
            }).join('');

            const grpRows = grp.map((g) => `
                <tr>
                    <td>${g.item_type === 'folder' ? '📁' : '📄'} <strong>${esc(g.item_name)}</strong></td>
                    <td>👪 <strong>${esc(g.group_name)}</strong> <span class="muted small">(${g.member_count} Mitgl.)</span></td>
                    <td>${g.permission === 'write' ? '✏️ Lesen & Schreiben' : '👁️ Nur Lesen'}</td>
                    <td style="text-align:right">
                        <button type="button" class="btn btn-danger btn-sm" data-revoke-grp="${g.id}">Entfernen</button>
                    </td>
                </tr>
            `).join('');

            const usrRows = usr.map((u) => `
                <tr>
                    <td>${u.item_type === 'folder' ? '📁' : '📄'} <strong>${esc(u.item_name)}</strong></td>
                    <td>👤 ${esc(u.display_name)} (@${esc(u.username)})</td>
                    <td>${u.permission === 'write' ? '✏️ Lesen & Schreiben' : '👁️ Nur Lesen'}</td>
                    <td style="text-align:right">
                        <button type="button" class="btn btn-danger btn-sm" data-revoke-usr="${u.id}">Entfernen</button>
                    </td>
                </tr>
            `).join('');

            container.innerHTML = `
                <h3 style="margin-top:0">🌐 Öffentliche Links (${pub.length})</h3>
                <div class="file-table-wrap" style="margin-bottom:1.75rem">
                    <table class="file-table">
                        <thead><tr><th>Element</th><th>Modus</th><th>Gültigkeit</th><th style="text-align:right">Aktion</th></tr></thead>
                        <tbody>${pubRows || '<tr><td colspan="4" class="empty-cell">Keine öffentlichen Links aktiv.</td></tr>'}</tbody>
                    </table>
                </div>

                <h3>👥 Interne Benutzer- & Gruppen-Freigaben (${usr.length + grp.length})</h3>
                <div class="file-table-wrap">
                    <table class="file-table">
                        <thead><tr><th>Element</th><th>Freigegeben für</th><th>Berechtigung</th><th style="text-align:right">Aktion</th></tr></thead>
                        <tbody>${(grpRows + usrRows) || '<tr><td colspan="4" class="empty-cell">Keine internen Freigaben aktiv.</td></tr>'}</tbody>
                    </table>
                </div>
            `;

            $$('[data-copy-link]', container).forEach((btn) => {
                btn.addEventListener('click', () => {
                    navigator.clipboard?.writeText(btn.dataset.copyLink);
                    toast('Link kopiert!');
                });
            });
            $$('[data-qr-link]', container).forEach((btn) => {
                btn.addEventListener('click', () => {
                    showQrModal(btn.dataset.qrLink);
                });
            });
            $$('[data-revoke-pub]', container).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    await apiPost('delete_public_share', { share_id: Number(btn.dataset.revokePub) });
                    toast('Link gelöscht.');
                    loadMySharesView();
                });
            });
            $$('[data-revoke-grp]', container).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    await apiPost('delete_group_share', { share_id: Number(btn.dataset.revokeGrp) });
                    toast('Gruppen-Freigabe beendet.');
                    loadMySharesView();
                });
            });
            $$('[data-revoke-usr]', container).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    await apiPost('delete_user_share', { share_id: Number(btn.dataset.revokeUsr) });
                    toast('Freigabe beendet.');
                    loadMySharesView();
                });
            });
            pushNavigationState();
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // "➕ Neu" Dropdown Menu & Upload Triggers
    $('#btn-new-menu-toggle')?.addEventListener('click', (e) => {
        e.stopPropagation();
        $('#undo-history-menu')?.classList.add('hidden');
        $('#new-action-menu')?.classList.toggle('hidden');
    });

    document.addEventListener('click', () => {
        $('#new-action-menu')?.classList.add('hidden');
        $('#undo-history-menu')?.classList.add('hidden');
        $('#notifications-menu')?.classList.add('hidden');
        state.filterMenuOpen = false;
        $('#th-filter-menu')?.classList.add('hidden');
    });

    $('#btn-upload-trigger')?.addEventListener('click', () => {
        setMobileSidebarOpen(false);
        $('#file-input-multi').click();
    });
    $('#menu-upload-files')?.addEventListener('click', () => $('#file-input-multi').click());
    $('#menu-upload-folder')?.addEventListener('click', () => $('#folder-input-multi').click());
    $('#btn-upload-folder')?.addEventListener('click', () => $('#folder-input-multi').click());

    $('#file-input-multi')?.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []).map((f) => ({ file: f, relativePath: '' }));
        e.target.value = '';
        await uploadFileEntries(files, state.currentFolderId);
    });

    $('#folder-input-multi')?.addEventListener('change', async (e) => {
        const files = Array.from(e.target.files || []).map((f) => ({
            file: f,
            relativePath: f.webkitRelativePath || '',
        }));
        e.target.value = '';
        await uploadFileEntries(files, state.currentFolderId);
    });

    // Global Window Drag & Drop for External Files/Folders
    let dragDepth = 0;
    function hideDropOverlay() {
        dragDepth = 0;
        $('#drop-overlay')?.classList.add('hidden');
    }

    // Always hide drop overlay in capture phase whenever a drop or dragend happens anywhere
    window.addEventListener('drop', hideDropOverlay, true);
    window.addEventListener('dragend', hideDropOverlay, true);

    window.addEventListener('dragenter', (e) => {
        if (!state.user || e.dataTransfer?.types?.includes('application/x-cloud-item')) return;
        if (e.dataTransfer?.types?.includes('Files')) {
            dragDepth++;
            $('#drop-overlay').classList.remove('hidden');
        }
    });
    window.addEventListener('dragleave', (e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
            dragDepth = Math.max(0, dragDepth - 1);
            if (
                dragDepth === 0 ||
                !e.relatedTarget ||
                e.clientX <= 0 ||
                e.clientY <= 0 ||
                e.clientX >= window.innerWidth ||
                e.clientY >= window.innerHeight
            ) {
                hideDropOverlay();
            }
        }
    });
    window.addEventListener('dragover', (e) => {
        if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
        }
    });
    window.addEventListener('drop', async (e) => {
        hideDropOverlay();
        if (!state.user || e.dataTransfer?.types?.includes('application/x-cloud-item')) return;
        if (e.dataTransfer?.files?.length > 0) {
            e.preventDefault();
            const entries = await extractDroppedFileEntries(e.dataTransfer);
            await uploadFileEntries(entries, state.currentFolderId);
        }
    });

    async function extractDroppedFileEntries(dataTransfer) {
        const results = [];
        const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
        const webkitEntries = items
            .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
            .filter(Boolean);

        if (webkitEntries.length > 0) {
            async function traverse(entry, pathPrefix = '') {
                if (entry.isFile) {
                    const file = await new Promise((resolve) => entry.file(resolve));
                    results.push({ file, relativePath: pathPrefix ? `${pathPrefix}/${file.name}` : '' });
                } else if (entry.isDirectory) {
                    const reader = entry.createReader();
                    let batch = [];
                    do {
                        batch = await new Promise((resolve) => reader.readEntries(resolve));
                        for (const child of batch) {
                            await traverse(child, pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name);
                        }
                    } while (batch.length > 0);
                }
            }
            for (const entry of webkitEntries) {
                await traverse(entry, '');
            }
            return results;
        }

        return Array.from(dataTransfer.files || []).map((f) => ({
            file: f,
            relativePath: f.webkitRelativePath || '',
        }));
    }

    function promptUploadConflictResolution(conflicts) {
        return new Promise((resolve) => {
            const count = conflicts.length;
            const title = count === 1 ? '⚠️ Datei existiert bereits' : `⚠️ ${count} Dateien existieren bereits`;
            const listHtml = conflicts.map((c) => `<li style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">📄 ${esc(c)}</li>`).join('');

            openModal(title, `
                <div style="display:flex;flex-direction:column;gap:0.75rem">
                    <p class="muted small" style="margin:0">
                        Im Zielordner sind bereits ${count === 1 ? 'eine Datei' : `${count} Dateien`} mit gleichem Namen vorhanden:
                    </p>
                    <ul style="max-height:130px;overflow-y:auto;background:var(--bg-card);border:1px solid var(--border);border-radius:var(--radius);padding:0.5rem 1rem;margin:0;list-style:none;font-size:0.84rem;display:flex;flex-direction:column;gap:0.25rem">
                        ${listHtml}
                    </ul>
                    <p class="small muted" style="margin:0">
                        Wie möchten Sie mit vorhandenen Dateien verfahren?
                    </p>
                    <div style="display:flex;flex-direction:column;gap:0.5rem;margin-top:0.35rem">
                        <button type="button" class="btn btn-primary" id="btn-conflict-overwrite" style="justify-content:flex-start">
                            🔄 <strong>Überschreiben</strong>
                            <span class="muted small" style="margin-left:auto;color:rgba(255,255,255,0.75)">Sichert bisherige Versionen in der Historie</span>
                        </button>
                        <button type="button" class="btn btn-ghost" id="btn-conflict-keep-both" style="justify-content:flex-start;border:1px solid var(--border)">
                            📋 <strong>Beide behalten</strong>
                            <span class="muted small" style="margin-left:auto">Benennt neu hochgeladene Dateien um</span>
                        </button>
                        <button type="button" class="btn btn-ghost" id="btn-conflict-skip" style="justify-content:flex-start;border:1px solid var(--border)">
                            ⏭️ <strong>Überspringen</strong>
                            <span class="muted small" style="margin-left:auto">Lädt nur neue Dateien hoch</span>
                        </button>
                    </div>
                    <div style="display:flex;justify-content:flex-end;margin-top:0.4rem">
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-conflict-cancel">Upload abbrechen</button>
                    </div>
                </div>
            `);

            $('#btn-conflict-overwrite')?.addEventListener('click', () => { closeModal(); resolve('overwrite'); });
            $('#btn-conflict-keep-both')?.addEventListener('click', () => { closeModal(); resolve('keep_both'); });
            $('#btn-conflict-skip')?.addEventListener('click', () => { closeModal(); resolve('skip'); });
            $('#btn-conflict-cancel')?.addEventListener('click', () => { closeModal(); resolve('cancel'); });
            $('#modal-close-btn')?.addEventListener('click', () => { resolve('cancel'); });
        });
    }

    function renameConflictingFile(originalFile, existingNames) {
        const full = originalFile.name;
        const lastDot = full.lastIndexOf('.');
        const base = lastDot > 0 ? full.slice(0, lastDot) : full;
        const ext = lastDot > 0 ? full.slice(lastDot) : '';

        let index = 1;
        let newName = `${base} (${index})${ext}`;
        while (existingNames.includes(newName)) {
            index++;
            newName = `${base} (${index})${ext}`;
        }
        existingNames.push(newName);

        try {
            return new File([originalFile], newName, { type: originalFile.type });
        } catch (_) {
            return {
                ...originalFile,
                name: newName,
                slice: (...args) => originalFile.slice(...args),
                size: originalFile.size,
                type: originalFile.type,
            };
        }
    }

    async function uploadFileEntries(entries, targetFolderId) {
        hideDropOverlay();
        if (!entries || entries.length === 0) return;

        // Check for upload conflicts on root-level files in target folder
        const flatNames = entries
            .filter((e) => !e.relativePath || !e.relativePath.includes('/'))
            .map((e) => e.file.name);

        if (flatNames.length > 0) {
            try {
                const confRes = await apiPost('check_upload_conflicts', {
                    folder_id: targetFolderId,
                    file_names: flatNames,
                    _skip_undo: true,
                });
                const conflicts = confRes.conflicts || [];
                if (conflicts.length > 0) {
                    const resolution = await promptUploadConflictResolution(conflicts);
                    if (resolution === 'cancel') {
                        return;
                    } else if (resolution === 'skip') {
                        entries = entries.filter((e) => !conflicts.includes(e.file.name));
                        if (entries.length === 0) {
                            toast('Dateien wurden übersprungen.');
                            return;
                        }
                    } else if (resolution === 'keep_both') {
                        const existingPool = [...conflicts];
                        for (const entry of entries) {
                            if (conflicts.includes(entry.file.name)) {
                                entry.file = renameConflictingFile(entry.file, existingPool);
                            }
                        }
                    }
                    // 'overwrite' proceeds as-is (and backend automatically archives the old version!)
                }
            } catch (err) {
                console.warn('Conflict check failed, proceeding with normal upload:', err);
            }
        }

        const panel = $('#upload-progress-panel');
        const statusLbl = $('#upload-status-label');
        const pctLbl = $('#upload-percent-label');
        const fill = $('#upload-progress-fill');
        pctLbl.textContent = '0%';
        fill.style.width = '0%';
        panel.classList.remove('hidden');

        const totalBytes = entries.reduce((acc, e) => acc + (e.file.size || 0), 0);
        let uploadedBytes = 0;
        let successCount = 0;

        activeUploadCount++;
        try {
            for (let i = 0; i < entries.length; i++) {
                const { file, relativePath } = entries[i];
                const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
                const uploadId = `${Date.now()}_${i}_${Math.random().toString(36).slice(2, 9)}`;

                statusLbl.textContent = `Lade hoch (${i + 1}/${entries.length}): ${file.name}`;

                try {
                    for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
                        const start = chunkIdx * CHUNK_SIZE;
                        const end = Math.min(file.size, start + CHUNK_SIZE);
                        const blob = file.slice(start, end);

                        const fd = new FormData();
                        fd.append('action', 'upload_chunk');
                        fd.append('csrf_token', state.csrfToken);
                        if (targetFolderId !== null) {
                            fd.append('folder_id', String(targetFolderId));
                        }
                        fd.append('upload_id', uploadId);
                        fd.append('chunk_index', String(chunkIdx));
                        fd.append('total_chunks', String(totalChunks));
                        fd.append('file_name', file.name);
                        fd.append('total_size', String(file.size));
                        fd.append('relative_path', relativePath || '');
                        fd.append('chunk', blob, file.name);

                        const res = await fetch('api.php?action=upload_chunk', {
                            method: 'POST',
                            credentials: 'same-origin',
                            headers: { 'X-CSRF-Token': state.csrfToken },
                            body: fd,
                        });
                        const data = await parseJsonResponse(res);
                        if (!res.ok || !data.ok) {
                            throw new Error(data.error || `Fehler bei ${file.name}`);
                        }

                        uploadedBytes += (end - start);
                        const pct = totalBytes > 0 ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100)) : 100;
                        pctLbl.textContent = `${pct}%`;
                        fill.style.width = `${pct}%`;
                    }
                    successCount++;
                } catch (err) {
                    toast(err.message, 'error');
                }
            }
        } finally {
            activeUploadCount = Math.max(0, activeUploadCount - 1);
            hideDropOverlay();
            panel.classList.add('hidden');
            fill.style.width = '0%';
        }

        if (successCount > 0) {
            toast(`${successCount} Datei(en) erfolgreich hochgeladen.`);
            await loadCurrentView();
        }
    }

    // WebDAV Info Modal
    $('#btn-webdav-info')?.addEventListener('click', () => {
        setMobileSidebarOpen(false);
        openWebdavModal();
    });

    function openWebdavModal(generatedToken = '') {
        const hasToken = !!(state.user?.has_webdav_token || generatedToken);
        const has2fa = !!(state.user?.totp_enabled || state.user?.email_2fa_enabled || state.user?.passkey_2fa_enabled);

        openModal('📡 WebDAV – Als Netzlaufwerk einbinden', `
            <p class="muted small" style="margin-top:0">
                Binden Sie Ihren Cloud-Speicher direkt als Laufwerk im Dateimanager ein – ganz ohne Zusatzsoftware:
            </p>
            <div class="form-group">
                <label>Ihre WebDAV-Serveradresse</label>
                <div class="form-row">
                    <input type="text" class="input" value="${esc(state.webdavUrl)}" readonly onclick="this.select()">
                    <button type="button" class="btn btn-primary" id="btn-copy-webdav">Kopieren</button>
                </div>
            </div>

            <div style="border:1px solid var(--border);border-radius:10px;padding:0.9rem;margin:0.9rem 0;background:var(--bg)">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                    <div>
                        <strong>🔑 WebDAV-App-Passwort ${has2fa ? '(Bei 2FA erforderlich)' : '(Empfohlen)'}</strong>
                        <div class="muted small">
                            Separates Geräte-Passwort für Netzlaufwerke, damit Ihr Hauptkonto trotz WebDAV durch 2FA geschützt bleibt.
                        </div>
                    </div>
                    <div style="display:flex;gap:0.4rem">
                        <button type="button" class="btn btn-primary btn-sm" id="btn-gen-dav-token">
                            ${hasToken ? '🔄 Neu erzeugen' : '➕ App-Passwort erstellen'}
                        </button>
                        ${hasToken ? `<button type="button" class="btn btn-danger btn-sm" id="btn-rev-dav-token">Widerrufen</button>` : ''}
                    </div>
                </div>
                ${generatedToken ? `
                <div class="alert alert-success" style="margin:0.75rem 0 0">
                    <div class="small">Ihr neues WebDAV-App-Passwort (bitte jetzt kopieren):</div>
                    <div class="form-row" style="margin-top:0.4rem">
                        <input type="text" class="input" value="${esc(generatedToken)}" readonly onclick="this.select()" style="font-family:monospace;font-weight:700">
                        <button type="button" class="btn btn-primary btn-sm" id="btn-copy-dav-token">Kopieren</button>
                    </div>
                </div>` : ''}
            </div>

            <div class="code-box small">
                <strong>Windows Explorer:</strong> Dieser PC → Netzlaufwerk verbinden → Adresse einfügen<br>
                <strong>macOS Finder:</strong> Gehe zu → Mit Server verbinden (⌘K) → Adresse einfügen<br>
                <strong>Linux (GNOME/KDE):</strong> <code>davs://${esc(state.webdavUrl.replace(/^https?:\/\//, ''))}</code><br>
                <strong>Benutzername:</strong> <code>${esc(state.user?.username)}</code> · <strong>Passwort:</strong> ${hasToken ? 'Ihr WebDAV-App-Passwort' : 'Ihr Konto-Passwort'}
            </div>
        `);

        $('#btn-copy-webdav')?.addEventListener('click', () => {
            navigator.clipboard?.writeText(state.webdavUrl);
            toast('WebDAV-Adresse kopiert!');
        });
        $('#btn-copy-dav-token')?.addEventListener('click', () => {
            navigator.clipboard?.writeText(generatedToken);
            toast('WebDAV-App-Passwort kopiert!');
        });
        $('#btn-gen-dav-token')?.addEventListener('click', async () => {
            try {
                const res = await apiPost('generate_webdav_token');
                if (res.user) state.user = res.user;
                openWebdavModal(res.app_password);
                toast('Neues WebDAV-App-Passwort erstellt!');
            } catch (err) {
                toast(err.message, 'error');
            }
        });
        $('#btn-rev-dav-token')?.addEventListener('click', async () => {
            if (!confirm('WebDAV-App-Passwort wirklich widerrufen?')) return;
            try {
                const res = await apiPost('revoke_webdav_token');
                if (res.user) state.user = res.user;
                openWebdavModal('');
                toast('WebDAV-App-Passwort widerrufen.');
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // PWA Service Worker & Install Prompt Capture
    let deferredPwaPrompt = null;

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('sw.js').catch(() => {});
        });
    }

    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredPwaPrompt = e;
    });

    window.addEventListener('appinstalled', () => {
        deferredPwaPrompt = null;
        toast('App wurde erfolgreich installiert!');
    });

    function isRunningAsPwa() {
        return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    }

    // Help & Manual Modal
    $('#btn-open-help')?.addEventListener('click', () => {
        setMobileSidebarOpen(false);
        openHelpModal('help-office');
    });
    $('#btn-open-help-top')?.addEventListener('click', () => {
        openHelpModal('help-office');
    });

    function openHelpModal(initialTab = 'help-office') {
        const davUrl = `${window.location.origin}/webdav.php/`;
        openModal('❓ Hilfe & Anleitung', `
            <div class="tabs" style="overflow-x:auto;white-space:nowrap;padding-bottom:0.35rem;margin-bottom:1rem">
                <button type="button" class="tab-btn ${initialTab === 'help-office' ? 'active' : ''}" data-help-tab="help-office">📝 Weboffice</button>
                <button type="button" class="tab-btn ${initialTab === 'help-shares' ? 'active' : ''}" data-help-tab="help-shares">🔗 Freigaben & Gäste</button>
                <button type="button" class="tab-btn ${initialTab === 'help-vault' ? 'active' : ''}" data-help-tab="help-vault">🔒 Tresor & 2FA</button>
                <button type="button" class="tab-btn ${initialTab === 'help-webdav' ? 'active' : ''}" data-help-tab="help-webdav">📡 Netzlaufwerk (WebDAV)</button>
                <button type="button" class="tab-btn ${initialTab === 'help-shortcuts' ? 'active' : ''}" data-help-tab="help-shortcuts">⌨️ Tastenkürzel</button>
            </div>

            <!-- Tab 1: Weboffice -->
            <div id="help-office" class="${initialTab === 'help-office' ? '' : 'hidden'}">
                <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:0.85rem;background:var(--bg)">
                    <h3 style="margin-top:0;display:flex;align-items:center;gap:0.5rem">
                        <span>📝</span><span>Weboffice (Word, Excel, PowerPoint)</span>
                    </h3>
                    <p class="small muted" style="margin-bottom:0.75rem">
                        Bearbeiten Sie Office-Dokumente direkt im Browser – allein oder gleichzeitig mit Kollegen und externen Gästen in Echtzeit.
                    </p>
                    <ul style="margin:0;padding-left:1.25rem;font-size:0.9rem;line-height:1.6">
                        <li><strong>Neues Dokument anlegen:</strong> Oben auf <code>➕ Neu</code> klicken oder Rechtsklick auf den Hintergrund ➔ <em>📘 Word</em>, <em>📗 Excel</em> oder <em>📙 PowerPoint</em>.</li>
                        <li><strong>Dokumente öffnen:</strong> Einfacher Klick auf eine Office-Datei öffnet diese automatisch im neuen Vollbild-Tab.</li>
                        <li><strong>👥 Echtzeit-Kollaboration:</strong> Mehrere Personen können zeitgleich im selben Dokument arbeiten. Jeder Teilnehmer hat eine eigene Cursor-Farbe und Namensmarkierung.</li>
                        <li><strong>💾 Automatisches Speichern:</strong> Alle Eingaben werden kontinuierlich im Hintergrund gesichert. Beim Schließen des Tabs wird die finale Version automatisch in PureCloud gespeichert.</li>
                        <li><strong>Sofortiges Zwischenspeichern:</strong> Drücken Sie im Weboffice jederzeit <kbd>Strg</kbd>+<kbd>S</kbd> oder klicken Sie auf das Disketten-Symbol, um sofort einen Revisionsstand zu erzeugen.</li>
                        <li><strong>🕒 Versionsverlauf:</strong> Vorherige Stände bleiben in PureCloud erhalten (Rechtsklick auf Datei ➔ <em>🕒 Versionen</em>).</li>
                    </ul>
                </div>
            </div>

            <!-- Tab 2: Freigaben & Gäste -->
            <div id="help-shares" class="${initialTab === 'help-shares' ? '' : 'hidden'}">
                <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:0.85rem;background:var(--bg)">
                    <h3 style="margin-top:0;display:flex;align-items:center;gap:0.5rem">
                        <span>🔗</span><span>Dateien & Ordner teilen</span>
                    </h3>
                    <p class="small muted" style="margin-bottom:0.75rem">
                        Teilen Sie Dateien mit anderen Cloud-Nutzern oder generieren Sie geschützte öffentliche Freigabe-Links für Kunden und Gäste.
                    </p>
                    <ul style="margin:0;padding-left:1.25rem;font-size:0.9rem;line-height:1.6">
                        <li><strong>Link erstellen:</strong> Rechtsklick auf Datei oder Ordner ➔ <em>🔗 Freigeben</em>.</li>
                        <li><strong>✏️ Im Weboffice bearbeiten:</strong> Erlaubt externen Gästen (ohne Cloud-Konto), das Dokument direkt im Weboffice mitzubearbeiten.</li>
                        <li><strong>📬 Digitaler Briefkasten (File-Drop):</strong> Bei Ordnern können Gäste Dateien hochladen, ohne den restlichen Ordnerinhalt zu sehen.</li>
                        <li><strong>Schutzoptionen:</strong> Links können mit Passwort, automatischem Ablaufdatum (z. B. nach 7 Tagen) und Download-Limit geschützt werden.</li>
                        <li><strong>📱 QR-Code:</strong> Im Freigabe-Dialog lässt sich mit einem Klick ein QR-Code für Smartphones erzeugen.</li>
                    </ul>
                </div>
            </div>

            <!-- Tab 3: Tresor & 2FA -->
            <div id="help-vault" class="${initialTab === 'help-vault' ? '' : 'hidden'}">
                <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:0.85rem;background:var(--bg)">
                    <h3 style="margin-top:0;display:flex;align-items:center;gap:0.5rem">
                        <span>🔒</span><span>Zero-Knowledge Tresor & Sicherheit</span>
                    </h3>
                    <p class="small muted" style="margin-bottom:0.75rem">
                        Sensible Unterlagen mit echter Ende-zu-Ende AES-256-GCM Verschlüsselung schützen.
                    </p>
                    <ul style="margin:0;padding-left:1.25rem;font-size:0.9rem;line-height:1.6">
                        <li><strong>In den Tresor legen:</strong> Dateien einfach per Drag & Drop auf <em>🔒 Tresor</em> in der linken Leiste ziehen oder per Rechtsklick verschlüsseln.</li>
                        <li><strong>Passwort-Sicherheit:</strong> Die Verschlüsselung erfolgt mit Ihrem persönlichen Passwort. Ohne dieses Passwort kann niemand (auch kein Administrator) auf den Inhalt zugreifen.</li>
                        <li><strong>🔐 Zwei-Faktor-Authentifizierung (2FA):</strong> Unter <em>👤 Profil</em> (unten links) ➔ <em>🔐 2FA</em> können Sie Authenticator-Apps (TOTP), Passkeys (Fingerabdruck / FaceID) oder E-Mail-Codes aktivieren.</li>
                    </ul>
                </div>
            </div>

            <!-- Tab 4: WebDAV -->
            <div id="help-webdav" class="${initialTab === 'help-webdav' ? '' : 'hidden'}">
                <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:0.85rem;background:var(--bg)">
                    <h3 style="margin-top:0;display:flex;align-items:center;gap:0.5rem">
                        <span>📡</span><span>Netzlaufwerk (WebDAV) einbinden</span>
                    </h3>
                    <p class="small muted" style="margin-bottom:0.75rem">
                        Binden Sie PureCloud direkt in den Windows Explorer, macOS Finder oder Smartphones ein.
                    </p>
                    <div style="background:var(--card-bg, #0f172a);padding:0.6rem 0.8rem;border-radius:8px;border:1px solid var(--border);font-family:monospace;font-size:0.85rem;margin-bottom:0.75rem;word-break:break-all">
                        ${esc(davUrl)}
                    </div>
                    <ul style="margin:0;padding-left:1.25rem;font-size:0.9rem;line-height:1.6">
                        <li><strong>Windows Explorer:</strong> „Dieser PC“ ➔ <em>Netzlaufwerk verbinden</em> ➔ Adresse oben eintragen.</li>
                        <li><strong>macOS Finder:</strong> <kbd>Cmd</kbd>+<kbd>K</kbd> ➔ Adresse eintragen und verbinden.</li>
                        <li><strong>Linux:</strong> Im Dateimanager unter <em>Andere Orte</em> ➔ <code>davs://${esc(window.location.host)}/webdav.php/</code></li>
                        <li><strong>App-Passwort:</strong> Unter <em>👤 Profil</em> ➔ <em>📡 WebDAV</em> können Sie ein separates Kennwort für Ihre Netzlaufwerke generieren.</li>
                    </ul>
                </div>
            </div>

            <!-- Tab 5: Tastenkürzel -->
            <div id="help-shortcuts" class="${initialTab === 'help-shortcuts' ? '' : 'hidden'}">
                <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;margin-bottom:0.85rem;background:var(--bg)">
                    <h3 style="margin-top:0;display:flex;align-items:center;gap:0.5rem">
                        <span>⌨️</span><span>Tastatur-Kurzbefehle & Gesten</span>
                    </h3>
                    <div style="display:grid;grid-template-columns:auto 1fr;gap:0.5rem 1rem;align-items:center;font-size:0.9rem">
                        <div><kbd>Strg</kbd>+<kbd>K</kbd></div><div>Universelle Schnellsuche nach allen Dateien</div>
                        <div><kbd>Strg</kbd>+<kbd>C</kbd></div><div>Ausgewählte Dateien kopieren</div>
                        <div><kbd>Strg</kbd>+<kbd>X</kbd></div><div>Ausgewählte Dateien ausschneiden</div>
                        <div><kbd>Strg</kbd>+<kbd>V</kbd></div><div>In aktuellen Ordner einfügen</div>
                        <div><kbd>Strg</kbd>+<kbd>Z</kbd></div><div>Letzte Aktion rückgängig machen (Verschieben, Löschen, etc.)</div>
                        <div><kbd>F1</kbd></div><div>Dieses Hilfefenster öffnen</div>
                        <div><kbd>F2</kbd></div><div>Ausgewählte Datei umbenennen</div>
                        <div><kbd>Leertaste</kbd></div><div>Schnellvorschau öffnen / schließen</div>
                        <div><kbd>Entf</kbd></div><div>In den Papierkorb verschieben</div>
                        <div><kbd>Esc</kbd></div><div>Dialoge, Vorschau oder Menüs schließen</div>
                        <div><kbd>◫</kbd> (Split-View)</div><div>Zweifenstermodus zum Vergleichen & Verschieben</div>
                    </div>
                </div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:1rem;border-top:1px solid var(--border);padding-top:0.85rem">
                <span class="small muted">Vollständiges Handbuch im Repository verfügbar</span>
                <a href="https://github.com/uWiiiDev/PureCloud/blob/main/HILFE.md" target="_blank" rel="noopener" class="btn btn-ghost btn-sm">
                    📖 Ausführliche HILFE.md öffnen ↗
                </a>
            </div>
        `, 'lg');

        // Tab switcher inside Help Modal
        const dialog = $('#modal-dialog');
        $$('[data-help-tab]', dialog).forEach((btn) => {
            btn.addEventListener('click', () => {
                const target = btn.dataset.helpTab;
                $$('[data-help-tab]', dialog).forEach((b) => b.classList.toggle('active', b === btn));
                ['help-office', 'help-shares', 'help-vault', 'help-webdav', 'help-shortcuts'].forEach((t) => {
                    const el = $(`#${t}`, dialog);
                    if (el) el.classList.toggle('hidden', t !== target);
                });
            });
        });
    }

    // User Profile & 2FA Security Modal
    $('#btn-profile-modal')?.addEventListener('click', () => {
        setMobileSidebarOpen(false);
        openProfileModal('tab-profile');
    });

    async function openProfileModal(initialTab = 'tab-profile', generatedDavToken = '') {
        if (!state.user) return;
        try {
            const sec = await apiGet({ action: '2fa_status' });
            const passkeyRows = (sec.passkeys || []).map((pk) => `
                <tr>
                    <td>🔑 <strong>${esc(pk.device_name)}</strong></td>
                    <td class="muted small">${esc((pk.created_at || '').slice(0, 10))}</td>
                    <td style="text-align:right">
                        <button type="button" class="btn btn-danger btn-sm" data-del-pk="${pk.id}">Entfernen</button>
                    </td>
                </tr>
            `).join('');

            const isInstalled = isRunningAsPwa();
            const hasDavToken = !!(state.user?.has_webdav_token || generatedDavToken);
            const has2fa = !!(sec.totp_enabled || sec.email_2fa_enabled || sec.passkey_2fa_enabled);
            const isAdmin = state.user.role === 'admin';

            openModal('👤 Einstellungen', `
                <div class="tabs">
                    <button type="button" class="tab-btn ${initialTab === 'tab-profile' ? 'active' : ''}" data-prof-tab="tab-profile">👤 Profil</button>
                    <button type="button" class="tab-btn ${initialTab === 'tab-2fa' ? 'active' : ''}" data-prof-tab="tab-2fa">🔐 2FA</button>
                    <button type="button" class="tab-btn ${initialTab === 'tab-webdav' ? 'active' : ''}" data-prof-tab="tab-webdav">📡 WebDAV</button>
                    <button type="button" class="tab-btn ${initialTab === 'tab-pwa' ? 'active' : ''}" data-prof-tab="tab-pwa">📱 App</button>
                    ${isAdmin ? `<button type="button" class="tab-btn" id="btn-open-admin-from-profile" title="Administration öffnen" style="margin-left:auto">⚙️</button>` : ''}
                </div>

                <!-- Tab 1: Profile, Theme & Password -->
                <div id="tab-profile" class="${initialTab === 'tab-profile' ? '' : 'hidden'}">
                    <div style="display:flex;justify-content:space-between;align-items:center;padding:0.75rem 0.9rem;border:1px solid var(--border);border-radius:10px;background:var(--bg);margin-bottom:0.9rem">
                        <div>
                            <strong>🌓 Erscheinungsbild (Design)</strong>
                            <div class="muted small">Zwischen dunklem und hellem Farbschema wechseln</div>
                        </div>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-modal-theme-toggle">
                            ${state.theme === 'dark' ? '☀️ Hell aktivieren' : '🌙 Dunkel aktivieren'}
                        </button>
                    </div>

                    <form id="profile-form">
                        <div class="form-group">
                            <label>Benutzername</label>
                            <input type="text" class="input" value="${esc(state.user.username)}" disabled>
                        </div>
                        <div class="form-row" style="margin-bottom:0.85rem">
                            <div style="flex:1">
                                <label class="small muted">Anzeigename</label>
                                <input type="text" name="display_name" class="input" value="${esc(state.user.display_name)}" required>
                            </div>
                            <div style="flex:1">
                                <label class="small muted">E-Mail-Adresse (für E-Mail-2FA)</label>
                                <input type="email" name="email" class="input" value="${esc(sec.email || '')}" placeholder="name@beispiel.de">
                            </div>
                        </div>
                        <hr style="border:none;border-top:1px solid var(--border);margin:0.9rem 0">
                        <p class="small muted" style="margin-top:0">Passwort ändern (leer lassen, wenn das Passwort gleich bleiben soll):</p>
                        <div class="form-row" style="margin-bottom:0.9rem">
                            <div style="flex:1">
                                <label class="small muted">Aktuelles Passwort</label>
                                <input type="password" name="current_password" class="input" placeholder="Nur bei Passwortänderung">
                            </div>
                            <div style="flex:1">
                                <label class="small muted">Neues Passwort (mind. 6 Zeichen)</label>
                                <input type="password" name="new_password" class="input" minlength="6" placeholder="Unverändert">
                            </div>
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">Profil speichern</button>
                    </form>
                </div>

                <!-- Tab 2: 2FA & Biometrics -->
                <div id="tab-2fa" class="${initialTab === 'tab-2fa' ? '' : 'hidden'}">
                    <!-- 1. TOTP Authenticator App -->
                    <div style="border:1px solid var(--border);border-radius:10px;padding:0.9rem;margin-bottom:0.9rem;background:var(--bg)">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem">
                            <div>
                                <strong>📱 Authenticator-App (TOTP)</strong>
                                <div class="muted small">Google/Microsoft Authenticator, Aegis, Bitwarden, Apple Passwörter</div>
                            </div>
                            ${sec.totp_enabled
                                ? `<button type="button" class="btn btn-danger btn-sm" id="btn-totp-disable">Deaktivieren</button>`
                                : `<button type="button" class="btn btn-primary btn-sm" id="btn-totp-start">Einrichten</button>`
                            }
                        </div>
                        <div id="totp-setup-box" class="hidden" style="margin-top:0.9rem;border-top:1px solid var(--border);padding-top:0.9rem"></div>
                    </div>

                    <!-- 2. Biometrie / Passkeys (WebAuthn) -->
                    <div style="border:1px solid var(--border);border-radius:10px;padding:0.9rem;margin-bottom:0.9rem;background:var(--bg)">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;margin-bottom:0.65rem">
                            <div>
                                <strong>🔑 Biometrie & Passkeys</strong>
                                <div class="muted small">Fingerabdruck (TouchID / Android), FaceID oder Windows Hello</div>
                            </div>
                            <button type="button" class="btn btn-primary btn-sm" id="btn-add-passkey">➕ Gerät hinzufügen</button>
                        </div>
                        <div class="file-table-wrap" style="margin-bottom:0.65rem">
                            <table class="file-table">
                                <tbody>${passkeyRows || '<tr><td colspan="3" class="empty-cell" style="padding:0.75rem !important">Noch kein Biometrie-Gerät registriert.</td></tr>'}</tbody>
                            </table>
                        </div>
                        <label class="small" style="display:flex;align-items:center;gap:0.45rem;cursor:pointer">
                            <input type="checkbox" id="chk-passkey-2fa" ${sec.passkey_2fa_enabled ? 'checked' : ''} ${(sec.passkeys || []).length === 0 ? 'disabled' : ''}>
                            <span>Beim Login mit Passwort zusätzlich Biometrie / Passkey als 2. Faktor verlangen</span>
                        </label>
                    </div>

                    <!-- 3. E-Mail-Einmalcode (2FA) -->
                    <div style="border:1px solid var(--border);border-radius:10px;padding:0.9rem;background:var(--bg)">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:0.75rem">
                            <div>
                                <strong>✉️ E-Mail-Einmalcode (2FA)</strong>
                                <div class="muted small">
                                    Sendet beim Login einen 6-stelligen Code an <strong>${esc(sec.email || 'keine E-Mail hinterlegt')}</strong>
                                </div>
                            </div>
                            ${sec.email_2fa_enabled
                                ? `<button type="button" class="btn btn-danger btn-sm" id="btn-email-2fa-disable">Deaktivieren</button>`
                                : `<button type="button" class="btn btn-primary btn-sm" id="btn-email-2fa-start">Testcode senden</button>`
                            }
                        </div>
                        <div id="email-2fa-setup-box" class="hidden" style="margin-top:0.85rem;border-top:1px solid var(--border);padding-top:0.85rem"></div>
                    </div>
                </div>

                <!-- Tab 3: WebDAV -->
                <div id="tab-webdav" class="${initialTab === 'tab-webdav' ? '' : 'hidden'}">
                    <p class="muted small" style="margin-top:0">
                        Binden Sie Ihren Cloud-Speicher direkt als Netzlaufwerk im Dateimanager ein – ganz ohne Zusatzsoftware:
                    </p>
                    <div class="form-group">
                        <label>Ihre WebDAV-Serveradresse</label>
                        <div class="form-row">
                            <input type="text" class="input" value="${esc(state.webdavUrl)}" readonly onclick="this.select()">
                            <button type="button" class="btn btn-primary" id="btn-copy-webdav">Kopieren</button>
                        </div>
                    </div>

                    <div style="border:1px solid var(--border);border-radius:10px;padding:0.9rem;margin:0.9rem 0;background:var(--bg)">
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;flex-wrap:wrap">
                            <div>
                                <strong>🔑 WebDAV-App-Passwort ${has2fa ? '(Bei 2FA erforderlich)' : '(Empfohlen)'}</strong>
                                <div class="muted small">
                                    Separates Geräte-Passwort für Netzlaufwerke, damit Ihr Hauptkonto trotz WebDAV durch 2FA geschützt bleibt.
                                </div>
                            </div>
                            <div style="display:flex;gap:0.4rem">
                                <button type="button" class="btn btn-primary btn-sm" id="btn-gen-dav-token">
                                    ${hasDavToken ? '🔄 Neu erzeugen' : '➕ App-Passwort erstellen'}
                                </button>
                                ${hasDavToken ? `<button type="button" class="btn btn-danger btn-sm" id="btn-rev-dav-token">Widerrufen</button>` : ''}
                            </div>
                        </div>
                        ${generatedDavToken ? `
                        <div class="alert alert-success" style="margin:0.75rem 0 0">
                            <div class="small">Ihr neues WebDAV-App-Passwort (bitte jetzt kopieren):</div>
                            <div class="form-row" style="margin-top:0.4rem">
                                <input type="text" class="input" value="${esc(generatedDavToken)}" readonly onclick="this.select()" style="font-family:monospace;font-weight:700">
                                <button type="button" class="btn btn-primary btn-sm" id="btn-copy-dav-token">Kopieren</button>
                            </div>
                        </div>` : ''}
                    </div>

                    <div class="code-box small">
                        <strong>Windows Explorer:</strong> Dieser PC → Netzlaufwerk verbinden → Adresse einfügen<br>
                        <strong>macOS Finder:</strong> Gehe zu → Mit Server verbinden (⌘K) → Adresse einfügen<br>
                        <strong>Linux (GNOME/KDE):</strong> <code>davs://${esc(state.webdavUrl.replace(/^https?:\/\//, ''))}</code><br>
                        <strong>Benutzername:</strong> <code>${esc(state.user?.username)}</code> · <strong>Passwort:</strong> ${hasDavToken ? 'Ihr WebDAV-App-Passwort' : 'Ihr Konto-Passwort'}
                    </div>
                </div>

                <!-- Tab 4: Progressive Web App (PWA) Installation -->
                <div id="tab-pwa" class="${initialTab === 'tab-pwa' ? '' : 'hidden'}">
                    <div style="border:1px solid var(--border);border-radius:10px;padding:1.1rem;background:var(--bg);text-align:center;margin-bottom:1rem">
                        <img src="manifest.php?icon=192" alt="App Icon" style="width:64px;height:64px;border-radius:14px;margin-bottom:0.5rem">
                        <h4 style="margin:0 0 0.3rem">${esc(state.appName)} als App nutzen</h4>
                        <p class="muted small" style="margin:0 0 1rem">
                            Installieren Sie die Cloud direkt auf Ihrem Startbildschirm oder Desktop – ohne Adressleiste und im Vollbildmodus wie eine native App.
                        </p>
                        ${isInstalled
                            ? `<div class="alert alert-success" style="margin-bottom:0">✅ Sie nutzen ${esc(state.appName)} bereits als installierte App!</div>`
                            : deferredPwaPrompt
                                ? `<button type="button" class="btn btn-primary btn-block" id="btn-install-pwa-now">📲 Jetzt als App installieren</button>`
                                : `<div class="code-box small" style="text-align:left">
                                    <strong>📱 Android (Chrome / Edge / Samsung):</strong><br>
                                    Tippen Sie oben rechts im Browser-Menü (<code>⋮</code>) auf <strong>„App installieren“</strong> bzw. <strong>„Zum Startbildschirm hinzufügen“</strong>.<br><br>
                                    <strong>🍏 iPhone & iPad (Safari):</strong><br>
                                    Tippen Sie unten auf das <strong>Teilen-Symbol</strong> (<code>⬆️</code>) und wählen Sie <strong>„Zum Home-Bildschirm“</strong>.<br><br>
                                    <strong>💻 Windows, macOS & Linux (Chrome / Edge):</strong><br>
                                    Klicken Sie rechts in der Adressleiste auf das <strong>Installieren-Symbol (⊕ / 🖥️)</strong>.
                                   </div>`
                        }
                    </div>
                </div>
            `);

            const body = $('#modal-body');

            // Tab switching
            $$('[data-prof-tab]', body).forEach((btn) => {
                btn.addEventListener('click', () => {
                    $$('[data-prof-tab]', body).forEach((b) => b.classList.remove('active'));
                    btn.classList.add('active');
                    ['tab-profile', 'tab-2fa', 'tab-webdav', 'tab-pwa'].forEach((tId) => {
                        $(`#${tId}`, body)?.classList.toggle('hidden', btn.dataset.profTab !== tId);
                    });
                });
            });

            // Open Admin Modal from Profile Menu
            $('#btn-open-admin-from-profile', body)?.addEventListener('click', () => {
                openAdminModal();
            });

            // Theme Toggle inside Profile Modal
            $('#btn-modal-theme-toggle', body)?.addEventListener('click', (e) => {
                state.theme = state.theme === 'dark' ? 'light' : 'dark';
                document.documentElement.setAttribute('data-theme', state.theme);
                localStorage.setItem('cloud_theme', state.theme);
                e.target.textContent = state.theme === 'dark' ? '☀️ Hell aktivieren' : '🌙 Dunkel aktivieren';
            });

            // WebDAV Controls inside Profile Modal
            $('#btn-copy-webdav', body)?.addEventListener('click', () => {
                navigator.clipboard?.writeText(state.webdavUrl);
                toast('WebDAV-Adresse kopiert!');
            });
            $('#btn-copy-dav-token', body)?.addEventListener('click', () => {
                navigator.clipboard?.writeText(generatedDavToken);
                toast('WebDAV-App-Passwort kopiert!');
            });
            $('#btn-gen-dav-token', body)?.addEventListener('click', async () => {
                try {
                    const res = await apiPost('generate_webdav_token');
                    if (res.user) state.user = res.user;
                    openProfileModal('tab-webdav', res.app_password);
                    toast('Neues WebDAV-App-Passwort erstellt!');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
            $('#btn-rev-dav-token', body)?.addEventListener('click', async () => {
                if (!confirm('WebDAV-App-Passwort wirklich widerrufen?')) return;
                try {
                    const res = await apiPost('revoke_webdav_token');
                    if (res.user) state.user = res.user;
                    openProfileModal('tab-webdav', '');
                    toast('WebDAV-App-Passwort widerrufen.');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            // 1-Click PWA Install Button
            $('#btn-install-pwa-now', body)?.addEventListener('click', async () => {
                if (!deferredPwaPrompt) return;
                deferredPwaPrompt.prompt();
                const choice = await deferredPwaPrompt.userChoice;
                if (choice && choice.outcome === 'accepted') {
                    deferredPwaPrompt = null;
                    openProfileModal('tab-pwa');
                }
            });

            // Save Profile & Password
            $('#profile-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                try {
                    const res = await apiPost('change_password', Object.fromEntries(fd.entries()));
                    if (res.user) state.user = res.user;
                    updateUserSidebar();
                    toast('Profil gespeichert.');
                    openProfileModal('tab-profile');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            // TOTP Setup
            $('#btn-totp-start', body)?.addEventListener('click', async () => {
                try {
                    const res = await apiPost('totp_setup');
                    const box = $('#totp-setup-box', body);
                    box.classList.remove('hidden');
                    box.innerHTML = `
                        <div style="display:flex;gap:1rem;align-items:center;flex-wrap:wrap">
                            <div>${res.qr_svg}</div>
                            <div style="flex:1;min-width:210px">
                                <p class="small muted" style="margin-top:0">
                                    1. Scannen Sie den QR-Code mit Ihrer Authenticator-App.<br>
                                    <span style="font-size:0.75rem">Manueller Schlüssel: <code>${esc(res.secret)}</code></span>
                                </p>
                                <form id="totp-verify-form">
                                    <div class="form-row">
                                        <input type="text" name="code" class="input" placeholder="6-stelliger Code" pattern="[0-9]*" inputmode="numeric" maxlength="6" required>
                                        <button type="submit" class="btn btn-primary">Aktivieren</button>
                                    </div>
                                </form>
                            </div>
                        </div>
                    `;
                    $('#totp-verify-form', box).querySelector('input').focus();
                    $('#totp-verify-form', box).addEventListener('submit', async (ev) => {
                        ev.preventDefault();
                        try {
                            const code = ev.target.code.value.trim();
                            const enRes = await apiPost('totp_enable', { code });
                            if (enRes.user) state.user = enRes.user;
                            toast('Authenticator-2FA (TOTP) erfolgreich aktiviert!');
                            openProfileModal('tab-2fa');
                        } catch (err) {
                            toast(err.message, 'error');
                        }
                    });
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            $('#btn-totp-disable', body)?.addEventListener('click', async () => {
                if (!confirm('Authenticator-2FA (TOTP) wirklich deaktivieren?')) return;
                try {
                    const res = await apiPost('totp_disable');
                    if (res.user) state.user = res.user;
                    toast('Authenticator-2FA deaktiviert.');
                    openProfileModal('tab-2fa');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            // Register Biometric Passkey
            $('#btn-add-passkey', body)?.addEventListener('click', async () => {
                if (!window.PublicKeyCredential) {
                    toast('Ihr Browser unterstützt keine WebAuthn-Passkeys.', 'error');
                    return;
                }
                try {
                    const opts = await apiPost('passkey_register_options');
                    const publicKey = {
                        rp: { name: opts.rpName, id: opts.rpId },
                        user: {
                            id: b64urlToUint8Array(opts.userIdB64),
                            name: opts.userName,
                            displayName: opts.userDisplayName,
                        },
                        challenge: b64urlToUint8Array(opts.challengeB64),
                        pubKeyCredParams: [
                            { type: 'public-key', alg: -7 },   // ES256
                            { type: 'public-key', alg: -257 }, // RS256
                        ],
                        timeout: 60000,
                        attestation: 'none',
                        authenticatorSelection: {
                            userVerification: 'preferred',
                            residentKey: 'preferred',
                        },
                        excludeCredentials: (opts.excludeCredentials || []).map((c) => ({
                            type: 'public-key',
                            id: b64urlToUint8Array(c.id),
                        })),
                    };

                    const cred = await navigator.credentials.create({ publicKey });
                    if (!cred) return;

                    let spkiB64 = '';
                    let alg = -7;
                    if (typeof cred.response.getPublicKey === 'function') {
                        const spki = cred.response.getPublicKey();
                        if (spki) spkiB64 = bufferToB64url(spki);
                    }
                    if (typeof cred.response.getPublicKeyAlgorithm === 'function') {
                        alg = cred.response.getPublicKeyAlgorithm() || -7;
                    }
                    let authDataB64 = '';
                    if (typeof cred.response.getAuthenticatorData === 'function') {
                        const ad = cred.response.getAuthenticatorData();
                        if (ad) authDataB64 = bufferToB64url(ad);
                    }

                    const devDefault = navigator.platform ? `Biometrie (${navigator.platform})` : 'Biometrie / Passkey';
                    const devName = prompt('Name für dieses Gerät (z. B. Smartphone, Laptop):', devDefault) || devDefault;

                    await apiPost('passkey_register_verify', {
                        credential_id: bufferToB64url(cred.rawId),
                        client_data_json: bufferToB64url(cred.response.clientDataJSON),
                        authenticator_data: authDataB64,
                        public_key_spki: spkiB64,
                        public_key_alg: alg,
                        device_name: devName,
                    });

                    toast('Biometrie / Passkey erfolgreich gespeichert!');
                    openProfileModal('tab-2fa');
                } catch (err) {
                    toast(err.message || 'Passkey-Einrichtung abgebrochen.', 'error');
                }
            });

            // Delete Passkey
            $$('[data-del-pk]', body).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!confirm('Diesen Passkey wirklich entfernen?')) return;
                    try {
                        await apiPost('passkey_delete', { passkey_id: Number(btn.dataset.delPk) });
                        toast('Passkey entfernt.');
                        openProfileModal('tab-2fa');
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

            // Email 2FA 2-Step Verification Setup (prevents accidental lockout!)
            $('#btn-email-2fa-start', body)?.addEventListener('click', async (e) => {
                e.target.disabled = true;
                e.target.textContent = 'Sende…';
                try {
                    const res = await apiPost('email_2fa_setup');
                    const box = $('#email-2fa-setup-box', body);
                    box.classList.remove('hidden');
                    box.innerHTML = `
                        <p class="small muted" style="margin-top:0">
                            Ein 6-stelliger Testcode wurde an <strong>${esc(res.masked_email)}</strong> gesendet (bitte ggf. auch im Spam-Ordner prüfen). Erst nach Eingabe des Codes wird E-Mail-2FA aktiviert:
                        </p>
                        <form id="email-2fa-verify-form" class="form-row">
                            <input type="text" name="code" class="input" placeholder="6-stelliger Code" pattern="[0-9]*" inputmode="numeric" maxlength="6" required>
                            <button type="submit" class="btn btn-primary">Bestätigen & Aktivieren</button>
                        </form>
                    `;
                    $('#email-2fa-verify-form', box).querySelector('input').focus();
                    $('#email-2fa-verify-form', box).addEventListener('submit', async (ev) => {
                        ev.preventDefault();
                        try {
                            const code = ev.target.code.value.trim();
                            const enRes = await apiPost('email_2fa_enable', { code });
                            if (enRes.user) state.user = enRes.user;
                            toast('E-Mail-2FA erfolgreich bestätigt und aktiviert!');
                            openProfileModal('tab-2fa');
                        } catch (err) {
                            toast(err.message, 'error');
                        }
                    });
                } catch (err) {
                    toast(err.message, 'error');
                    e.target.disabled = false;
                    e.target.textContent = 'Testcode senden';
                }
            });

            $('#btn-email-2fa-disable', body)?.addEventListener('click', async () => {
                try {
                    const res = await apiPost('email_2fa_disable');
                    if (res.user) state.user = res.user;
                    toast('E-Mail-2FA deaktiviert.');
                    openProfileModal('tab-2fa');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            // Toggle Passkey 2FA checkbox
            $('#chk-passkey-2fa', body)?.addEventListener('change', async () => {
                try {
                    const passkey2fa = $('#chk-passkey-2fa', body).checked;
                    await apiPost('toggle_2fa_flags', { passkey_2fa_enabled: passkey2fa });
                    toast('2FA-Einstellung gespeichert.');
                } catch (err) {
                    toast(err.message, 'error');
                    openProfileModal('tab-2fa');
                }
            });
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    // Admin User & Quota Management Modal
    $('#btn-admin-modal')?.addEventListener('click', () => openAdminModal('adm-users'));

    async function openAdminModal(initialTab = 'adm-users') {
        const activeTab = typeof initialTab === 'string' ? initialTab : 'adm-users';
        try {
            const res = await apiGet({ action: 'admin_users' });
            const users = res.users || [];
            const groups = res.groups || [];
            const groupFolders = res.group_folders || [];
            const settings = res.settings || {};
            const ldapAvailable = res.ldap_available ?? true;

            const rows = users.map((u) => {
                const quotaMb = u.quota_bytes > 0 ? Math.round(u.quota_bytes / 1048576) : 0;
                return `
                    <tr>
                        <td>
                            <strong>${esc(u.display_name)}</strong>
                            <div class="muted small">@${esc(u.username)} · ${u.file_count} Dateien</div>
                        </td>
                        <td>
                            <span class="badge">${u.role === 'admin' ? '👑 Admin' : '👤 User'}</span>
                            ${u.auth_source === 'ldap' ? '<span class="badge" style="background:#3b82f622;color:#3b82f6;border:1px solid #3b82f644;margin-left:0.25rem">🔑 LDAP</span>' : ''}
                        </td>
                        <td class="small">
                            ${formatBytes(u.used_bytes)} / ${u.quota_bytes > 0 ? formatBytes(u.quota_bytes) : '∞'}
                        </td>
                        <td style="text-align:right">
                            <button type="button" class="btn btn-ghost btn-sm" data-edit-user='${esc(JSON.stringify({ ...u, quota_mb: quotaMb }))}'>✏️ Bearbeiten</button>
                            ${u.id !== state.user.id ? `<button type="button" class="btn btn-danger btn-sm" data-del-user="${u.id}">🗑️</button>` : ''}
                        </td>
                    </tr>
                `;
            }).join('');

            const groupRows = groups.map((g) => {
                const memberBadges = (g.members || []).map((m) => `<span class="badge">👤 ${esc(m.display_name)}</span>`).join(' ');
                return `
                    <tr>
                        <td><strong>👪 ${esc(g.name)}</strong></td>
                        <td>${memberBadges || '<span class="muted small">Keine Mitglieder</span>'}</td>
                        <td style="text-align:right;white-space:nowrap">
                            <button type="button" class="btn btn-ghost btn-sm" data-edit-grp='${esc(JSON.stringify(g))}'>✏️</button>
                            <button type="button" class="btn btn-danger btn-sm" data-del-grp-adm="${g.id}">🗑️</button>
                        </td>
                    </tr>
                `;
            }).join('');

            const memberCheckboxes = users.map((u) => `
                <label style="display:inline-flex;align-items:center;gap:0.35rem;padding:0.35rem 0.6rem;border:1px solid var(--border);border-radius:8px;cursor:pointer;font-size:0.86rem">
                    <input type="checkbox" name="grp_member" value="${u.id}">
                    <span>${esc(u.display_name)} <span class="muted">(@${esc(u.username)})</span></span>
                </label>
            `).join('');

            const gfRows = groupFolders.map((gf) => {
                const gBadges = (gf.group_names || []).map((gn) => `<span class="badge badge-shared">👪 ${esc(gn)}</span>`).join(' ');
                return `
                    <tr>
                        <td>
                            <strong>📁 ${esc(gf.name)}</strong>
                            <div class="muted small">${gf.file_count} Dateien · ${formatBytes(gf.used_bytes)}</div>
                        </td>
                        <td>${gBadges || '<span class="muted small">—</span>'}</td>
                        <td class="small">${gf.permission === 'write' ? '✏️ Lesen & Schreiben' : '👁️ Nur Lesen'}</td>
                        <td style="text-align:right;white-space:nowrap">
                            <button type="button" class="btn btn-ghost btn-sm" data-edit-gf='${esc(JSON.stringify(gf))}'>✏️</button>
                            <button type="button" class="btn btn-danger btn-sm" data-del-gf="${gf.id}">🗑️</button>
                        </td>
                    </tr>
                `;
            }).join('');

            const gfGroupCheckboxes = groups.map((g) => `
                <label style="display:inline-flex;align-items:center;gap:0.35rem;padding:0.35rem 0.6rem;border:1px solid var(--border);border-radius:8px;cursor:pointer;font-size:0.86rem">
                    <input type="checkbox" name="gf_group" value="${g.id}">
                    <span>👪 ${esc(g.name)} <span class="muted">(${(g.members || []).length})</span></span>
                </label>
            `).join('');

            openModal('⚙️ Administration', `
                <div class="tabs">
                    <button type="button" class="tab-btn ${activeTab === 'adm-users' ? 'active' : ''}" data-adm-tab="adm-users">👥 Benutzer</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-groups' ? 'active' : ''}" data-adm-tab="adm-groups">👪 Gruppen</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-group-folders' ? 'active' : ''}" data-adm-tab="adm-group-folders">📂 Teamordner</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-settings' ? 'active' : ''}" data-adm-tab="adm-settings">🛠️ System</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-ldap' ? 'active' : ''}" data-adm-tab="adm-ldap">🔑 LDAP / AD</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-audit' ? 'active' : ''}" data-adm-tab="adm-audit">🛡️ Audit</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-update' ? 'active' : ''}" data-adm-tab="adm-update">🚀 Update</button>
                    <button type="button" class="tab-btn ${activeTab === 'adm-diagnostics' ? 'active' : ''}" data-adm-tab="adm-diagnostics">🩺 Diagnose</button>
                </div>

                <div id="adm-users" class="${activeTab === 'adm-users' ? '' : 'hidden'}">
                    <div class="file-table-wrap" style="margin-bottom:1rem">
                        <table class="file-table">
                            <thead><tr><th>Benutzer</th><th>Rolle</th><th>Speicher / Quota</th><th style="text-align:right">Aktion</th></tr></thead>
                            <tbody>${rows}</tbody>
                        </table>
                    </div>

                    <form id="admin-create-user-form" style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg)">
                        <h4 style="margin:0 0 0.65rem">➕ Neuen Benutzer anlegen</h4>
                        <div class="form-row" style="margin-bottom:0.75rem">
                            <div style="flex:1">
                                <label class="small muted">Benutzername</label>
                                <input type="text" name="username" class="input" placeholder="z. B. maria" required>
                            </div>
                            <div style="flex:1">
                                <label class="small muted">Anzeigename</label>
                                <input type="text" name="display_name" class="input" placeholder="Maria Muster" required>
                            </div>
                        </div>
                        <div class="form-row" style="margin-bottom:0.75rem">
                            <div style="flex:1">
                                <label class="small muted">Passwort (mind. 6 Zeichen)</label>
                                <input type="password" name="password" class="input" required minlength="6">
                            </div>
                            <div style="width:140px">
                                <label class="small muted">Rolle</label>
                                <select name="role" class="input">
                                    <option value="user">Benutzer</option>
                                    <option value="admin">Administrator</option>
                                </select>
                            </div>
                            <div style="width:160px">
                                <label class="small muted">Quota in MB (0 = ∞)</label>
                                <input type="number" name="quota_mb" class="input" value="5120" min="0">
                            </div>
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">➕ Benutzer anlegen</button>
                    </form>
                </div>

                <div id="adm-groups" class="${activeTab === 'adm-groups' ? '' : 'hidden'}">
                    <p class="small muted" style="margin-top:0">
                        Hier legen Sie Benutzergruppen an und ordnen diesen Mitglieder zu.
                    </p>
                    <div class="file-table-wrap" style="margin-bottom:1rem">
                        <table class="file-table">
                            <thead><tr><th>Gruppe</th><th>Mitglieder</th><th style="text-align:right">Aktion</th></tr></thead>
                            <tbody>${groupRows || '<tr><td colspan="3" class="empty-cell">Noch keine Benutzergruppen angelegt.</td></tr>'}</tbody>
                        </table>
                    </div>

                    <form id="admin-save-group-form" style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg)">
                        <input type="hidden" name="group_id" id="adm-grp-id" value="">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.6rem">
                            <h4 id="adm-grp-form-title" style="margin:0">➕ Neue Benutzergruppe anlegen</h4>
                            <button type="button" class="btn btn-ghost btn-sm hidden" id="btn-adm-grp-cancel">Abbrechen</button>
                        </div>
                        <div class="form-group">
                            <label class="small muted">Gruppenname (z. B. Team, Vorstand, Buchhaltung)</label>
                            <input type="text" name="name" id="adm-grp-name" class="input" placeholder="Gruppenname…" required>
                        </div>
                        <div class="form-group">
                            <label class="small muted">Mitglieder auswählen</label>
                            <div style="display:flex;flex-wrap:wrap;gap:0.45rem;margin-top:0.25rem">
                                ${memberCheckboxes}
                            </div>
                        </div>
                        <button type="submit" class="btn btn-primary btn-block" id="btn-adm-grp-submit">💾 Gruppe speichern</button>
                    </form>
                </div>

                <div id="adm-group-folders" class="${activeTab === 'adm-group-folders' ? '' : 'hidden'}">
                    <p class="small muted" style="margin-top:0">
                        Hier angelegte Gruppenordner erscheinen automatisch auf der Hauptebene (<strong>📁 Dateien</strong>) aller Mitglieder der zugewiesenen Gruppe(n) – ohne im persönlichen Dateibereich des Administrators aufzutauchen.
                    </p>
                    <div class="file-table-wrap" style="margin-bottom:1rem">
                        <table class="file-table">
                            <thead><tr><th>Gruppenordner</th><th>Zugewiesene Gruppen</th><th>Berechtigung</th><th style="text-align:right">Aktion</th></tr></thead>
                            <tbody>${gfRows || '<tr><td colspan="4" class="empty-cell">Noch keine Gruppenordner angelegt.</td></tr>'}</tbody>
                        </table>
                    </div>

                    ${groups.length > 0 ? `
                    <form id="admin-save-gf-form" style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg)">
                        <input type="hidden" name="folder_id" id="adm-gf-id" value="">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.6rem">
                            <h4 id="adm-gf-form-title" style="margin:0">➕ Neuen Gruppenordner anlegen</h4>
                            <button type="button" class="btn btn-ghost btn-sm hidden" id="btn-adm-gf-cancel">Abbrechen</button>
                        </div>
                        <div class="form-row" style="margin-bottom:0.75rem">
                            <div style="flex:2">
                                <label class="small muted">Ordnername (z. B. Projekte, Buchhaltung, Team-Austausch)</label>
                                <input type="text" name="name" id="adm-gf-name" class="input" placeholder="Name des Gruppenordners…" required>
                            </div>
                            <div style="flex:1">
                                <label class="small muted">Berechtigung</label>
                                <select name="permission" id="adm-gf-perm" class="input">
                                    <option value="write">✏️ Lesen & Schreiben</option>
                                    <option value="read">👁️ Nur Lesen</option>
                                </select>
                            </div>
                        </div>
                        <div class="form-group">
                            <label class="small muted">Für folgende Benutzergruppe(n) freischalten</label>
                            <div style="display:flex;flex-wrap:wrap;gap:0.45rem;margin-top:0.25rem">
                                ${gfGroupCheckboxes}
                            </div>
                        </div>
                        <button type="submit" class="btn btn-primary btn-block">💾 Gruppenordner speichern</button>
                    </form>` : '<p class="muted small">Bitte legen Sie zuerst im Reiter <strong>👪 Gruppen</strong> mindestens eine Benutzergruppe an.</p>'}
                </div>

                <div id="adm-settings" class="${activeTab === 'adm-settings' ? '' : 'hidden'}">
                    <form id="admin-settings-form">
                        <div class="form-group">
                            <label>Name der Cloud</label>
                            <input type="text" name="app_name" class="input" value="${esc(settings.app_name || 'PureCloud')}" required>
                        </div>
                        <div class="form-group">
                            <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer">
                                <input type="checkbox" name="enable_webdav" value="1" ${(settings.enable_webdav ?? '1') === '1' ? 'checked' : ''}>
                                <span>WebDAV-Netzlaufwerk-Schnittstelle aktivieren</span>
                            </label>
                        </div>
                        <div class="form-group">
                            <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer">
                                <input type="checkbox" name="onlyoffice_enabled" value="1" ${(settings.onlyoffice_enabled ?? '0') === '1' ? 'checked' : ''}>
                                <span>Weboffice (OnlyOffice) für Word-, Excel- & PowerPoint-Dokumente aktivieren</span>
                            </label>
                        </div>
                        <div class="form-row" style="margin-bottom:0.75rem;padding:0.65rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
                            <div style="flex:2">
                                <label class="small muted">Weboffice-Server URL</label>
                                <input type="url" name="onlyoffice_url" class="input" value="${esc(settings.onlyoffice_url || '')}" placeholder="https://office.ihre-domain.de">
                            </div>
                            <div style="flex:2">
                                <label class="small muted">JWT Secret / Schlüssel (Sicherheit)</label>
                                <input type="password" name="onlyoffice_jwt_secret" class="input" value="${esc(settings.onlyoffice_jwt_secret || '')}" placeholder="Schlüssel eintragen">
                            </div>
                        </div>
                        <div class="form-group">
                            <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer">
                                <input type="checkbox" name="pdf_studio_enabled" value="1" ${(settings.pdf_studio_enabled ?? '1') === '1' ? 'checked' : ''}>
                                <span>PDF-Werkstatt-Integration (PDF bearbeiten, OCR, Seiten sortieren) aktivieren</span>
                            </label>
                        </div>
                        <div class="form-row" style="margin-bottom:0.75rem;padding:0.65rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
                            <div style="flex:1">
                                <label class="small muted">PDF-Werkstatt URL</label>
                                <input type="text" name="pdf_studio_url" class="input" value="${esc(settings.pdf_studio_url || '/pdf-werkstatt/')}" placeholder="/pdf-werkstatt/">
                            </div>
                        </div>
                        <div class="form-group">
                            <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer">
                                <input type="checkbox" name="photo_studio_enabled" value="1" ${(settings.photo_studio_enabled ?? '1') === '1' ? 'checked' : ''}>
                                <span>Photo-Werkstatt-Integration (Freistellen, Retusche, Zensur, Filter) aktivieren</span>
                            </label>
                        </div>
                        <div class="form-row" style="margin-bottom:0.75rem;padding:0.65rem;border:1px solid var(--border);border-radius:8px;background:var(--bg)">
                            <div style="flex:1">
                                <label class="small muted">Photo-Werkstatt URL</label>
                                <input type="text" name="photo_studio_url" class="input" value="${esc(settings.photo_studio_url || '/photowerkstatt/')}" placeholder="/photowerkstatt/">
                            </div>
                        </div>
                        <div class="form-row" style="margin-bottom:0.75rem">
                            <div style="flex:2">
                                <label class="small muted">GitHub Repository (Owner/Repo)</label>
                                <input type="text" name="github_repo" class="input" value="${esc(settings.github_repo || 'uWiiiDev/PureCloud')}">
                            </div>
                            <div style="flex:1">
                                <label class="small muted">Branch</label>
                                <input type="text" name="github_branch" class="input" value="${esc(settings.github_branch || 'main')}">
                            </div>
                        </div>
                        <div class="form-group" style="margin-bottom:0.85rem">
                            <label class="small muted">Automatische Papierkorb-Leerung (Tage, 0 = nie)</label>
                            <input type="number" name="trash_auto_purge_days" class="input" value="${esc(settings.trash_auto_purge_days ?? '30')}" min="0">
                            <div class="small muted" style="margin-top:0.25rem">Dateien im Papierkorb, die älter als diese Anzahl an Tagen sind, werden automatisch endgültig gelöscht.</div>
                        </div>
                        <div class="form-group" style="margin-bottom:0.85rem">
                            <label class="small muted">Maximale Anzahl Vorversionen pro Datei (0 = deaktiviert)</label>
                            <input type="number" name="max_file_versions" class="input" value="${esc(settings.max_file_versions ?? '10')}" min="0" max="100">
                            <div class="small muted" style="margin-top:0.25rem">Legt fest, wie viele ältere Versionen bei Änderungen an einer Datei maximal aufbewahrt werden (Standard: 10). Bei 0 wird die Versionshistorie deaktiviert. Beim Absenken werden überzählige ältere Versionen automatisch bereinigt.</div>
                        </div>

                        <div style="border:1px solid var(--border);border-radius:10px;padding:0.9rem;margin-bottom:1rem;background:var(--bg)">
                            <h4 style="margin:0 0 0.5rem;display:flex;align-items:center;gap:0.4rem">
                                <span>🛡️</span><span>Passwort- & Sicherheitsrichtlinien</span>
                            </h4>
                            <div class="form-row" style="margin-bottom:0.75rem">
                                <div style="flex:1">
                                    <label class="small muted">Mindestlänge des Passworts</label>
                                    <select name="password_min_length" class="input">
                                        <option value="6" ${settings.password_min_length === '6' ? 'selected' : ''}>Mindestens 6 Zeichen</option>
                                        <option value="8" ${(settings.password_min_length || '8') === '8' ? 'selected' : ''}>Mindestens 8 Zeichen (Empfohlen)</option>
                                        <option value="10" ${settings.password_min_length === '10' ? 'selected' : ''}>Mindestens 10 Zeichen</option>
                                        <option value="12" ${settings.password_min_length === '12' ? 'selected' : ''}>Mindestens 12 Zeichen (Sehr sicher)</option>
                                        <option value="16" ${settings.password_min_length === '16' ? 'selected' : ''}>Mindestens 16 Zeichen</option>
                                    </select>
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">Passwort-Gültigkeit (Ablauf)</label>
                                    <select name="password_max_age_days" class="input">
                                        <option value="0" ${(settings.password_max_age_days || '0') === '0' ? 'selected' : ''}>Läuft nie ab</option>
                                        <option value="60" ${settings.password_max_age_days === '60' ? 'selected' : ''}>Alle 60 Tage erneuern</option>
                                        <option value="90" ${settings.password_max_age_days === '90' ? 'selected' : ''}>Alle 90 Tage erneuern</option>
                                        <option value="180" ${settings.password_max_age_days === '180' ? 'selected' : ''}>Alle 180 Tage erneuern</option>
                                        <option value="365" ${settings.password_max_age_days === '365' ? 'selected' : ''}>Jährlich erneuern (365 Tage)</option>
                                    </select>
                                </div>
                            </div>
                            <div style="display:flex;flex-direction:column;gap:0.45rem">
                                <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer;font-size:0.88rem">
                                    <input type="checkbox" name="password_require_mixed" value="1" ${(settings.password_require_mixed ?? '0') === '1' ? 'checked' : ''}>
                                    <span>Groß- und Kleinbuchstaben vorschreiben (A-Z und a-z)</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer;font-size:0.88rem">
                                    <input type="checkbox" name="password_require_numbers" value="1" ${(settings.password_require_numbers ?? '0') === '1' ? 'checked' : ''}>
                                    <span>Mindestens eine Ziffer vorschreiben (0-9)</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer;font-size:0.88rem">
                                    <input type="checkbox" name="password_require_special" value="1" ${(settings.password_require_special ?? '0') === '1' ? 'checked' : ''}>
                                    <span>Mindestens ein Sonderzeichen vorschreiben (z. B. !?@#$%)</span>
                                </label>
                                <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer;font-size:0.88rem;margin-top:0.25rem;padding-top:0.45rem;border-top:1px solid var(--border)">
                                    <input type="checkbox" name="enforce_2fa" value="1" ${(settings.enforce_2fa ?? '0') === '1' ? 'checked' : ''}>
                                    <span><strong>2FA-Pflicht:</strong> Zwei-Faktor-Authentifizierung für alle Benutzer verpflichtend vorschreiben</span>
                                </label>
                            </div>
                        </div>

                        <button type="submit" class="btn btn-primary">Einstellungen speichern</button>
                    </form>

                    <div style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg);margin-top:1.25rem">
                        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem">
                            <div>
                                <h4 style="margin:0 0 0.2rem">🧹 Speicher-Optimierer (Duplikate-Finder)</h4>
                                <div class="small muted">Findet mehrfach hochgeladene, identische Dateien und gibt Speicherplatz frei.</div>
                            </div>
                            <button type="button" class="btn btn-secondary btn-sm" id="btn-adm-find-duplicates">🔍 Duplikate suchen</button>
                        </div>
                    </div>

                    <div style="border:1px solid var(--border);border-left:3px solid var(--primary);border-radius:10px;padding:0.85rem;background:var(--bg);margin-top:0.75rem">
                        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:0.5rem">
                            <div>
                                <h4 style="margin:0 0 0.2rem">📦 1-Klick Disaster-Recovery Backup</h4>
                                <div class="small muted">Erstellt einen konsistenten atomaren SQLite-Snapshot und sichert alle Einstellungen als ZIP-Archiv.</div>
                            </div>
                            <a href="api.php?action=admin_download_backup" class="btn btn-primary btn-sm" download>⬇️ Backup herunterladen (.zip)</a>
                        </div>
                    </div>
                </div>

                <div id="adm-ldap" class="${activeTab === 'adm-ldap' ? '' : 'hidden'}">
                    <div style="border:1px solid var(--border);border-left:3px solid var(--primary);border-radius:10px;padding:0.85rem;background:var(--bg);margin-bottom:1rem">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:0.5rem">
                            <div>
                                <h4 style="margin:0 0 0.25rem;display:flex;align-items:center;gap:0.4rem">
                                    <span>🔑</span><span>Zentraler Verzeichnisdienst (LDAP / Active Directory)</span>
                                </h4>
                                <div class="small muted" style="line-height:1.4">
                                    Ermöglicht Benutzern die direkte Anmeldung mit ihren bestehenden Unternehmens- oder Schul-Zugangsdaten (Active Directory, OpenLDAP, FreeIPA, Synology NAS). Benutzer werden beim ersten Login automatisch in PureCloud angelegt (Just-In-Time).
                                </div>
                            </div>
                            <div>
                                ${ldapAvailable
                                    ? '<span class="badge" style="background:#10b98122;color:#10b981;border:1px solid #10b98144">✓ ext-ldap geladen</span>'
                                    : '<span class="badge" style="background:#ef444422;color:#ef4444;border:1px solid #ef444444">⚠️ ext-ldap fehlt</span>'}
                            </div>
                        </div>
                    </div>

                    <div style="display:flex;gap:0.5rem;flex-wrap:wrap;align-items:center;margin-bottom:1rem">
                        <span class="small muted" style="font-weight:600">Schnell-Vorlagen:</span>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-ldap-preset-ad" style="border:1px solid var(--border)">🪟 Active Directory</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-ldap-preset-openldap" style="border:1px solid var(--border)">🐧 OpenLDAP / Synology</button>
                        <button type="button" class="btn btn-ghost btn-sm" id="btn-ldap-preset-testserver" style="border:1px solid var(--border)">🧪 Live Testserver</button>
                    </div>

                    <form id="admin-ldap-form">
                        <div class="form-group" style="margin-bottom:0.85rem">
                            <label style="display:flex;align-items:center;gap:0.45rem;cursor:pointer;font-weight:600;font-size:0.95rem">
                                <input type="checkbox" name="ldap_enabled" id="ldap-enabled-cb" value="1" ${(settings.ldap_enabled ?? '0') === '1' ? 'checked' : ''}>
                                <span>LDAP- / Active-Directory-Authentifizierung aktivieren</span>
                            </label>
                            <div class="small muted" style="margin-left:1.6rem;margin-top:0.2rem">
                                Wenn aktiviert, können sich Benutzer mit ihren LDAP-Zugangsdaten anmelden. Der lokale Administrator bleibt als Notfallzugang stets erhalten.
                            </div>
                        </div>

                        <div style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg);margin-bottom:1rem">
                            <h4 style="margin:0 0 0.65rem">📡 Verbindung & Server</h4>
                            <div class="form-row" style="margin-bottom:0.75rem">
                                <div style="flex:2">
                                    <label class="small muted">Server Hostname oder IP</label>
                                    <input type="text" name="ldap_host" id="ldap-host" class="input" value="${esc(settings.ldap_host || '')}" placeholder="z. B. dc01.firma.local oder 192.168.1.10">
                                </div>
                                <div style="width:110px">
                                    <label class="small muted">Port</label>
                                    <input type="number" name="ldap_port" id="ldap-port" class="input" value="${esc(settings.ldap_port || '389')}" min="1" max="65535">
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">Verschlüsselung</label>
                                    <select name="ldap_encryption" id="ldap-encryption" class="input">
                                        <option value="none" ${(settings.ldap_encryption || 'none') === 'none' ? 'selected' : ''}>Keine (Port 389)</option>
                                        <option value="tls" ${settings.ldap_encryption === 'tls' ? 'selected' : ''}>StartTLS (Port 389)</option>
                                        <option value="ssl" ${settings.ldap_encryption === 'ssl' ? 'selected' : ''}>LDAPS / SSL (Port 636)</option>
                                    </select>
                                </div>
                            </div>

                            <div class="form-row" style="margin-bottom:0.5rem">
                                <div style="flex:1">
                                    <label class="small muted">Dienstkonto (Bind-DN oder UPN)</label>
                                    <input type="text" name="ldap_bind_dn" id="ldap-bind-dn" class="input" value="${esc(settings.ldap_bind_dn || '')}" placeholder="CN=purecloud-svc,OU=Dienste,DC=firma,DC=local">
                                    <div class="small muted" style="margin-top:0.2rem">Dienstkonto zum Durchsuchen des Verzeichnisses (reine Leserechte genügen).</div>
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">Dienstkonto Passwort</label>
                                    <input type="password" name="ldap_bind_password" id="ldap-bind-password" class="input" placeholder="${settings.ldap_bind_password ? '•••••••••••• (Gespeichert - leer lassen)' : 'Passwort des Dienstkontos'}">
                                </div>
                            </div>
                        </div>

                        <div style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg);margin-bottom:1rem">
                            <h4 style="margin:0 0 0.65rem">🔍 Benutzer-Suche & Struktur</h4>
                            <div class="form-row" style="margin-bottom:0.75rem">
                                <div style="flex:1">
                                    <label class="small muted">Such-Basis (Base-DN)</label>
                                    <input type="text" name="ldap_base_dn" id="ldap-base-dn" class="input" value="${esc(settings.ldap_base_dn || '')}" placeholder="DC=firma,DC=local oder OU=Mitarbeiter,DC=firma,DC=local">
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">Benutzer-Filter (%s = Login-Name)</label>
                                    <input type="text" name="ldap_user_filter" id="ldap-user-filter" class="input" value="${esc(settings.ldap_user_filter || '(&(objectClass=inetOrgPerson)(uid=%s))')}" placeholder="(&(objectClass=inetOrgPerson)(uid=%s))">
                                </div>
                            </div>
                            <div class="form-row" style="margin-bottom:0.5rem">
                                <div style="flex:1">
                                    <label class="small muted">Benutzername-Attribut</label>
                                    <input type="text" name="ldap_username_attr" id="ldap-username-attr" class="input" value="${esc(settings.ldap_username_attr || 'uid')}" placeholder="uid (OpenLDAP) oder sAMAccountName (AD)">
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">Anzeigename-Attribut</label>
                                    <input type="text" name="ldap_display_name_attr" id="ldap-display-name-attr" class="input" value="${esc(settings.ldap_display_name_attr || 'cn')}" placeholder="cn oder displayName">
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">E-Mail-Attribut</label>
                                    <input type="text" name="ldap_email_attr" id="ldap-email-attr" class="input" value="${esc(settings.ldap_email_attr || 'mail')}" placeholder="mail">
                                </div>
                            </div>
                        </div>

                        <div style="border:1px solid var(--border);border-radius:10px;padding:0.85rem;background:var(--bg);margin-bottom:1rem">
                            <h4 style="margin:0 0 0.65rem">👪 Gruppen & Speicherplatz (Quota)</h4>
                            <div class="form-group" style="margin-bottom:0.75rem">
                                <label style="display:flex;align-items:center;gap:0.4rem;cursor:pointer">
                                    <input type="checkbox" name="ldap_sync_groups" id="ldap-sync-groups" value="1" ${(settings.ldap_sync_groups ?? '1') === '1' ? 'checked' : ''}>
                                    <span>LDAP-Gruppen automatisch als PureCloud-Gruppen zuweisen</span>
                                </label>
                                <div class="small muted" style="margin-left:1.5rem;margin-top:0.2rem">Ermöglicht automatische Berechtigungen für administrative Gruppenordner.</div>
                            </div>
                            <div class="form-row" style="margin-bottom:0.75rem">
                                <div style="flex:1">
                                    <label class="small muted">Gruppen-Attribut</label>
                                    <input type="text" name="ldap_group_attr" id="ldap-group-attr" class="input" value="${esc(settings.ldap_group_attr || 'memberOf')}" placeholder="memberOf">
                                </div>
                                <div style="flex:1">
                                    <label class="small muted">Gruppen-Suchbasis (Optional)</label>
                                    <input type="text" name="ldap_group_base_dn" id="ldap-group-base-dn" class="input" value="${esc(settings.ldap_group_base_dn || '')}" placeholder="Leer = selbe wie Base-DN">
                                </div>
                                <div style="width:180px">
                                    <label class="small muted">Standard-Quota (MB, 0 = ∞)</label>
                                    <input type="number" name="ldap_default_quota_mb" id="ldap-default-quota-mb" class="input" value="${esc(settings.ldap_default_quota_mb || '5120')}" min="0">
                                </div>
                            </div>
                            <div class="form-group" style="margin-bottom:0.25rem">
                                <label class="small muted">👑 Automatische Admin-Gruppe (Optional)</label>
                                <input type="text" name="ldap_admin_group" id="ldap-admin-group" class="input" value="${esc(settings.ldap_admin_group || '')}" placeholder="z. B. Domain Admins oder Scientists">
                                <div class="small muted" style="margin-top:0.2rem">Mitglieder dieser LDAP-Gruppe erhalten beim Login automatisch Administrator-Rechte in PureCloud.</div>
                            </div>
                        </div>

                        <div style="display:flex;gap:0.6rem;flex-wrap:wrap;align-items:center">
                            <button type="submit" class="btn btn-primary" id="btn-save-ldap">💾 LDAP-Einstellungen speichern</button>
                            <button type="button" class="btn btn-secondary" id="btn-adm-test-ldap">🧪 Verbindung & Suche testen</button>
                        </div>
                    </form>

                    <div id="adm-ldap-test-result" class="hidden" style="margin-top:1rem;border-radius:10px;padding:0.9rem;background:var(--bg-secondary);border:1px solid var(--border)"></div>
                </div>

                <div id="adm-audit" class="${activeTab === 'adm-audit' ? '' : 'hidden'}">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.75rem;flex-wrap:wrap;gap:0.5rem">
                        <div style="display:flex;gap:0.5rem;align-items:center;flex:1;max-width:440px">
                            <input type="search" id="adm-audit-search" class="input" placeholder="Aktion, Benutzer, IP suchen…" style="height:34px;font-size:0.84rem">
                            <select id="adm-audit-sev" class="input" style="height:34px;font-size:0.84rem;width:130px">
                                <option value="">Alle Schweregrade</option>
                                <option value="info">Info</option>
                                <option value="warning">Warnung</option>
                                <option value="danger">Kritisch</option>
                            </select>
                        </div>
                        <div style="display:flex;gap:0.4rem;align-items:center">
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-refresh-audit" title="Aktualisieren">🔄</button>
                            <a href="api.php?action=admin_export_audit_csv" class="btn btn-ghost btn-sm" id="btn-export-audit-csv" title="Als CSV herunterladen">📥 CSV Export</a>
                        </div>
                    </div>
                    <div class="file-table-wrap" style="max-height:360px;overflow-y:auto;border:1px solid var(--border);border-radius:8px">
                        <table class="audit-table">
                            <thead>
                                <tr>
                                    <th style="width:135px">Zeitpunkt</th>
                                    <th style="width:115px">Benutzer</th>
                                    <th style="width:110px">IP-Adresse</th>
                                    <th style="width:150px">Aktion</th>
                                    <th style="width:75px">Grad</th>
                                    <th>Details</th>
                                </tr>
                            </thead>
                            <tbody id="adm-audit-tbody">
                                <tr><td colspan="6" class="empty-cell">Lade Audit-Protokoll…</td></tr>
                            </tbody>
                        </table>
                    </div>
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-top:0.6rem;font-size:0.8rem;color:var(--text-muted)">
                        <span id="adm-audit-count">0 Einträge</span>
                        <div style="display:flex;gap:0.4rem">
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-audit-prev" disabled>◀ Vorherige</button>
                            <button type="button" class="btn btn-ghost btn-sm" id="btn-audit-next" disabled>Nächste ▶</button>
                        </div>
                    </div>
                </div>

                <div id="adm-update" class="${activeTab === 'adm-update' ? '' : 'hidden'}">
                    <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;background:var(--bg);margin-bottom:1rem">
                        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:0.75rem;flex-wrap:wrap;gap:0.5rem">
                            <div>
                                <h4 style="margin:0 0 0.25rem;display:flex;align-items:center;gap:0.5rem">
                                    <span>🐙 GitHub Repository</span>
                                    <span id="adm-update-badge" class="badge" style="font-size:0.75rem;padding:0.2rem 0.5rem;background:var(--bg-secondary);border:1px solid var(--border)">Wird geprüft…</span>
                                </h4>
                                <div class="small muted" id="adm-update-repo-info">Ziel: <a href="https://github.com/${esc(settings.github_repo || 'uWiiiDev/PureCloud')}" target="_blank" rel="noopener" style="color:var(--primary);text-decoration:underline">${esc(settings.github_repo || 'uWiiiDev/PureCloud')}</a> (Branch: <code>${esc(settings.github_branch || 'main')}</code>)</div>
                            </div>
                            <button type="button" class="btn btn-secondary btn-sm" id="btn-adm-check-update">🔄 Jetzt prüfen</button>
                        </div>

                        <div id="adm-update-details" style="font-size:0.9rem;line-height:1.5;color:var(--text)">
                            <p class="muted small" style="margin:0.5rem 0">Klicken Sie auf „Jetzt prüfen“ oder wechseln Sie in diesen Tab, um Updates abzufragen.</p>
                        </div>
                    </div>

                    <div id="adm-update-action-box" class="hidden" style="border:1px solid var(--border);border-radius:10px;padding:1rem;background:var(--bg-secondary)">
                        <h4 style="margin:0 0 0.5rem">⚡ Update durchführen</h4>
                        <p class="small muted" style="margin:0 0 0.75rem">
                            Das Update aktualisiert die PureCloud-Dateien direkt vom GitHub-Repository. 
                            <strong>Ihre Daten, Datenbank und Dateien in <code>storage/</code> bleiben garantiert unangetastet.</strong>
                        </p>
                        <button type="button" class="btn btn-primary" id="btn-adm-run-update">
                            🚀 Jetzt auf neueste Version aktualisieren
                        </button>
                    </div>

                    <div id="adm-update-log-box" class="hidden" style="margin-top:1rem;padding:0.75rem;border-radius:8px;background:#1e1e1e;color:#d4d4d4;font-family:monospace;font-size:0.8rem;white-space:pre-wrap;max-height:220px;overflow-y:auto"></div>
                </div>

                <div id="adm-diagnostics" class="${activeTab === 'adm-diagnostics' ? '' : 'hidden'}">
                    <div style="display:flex;gap:0.5rem;margin-bottom:1rem;border-bottom:1px solid var(--border);padding-bottom:0.75rem">
                        <button type="button" class="btn btn-sm btn-primary" id="btn-diag-view-system">🩺 System-Infrastruktur</button>
                        <button type="button" class="btn btn-sm btn-secondary" id="btn-diag-view-funcl">🧪 E2E Funktions-Test-Suite</button>
                    </div>

                    <div id="pane-diag-system">
                        <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;background:var(--bg);margin-bottom:1rem">
                            <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:0.75rem">
                                <div>
                                    <h4 style="margin:0 0 0.25rem;display:flex;align-items:center;gap:0.5rem">
                                        <span>🩺 System-Selbsttest & Integritätsprüfung</span>
                                        <span id="adm-selftest-badge" class="badge" style="font-size:0.75rem;padding:0.2rem 0.55rem;background:var(--bg-secondary);border:1px solid var(--border)">Bereit</span>
                                    </h4>
                                    <div class="small muted">
                                        Vollständige Prüfung von PHP-Umgebung, Dateisystem, SQLite-Integrität, AES-256-GCM Tresorverschlüsselung, ZIP-Engine und Bildverarbeitung.
                                    </div>
                                </div>
                                <div style="display:flex;gap:0.5rem;align-items:center">
                                    <button type="button" class="btn btn-primary btn-sm" id="btn-adm-run-selftest">
                                        ▶️ Selbsttest ausführen
                                    </button>
                                </div>
                            </div>

                            <div id="adm-selftest-results" style="margin-top:1rem">
                                <p class="muted small" style="margin:0.5rem 0">Klicken Sie auf „Selbsttest ausführen“, um alle Systemkomponenten zu testen.</p>
                            </div>
                        </div>
                    </div>

                    <div id="pane-diag-funcl" class="hidden">
                        <div style="border:1px solid var(--border);border-radius:10px;padding:1rem;background:var(--bg);margin-bottom:1rem">
                            <div style="display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:0.75rem">
                                <div>
                                    <h4 style="margin:0 0 0.25rem;display:flex;align-items:center;gap:0.5rem">
                                        <span>🧪 End-to-End Funktions-Test-Suite (Sandbox)</span>
                                        <span id="adm-funcl-badge" class="badge" style="font-size:0.75rem;padding:0.2rem 0.55rem;background:var(--bg-secondary);border:1px solid var(--border)">Bereit</span>
                                    </h4>
                                    <div class="small muted">
                                        Erstellt einen isolierten Testbenutzer und simuliert 16 Kern-Workflows wie ein echter Benutzer (Upload, Chunking, Versionen, Shares, Mappen, Aliase, Papierkorb, Shredder, Tresor, ZIP-Extraktion & Quota) mit rückstandsloser Bereinigung.
                                    </div>
                                </div>
                                <div style="display:flex;gap:0.5rem;align-items:center">
                                    <button type="button" class="btn btn-primary btn-sm" id="btn-adm-run-funcl">
                                        ▶️ Funktions-Test starten
                                    </button>
                                </div>
                            </div>

                            <div id="adm-funcl-results" style="margin-top:1rem">
                                <p class="muted small" style="margin:0.5rem 0">Klicken Sie auf „Funktions-Test starten“, um alle 16 Workflows automatisiert durchzuspielen.</p>
                            </div>
                        </div>
                    </div>
                </div>
            `, 'xl');

            const body = $('#modal-body');
            let updateLoaded = false;
            let diagnosticsLoaded = false;
            let isDiagnosticsRunning = false;

            $$('[data-adm-tab]', body).forEach((btn) => {
                btn.addEventListener('click', () => {
                    $$('[data-adm-tab]', body).forEach((b) => b.classList.remove('active'));
                    btn.classList.add('active');
                    ['adm-users', 'adm-groups', 'adm-group-folders', 'adm-settings', 'adm-ldap', 'adm-audit', 'adm-update', 'adm-diagnostics'].forEach((id) => {
                        $(`#${id}`, body)?.classList.toggle('hidden', btn.dataset.admTab !== id);
                    });
                    if (btn.dataset.admTab === 'adm-audit') {
                        loadAuditLogs(0);
                    }
                    if (btn.dataset.admTab === 'adm-update' && !updateLoaded) {
                        loadUpdateInfo();
                    }
                    if (btn.dataset.admTab === 'adm-diagnostics' && !diagnosticsLoaded) {
                        runSelfTest();
                    }
                });
            });

            let auditOffset = 0;
            const auditLimit = 25;
            let auditSearchDebounce = null;

            async function loadAuditLogs(offset = 0) {
                auditOffset = offset;
                const tbody = $('#adm-audit-tbody', body);
                if (!tbody) return;
                tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">Lade Einträge…</td></tr>';
                const search = $('#adm-audit-search', body)?.value.trim() || '';
                const sev = $('#adm-audit-sev', body)?.value || '';

                const csvBtn = $('#btn-export-audit-csv', body);
                if (csvBtn) {
                    csvBtn.href = `api.php?action=admin_export_audit_csv&search=${encodeURIComponent(search)}&severity=${encodeURIComponent(sev)}`;
                }

                try {
                    const res = await apiGet({
                        action: 'admin_audit_logs',
                        search,
                        severity: sev,
                        limit: auditLimit,
                        offset: auditOffset,
                    });
                    const logs = res.logs || [];
                    const total = res.total || 0;

                    if (logs.length === 0) {
                        tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">Keine Einträge gefunden.</td></tr>';
                    } else {
                        tbody.innerHTML = logs.map((l) => `
                            <tr>
                                <td style="white-space:nowrap;font-size:0.75rem">${esc(l.timestamp)}</td>
                                <td><strong>${esc(l.username)}</strong></td>
                                <td style="font-family:monospace;font-size:0.75rem">${esc(l.ip_address || '—')}</td>
                                <td><code style="font-size:0.75rem;padding:0.1rem 0.3rem;background:var(--bg);border:1px solid var(--border);border-radius:3px">${esc(l.action)}</code></td>
                                <td><span class="severity-pill ${esc(l.severity)}">${esc(l.severity)}</span></td>
                                <td style="word-break:break-word">${esc(l.details || '—')}</td>
                            </tr>
                        `).join('');
                    }

                    const countEl = $('#adm-audit-count', body);
                    if (countEl) {
                        const from = total === 0 ? 0 : auditOffset + 1;
                        const to = Math.min(total, auditOffset + logs.length);
                        countEl.textContent = `Zeige ${from}–${to} von ${total} Einträgen`;
                    }

                    const prevBtn = $('#btn-audit-prev', body);
                    const nextBtn = $('#btn-audit-next', body);
                    if (prevBtn) prevBtn.disabled = auditOffset <= 0;
                    if (nextBtn) nextBtn.disabled = auditOffset + auditLimit >= total;
                } catch (err) {
                    tbody.innerHTML = `<tr><td colspan="6" class="empty-cell" style="color:#ef4444">Fehler: ${esc(err.message)}</td></tr>`;
                }
            }

            $('#adm-audit-search', body)?.addEventListener('input', () => {
                clearTimeout(auditSearchDebounce);
                auditSearchDebounce = setTimeout(() => loadAuditLogs(0), 300);
            });
            $('#adm-audit-sev', body)?.addEventListener('change', () => loadAuditLogs(0));
            $('#btn-refresh-audit', body)?.addEventListener('click', () => loadAuditLogs(auditOffset));
            $('#btn-audit-prev', body)?.addEventListener('click', () => {
                if (auditOffset > 0) loadAuditLogs(Math.max(0, auditOffset - auditLimit));
            });
            $('#btn-audit-next', body)?.addEventListener('click', () => {
                loadAuditLogs(auditOffset + auditLimit);
            });

            if (activeTab === 'adm-audit') {
                loadAuditLogs(0);
            }

            async function loadUpdateInfo() {
                const badge = $('#adm-update-badge', body);
                const details = $('#adm-update-details', body);
                const actionBox = $('#adm-update-action-box', body);
                const logBox = $('#adm-update-log-box', body);
                if (!badge || !details) return;

                badge.style.background = 'var(--bg-secondary)';
                badge.style.color = 'var(--text-muted)';
                badge.textContent = '⏳ Wird geprüft…';
                details.innerHTML = '<p class="muted small" style="margin:0.5rem 0">Frage GitHub API ab…</p>';
                actionBox?.classList.add('hidden');
                logBox?.classList.add('hidden');

                try {
                    const res = await apiPost('admin_check_update');
                    const d = res.data;
                    updateLoaded = true;

                    const curSha = d.current?.sha ? d.current.sha.substring(0, 7) : 'Unbekannt';
                    const curDate = d.current?.date ? new Date(d.current.date).toLocaleString('de-DE') : '—';
                    const curMsg = d.current?.message || '';

                    const latSha = d.latest?.sha ? d.latest.sha.substring(0, 7) : 'Unbekannt';
                    const latDate = d.latest?.date ? new Date(d.latest.date).toLocaleString('de-DE') : '—';
                    const latMsg = d.latest?.message || '';
                    const latAuthor = d.latest?.author || '';

                    if (d.has_update) {
                        badge.style.background = '#2563eb';
                        badge.style.color = '#fff';
                        badge.textContent = '🚀 Neues Update verfügbar';
                    } else {
                        badge.style.background = '#10b981';
                        badge.style.color = '#fff';
                        badge.textContent = '✅ Auf neuestem Stand';
                    }

                    details.innerHTML = `
                        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(240px, 1fr));gap:0.75rem;margin-top:0.75rem">
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary)">
                                <div class="small muted" style="font-weight:600;margin-bottom:0.35rem">📦 Installierte Version</div>
                                <div><strong>Commit:</strong> <code>${curSha}</code></div>
                                <div class="small muted"><strong>Stand:</strong> ${curDate}</div>
                                ${curMsg ? `<div class="small muted" style="margin-top:0.25rem;font-style:italic">„${esc(curMsg.split('\n')[0])}“</div>` : ''}
                                <div class="small muted" style="margin-top:0.35rem;font-size:0.75rem">Modus: ${d.is_git ? 'Git Repository' : 'Direkte Installation (ZIP)'}</div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary)">
                                <div class="small muted" style="font-weight:600;margin-bottom:0.35rem">🌐 Neueste Version auf GitHub</div>
                                <div><strong>Commit:</strong> <code>${latSha}</code></div>
                                <div class="small muted"><strong>Stand:</strong> ${latDate} ${latAuthor ? `(${esc(latAuthor)})` : ''}</div>
                                ${latMsg ? `<div class="small muted" style="margin-top:0.25rem;font-style:italic">„${esc(latMsg.split('\n')[0])}“</div>` : ''}
                                <div class="small muted" style="margin-top:0.35rem;font-size:0.75rem"><a href="https://github.com/${esc(d.repo)}/commit/${latSha}" target="_blank" rel="noopener" style="color:var(--primary)">Auf GitHub ansehen ↗</a></div>
                            </div>
                        </div>
                    `;

                    if (actionBox) {
                        actionBox.classList.remove('hidden');
                        const runBtn = $('#btn-adm-run-update', actionBox);
                        if (runBtn) {
                            if (d.has_update) {
                                runBtn.innerHTML = `🚀 Jetzt auf Version <code>${latSha}</code> aktualisieren`;
                                runBtn.className = 'btn btn-primary';
                            } else {
                                runBtn.innerHTML = `🔄 Neu von GitHub herunterladen (<code>${latSha}</code> erzwingen)`;
                                runBtn.className = 'btn btn-secondary';
                            }
                        }
                    }
                } catch (err) {
                    badge.style.background = '#ef4444';
                    badge.style.color = '#fff';
                    badge.textContent = '⚠️ Abfragefehler';
                    details.innerHTML = `<div style="color:var(--danger);padding:0.5rem 0"><strong>Fehler beim Prüfen:</strong> ${esc(err.message)}</div>`;
                }
            }

            $('#btn-adm-check-update', body)?.addEventListener('click', () => loadUpdateInfo());

            $('#btn-adm-run-update', body)?.addEventListener('click', async (e) => {
                const btn = e.currentTarget;
                if (!confirm('PureCloud jetzt über GitHub aktualisieren?\n\nAlle Anwendungsdateien werden aktualisiert. Ihre Daten, Datenbank und Dateien in storage/ bleiben garantiert erhalten.')) {
                    return;
                }

                const logBox = $('#adm-update-log-box', body);
                btn.disabled = true;
                btn.innerHTML = '⏳ Update wird durchgeführt… Bitte warten…';
                if (logBox) {
                    logBox.classList.remove('hidden');
                    logBox.textContent = '🚀 Starte Update-Vorgang…\nVerbindung zu GitHub wird aufgebaut…\n';
                }

                try {
                    const res = await apiPost('admin_perform_update');
                    const r = res.result;
                    toast(r.message || 'Update erfolgreich installiert!', 'success');
                    if (logBox) {
                        const logs = Array.isArray(r.log) ? r.log.join('\n') : '';
                        logBox.textContent += `\n${logs}\n\n✅ Fertig! Installierter Commit: ${r.new_sha ? r.new_sha.substring(0, 7) : 'OK'}`;
                    }
                    btn.innerHTML = '✅ Update abgeschlossen – Seite wird neu geladen…';
                    btn.className = 'btn btn-primary';
                    btn.disabled = true;
                    setTimeout(() => {
                        window.location.reload();
                    }, 2000);
                } catch (err) {
                    toast(`Update fehlgeschlagen: ${err.message}`, 'error');
                    btn.disabled = false;
                    btn.innerHTML = '❌ Erneut versuchen';
                    if (logBox) {
                        logBox.textContent += `\n❌ FEHLER: ${err.message}\n`;
                    }
                }
            });

            if (activeTab === 'adm-update') {
                loadUpdateInfo();
            }

            async function runSelfTest() {
                if (isDiagnosticsRunning) return;
                const badge = $('#adm-selftest-badge', body);
                const resultsContainer = $('#adm-selftest-results', body);
                const runBtn = $('#btn-adm-run-selftest', body);
                if (!resultsContainer) return;

                isDiagnosticsRunning = true;
                if (runBtn) {
                    runBtn.disabled = true;
                    runBtn.innerHTML = '⏳ Prüfung läuft…';
                }
                if (badge) {
                    badge.style.background = '#2563eb';
                    badge.style.color = '#fff';
                    badge.textContent = '⏳ Tests werden ausgeführt…';
                }

                resultsContainer.innerHTML = `
                    <div style="text-align:center;padding:2.5rem 1rem">
                        <div class="spinner" style="margin:0 auto 1rem;width:32px;height:32px;border:3px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:spin 0.8s linear infinite"></div>
                        <div style="font-weight:600">System-Selbsttest läuft…</div>
                        <div class="small muted" style="margin-top:0.35rem">
                            Prüfe Dateisystem-I/O, SQLite-Integrität, AES-256-GCM Tresorverschlüsselung, ZIP-Engine und Bildverarbeitung…
                        </div>
                    </div>
                `;

                try {
                    const res = await apiPost('admin_selftest');
                    const report = res.report || {};
                    diagnosticsLoaded = true;

                    const summary = report.summary || {};
                    const overall = report.overall_status || 'pass';
                    const healthPercent = summary.health_percent ?? 100;

                    if (badge) {
                        if (overall === 'pass') {
                            badge.style.background = '#10b981';
                            badge.style.color = '#fff';
                            badge.textContent = `✅ 100% Bereit (${report.duration_ms} ms)`;
                        } else if (overall === 'warning') {
                            badge.style.background = '#f59e0b';
                            badge.style.color = '#fff';
                            badge.textContent = `⚠️ ${summary.warnings} Hinweis(e) (${report.duration_ms} ms)`;
                        } else {
                            badge.style.background = '#ef4444';
                            badge.style.color = '#fff';
                            badge.textContent = `❌ ${summary.failed} Fehler (${report.duration_ms} ms)`;
                        }
                    }

                    // Render Summary Cards
                    let html = `
                        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(130px, 1fr));gap:0.75rem;margin-bottom:1.25rem">
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Gesamtscore</div>
                                <div style="font-size:1.6rem;font-weight:800;color:${healthPercent >= 90 ? '#10b981' : (healthPercent >= 75 ? '#f59e0b' : '#ef4444')}">
                                    ${healthPercent}%
                                </div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Erfolgreich</div>
                                <div style="font-size:1.6rem;font-weight:800;color:#10b981">${summary.passed || 0}</div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Hinweise</div>
                                <div style="font-size:1.6rem;font-weight:800;color:#f59e0b">${summary.warnings || 0}</div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Fehler</div>
                                <div style="font-size:1.6rem;font-weight:800;color:#ef4444">${summary.failed || 0}</div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Dauer</div>
                                <div style="font-size:1.6rem;font-weight:800;color:var(--text)">${report.duration_ms || 0} <span style="font-size:0.8rem;font-weight:400">ms</span></div>
                            </div>
                        </div>
                    `;

                    // Render Categories
                    (report.categories || []).forEach((cat) => {
                        const testsHtml = (cat.tests || []).map((t) => {
                            const icon = t.status === 'pass' ? '✅' : (t.status === 'warning' ? '⚠️' : '❌');
                            const badgeBg = t.status === 'pass' ? 'rgba(16,185,129,0.12)' : (t.status === 'warning' ? 'rgba(245,158,11,0.12)' : 'rgba(239,68,68,0.12)');
                            const textColor = t.status === 'pass' ? '#10b981' : (t.status === 'warning' ? '#f59e0b' : '#ef4444');
                            return `
                                <div style="display:flex;align-items:flex-start;justify-content:space-between;padding:0.6rem 0.75rem;border-bottom:1px solid var(--border);gap:0.75rem;font-size:0.88rem">
                                    <div style="display:flex;align-items:flex-start;gap:0.6rem;flex:1">
                                        <span style="font-size:1rem;line-height:1.2">${icon}</span>
                                        <div>
                                            <div style="font-weight:600">${esc(t.name)}</div>
                                            <div class="small muted" style="margin-top:0.15rem">${esc(t.message || '')}</div>
                                        </div>
                                    </div>
                                    <div style="text-align:right;white-space:nowrap">
                                        <span style="font-family:monospace;font-size:0.8rem;font-weight:600;padding:0.2rem 0.5rem;border-radius:6px;background:${badgeBg};color:${textColor}">
                                            ${esc(t.value || (t.status === 'pass' ? 'OK' : 'Fehler'))}
                                        </span>
                                        <div class="small muted" style="font-size:0.72rem;margin-top:0.2rem">${t.duration_ms} ms</div>
                                    </div>
                                </div>
                            `;
                        }).join('');

                        html += `
                            <div style="border:1px solid var(--border);border-radius:8px;background:var(--bg-secondary);margin-bottom:0.85rem;overflow:hidden">
                                <div style="padding:0.6rem 0.75rem;background:var(--bg);font-weight:700;font-size:0.92rem;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
                                    <span>${esc(cat.title)}</span>
                                    <span class="small muted" style="font-weight:normal">${(cat.tests || []).length} Prüfungen</span>
                                </div>
                                <div>${testsHtml}</div>
                            </div>
                        `;
                    });

                    resultsContainer.innerHTML = html;
                } catch (err) {
                    if (badge) {
                        badge.style.background = '#ef4444';
                        badge.style.color = '#fff';
                        badge.textContent = '❌ Fehler';
                    }
                    resultsContainer.innerHTML = `
                        <div style="color:var(--danger);padding:1rem 0">
                            <strong>Fehler bei der Testdurchführung:</strong> ${esc(err.message)}
                        </div>
                    `;
                } finally {
                    isDiagnosticsRunning = false;
                    if (runBtn) {
                        runBtn.disabled = false;
                        runBtn.innerHTML = '🔄 Erneut ausführen';
                    }
                }
            }

            $('#btn-adm-run-selftest', body)?.addEventListener('click', () => runSelfTest());

            // Diagnostic View Sub-Toggle (System vs. Functional E2E)
            let functionalTestsLoaded = false;
            let isFunctionalRunning = false;

            $('#btn-diag-view-system', body)?.addEventListener('click', () => {
                $('#btn-diag-view-system', body).className = 'btn btn-sm btn-primary';
                $('#btn-diag-view-funcl', body).className = 'btn btn-sm btn-secondary';
                $('#pane-diag-system', body)?.classList.remove('hidden');
                $('#pane-diag-funcl', body)?.classList.add('hidden');
            });

            $('#btn-diag-view-funcl', body)?.addEventListener('click', () => {
                $('#btn-diag-view-system', body).className = 'btn btn-sm btn-secondary';
                $('#btn-diag-view-funcl', body).className = 'btn btn-sm btn-primary';
                $('#pane-diag-system', body)?.classList.add('hidden');
                $('#pane-diag-funcl', body)?.classList.remove('hidden');
                if (!functionalTestsLoaded) {
                    runFunctionalTests();
                }
            });

            async function runFunctionalTests() {
                if (isFunctionalRunning) return;
                const badge = $('#adm-funcl-badge', body);
                const resultsContainer = $('#adm-funcl-results', body);
                const runBtn = $('#btn-adm-run-funcl', body);
                if (!resultsContainer) return;

                isFunctionalRunning = true;
                if (runBtn) {
                    runBtn.disabled = true;
                    runBtn.innerHTML = '⏳ Workflows laufen…';
                }
                if (badge) {
                    badge.style.background = '#2563eb';
                    badge.style.color = '#fff';
                    badge.textContent = '⏳ Tests werden ausgeführt…';
                }

                resultsContainer.innerHTML = `
                    <div style="text-align:center;padding:2.5rem 1rem">
                        <div class="spinner" style="margin:0 auto 1rem;width:32px;height:32px;border:3px solid var(--border);border-top-color:var(--primary);border-radius:50%;animation:spin 0.8s linear infinite"></div>
                        <div style="font-weight:600">Automatisierte E2E Funktions-Test-Suite läuft…</div>
                        <div class="small muted" style="margin-top:0.35rem">
                            Erstelle Sandbox-Benutzer, teste 16 Benutzer-Workflows (Upload, Chunking, Versionen, Shares, Mappen, Aliase, Papierkorb, Shredder, Tresor, ZIP-Extraktion & Quota)...
                        </div>
                    </div>
                `;

                try {
                    const res = await apiPost('admin_run_functional_tests');
                    const report = res.report || {};
                    functionalTestsLoaded = true;

                    const summary = report.summary || {};
                    const overall = report.overall_status || 'pass';
                    const healthPercent = summary.health_percent ?? 100;

                    if (badge) {
                        if (overall === 'pass') {
                            badge.style.background = '#10b981';
                            badge.style.color = '#fff';
                            badge.textContent = `✅ 100% Erfolgreich (${report.duration_ms} ms)`;
                        } else {
                            badge.style.background = '#ef4444';
                            badge.style.color = '#fff';
                            badge.textContent = `❌ ${summary.failed} Fehler (${report.duration_ms} ms)`;
                        }
                    }

                    // Summary metrics
                    let html = `
                        <div style="display:grid;grid-template-columns:repeat(auto-fit, minmax(130px, 1fr));gap:0.75rem;margin-bottom:1.25rem">
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Funktionsscore</div>
                                <div style="font-size:1.6rem;font-weight:800;color:${healthPercent === 100 ? '#10b981' : '#ef4444'}">
                                    ${healthPercent}%
                                </div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Bestanden</div>
                                <div style="font-size:1.6rem;font-weight:800;color:#10b981">${summary.passed || 0} / ${summary.total || 0}</div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Fehlgeschlagen</div>
                                <div style="font-size:1.6rem;font-weight:800;color:${(summary.failed || 0) > 0 ? '#ef4444' : '#10b981'}">${summary.failed || 0}</div>
                            </div>
                            <div style="border:1px solid var(--border);border-radius:8px;padding:0.75rem;background:var(--bg-secondary);text-align:center">
                                <div class="small muted" style="font-weight:600">Gesamtlaufzeit</div>
                                <div style="font-size:1.6rem;font-weight:800;color:var(--text)">${report.duration_ms || 0} <span style="font-size:0.8rem;font-weight:400">ms</span></div>
                            </div>
                        </div>

                        <div style="border:1px solid var(--border);border-radius:8px;background:var(--bg-secondary);overflow:hidden">
                            <div style="padding:0.6rem 0.75rem;background:var(--bg);font-weight:700;font-size:0.92rem;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center">
                                <span>Workflow-Ergebnisse (${(report.tests || []).length} Module)</span>
                                <span class="small muted" style="font-weight:normal">Sandbox isoliert & rückstandslos bereinigt</span>
                            </div>
                            <div>
                    `;

                    (report.tests || []).forEach((t, idx) => {
                        const isPass = t.status === 'pass';
                        const icon = isPass ? '✅' : '❌';
                        const badgeBg = isPass ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)';
                        const textColor = isPass ? '#10b981' : '#ef4444';

                        html += `
                            <div style="display:flex;align-items:flex-start;justify-content:space-between;padding:0.65rem 0.75rem;border-bottom:1px solid var(--border);gap:0.75rem;font-size:0.88rem">
                                <div style="display:flex;align-items:flex-start;gap:0.65rem;flex:1">
                                    <span style="font-size:1.05rem;line-height:1.2">${icon}</span>
                                    <div>
                                        <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap">
                                            <strong>#${idx + 1} ${esc(t.name)}</strong>
                                            <span class="badge" style="font-size:0.72rem;padding:0.1rem 0.4rem;background:var(--bg);border:1px solid var(--border)">${esc(t.category)}</span>
                                        </div>
                                        <div class="small muted" style="margin-top:0.2rem;line-height:1.4">${esc(t.details || '')}</div>
                                    </div>
                                </div>
                                <div style="text-align:right;white-space:nowrap">
                                    <span style="font-family:monospace;font-size:0.8rem;font-weight:600;padding:0.2rem 0.5rem;border-radius:6px;background:${badgeBg};color:${textColor}">
                                        ${isPass ? 'BESTANDEN' : 'FEHLER'}
                                    </span>
                                    <div class="small muted" style="font-size:0.72rem;margin-top:0.2rem">${t.duration_ms} ms</div>
                                </div>
                            </div>
                        `;
                    });

                    html += `
                            </div>
                        </div>
                    `;

                    resultsContainer.innerHTML = html;
                } catch (err) {
                    if (badge) {
                        badge.style.background = '#ef4444';
                        badge.style.color = '#fff';
                        badge.textContent = '❌ Fehler';
                    }
                    resultsContainer.innerHTML = `
                        <div style="color:var(--danger);padding:1rem 0">
                            <strong>Fehler bei der Testausführung:</strong> ${esc(err.message)}
                        </div>
                    `;
                } finally {
                    isFunctionalRunning = false;
                    if (runBtn) {
                        runBtn.disabled = false;
                        runBtn.innerHTML = '🔄 Erneut ausführen';
                    }
                }
            }

            $('#btn-adm-run-funcl', body)?.addEventListener('click', () => runFunctionalTests());

            if (activeTab === 'adm-diagnostics') {
                runSelfTest();
            }

            // Group Folder create/edit/delete handlers
            $$('[data-edit-gf]', body).forEach((btn) => {
                btn.addEventListener('click', () => {
                    const gf = JSON.parse(btn.dataset.editGf);
                    $('#adm-gf-id', body).value = String(gf.id);
                    $('#adm-gf-name', body).value = gf.name;
                    $('#adm-gf-perm', body).value = gf.permission || 'write';
                    $('#adm-gf-form-title', body).textContent = `✏️ Gruppenordner bearbeiten: ${gf.name}`;
                    $('#btn-adm-gf-cancel', body).classList.remove('hidden');
                    const gIds = new Set((gf.group_ids || []).map(Number));
                    $$('input[name="gf_group"]', body).forEach((chk) => {
                        chk.checked = gIds.has(Number(chk.value));
                    });
                    $('#adm-gf-name', body).focus();
                });
            });

            $('#btn-adm-gf-cancel', body)?.addEventListener('click', () => {
                $('#adm-gf-id', body).value = '';
                $('#adm-gf-name', body).value = '';
                $('#adm-gf-perm', body).value = 'write';
                $('#adm-gf-form-title', body).textContent = '➕ Neuen Gruppenordner anlegen';
                $('#btn-adm-gf-cancel', body).classList.add('hidden');
                $$('input[name="gf_group"]', body).forEach((chk) => {
                    chk.checked = false;
                });
            });

            $('#admin-save-gf-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const rawId = $('#adm-gf-id', body).value;
                const name = $('#adm-gf-name', body).value.trim();
                const permission = $('#adm-gf-perm', body).value;
                const groupIds = $$('input[name="gf_group"]:checked', body).map((chk) => Number(chk.value));
                if (groupIds.length === 0) {
                    toast('Bitte mindestens eine Benutzergruppe auswählen.', 'error');
                    return;
                }
                try {
                    await apiPost('admin_save_group_folder', {
                        id: rawId ? Number(rawId) : null,
                        name,
                        group_ids: groupIds,
                        permission,
                    });
                    toast('Gruppenordner gespeichert.');
                    openAdminModal('adm-group-folders');
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            $$('[data-del-gf]', body).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!confirm('Diesen Gruppenordner samt allen darin enthaltenen Dateien wirklich unwiderruflich löschen?')) return;
                    try {
                        await apiPost('admin_delete_group_folder', { id: Number(btn.dataset.delGf) });
                        toast('Gruppenordner gelöscht.');
                        openAdminModal('adm-group-folders');
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

            // Group create/edit/delete handlers
            $$('[data-edit-grp]', body).forEach((btn) => {
                btn.addEventListener('click', () => {
                    const g = JSON.parse(btn.dataset.editGrp);
                    $('#adm-grp-id', body).value = String(g.id);
                    $('#adm-grp-name', body).value = g.name;
                    $('#adm-grp-form-title', body).textContent = `✏️ Gruppe bearbeiten: ${g.name}`;
                    $('#btn-adm-grp-cancel', body).classList.remove('hidden');
                    const mIds = new Set((g.member_ids || []).map(Number));
                    $$('input[name="grp_member"]', body).forEach((chk) => {
                        chk.checked = mIds.has(Number(chk.value));
                    });
                    $('#adm-grp-name', body).focus();
                });
            });

            $('#btn-adm-grp-cancel', body)?.addEventListener('click', () => {
                $('#adm-grp-id', body).value = '';
                $('#adm-grp-name', body).value = '';
                $('#adm-grp-form-title', body).textContent = '➕ Neue Benutzergruppe anlegen';
                $('#btn-adm-grp-cancel', body).classList.add('hidden');
                $$('input[name="grp_member"]', body).forEach((chk) => {
                    chk.checked = false;
                });
            });

            $('#admin-save-group-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const rawId = $('#adm-grp-id', body).value;
                const name = $('#adm-grp-name', body).value.trim();
                const memberIds = $$('input[name="grp_member"]:checked', body).map((chk) => Number(chk.value));
                try {
                    await apiPost('admin_save_group', {
                        id: rawId ? Number(rawId) : null,
                        name,
                        member_ids: memberIds,
                    });
                    toast('Benutzergruppe gespeichert.');
                    openAdminModal('adm-groups');
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            $$('[data-del-grp-adm]', body).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!confirm('Diese Benutzergruppe wirklich löschen?')) return;
                    try {
                        await apiPost('admin_delete_group', { id: Number(btn.dataset.delGrpAdm) });
                        toast('Benutzergruppe gelöscht.');
                        openAdminModal('adm-groups');
                        loadCurrentView();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

            $('#admin-create-user-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                try {
                    await apiPost('admin_create_user', Object.fromEntries(fd.entries()));
                    toast('Benutzer erstellt.');
                    openAdminModal();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            $('#admin-settings-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                try {
                    const sRes = await apiPost('admin_save_settings', {
                        app_name: fd.get('app_name'),
                        enable_webdav: fd.get('enable_webdav') === '1',
                        onlyoffice_enabled: fd.get('onlyoffice_enabled') === '1',
                        onlyoffice_url: fd.get('onlyoffice_url') || '',
                        onlyoffice_jwt_secret: fd.get('onlyoffice_jwt_secret') || '',
                        pdf_studio_enabled: fd.get('pdf_studio_enabled') === '1',
                        pdf_studio_url: fd.get('pdf_studio_url') || '/pdf-werkstatt/',
                        photo_studio_enabled: fd.get('photo_studio_enabled') === '1',
                        photo_studio_url: fd.get('photo_studio_url') || '/photowerkstatt/',
                        github_repo: fd.get('github_repo'),
                        github_branch: fd.get('github_branch'),
                        trash_auto_purge_days: Number(fd.get('trash_auto_purge_days') || 0),
                        max_file_versions: Number(fd.get('max_file_versions') ?? 10),
                        password_min_length: fd.get('password_min_length') || '8',
                        password_max_age_days: Number(fd.get('password_max_age_days') || 0),
                        password_require_mixed: fd.get('password_require_mixed') === '1',
                        password_require_numbers: fd.get('password_require_numbers') === '1',
                        password_require_special: fd.get('password_require_special') === '1',
                        enforce_2fa: fd.get('enforce_2fa') === '1',
                    });
                    state.onlyofficeEnabled = (fd.get('onlyoffice_enabled') === '1');
                    state.pdfStudioEnabled = (fd.get('pdf_studio_enabled') === '1');
                    state.photoStudioEnabled = (fd.get('photo_studio_enabled') === '1');
                    state.appName = sRes.settings.app_name;
                    $('#app-title-text').textContent = state.appName;
                    document.title = state.appName;
                    toast('Einstellungen gespeichert.');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            // LDAP Presets
            $('#btn-ldap-preset-ad', body)?.addEventListener('click', () => {
                $('#ldap-port', body).value = '636';
                $('#ldap-encryption', body).value = 'ssl';
                $('#ldap-user-filter', body).value = '(&(objectCategory=person)(sAMAccountName=%s))';
                $('#ldap-username-attr', body).value = 'sAMAccountName';
                $('#ldap-display-name-attr', body).value = 'displayName';
                $('#ldap-email-attr', body).value = 'mail';
                $('#ldap-group-attr', body).value = 'memberOf';
                $('#ldap-admin-group', body).value = 'Domain Admins';
                toast('Vorlage "Active Directory" übernommen.');
            });

            $('#btn-ldap-preset-openldap', body)?.addEventListener('click', () => {
                $('#ldap-port', body).value = '389';
                $('#ldap-encryption', body).value = 'none';
                $('#ldap-user-filter', body).value = '(&(objectClass=inetOrgPerson)(uid=%s))';
                $('#ldap-username-attr', body).value = 'uid';
                $('#ldap-display-name-attr', body).value = 'cn';
                $('#ldap-email-attr', body).value = 'mail';
                $('#ldap-group-attr', body).value = 'memberOf';
                $('#ldap-admin-group', body).value = '';
                toast('Vorlage "OpenLDAP / Synology" übernommen.');
            });

            $('#btn-ldap-preset-testserver', body)?.addEventListener('click', () => {
                $('#ldap-host', body).value = 'ldap.forumsys.com';
                $('#ldap-port', body).value = '389';
                $('#ldap-encryption', body).value = 'none';
                $('#ldap-bind-dn', body).value = 'cn=read-only-admin,dc=example,dc=com';
                $('#ldap-bind-password', body).value = 'password';
                $('#ldap-base-dn', body).value = 'dc=example,dc=com';
                $('#ldap-user-filter', body).value = '(&(objectClass=inetOrgPerson)(uid=%s))';
                $('#ldap-username-attr', body).value = 'uid';
                $('#ldap-display-name-attr', body).value = 'cn';
                $('#ldap-email-attr', body).value = 'mail';
                $('#ldap-group-attr', body).value = 'memberOf';
                $('#ldap-admin-group', body).value = 'Scientists';
                toast('Live-Testserver (ldap.forumsys.com) Vorlage geladen.');
            });

            // Save LDAP Settings
            $('#admin-ldap-form', body)?.addEventListener('submit', async (e) => {
                e.preventDefault();
                const fd = new FormData(e.target);
                try {
                    await apiPost('admin_save_settings', {
                        ldap_enabled: fd.get('ldap_enabled') === '1',
                        ldap_host: fd.get('ldap_host') || '',
                        ldap_port: Number(fd.get('ldap_port') || 389),
                        ldap_encryption: fd.get('ldap_encryption') || 'none',
                        ldap_bind_dn: fd.get('ldap_bind_dn') || '',
                        ldap_bind_password: fd.get('ldap_bind_password') || '',
                        ldap_base_dn: fd.get('ldap_base_dn') || '',
                        ldap_user_filter: fd.get('ldap_user_filter') || '',
                        ldap_username_attr: fd.get('ldap_username_attr') || 'uid',
                        ldap_display_name_attr: fd.get('ldap_display_name_attr') || 'cn',
                        ldap_email_attr: fd.get('ldap_email_attr') || 'mail',
                        ldap_sync_groups: fd.get('ldap_sync_groups') === '1',
                        ldap_group_base_dn: fd.get('ldap_group_base_dn') || '',
                        ldap_group_attr: fd.get('ldap_group_attr') || 'memberOf',
                        ldap_admin_group: fd.get('ldap_admin_group') || '',
                        ldap_default_quota_mb: Number(fd.get('ldap_default_quota_mb') || 5120),
                    });
                    toast('LDAP-Einstellungen gespeichert.');
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            // Test LDAP Connection
            $('#btn-adm-test-ldap', body)?.addEventListener('click', async () => {
                const resBox = $('#adm-ldap-test-result', body);
                if (!resBox) return;
                resBox.classList.remove('hidden');
                resBox.innerHTML = '<div style="display:flex;align-items:center;gap:0.5rem"><span class="spinner" style="width:16px;height:16px;border-width:2px"></span> <span>Verbindung zum LDAP-Server wird aufgebaut und geprüft…</span></div>';

                const fd = new FormData($('#admin-ldap-form', body));
                try {
                    const testRes = await apiPost('admin_test_ldap', {
                        host: fd.get('ldap_host') || '',
                        port: Number(fd.get('ldap_port') || 389),
                        encryption: fd.get('ldap_encryption') || 'none',
                        bind_dn: fd.get('ldap_bind_dn') || '',
                        bind_password: fd.get('ldap_bind_password') || '',
                        base_dn: fd.get('ldap_base_dn') || '',
                        user_filter: fd.get('ldap_user_filter') || '',
                        username_attr: fd.get('ldap_username_attr') || 'uid',
                        display_name_attr: fd.get('ldap_display_name_attr') || 'cn',
                        email_attr: fd.get('ldap_email_attr') || 'mail',
                    });

                    if (testRes.ok) {
                        let sampleHtml = '';
                        if (testRes.samples && testRes.samples.length > 0) {
                            sampleHtml = `
                                <div style="margin-top:0.6rem;font-size:0.83rem">
                                    <strong>Gefundene Testbenutzer im Verzeichnis:</strong>
                                    <ul style="margin:0.25rem 0 0;padding-left:1.2rem">
                                        ${testRes.samples.map((s) => `<li><strong>${esc(s.display_name)}</strong> (@${esc(s.username)}) · ${esc(s.email || 'Keine E-Mail')}</li>`).join('')}
                                    </ul>
                                </div>
                            `;
                        }

                        resBox.innerHTML = `
                            <div style="display:flex;align-items:center;gap:0.4rem;color:#10b981;font-weight:600">
                                <span>✅</span> <span>${esc(testRes.message)}</span> <span class="badge" style="margin-left:auto;background:#10b98122;color:#10b981">${testRes.latency_ms} ms</span>
                            </div>
                            <div class="small muted" style="margin-top:0.35rem">
                                Server erreichbar · Handshake erfolgreich · Dienstkonto authentifiziert · ${testRes.found_users || 0} Benutzer in Suchbasis gefunden.
                            </div>
                            ${sampleHtml}
                        `;
                    } else {
                        resBox.innerHTML = `
                            <div style="display:flex;align-items:center;gap:0.4rem;color:#ef4444;font-weight:600">
                                <span>❌</span> <span>LDAP-Test fehlgeschlagen</span> <span class="badge" style="margin-left:auto;background:#ef444422;color:#ef4444">${testRes.latency_ms || 0} ms</span>
                            </div>
                            <div class="small" style="margin-top:0.35rem;color:#ef4444">
                                ${esc(testRes.message)}
                            </div>
                        `;
                    }
                } catch (err) {
                    resBox.innerHTML = `
                        <div style="display:flex;align-items:center;gap:0.4rem;color:#ef4444;font-weight:600">
                            <span>❌</span> <span>Fehler beim Ausführen des Verbindungstests</span>
                        </div>
                        <div class="small" style="margin-top:0.35rem;color:#ef4444">${esc(err.message)}</div>
                    `;
                }
            });

            $('#btn-adm-find-duplicates', body)?.addEventListener('click', async () => {
                try {
                    toast('Analysiere Speicher auf Duplikate…');
                    const res = await apiGet({ action: 'admin_find_duplicates' });
                    openDuplicatesModal(res.data);
                } catch (err) {
                    toast(err.message, 'error');
                }
            });

            $$('[data-del-user]', body).forEach((btn) => {
                btn.addEventListener('click', async () => {
                    if (!confirm('Diesen Benutzer und alle seine Dateien wirklich löschen?')) return;
                    try {
                        await apiPost('admin_delete_user', { id: Number(btn.dataset.delUser) });
                        toast('Benutzer gelöscht.');
                        openAdminModal();
                    } catch (err) {
                        toast(err.message, 'error');
                    }
                });
            });

            $$('[data-edit-user]', body).forEach((btn) => {
                btn.addEventListener('click', () => {
                    const u = JSON.parse(btn.dataset.editUser);
                    openEditUserModal(u);
                });
            });
            pushNavigationState();
        } catch (err) {
            toast(err.message, 'error');
        }
    }

    function openDuplicatesModal(data) {
        const groups = data.groups || [];
        const totalWasted = data.total_wasted_bytes || 0;

        if (groups.length === 0) {
            openModal('🧹 Speicher-Optimierer', `
                <div class="empty-state" style="padding:2rem 0">
                    <div class="empty-state-icon">🎉</div>
                    <h3>Keine Duplikate gefunden</h3>
                    <p class="muted">Alle gespeicherten Dateien sind einzigartig. Es wird kein Speicherplatz durch doppelte Dateien verschwendet!</p>
                </div>
            `);
            return;
        }

        const groupsHtml = groups.map((g) => {
            const filesHtml = (g.files || []).map((f, fIdx) => `
                <div class="dup-item-row">
                    <div>
                        <strong>📄 ${esc(f.name)}</strong>
                        <div class="muted small">in 📁 ${esc(f.folder_name || 'Hauptverzeichnis')} · ${esc(f.owner_name)} · ${esc((f.created_at || '').slice(0, 16))}</div>
                    </div>
                    ${fIdx === 0 ? '<span class="badge" style="background:var(--bg-secondary)">Original behalten</span>' : `
                        <button type="button" class="btn btn-danger btn-sm" data-del-dup="${f.id}" data-dup-name="${esc(f.name)}">🗑️ Löschen</button>
                    `}
                </div>
            `).join('');

            return `
                <div class="dup-group-box">
                    <div class="dup-group-header">
                        <span>Datei (${formatBytes(g.size_bytes)}) · ${g.count} Kopien</span>
                        <span class="muted small">${formatBytes(g.wasted_bytes)} verschwendet</span>
                    </div>
                    ${filesHtml}
                </div>
            `;
        }).join('');

        openModal(`🧹 ${groups.length} Duplikat-Gruppe(n) – ${formatBytes(totalWasted)} freigebbar`, `
            <p class="muted small" style="margin-top:0">
                Die folgenden Dateien haben exakt denselben SHA-256-Fingerabdruck. Sie können überflüssige Kopien sicher löschen:
            </p>
            <div style="max-height:460px;overflow-y:auto;padding-right:0.25rem">
                ${groupsHtml}
            </div>
        `, true);

        const mBody = $('#modal-body');
        $$('[data-del-dup]', mBody).forEach((btn) => {
            btn.addEventListener('click', async () => {
                const fId = Number(btn.dataset.delDup);
                const fName = btn.dataset.dupName;
                if (!confirm(`„${fName}“ wirklich löschen?`)) return;
                try {
                    await apiPost('trash', { items: [{ type: 'file', id: fId, name: fName }] });
                    toast(`„${fName}“ gelöscht.`);
                    const fresh = await apiGet({ action: 'admin_find_duplicates' });
                    openDuplicatesModal(fresh.data);
                    loadCurrentView();
                } catch (err) {
                    toast(err.message, 'error');
                }
            });
        });
    }

    function openEditUserModal(u) {
        openModal(`Benutzer bearbeiten: @${u.username}`, `
            <form id="edit-user-form">
                <div class="form-group">
                    <label>Anzeigename</label>
                    <input type="text" name="display_name" class="input" value="${esc(u.display_name)}" required>
                </div>
                <div class="form-row" style="margin-bottom:0.75rem">
                    <div style="flex:1">
                        <label class="small muted">Rolle</label>
                        <select name="role" class="input" ${u.id === state.user.id ? 'disabled' : ''}>
                            <option value="user" ${u.role === 'user' ? 'selected' : ''}>Benutzer</option>
                            <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>Administrator</option>
                        </select>
                    </div>
                    <div style="flex:1">
                        <label class="small muted">Speicher-Quota in MB (0 = ∞)</label>
                        <input type="number" name="quota_mb" class="input" value="${u.quota_mb}" min="0" required>
                    </div>
                </div>
                <div class="form-group">
                    <label>Neues Passwort setzen (leer lassen für unverändert)</label>
                    <input type="password" name="new_password" class="input" placeholder="Unverändert">
                </div>
                <div class="form-group">
                    <label>
                        <input type="checkbox" name="is_active" value="1" ${u.is_active ? 'checked' : ''} ${u.id === state.user.id ? 'disabled' : ''}>
                        Konto ist aktiv
                    </label>
                </div>
                <div style="display:flex;gap:0.5rem">
                    <button type="button" class="btn btn-ghost" id="btn-back-admin">← Zurück</button>
                    <button type="submit" class="btn btn-primary" style="flex:1">Speichern</button>
                </div>
            </form>
        `);
        $('#btn-back-admin')?.addEventListener('click', openAdminModal);
        $('#edit-user-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const fd = new FormData(e.target);
            try {
                await apiPost('admin_update_user', {
                    id: u.id,
                    display_name: fd.get('display_name'),
                    role: fd.get('role') || u.role,
                    quota_mb: Number(fd.get('quota_mb')),
                    is_active: u.id === state.user.id ? true : fd.get('is_active') === '1',
                    new_password: fd.get('new_password') || '',
                });
                toast('Benutzer aktualisiert.');
                openAdminModal();
                loadCurrentView();
            } catch (err) {
                toast(err.message, 'error');
            }
        });
    }

    // Boot Application
    if (state.user) {
        enterAppShell();
    }
})();
