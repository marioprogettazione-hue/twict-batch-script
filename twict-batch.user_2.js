// ==UserScript==
// @name         Twict - Batch CSV Autocompilazione Civici
// @namespace    http://tampermonkey.net/
// @version      2.1
// @description  Batch: apre task da CSV, compila, preme Completare, torna Indietro, mantiene bearer in memoria e supporta STOP
// @author       OpenAI
// @match        *://fibercop-pnrrnew.t4f.app/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @connect      localhost
// @connect      fibercop-pnrrnew.twict.io
// @connect      *
// @connect      api.telegram.org
// @updateURL    https://raw.githubusercontent.com/marioprogettazione-hue/twict-batch-script/refs/heads/main/twict-batch.user_2.js
// @downloadURL  https://raw.githubusercontent.com/marioprogettazione-hue/twict-batch-script/refs/heads/main/twict-batch.user_2.js
// ==/UserScript==

(function () {
    'use strict';

    /******************************************************************
     * CONFIG
     ******************************************************************/
    const DATA_URL = 'http://localhost:8000/supporto_campo.csv';
    const TELEGRAM_ENABLED = true;
const TELEGRAM_BOT_TOKEN = '8496326531:AAF-9ZrpWxDqkdtwqlAbrj2fwqw_EjD7_K4'
const TELEGRAM_CHAT_ID = '309073153';
    // SHA-256 della password corretta
const INSTALL_PASSWORD_HASH = 'de390135849545276402c92b65805d823f2cc17d01d7c412f1af6065d7dcde7f';

    const STORAGE_KEYS = {
    BEARER: 'tm_twict_bearer_token',
    BATCH: 'tm_twict_batch_state',
    LICENSE_OK: 'tm_twict_license_ok'
};

   const TIMINGS = {
    WAIT_BEFORE_FILL_MS: 8000,
    WAIT_AFTER_COMPLETE_MS: 9000,
    WAIT_AFTER_FIELD_MS: 700,
    WAIT_AFTER_RADIO_MS: 5000,
    WAIT_SHORT_MS: 1000,
    WAIT_MEDIUM_MS: 1800,
    WAIT_SI_SECTION_MS: 2500,
    WAIT_BEFORE_COMPLETE_SI_MS: 8000,
    WAIT_TERMINALE_STABLE_MS: 4000,
    WAIT_BEFORE_MENU_NO_MS: 5000,
    WAIT_AFTER_CONFIRM_NO_MS: 4000,
    WAIT_AFTER_FINAL_NON_REALIZZATO_MS: 4000,
    WAIT_AFTER_BACK_ALREADY_DONE_MS: 4000
};
    const FIELD_ID_MAP = {
    Fibre_Giuntate: 'numeroFibreSecondariaGiuntate',
    Quartina: 'idPte',
    Provincia: 'provincia'
};
    const RADIO_GROUP_MAP = {
        Tipologia: {
            groupLabel: 'Civico/PTE Light',
            options: {
                'NO (Ubicato)': 'NO (Ubicato)',
                'NO (Infrastrutturato)': 'NO (Infrastrutturato)',
                'SI (Collegato)': 'SI (Collegato)'
            }
        }
    };

    /******************************************************************
     * STATE
     ******************************************************************/
    const mem = {
        bearerToken: null,
        loopRunning: false,
        uiReady: false
    };

    /******************************************************************
     * UTILS
     ******************************************************************/
    function log(...args) {
        console.log('[TM BATCH]', ...args);
        updateStatusText(args.map(String).join(' '));
    }
async function getTaskStatus(taskUuid) {
    const url = `https://fibercop-pnrrnew.twict.io/api/rest/web/v2/tasks/${taskUuid}`;
    const data = await apiGet(url);

    console.log('TASK STATUS RAW:', data);

    if (!data) return null;

    const candidates = [];

    if (typeof data.taskStatus === 'string') candidates.push(data.taskStatus);
    if (typeof data.status === 'string') candidates.push(data.status);
    if (typeof data.processStatus === 'string') candidates.push(data.processStatus);
    if (typeof data.machineStatus === 'string') candidates.push(data.machineStatus);

    if (data.taskStatus && typeof data.taskStatus === 'object') {
        if (typeof data.taskStatus.status === 'string') candidates.push(data.taskStatus.status);
        if (typeof data.taskStatus.taskStatus === 'string') candidates.push(data.taskStatus.taskStatus);
        if (typeof data.taskStatus.processStatus === 'string') candidates.push(data.taskStatus.processStatus);
        if (typeof data.taskStatus.machineStatus === 'string') candidates.push(data.taskStatus.machineStatus);
    }

    if (data.processStatus && typeof data.processStatus === 'object') {
        if (typeof data.processStatus.status === 'string') candidates.push(data.processStatus.status);
        if (typeof data.processStatus.taskStatus === 'string') candidates.push(data.processStatus.taskStatus);
        if (typeof data.processStatus.processStatus === 'string') candidates.push(data.processStatus.processStatus);
        if (typeof data.processStatus.machineStatus === 'string') candidates.push(data.processStatus.machineStatus);
    }

    const normalized = candidates
        .map(x => String(x || '').toUpperCase().trim())
        .filter(Boolean);

    console.log('TASK STATUS NORMALIZED:', normalized);

    const knownOrder = [
        'UPDATED',
        'COMPLETED',
        'DONE',
        'CLOSED',
        'NOT_REALIZED',
        'CANCELLED',
        'CANCELED',
        'NEW',
        'ORIGINAL',
        'IN_PROGRESS',
        'OPEN'
    ];

    for (const k of knownOrder) {
        if (normalized.includes(k)) return k;
    }

    return normalized[0] || null;
}
function sendTelegramMessage(text) {
    return new Promise((resolve, reject) => {
        if (!TELEGRAM_ENABLED || !TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
            reject(new Error('Config Telegram mancante'));
            return;
        }

        const url =
            `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage` +
            `?chat_id=${encodeURIComponent(TELEGRAM_CHAT_ID)}` +
            `&text=${encodeURIComponent(String(text || ''))}`;

        GM_xmlhttpRequest({
            method: 'GET',
            url,
            onload: res => {
                try {
                    if (res.status >= 200 && res.status < 300) {
                        const data = JSON.parse(res.responseText || '{}');
                        if (data.ok) {
                            resolve(true);
                        } else {
                            reject(new Error(data.description || 'Telegram API non ok'));
                        }
                    } else {
                        reject(new Error(`Telegram HTTP ${res.status}`));
                    }
                } catch (e) {
                    reject(new Error('Errore parsing risposta Telegram'));
                }
            },
            onerror: () => reject(new Error('Errore rete Telegram'))
        });
    });
}
function isTaskToWork(status) {
    const s = String(status || '').toUpperCase().trim();

    // Se non capisco lo stato, NON apro
    if (!s) return false;

    return (
        s === 'NEW' ||
        s === 'ORIGINAL' ||
        s === 'IN_PROGRESS' ||
        s === 'OPEN'
    );
}
    function norm(v) {
        return String(v || '')
            .replace(/^\uFEFF/, '')
            .replace(/\s+/g, ' ')
            .trim()
            .toLowerCase()
            .replace(/[^0-9a-zàèéìòù_\- ()/]/gi, '');
    }

    function sleep(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    function isVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    }

    function escapeHtml(s) {
        return String(s || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;');
    }

    function getValueCaseInsensitive(obj, key) {
        const foundKey = Object.keys(obj || {}).find(k => k.toLowerCase() === String(key).toLowerCase());
        return foundKey ? obj[foundKey] : '';
    }

    function getCurrentTaskUuidFromUrl() {
        const match = window.location.pathname.match(/\/tasks\/([^/?#]+)/i);
        return match ? match[1] : null;
    }

    function isTaskPage() {
        return !!getCurrentTaskUuidFromUrl();
    }

    function safeGMGet(key, defaultValue) {
        try {
            const val = GM_getValue(key);
            return val === undefined ? defaultValue : val;
        } catch (e) {
            return defaultValue;
        }
    }

    function safeGMSet(key, value) {
        try {
            GM_setValue(key, value);
        } catch (e) {
            console.error(e);
        }
    }

    function safeGMDelete(key) {
        try {
            GM_deleteValue(key);
        } catch (e) {
            console.error(e);
        }
    }

    /******************************************************************
     * PERSISTED BEARER
     ******************************************************************/
    function setBearerToken(token) {
        mem.bearerToken = token || null;
        if (token) {
            safeGMSet(STORAGE_KEYS.BEARER, token);
            log('Bearer token salvato');
        }
        refreshPanel();
    }

    function getBearerToken() {
        if (mem.bearerToken) return mem.bearerToken;
        const saved = safeGMGet(STORAGE_KEYS.BEARER, null);
        if (saved) {
            mem.bearerToken = saved;
            return saved;
        }
        return null;
    }

    function clearBearerToken() {
        mem.bearerToken = null;
        safeGMDelete(STORAGE_KEYS.BEARER);
        refreshPanel();
    }

    /******************************************************************
     * BATCH STATE
     ******************************************************************/
    function defaultBatchState() {
        return {
            running: false,
            stopRequested: false,
            phase: 'idle', // idle | preparing_row | navigating_to_task | waiting_task_page | filling | completing | going_back | done | stopped | error
            index: 0,
            total: 0,
            rows: [],
            currentTaskUuid: null,
            currentGlobalId: null,
            lastMessage: 'Pronto',
            errorMessage: '',
            createdAt: null,
            updatedAt: null
        };
    }

    function getBatchState() {
        const raw = safeGMGet(STORAGE_KEYS.BATCH, null);
        if (!raw || typeof raw !== 'object') return defaultBatchState();
        return Object.assign(defaultBatchState(), raw);
    }

    function setBatchState(patch) {
        const cur = getBatchState();
        const next = Object.assign({}, cur, patch || {}, {
            updatedAt: Date.now()
        });
        safeGMSet(STORAGE_KEYS.BATCH, next);
        refreshPanel();
        return next;
    }

    function resetBatchState(message = 'Batch azzerato') {
        const st = defaultBatchState();
        st.lastMessage = message;
        st.updatedAt = Date.now();
        safeGMSet(STORAGE_KEYS.BATCH, st);
        refreshPanel();
        return st;
    }

    function requestStop() {
        const st = getBatchState();
        setBatchState({
            stopRequested: true,
            lastMessage: `STOP richiesto alla riga ${st.index + 1}`
        });
        log('STOP richiesto');
    }

   function stopNow(message) {
    const finalMessage = message || 'Batch fermato';
    const st = getBatchState();

    setBatchState({
        running: false,
        stopRequested: false,
        phase: 'stopped',
        lastMessage: finalMessage
    });

    log(finalMessage);
    logRiga('STOP', 'Interrotto manualmente');

    sendTelegramMessage(
        `⛔ Twict Batch fermato\n` +
        `Riga: ${st.index + 1}/${st.total}\n` +
        `Messaggio: ${finalMessage}`
    ).catch(console.error);
}

   function finishBatch(message) {
    const finalMessage = message || 'Batch completato';
    const st = getBatchState();

    setBatchState({
        running: false,
        stopRequested: false,
        phase: 'done',
        currentTaskUuid: null,
        currentGlobalId: null,
        lastMessage: finalMessage
    });

    log(finalMessage);

    sendTelegramMessage(
        `✅ Twict Batch completato\n` +
        `Riga finale: ${st.index + 1}/${st.total}\n` +
        `Messaggio: ${finalMessage}`
    ).catch(console.error);
}

    function failBatch(message) {
    const finalMessage = message || 'Errore batch';
    const st = getBatchState();

    setBatchState({
        running: false,
        stopRequested: false,
        phase: 'error',
        errorMessage: finalMessage,
        lastMessage: finalMessage
    });

    log(finalMessage);
    logRiga('ERRORE', finalMessage);

    sendTelegramMessage(
        `❌ Twict Batch in errore\n` +
        `Riga: ${st.index + 1}/${st.total}\n` +
        `Messaggio: ${finalMessage}`
    ).catch(console.error);
}
    function skipCurrentRowWithLog(message) {
    const st = getBatchState();
    const currentRowNum = st.index + 1;

    try {
        logRiga('ERRORE', message || 'Task non trovato');
    } catch (e) {
        console.error('Errore scrittura log:', e);
    }

    const nextIndex = st.index + 1;

    if (nextIndex >= st.total) {
        finishBatch(`Ultima riga (${currentRowNum}) in errore. Batch completato`);
        return;
    }

    setBatchState({
        index: nextIndex,
        phase: 'preparing_row',
        currentTaskUuid: null,
        currentGlobalId: null,
        lastMessage: `Riga ${currentRowNum} saltata: ${message}. Passo alla riga ${nextIndex + 1}`
    });

    log(`Riga ${currentRowNum} saltata: ${message}`);
    setTimeout(runBatchLoop, 800);
}

    function ensureNotStopped() {
        const st = getBatchState();
        if (st.stopRequested) {
            stopNow(`Batch fermato manualmente alla riga ${st.index + 1}`);
            return false;
        }
        return true;
    }

    /******************************************************************
     * CSV
     ******************************************************************/
    function parseCSVLine(line, separator) {
        const out = [];
        let cur = '';
        let inQuotes = false;

        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            const nx = line[i + 1];

            if (ch === '"') {
                if (inQuotes && nx === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch === separator && !inQuotes) {
                out.push(cur);
                cur = '';
            } else {
                cur += ch;
            }
        }

        out.push(cur);
        return out;
    }
function detectCSVSeparator(text) {
    const firstNonEmptyLine = String(text || '')
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .find(line => line.trim() !== '');

    if (!firstNonEmptyLine) return ';';

    const semicolonCount = (firstNonEmptyLine.match(/;/g) || []).length;
    const commaCount = (firstNonEmptyLine.match(/,/g) || []).length;
    const tabCount = (firstNonEmptyLine.match(/\t/g) || []).length;

    if (semicolonCount >= commaCount && semicolonCount >= tabCount) return ';';
    if (commaCount >= semicolonCount && commaCount >= tabCount) return ',';
    if (tabCount >= semicolonCount && tabCount >= commaCount) return '\t';

    return ';';
}
    function loadCSVRows(url) {
    return new Promise((resolve, reject) => {
        GM_xmlhttpRequest({
            method: 'GET',
            url: url + '?t=' + Date.now(),
            onload: res => {
                try {
                    if (res.status < 200 || res.status >= 300) {
                        reject(new Error(`Errore HTTP CSV: ${res.status}`));
                        return;
                    }

                    let text = String(res.responseText || '').replace(/^\uFEFF/, '');

                    if (!text.trim()) {
                        reject(new Error('CSV vuoto o non leggibile'));
                        return;
                    }

                    const lines = text
                        .replace(/\r\n/g, '\n')
                        .replace(/\r/g, '\n')
                        .split('\n')
                        .filter(x => x.trim() !== '');

                    if (!lines.length) {
                        reject(new Error('CSV vuoto'));
                        return;
                    }

                    const sep = detectCSVSeparator(text);
                    log(`Separatore CSV rilevato: ${sep === '\t' ? 'TAB' : sep}`);

                    const headers = parseCSVLine(lines[0], sep).map(h => String(h || '').trim());

                    if (!headers.length) {
                        reject(new Error('Intestazioni CSV non trovate'));
                        return;
                    }

                    const rows = [];

                    for (let i = 1; i < lines.length; i++) {
                        const values = parseCSVLine(lines[i], sep).map(v => String(v || '').trim());
                        const row = {};

                        headers.forEach((h, j) => {
                            row[h] = values[j] ?? '';
                        });

                        const gid =
                            getValueCaseInsensitive(row, 'GlobalId') ||
                            getValueCaseInsensitive(row, 'GlobalID');

                        const projectUuid =
                            getValueCaseInsensitive(row, 'project_uuid');

                        if (String(gid).trim() !== '' && String(projectUuid).trim() !== '') {
                            rows.push(row);
                        }
                    }

                    log(`Righe CSV valide: ${rows.length}`);

                    if (!rows.length) {
                        reject(new Error('CSV letto, ma nessuna riga valida trovata (controlla GlobalID e project_uuid)'));
                        return;
                    }

                    resolve(rows);
                } catch (e) {
                    reject(new Error('Errore parsing CSV: ' + (e && e.message ? e.message : e)));
                }
            },
            onerror: err => {
                reject(new Error('Errore rete lettura CSV da localhost:8000'));
            }
        });
    });
}

    /******************************************************************
     * API
     ******************************************************************/
    function apiGet(url) {
        return new Promise((resolve, reject) => {
            const bearer = getBearerToken();

            if (!bearer) {
                reject(new Error('Bearer token assente'));
                return;
            }

            GM_xmlhttpRequest({
                method: 'GET',
                url,
                headers: {
                    'Accept': 'application/json',
                    'Authorization': bearer
                },
                onload: res => {
                    try {
                        if (res.status >= 200 && res.status < 300) {
                            resolve(JSON.parse(res.responseText));
                        } else if (res.status === 401 || res.status === 403) {
                            clearBearerToken();
                            reject(new Error(`Bearer non valido o scaduto (HTTP ${res.status})`));
                        } else {
                            reject(new Error(`HTTP ${res.status}`));
                        }
                    } catch (e) {
                        reject(e);
                    }
                },
                onerror: () => reject(new Error('Errore richiesta API'))
            });
        });
    }

    async function getTaskUuidForRow(row) {
        const globalId = getValueCaseInsensitive(row, 'GlobalId') || getValueCaseInsensitive(row, 'GlobalID');
        const projectUuid = getValueCaseInsensitive(row, 'project_uuid');
        const lineUuid = getValueCaseInsensitive(row, 'line_uuid');

        if (!globalId) throw new Error('GlobalId mancante');
        if (!projectUuid) throw new Error('project_uuid mancante');

        let url =
            `https://fibercop-pnrrnew.twict.io/api/rest/web/v2/geofeature/${projectUuid}/link_info_for_globalids` +
            `?annotationUuids=${encodeURIComponent(globalId)}`;

        if (lineUuid) {
            url += `&annotationUuids=${encodeURIComponent(lineUuid)}`;
        }

        const links = await apiGet(url);

        if (!Array.isArray(links) || !links.length || !links[0].taskUuid) {
            throw new Error(`Task non trovato per GlobalId ${globalId}`);
        }

        return links[0].taskUuid;
    }

    /******************************************************************
     * CLICK / DOM
     ******************************************************************/
    function clickElementRobust(el) {
        if (!el) return false;

        try {
            el.scrollIntoView({ block: 'center', inline: 'center' });
        } catch (e) {}

        const realTarget =
            (el.shadowRoot && el.shadowRoot.querySelector('button, .button-native, [part="native"]')) || el;

        const events = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];

        for (const ev of events) {
            try {
                realTarget.dispatchEvent(new MouseEvent(ev, {
                    bubbles: true,
                    cancelable: true,
                    view: window
                }));
            } catch (e) {}
        }

        try {
            realTarget.click();
            return true;
        } catch (e) {
            try {
                el.click();
                return true;
            } catch (e2) {
                console.error('clickElementRobust fallito:', e2);
                return false;
            }
        }
    }

    async function waitForElement(checkFn, timeoutMs) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            if (!ensureNotStopped()) return null;
            const el = checkFn();
            if (el) return el;
            await sleep(200);
        }
        return null;
    }

    function findElementsDeep(selectors) {
        const out = [];
        const seen = new Set();

        function scan(root) {
            if (!root) return;

            for (const selector of selectors) {
                let found = [];
                try {
                    found = root.querySelectorAll(selector);
                } catch (e) {}

                for (const el of found) {
                    if (!seen.has(el)) {
                        seen.add(el);
                        out.push(el);
                    }
                }
            }

            const all = root.querySelectorAll ? root.querySelectorAll('*') : [];
            for (const el of all) {
                if (el.shadowRoot) {
                    scan(el.shadowRoot);
                }
            }
        }

        scan(document);
        return out;
    }

    function trovaBottoneDaTesto(testo) {
        const wanted = norm(testo);
        const candidates = findElementsDeep([
            'ion-button',
            'button',
            '[role="button"]',
            'ion-back-button',
            '.button-native',
            '[part="native"]',
            'a'
        ]);

        for (const el of candidates) {
            const texts = [
                el.textContent || '',
                el.innerText || '',
                el.getAttribute ? (el.getAttribute('aria-label') || '') : '',
                el.getAttribute ? (el.getAttribute('title') || '') : ''
            ];

            if (el.shadowRoot) {
                const btn = el.shadowRoot.querySelector('button, .button-native, [part="native"]');
                if (btn) {
                    texts.push(btn.textContent || '');
                    texts.push(btn.innerText || '');
                    texts.push(btn.getAttribute('aria-label') || '');
                    texts.push(btn.getAttribute('title') || '');
                }
            }

            const merged = norm(texts.join(' '));
            if (merged.includes(wanted) && isVisible(el)) {
                return el;
            }
        }

        return null;
    }

    async function cliccaBottoneDaTesto(testo, timeoutMs) {
        const el = await waitForElement(() => trovaBottoneDaTesto(testo), timeoutMs);
        if (!el) {
            log('Bottone non trovato:', testo);
            return false;
        }

        const ok = clickElementRobust(el);
        if (ok) {
            log('Click eseguito su:', testo);
            return true;
        }

        log('Click fallito su:', testo);
        return false;
    }

    /******************************************************************
     * FORM HELPERS
     ******************************************************************/
    function setNativeValue(element, value) {
        const prototype = Object.getPrototypeOf(element);
        const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');

        if (descriptor && descriptor.set) {
            descriptor.set.call(element, value);
        } else {
            element.value = value;
        }

        element.dispatchEvent(new Event('input', { bubbles: true }));
        element.dispatchEvent(new Event('change', { bubbles: true }));
        element.dispatchEvent(new Event('blur', { bubbles: true }));
    }
    function existsVisibleCompleteButton() {
    const btn = trovaBottoneDaTesto('Completare');
    return !!(btn && isVisible(btn));
}

function existsVisibleMenuButton() {
    const btn = trovaMenuTreLineette();
    return !!(btn && isVisible(btn));
}

async function detectTaskOperability(timeoutMs = 8000) {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
        if (!ensureNotStopped()) {
            return { operable: false, reason: 'STOP richiesto' };
        }

        const hasComplete = existsVisibleCompleteButton();
        const hasMenu = existsVisibleMenuButton();

        // Se c'è almeno una delle due azioni, il task è ancora lavorabile
        if (hasComplete || hasMenu) {
            return {
                operable: true,
                hasComplete,
                hasMenu,
                reason: 'Task operativo'
            };
        }

        await sleep(300);
    }

    return {
        operable: false,
        hasComplete: false,
        hasMenu: false,
        reason: 'Task non operativo o già chiuso'
    };
}

async function skipClosedOrCompletedTask(message) {
    const st = getBatchState();
    const currentRowNum = st.index + 1;

    log(message || 'Task già chiuso/completato');
    logRiga('GIÀ CHIUSO', message || 'Task già chiuso/completato, nessuna azione eseguita');

    const okBack = await cliccaBottoneDaTesto('Indietro', 10000);
    if (!okBack) {
        failBatch(`Bottone "Indietro" non trovato su task già chiuso alla riga ${currentRowNum}`);
        return;
    }

    await sleep(TIMINGS.WAIT_AFTER_BACK_ALREADY_DONE_MS || 4000);
    if (!ensureNotStopped()) return;

    const nextIndex = st.index + 1;

    setBatchState({
        index: nextIndex,
        phase: nextIndex >= st.total ? 'done' : 'preparing_row',
        currentTaskUuid: null,
        currentGlobalId: null,
        lastMessage: nextIndex >= st.total
            ? 'Ultima riga completata'
            : `Riga ${currentRowNum} già chiusa. Passo alla riga ${nextIndex + 1}`
    });

    if (nextIndex >= st.total) {
        finishBatch('Batch completato');
        return;
    }

    setTimeout(runBatchLoop, 1500);
}
    function isTaskAlreadyCompleted() {
    const bodyText = norm(document.body ? document.body.innerText : '');

    // testi tipici che possono comparire quando il task è già completato
    if (
        bodyText.includes('completato') ||
        bodyText.includes('completed') ||
        bodyText.includes('task completato')
    ) {
        return true;
    }

    // se il bottone "Completare" non c'è ma magari compare uno stato di completato
    const completeBtn = trovaBottoneDaTesto('Completare');
    if (completeBtn && isVisible(completeBtn)) {
        return false;
    }

    // fallback: cerca badge/label di stato
    const candidates = Array.from(document.querySelectorAll('ion-badge, .status, .chip, .mat-mdc-chip'));
    for (const el of candidates) {
        const txt = norm(el.textContent || '');
        if (txt.includes('completato') || txt.includes('completed')) {
            return true;
        }
    }

    return false;
}
    async function skipAlreadyCompletedTask() {
    const st = getBatchState();
    const currentRowNum = st.index + 1;

    log('Task già completato, torno indietro');
    logRiga('GIÀ COMPLETATO', 'Task già completato, nessuna azione eseguita');

    const okBack = await cliccaBottoneDaTesto('Indietro', 10000);
    if (!okBack) {
        failBatch(`Bottone "Indietro" non trovato su task già completato alla riga ${currentRowNum}`);
        return;
    }

    await sleep(TIMINGS.WAIT_AFTER_BACK_ALREADY_DONE_MS);
    if (!ensureNotStopped()) return;

    const nextIndex = st.index + 1;

    setBatchState({
        index: nextIndex,
        phase: nextIndex >= st.total ? 'done' : 'preparing_row',
        currentTaskUuid: null,
        currentGlobalId: null,
        lastMessage: nextIndex >= st.total
            ? 'Ultima riga completata'
            : `Riga ${currentRowNum} già completata. Passo alla riga ${nextIndex + 1}`
    });

    if (nextIndex >= st.total) {
        finishBatch('Batch completato');
        return;
    }

    setTimeout(runBatchLoop, 1500);
}
    async function waitForFinalNonRealizzatoAlert(timeoutMs = 12000) {
    return await waitForElement(() => {
        const buttons = Array.from(document.querySelectorAll('ion-alert button, .alert-button'));
        const found = buttons.find(btn => {
            const txt = norm((btn.textContent || '') + ' ' + (btn.innerText || ''));
            return txt.includes(norm('Non realizzato')) && isVisible(btn);
        });
        return found || null;
    }, timeoutMs);
}
async function sha256Hex(text) {
    const encoder = new TextEncoder();
    const data = encoder.encode(String(text));
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function isLicenseApproved() {
    return !!safeGMGet(STORAGE_KEYS.LICENSE_OK, false);
}

function setLicenseApproved(value) {
    safeGMSet(STORAGE_KEYS.LICENSE_OK, !!value);
}

function resetLicense() {
    safeGMSet(STORAGE_KEYS.LICENSE_OK, false);
    alert('Licenza resettata. Al prossimo avvio verrà richiesta la password.');
}

async function requestInstallPassword() {
    const userInput = window.prompt('Inserisci la password di attivazione script:');
    if (userInput === null) {
        return false;
    }

    const userHash = await sha256Hex(String(userInput).trim());

    if (userHash === INSTALL_PASSWORD_HASH) {
        setLicenseApproved(true);
        alert('Script attivato correttamente su questo PC/browser.');
        return true;
    }

    alert('Password errata. Script non attivato.');
    return false;
}

async function confermaFinaleNonRealizzato() {
    const btn = await waitForFinalNonRealizzatoAlert(12000);
    if (!btn) {
        return {
            ok: false,
            msg: 'Alert finale con bottone "Non realizzato" non trovato'
        };
    }

    const ok = clickElementRobust(btn);
    if (!ok) {
        return {
            ok: false,
            msg: 'Click sul bottone finale "Non realizzato" fallito'
        };
    }

    return {
        ok: true,
        msg: 'Conferma finale "Non realizzato" premuta'
    };
}
async function waitForNonRealizzatoModal(timeoutMs = 12000) {
    return await waitForElement(() => {
        const note = document.getElementById('notes');
        const conferma = trovaBottoneDaTesto('Conferma modifica');
        return (note && conferma) ? true : null;
    }, timeoutMs);
}

async function compilaNoteNonRealizzato() {
    const noteField = await waitForElement(() => {
        const el = document.getElementById('notes');
        return (el && isVisible(el)) ? el : null;
    }, 12000);

    if (!noteField) {
        return {
            ok: false,
            msg: 'Campo Note non trovato nella modale Non realizzato'
        };
    }

    try {
        noteField.focus();
    } catch (e) {}

    setNativeValue(noteField, 'AS BUILT');
    await sleep(1000);

    const finalVal = String(noteField.value || '').trim();

    if (finalVal === 'AS BUILT') {
        return {
            ok: true,
            msg: 'Campo Note compilato con AS BUILT'
        };
    }

    // fallback extra
    try {
        noteField.value = 'AS BUILT';
        noteField.dispatchEvent(new Event('input', { bubbles: true }));
        noteField.dispatchEvent(new Event('change', { bubbles: true }));
        noteField.dispatchEvent(new Event('blur', { bubbles: true }));
    } catch (e) {}

    await sleep(800);

    const finalVal2 = String(noteField.value || '').trim();

    if (finalVal2 === 'AS BUILT') {
        return {
            ok: true,
            msg: 'Campo Note compilato con AS BUILT'
        };
    }

    return {
        ok: false,
        msg: `Campo Note non valorizzato correttamente (trovato="${finalVal2}")`
    };
}

async function confermaNonRealizzato() {
    const ok = await cliccaBottoneDaTesto('Conferma modifica', 12000);
    if (!ok) {
        return {
            ok: false,
            msg: 'Bottone "Conferma modifica" non trovato'
        };
    }

    return {
        ok: true,
        msg: '"Conferma modifica" premuto'
    };
}
    function trovaRadioGroupPerKey(keyName) {
        const groups = Array.from(document.querySelectorAll('lib-radio-input'));
        for (const g of groups) {
            const key = g.getAttribute('key') || '';
            if (norm(key) === norm(keyName)) return g;
        }
        return null;
    }
function trovaMenuTreLineette() {
    // 1) via icona menu
    const menuIcons = Array.from(document.querySelectorAll('ion-icon[name="menu"]'));
    for (const icon of menuIcons) {
        const ionBtn = icon.closest('ion-button');
        if (ionBtn && isVisible(ionBtn)) {
            return ionBtn;
        }

        const plainBtn = icon.closest('button');
        if (plainBtn && isVisible(plainBtn)) {
            return plainBtn;
        }
    }

    // 2) via classi tipiche ionic
    const ionButtons = Array.from(document.querySelectorAll('ion-button'));
    for (const btn of ionButtons) {
        const cls = String(btn.className || '');
        const aria = String(btn.getAttribute('aria-label') || '');
        const title = String(btn.getAttribute('title') || '');

        if (
            cls.includes('button-has-icon-only') ||
            /menu/i.test(aria) ||
            /menu/i.test(title)
        ) {
            if (isVisible(btn)) return btn;
        }

        const icon = btn.querySelector('ion-icon[name="menu"]');
        if (icon && isVisible(btn)) {
            return btn;
        }
    }

    // 3) fallback: ultimo ion-button nell'header/toolbar
    const headerBtns = Array.from(
        document.querySelectorAll('ion-header ion-button, ion-toolbar ion-button, ion-buttons ion-button')
    ).filter(isVisible);

    if (headerBtns.length) {
        return headerBtns[headerBtns.length - 1];
    }

    return null;
}

async function cliccaMenuTreLineette(timeoutMs = 10000) {
    const btn = await waitForElement(() => trovaMenuTreLineette(), timeoutMs);
    if (!btn) return false;

    // prova click normale sul componente ion-button
    if (clickElementRobust(btn)) {
        return true;
    }

    // fallback diretto sul bottone nativo nello shadow root
    try {
        if (btn.shadowRoot) {
            const nativeBtn = btn.shadowRoot.querySelector('button.button-native, button, [part="native"]');
            if (nativeBtn) {
                return clickElementRobust(nativeBtn);
            }
        }
    } catch (e) {
        console.error('Errore click menu tre lineette:', e);
    }

    return false;
}
    async function marcaNonRealizzato() {
    log('Cerco menu tre lineette...');
    const okMenu = await cliccaMenuTreLineette(12000);
    if (!okMenu) {
        return {
            ok: false,
            msg: 'Menu tre lineette non trovato'
        };
    }

    log('Menu tre lineette premuto');
    await sleep(2000);

    log('Cerco voce "Non realizzato"...');
    const okNonRealizzato = await cliccaActionSheetOption('Non realizzato', 12000);
    if (!okNonRealizzato) {
        return {
            ok: false,
            msg: 'Voce "Non realizzato" non trovata'
        };
    }

    log('"Non realizzato" premuto');
    await sleep(1500);

    const modalReady = await waitForNonRealizzatoModal(12000);
    if (!modalReady) {
        return {
            ok: false,
            msg: 'Modale Non realizzato non comparsa'
        };
    }

    log('Modale Non realizzato aperta');

    const noteRes = await compilaNoteNonRealizzato();
    if (!noteRes.ok) {
        return {
            ok: false,
            msg: noteRes.msg
        };
    }

    log(noteRes.msg);
    await sleep(1000);

    const confirmRes = await confermaNonRealizzato();
    if (!confirmRes.ok) {
        return {
            ok: false,
            msg: confirmRes.msg
        };
    }

    log(confirmRes.msg);
    await sleep(1500);

    const finalRes = await confermaFinaleNonRealizzato();
    if (!finalRes.ok) {
        return {
            ok: false,
            msg: finalRes.msg
        };
    }

    log(finalRes.msg);

    return {
        ok: true,
        msg: 'Task marcato come Non realizzato con nota AS BUILT'
    };
}

function trovaActionSheetOption(text) {
    const wanted = norm(text);

    const buttons = findElementsDeep([
        'button.action-sheet-button',
        'ion-action-sheet button',
        'button'
    ]);

    for (const btn of buttons) {
        const txt = norm((btn.textContent || '') + ' ' + (btn.innerText || ''));
        if (txt.includes(wanted) && isVisible(btn)) {
            return btn;
        }
    }

    return null;
}

async function cliccaActionSheetOption(text, timeoutMs = 10000) {
    const btn = await waitForElement(() => trovaActionSheetOption(text), timeoutMs);
    if (!btn) return false;
    return clickElementRobust(btn);
}
    function selezionaRadioNelGruppo(groupLabel, optionText) {
        const wantedGroup = norm(groupLabel);
        const wantedOption = norm(optionText);

        const radioGroups = Array.from(document.querySelectorAll('lib-radio-input'));
        let targetGroup = null;

        for (const g of radioGroups) {
            const attrLabel = g.getAttribute('label');
            const txt = norm(attrLabel || g.textContent);

            if (txt.includes(wantedGroup) || txt === wantedGroup) {
                targetGroup = g;
                break;
            }
        }

        if (!targetGroup) {
            console.warn('Gruppo radio non trovato:', groupLabel);
            return false;
        }

        const optionButtons = Array.from(
            targetGroup.querySelectorAll('button.mat-mdc-list-item, button[mat-list-item], button')
        );

        for (const btn of optionButtons) {
            const txt = norm(btn.textContent);
            if (txt === wantedOption || txt.includes(wantedOption)) {
                return clickElementRobust(btn);
            }
        }

        const spans = Array.from(targetGroup.querySelectorAll('span, div'));
        for (const sp of spans) {
            const txt = norm(sp.textContent);
            if (txt === wantedOption || txt.includes(wantedOption)) {
                const btn = sp.closest('button');
                if (btn) return clickElementRobust(btn);
            }
        }

        return false;
    }

    function selezionaRadioNelGruppoPerKey(groupKey, optionText) {
        const targetGroup = trovaRadioGroupPerKey(groupKey);
        if (!targetGroup) return false;

        const wantedOption = norm(optionText);
        const optionButtons = Array.from(
            targetGroup.querySelectorAll('button.mat-mdc-list-item, button[mat-list-item], button')
        );

        for (const btn of optionButtons) {
            const txt = norm(btn.textContent);
            if (txt === wantedOption || txt.includes(wantedOption)) {
                return clickElementRobust(btn);
            }
        }

        const spans = Array.from(targetGroup.querySelectorAll('span, div'));
        for (const sp of spans) {
            const txt = norm(sp.textContent);
            if (txt === wantedOption || txt.includes(wantedOption)) {
                const btn = sp.closest('button');
                if (btn) return clickElementRobust(btn);
            }
        }

        return false;
    }

    async function waitForInputById(inputId, timeoutMs) {
        const start = Date.now();
        while (Date.now() - start < timeoutMs) {
            if (!ensureNotStopped()) return null;
            const el = document.getElementById(inputId);
            if (el && isVisible(el)) return el;
            await sleep(200);
        }
        return null;
    }
async function compilaIdPteAssociato(rec) {
    const quartina = rec.Quartina || getValueCaseInsensitive(rec, 'Quartina');

    if (!quartina || String(quartina).trim() === '') {
        return {
            ok: true,
            count: 0,
            msg: 'Quartina non valorizzata nel CSV'
        };
    }

    const inputId = FIELD_ID_MAP.Quartina || 'idPte';

    const campo = await waitForInputById(inputId, 12000);
    if (!campo) {
        return {
            ok: false,
            count: 0,
            msg: `Campo ID PTE Associato non trovato (id=${inputId})`
        };
    }

    const ok = await setInputWithRetry(inputId, String(quartina).trim(), 8, 700);
    await sleep(1200);

    const finalVal = getInputValueById(inputId);

    if (ok && finalVal === String(quartina).trim()) {
        return {
            ok: true,
            count: 1,
            msg: 'OK ID PTE Associato'
        };
    }

    return {
        ok: false,
        count: 0,
        msg: `KO ID PTE Associato (atteso="${String(quartina).trim()}" trovato="${finalVal}")`
    };
}
    async function setInputWithRetry(inputId, value, attempts, delayMs) {
        for (let i = 0; i < attempts; i++) {
            if (!ensureNotStopped()) return false;

            const el = document.getElementById(inputId);
            if (el && isVisible(el)) {
                el.focus();
                setNativeValue(el, String(value));
                await sleep(delayMs);

                if (String(el.value || '').trim() === String(value).trim()) {
                    return true;
                }
            }
            await sleep(delayMs);
        }
        return false;
    }

    async function selezionaNMUCode(valore) {
        if (!valore || String(valore).trim() === '') return false;

        const editor = document.querySelector('lib-nmu-editor');
        if (!editor) return false;

        let combo = editor.querySelector('mat-select');
        if (!combo) combo = editor.querySelector('[role="combobox"]');
        if (!combo) return false;

        clickElementRobust(combo);
        await sleep(500);

        const wanted = norm(valore);
        const options = Array.from(document.querySelectorAll('mat-option, .mat-mdc-option, [role="option"]'));

        for (const opt of options) {
            const txt = norm(opt.textContent);
            if (txt === wanted || txt.includes(wanted)) {
                clickElementRobust(opt);
                await sleep(300);
                return true;
            }
        }

        return false;
    }

    function trovaInputQuantitaNMU() {
        const editor = document.querySelector('lib-nmu-editor');
        if (!editor) return null;

        const inputs = Array.from(editor.querySelectorAll('input'));

        for (const inp of inputs) {
            const ph = norm(inp.getAttribute('placeholder') || '');
            const id = norm(inp.id || '');
            const aria = norm(inp.getAttribute('aria-label') || '');
            if (
                ph.includes('quantità') ||
                ph.includes('quantita') ||
                id.includes('quantita') ||
                aria.includes('quantità') ||
                aria.includes('quantita')
            ) {
                return inp;
            }
        }

        for (const inp of inputs) {
            if (isVisible(inp)) return inp;
        }

        return null;
    }

    function trovaBottoneAddNMU() {
        const editor = document.querySelector('lib-nmu-editor');
        if (!editor) return null;

        const buttons = Array.from(editor.querySelectorAll('button')).filter(isVisible);

        for (const btn of buttons) {
            const txt = norm(btn.textContent);
            const aria = norm(btn.getAttribute('aria-label') || '');
            if (txt.includes('add') || aria.includes('add')) {
                return btn;
            }
        }

        return buttons[buttons.length - 1] || null;
    }

  async function compilaSezioneSICollegato(rec) {
    let count = 0;
    let details = [];

    const sezioneReady = await waitForSICollegatoSection(20000);
    if (!sezioneReady) {
        return {
            ok: false,
            count: 0,
            msg: 'Sezione SI (Collegato) non comparsa'
        };
    }

    await sleep(2000);

    if (!ensureNotStopped()) {
        return { ok: false, count: 0, msg: 'STOP richiesto' };
    }

    if (rec.Posizione && String(rec.Posizione).trim() !== '') {
        const okPos = selezionaRadioNelGruppoPerKey('pteLight', rec.Posizione);
        if (okPos) {
            count += 1;
            details.push('OK Posizione');
            await sleep(2500);
        } else {
            details.push('KO Posizione');
        }
    }

    if (!ensureNotStopped()) {
        return { ok: false, count: count, msg: details.join(' | ') };
    }

    if (rec.Numerazione_in_loco && String(rec.Numerazione_in_loco).trim() !== '') {
        const campoNum = await waitForInputById('numerazioneInLoco', 10000);

        if (campoNum) {
            const okNum = await setInputWithRetry('numerazioneInLoco', rec.Numerazione_in_loco, 8, 700);
            await sleep(1200);

            if (okNum && getInputValueById('numerazioneInLoco') === String(rec.Numerazione_in_loco).trim()) {
                count += 1;
                details.push('OK Numerazione_in_loco');
                await sleep(1500);
            } else {
                details.push('KO Numerazione_in_loco');
            }
        } else {
            details.push('Campo numerazioneInLoco non trovato');
        }
    }

    if (!ensureNotStopped()) {
        return { ok: false, count: count, msg: details.join(' | ') };
    }

    if (rec.NMU && String(rec.NMU).trim() !== '') {
        const nmuEditor = await waitForElement(() => document.querySelector('lib-nmu-editor'), 10000);

        if (nmuEditor) {
            await sleep(1200);

            const okNMU = await selezionaNMUCode(rec.NMU);
            if (okNMU) {
                count += 1;
                details.push('OK NMU');
                await sleep(2500);

                const qty = await waitForElement(() => trovaInputQuantitaNMU(), 6000);
                if (qty) {
                    setNativeValue(qty, '1');
                    count += 1;
                    details.push('OK quantità NMU');
                    await sleep(1800);
                } else {
                    details.push('KO quantità NMU');
                }

                const addBtn = await waitForElement(() => trovaBottoneAddNMU(), 6000);
                if (addBtn) {
                    clickElementRobust(addBtn);
                    count += 1;
                    details.push('OK Add NMU');
                    await sleep(2500);
                } else {
                    details.push('KO Add NMU');
                }
            } else {
                details.push('KO NMU');
            }
        } else {
            details.push('Editor NMU non trovato');
        }
    }

    const extraExpected =
        (rec.Posizione && String(rec.Posizione).trim() !== '') ||
        (rec.Numerazione_in_loco && String(rec.Numerazione_in_loco).trim() !== '') ||
        (rec.NMU && String(rec.NMU).trim() !== '');

    if (extraExpected && count === 0) {
        return {
            ok: false,
            count: 0,
            msg: 'Sezione SI (Collegato) non compilata. ' + details.join(' | ')
        };
    }

    await sleep(TIMINGS.WAIT_SI_SECTION_MS);

    return {
        ok: count > 0 || !extraExpected,
        count,
        msg: details.join(' | ')
    };
}
async function waitForTaskFormReady(timeoutMs = 20000) {
    return await waitForElement(() => {
        // elementi che indicano che il form del task è davvero presente
        const completeBtn = trovaBottoneDaTesto('Completare');
        const saveBtn = trovaBottoneDaTesto('Salva Dati Form');
        const radioGroups = document.querySelectorAll('lib-radio-input');

        if ((completeBtn || saveBtn) && radioGroups.length > 0) {
            return true;
        }

        return null;
    }, timeoutMs);
}

async function waitForRadioGroupLabel(groupLabel, timeoutMs = 15000) {
    return await waitForElement(() => {
        const wanted = norm(groupLabel);
        const radioGroups = Array.from(document.querySelectorAll('lib-radio-input'));

        for (const g of radioGroups) {
            const txt = norm((g.getAttribute('label') || '') + ' ' + (g.textContent || ''));
            if (txt.includes(wanted) || txt === wanted) {
                return g;
            }
        }

        return null;
    }, timeoutMs);
}

async function waitForSICollegatoSection(timeoutMs = 15000) {
    return await waitForElement(() => {
        const pteGroup = trovaRadioGroupPerKey('pteLight');
        const numInput = document.getElementById('numerazioneInLoco');
        const nmuEditor = document.querySelector('lib-nmu-editor');

        if (pteGroup || numInput || nmuEditor) {
            return true;
        }

        return null;
    }, timeoutMs);
}

function getInputValueById(id) {
    const el = document.getElementById(id);
    return el ? String(el.value || '').trim() : '';
}
    async function compilaCampi(rec) {
    if (!rec) {
        return { ok: false, msg: 'Record assente' };
    }

    let logs = [];
    let compilati = 0;

    const formReady = await waitForTaskFormReady(20000);
    if (!formReady) {
        return { ok: false, msg: 'Form task non pronto' };
    }

    const radioReady = await waitForRadioGroupLabel('Civico/PTE Light', 15000);
    if (!radioReady) {
        return { ok: false, msg: 'Gruppo radio Civico/PTE Light non trovato' };
    }

    // 1) Compila i campi base, ma NON Quartina qui
    for (const csvField of Object.keys(FIELD_ID_MAP)) {
        if (csvField === 'Quartina') {
            continue;
        }

        if (!ensureNotStopped()) {
            return { ok: false, msg: 'STOP richiesto' };
        }

        const inputId = FIELD_ID_MAP[csvField];
        const value = rec[csvField] ?? getValueCaseInsensitive(rec, csvField);

        if (value === undefined || value === null || String(value).trim() === '') {
            continue;
        }

       const campo = document.getElementById(inputId);

if (campo) {
    const currentVal = String(campo.value || '').trim();

    // Provincia: compila solo se il campo è vuoto
    if (csvField === 'Provincia' && currentVal !== '') {
        logs.push('SKIP input: Provincia già valorizzata');
        continue;
    }

    const okInput = await setInputWithRetry(inputId, String(value).trim(), 6, 500);
    await sleep(500);

    const finalVal = String(campo.value || '').trim();
    if (okInput && finalVal === String(value).trim()) {
        compilati += 1;
        logs.push('OK input: ' + csvField + ' -> ' + inputId);
    } else {
        logs.push('KO input: ' + csvField + ' -> ' + inputId + ' (valore non mantenuto)');
    }
} else {
    logs.push('KO input: ' + csvField + ' -> ' + inputId + ' (campo non trovato)');
}
    }

    // 2) Seleziona Tipologia
    let tipologiaOk = false;
    let tipologiaValue = '';

    for (const csvField of Object.keys(RADIO_GROUP_MAP)) {
        if (!ensureNotStopped()) {
            return { ok: false, msg: 'STOP richiesto' };
        }

        const conf = RADIO_GROUP_MAP[csvField];
        const csvValue = rec[csvField] ?? getValueCaseInsensitive(rec, csvField);

        if (!conf || !csvValue || String(csvValue).trim() === '') {
            continue;
        }

        const mappedValue = conf.options[csvValue] || csvValue;
        const okRadio = selezionaRadioNelGruppo(conf.groupLabel, mappedValue);

        if (okRadio) {
            compilati += 1;
            tipologiaOk = true;
            tipologiaValue = String(mappedValue).trim();
            logs.push('OK radio: ' + conf.groupLabel + ' -> ' + mappedValue);

            if (csvField === 'Tipologia' && norm(mappedValue) === norm('SI (Collegato)')) {
                logs.push('Attesa apertura sezione SI (Collegato)...');
                const sezioneSIReady = await waitForSICollegatoSection(20000);
                if (!sezioneSIReady) {
                    return {
                        ok: false,
                        msg: logs.join('\n') + '\nSezione SI (Collegato) non comparsa dopo selezione radio'
                    };
                }
                await sleep(2500);
            } else {
                await sleep(1200);
            }
        } else {
            logs.push('KO radio: ' + conf.groupLabel + ' -> ' + mappedValue);
        }
    }

    if (!tipologiaOk && (rec.Tipologia || getValueCaseInsensitive(rec, 'Tipologia'))) {
        return {
            ok: false,
            msg: logs.join('\n') + '\nTipologia non selezionata'
        };
    }

    // 3) Dopo la Tipologia compila ID PTE Associato da Quartina
    const quartinaVal = rec.Quartina || getValueCaseInsensitive(rec, 'Quartina');
    if (quartinaVal && String(quartinaVal).trim() !== '') {
        logs.push('Attesa campo ID PTE Associato...');
        await sleep(1500);

        const pteAssoc = await compilaIdPteAssociato(rec);
        logs.push(pteAssoc.msg || '');

        if (!pteAssoc.ok) {
            return {
                ok: false,
                msg: logs.join('\n')
            };
        }

        compilati += pteAssoc.count || 0;
        await sleep(1200);
    }

    // 4) Se la Tipologia è SI (Collegato), compila la sezione extra
    const tipologiaRec = rec.Tipologia || getValueCaseInsensitive(rec, 'Tipologia') || tipologiaValue;

    if (norm(tipologiaRec) === norm('SI (Collegato)')) {
        logs.push('Avvio sezione SI (Collegato)');

        const extra = await compilaSezioneSICollegato(rec);
        logs.push(extra.msg || '');

        if (!extra.ok) {
            return {
                ok: false,
                msg: logs.join('\n')
            };
        }

        compilati += extra.count || 0;
    }

    return {
        ok: compilati > 0,
        msg: logs.join('\n')
    };
}

    /******************************************************************
     * UI
     ******************************************************************/
   function createUI() {
    console.log('[TM BATCH] createUI() chiamata');

    if (document.getElementById('tm-batch-panel')) {
        console.log('[TM BATCH] pannello già esistente');
        return;
    }

    const panel = document.createElement('div');
    panel.id = 'tm-batch-panel';

    Object.assign(panel.style, {
        position: 'fixed',
        top: '20px',
        right: '20px',
        zIndex: '999999',
        width: '340px',
        background: '#ffffff',
        border: '1px solid #999',
        borderRadius: '10px',
        boxShadow: '0 4px 14px rgba(0,0,0,0.25)',
        fontFamily: 'Arial, sans-serif',
        fontSize: '13px',
        color: '#222',
        overflow: 'hidden'
    });

    panel.innerHTML = `
        <div id="tm-batch-header" style="background:#1565c0;color:#fff;padding:10px 12px;font-weight:bold;cursor:move;">
            Twict Batch CSV
        </div>
        <div style="padding:10px 12px;">
            <div id="tm-batch-info" style="margin-bottom:8px;line-height:1.5;"></div>
            <div id="tm-batch-status" style="margin-bottom:10px;padding:8px;border:1px solid #ddd;border-radius:6px;background:#f8f8f8;min-height:54px;white-space:pre-wrap;"></div>

            <div id="tm-batch-buttons" style="display:flex;gap:8px;flex-wrap:wrap;"></div>
        </div>
    `;

    document.body.appendChild(panel);
    console.log('[TM BATCH] pannello aggiunto al body');

    const buttonsWrap = document.getElementById('tm-batch-buttons');

    function makeBtn(id, text, bg, onClick) {
        const btn = document.createElement('button');
        btn.id = id;
        btn.textContent = text;
        btn.style.padding = '8px 10px';
        btn.style.cursor = 'pointer';
        btn.style.background = bg;
        btn.style.color = '#fff';
        btn.style.border = 'none';
        btn.style.borderRadius = '6px';
        btn.style.fontWeight = 'bold';
        btn.addEventListener('click', onClick);
        buttonsWrap.appendChild(btn);
    }

    makeBtn('tm-batch-start', 'Avvia batch', '#1565c0', async () => {
        try {
            await startBatch();
        } catch (e) {
            console.error(e);
            failBatch(e.message || 'Errore avvio batch');
        }
    });

    makeBtn('tm-batch-stop', 'STOP', '#c62828', () => {
        requestStop();
    });

    makeBtn('tm-batch-reset', 'Reset', '#757575', () => {
        resetBatchState('Reset manuale eseguito');
    });

    makeBtn('tm-batch-clear-bearer', 'Svuota bearer', '#ef6c00', () => {
        clearBearerToken();
        log('Bearer svuotato');
    });

    makeBtn('tm-batch-download-log', 'Scarica LOG', '#2d9cdb', () => {
        downloadLog();
    });

    makeBtn('tm-batch-clear-log', 'Azzera LOG', '#999999', () => {
        clearLog();
        log('Log azzerato');
    });
makeBtn('tm-batch-test-telegram', 'Test Telegram', '#0088cc', () => {
    sendTelegramMessage('Test Twict Batch OK')
        .then(() => alert('Messaggio Telegram inviato'))
        .catch(err => alert('Errore Telegram: ' + err.message));
});
    makeDraggable(panel, document.getElementById('tm-batch-header'));
    mem.uiReady = true;
    refreshPanel();

    console.log('[TM BATCH] createUI completata');
}
function downloadLog() {
    const log = getLog();
    if (!log || log.length === 0) {
        alert('Log vuoto');
        return;
    }

    let csv = 'DataOra;RigaCSV;GlobalID;Tipologia;Esito;Messaggio\n';

    log.forEach(l => {
        csv += [
            l.time,
            l.riga,
            l.globalid,
            l.tipologia,
            l.esito,
            (l.messaggio || '').replace(/;/g, ',')
        ].join(';') + '\n';
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = 'twict_batch_log.csv';
    a.click();

    URL.revokeObjectURL(url);
}
    function makeDraggable(panel, handle) {
        let isDragging = false;
        let offsetX = 0;
        let offsetY = 0;

        handle.addEventListener('mousedown', function (e) {
            isDragging = true;
            offsetX = e.clientX - panel.offsetLeft;
            offsetY = e.clientY - panel.offsetTop;
        });

        document.addEventListener('mousemove', function (e) {
            if (!isDragging) return;
            panel.style.left = (e.clientX - offsetX) + 'px';
            panel.style.top = (e.clientY - offsetY) + 'px';
            panel.style.right = 'auto';
        });

        document.addEventListener('mouseup', function () {
            isDragging = false;
        });
    }

    function updateStatusText(txt) {
        const el = document.getElementById('tm-batch-status');
        if (!el) return;
        el.textContent = txt || '';
    }

    function refreshPanel() {
        if (!mem.uiReady) return;

        const st = getBatchState();
        const bearer = getBearerToken();

        const info = document.getElementById('tm-batch-info');
        if (info) {
            info.innerHTML =
                `<div><b>Bearer:</b> ${bearer ? 'presente' : 'assente'}</div>` +
                `<div><b>Fase:</b> ${escapeHtml(st.phase)}</div>` +
                `<div><b>Riga:</b> ${st.total ? (st.index + 1) : 0} / ${st.total}</div>` +
                `<div><b>Stato:</b> ${st.running ? 'in esecuzione' : 'fermo'}</div>`;
        }

        updateStatusText(st.lastMessage || 'Pronto');
    }

    /******************************************************************
     * BATCH FLOW
     ******************************************************************/
    async function startBatch() {
        const bearer = getBearerToken();
        if (!bearer) {
            alert('Prima apri un civico manualmente per catturare il bearer token. Dopo puoi lanciare il batch.');
            return;
        }

        const rows = await loadCSVRows(DATA_URL);

        if (!rows.length) {
            alert('Il CSV non contiene righe valide.');
            return;
        }

        setBatchState({
            running: true,
            stopRequested: false,
            phase: 'preparing_row',
            index: 0,
            total: rows.length,
            rows,
            currentTaskUuid: null,
            currentGlobalId: null,
            errorMessage: '',
            createdAt: Date.now(),
            lastMessage: `Batch avviato. Record trovati: ${rows.length}`
        });

        log(`Batch avviato. Record: ${rows.length}`);
        setTimeout(runBatchLoop, 300);
    }

    async function runBatchLoop() {
        if (mem.loopRunning) return;
        mem.loopRunning = true;

        try {
            const st = getBatchState();

            if (!st.running) return;

            if (!ensureNotStopped()) return;

            if (st.index >= st.total) {
                finishBatch('Batch completato');
                return;
            }

            if (st.phase === 'preparing_row' || st.phase === 'idle') {
                await handlePreparingRow();
                return;
            }

            if (st.phase === 'waiting_task_page') {
                await handleTaskPagePhase();
                return;
            }

            if (st.phase === 'going_back') {
                return;
            }

            if (st.phase === 'done' || st.phase === 'stopped' || st.phase === 'error') {
                return;
            }

            if (isTaskPage()) {
                await handleTaskPagePhase();
                return;
            }

            if (!isTaskPage() && st.currentTaskUuid && st.running) {
                setBatchState({
                    phase: 'preparing_row',
                    lastMessage: `Ripresa batch dalla riga ${st.index + 1}`
                });
                setTimeout(runBatchLoop, 300);
            }
        } catch (e) {
            console.error(e);
            failBatch(e.message || 'Errore batch');
        } finally {
            mem.loopRunning = false;
        }
    }

    async function handlePreparingRow() {
    const st = getBatchState();
    const row = st.rows[st.index];

    if (!row) {
        finishBatch('Nessuna riga disponibile, batch concluso');
        return;
    }

    const gid = getValueCaseInsensitive(row, 'GlobalId') || getValueCaseInsensitive(row, 'GlobalID');

    setBatchState({
        phase: 'preparing_row',
        currentGlobalId: gid,
        lastMessage: `Preparazione riga ${st.index + 1}/${st.total} - GlobalId ${gid}`
    });

    if (!ensureNotStopped()) return;

    log(`Cerco task per riga ${st.index + 1}/${st.total} - GlobalId ${gid}`);

    let taskUuid;
    try {
        taskUuid = await getTaskUuidForRow(row);
    } catch (e) {
        console.error(e);
        skipCurrentRowWithLog(e.message || `Task non trovato per GlobalId ${gid}`);
        return;
    }

    if (!ensureNotStopped()) return;

    if (!taskUuid) {
        skipCurrentRowWithLog(`Task non trovato per GlobalId ${gid}`);
        return;
    }

    // Controllo stato task PRIMA di aprirlo
    let taskStatus = null;
    try {
        taskStatus = await getTaskStatus(taskUuid);
        log(`Task ${taskUuid} stato: ${taskStatus}`);
    } catch (e) {
        console.error('Errore lettura stato task:', e);
        skipCurrentRowWithLog(`Impossibile leggere stato task ${taskUuid}: ${e.message || e}`);
        return;
    }

    if (!ensureNotStopped()) return;

    if (!isTaskToWork(taskStatus)) {
        logRiga('SKIP', `Task con stato ${String(taskStatus || 'SCONOSCIUTO')}, non aperto`);

        const nextIndex = st.index + 1;

        setBatchState({
            index: nextIndex,
            phase: nextIndex >= st.total ? 'done' : 'preparing_row',
            currentTaskUuid: null,
            currentGlobalId: null,
            lastMessage: nextIndex >= st.total
    ? 'Ultima riga completata'
    : `Riga ${st.index + 1} saltata: stato task ${taskStatus || 'SCONOSCIUTO'}. Passo alla riga ${nextIndex + 1}`
        });

        if (nextIndex >= st.total) {
            finishBatch('Batch completato');
            return;
        }

        setTimeout(runBatchLoop, 800);
        return;
    }

    setBatchState({
        phase: 'waiting_task_page',
        currentTaskUuid: taskUuid,
        currentGlobalId: gid,
        lastMessage: `Apro task ${taskUuid} (${taskStatus}) per riga ${st.index + 1}/${st.total}`
    });

    window.location.href = `https://fibercop-pnrrnew.t4f.app/tasks/${taskUuid}`;
}

    async function handleTaskPagePhase() {
    const st = getBatchState();
    const currentTaskUuid = getCurrentTaskUuidFromUrl();

    if (!currentTaskUuid) return;
    if (!st.currentTaskUuid) return;
    if (currentTaskUuid !== st.currentTaskUuid) return;
    if (!st.running) return;
    if (!ensureNotStopped()) return;

    const row = st.rows[st.index];
    if (!row) {
        failBatch('Riga corrente non trovata');
        return;
       // Controllo robusto: task operabile o già chiuso/completato
await sleep(2000);

const operability = await detectTaskOperability(8000);
if (!operability.operable) {
    await skipClosedOrCompletedTask(operability.reason || 'Task non operativo o già chiuso');
    return;
}
    }

    const statoVal = getValueCaseInsensitive(row, 'Stato');

    // =========================================================
    // RAMO SPECIALE: Stato = NO  --> SOLO "Non realizzato"
    // =========================================================
   if (norm(statoVal) === 'no') {
    setBatchState({
        phase: 'completing',
        lastMessage: `Stato=NO. Attendo apertura completa task prima del menu...`
    });

    await sleep(TIMINGS.WAIT_BEFORE_MENU_NO_MS);
    if (!ensureNotStopped()) return;

    const menuReady = await waitForElement(() => trovaMenuTreLineette(), 10000);
    if (!menuReady) {
        await skipClosedOrCompletedTask('Task non modificabile: menu azioni assente');
        return;
    }

    setBatchState({
        phase: 'completing',
        lastMessage: `Stato=NO. Apro menu e imposto "Non realizzato"...`
    });

    const nr = await marcaNonRealizzato();
    if (!nr.ok) {
        failBatch(`Errore riga ${st.index + 1}: ${nr.msg}`);
        return;
    }

    log('Task marcato come Non realizzato');
    logRiga('OK', 'Marcato come Non realizzato con nota AS BUILT');

    await sleep(TIMINGS.WAIT_AFTER_FINAL_NON_REALIZZATO_MS || 4000);
    if (!ensureNotStopped()) return;

    const okBack = await cliccaBottoneDaTesto('Indietro', 10000);
    if (!okBack) {
        failBatch(`Bottone "Indietro" non trovato dopo Non realizzato alla riga ${st.index + 1}`);
        return;
    }

    const nextIndex = st.index + 1;

    setBatchState({
        index: nextIndex,
        phase: nextIndex >= st.total ? 'done' : 'preparing_row',
        currentTaskUuid: null,
        currentGlobalId: null,
        lastMessage: nextIndex >= st.total
            ? 'Ultima riga completata'
            : `Riga ${st.index + 1} marcata come Non realizzato. Passo alla riga ${nextIndex + 1}`
    });

    if (nextIndex >= st.total) {
        finishBatch('Batch completato');
        return;
    }

    setTimeout(runBatchLoop, 1500);
    return;
}

    // =========================================================
    // RAMO NORMALE: compilazione task
    // =========================================================
    setBatchState({
        phase: 'filling',
        lastMessage: `Task aperto. Attendo caricamento form...`
    });

    const formReady = await waitForTaskFormReady(20000);
    if (!formReady) {
        failBatch(`Form non pronto alla riga ${st.index + 1}`);
        return;
    }

    await sleep(1000);
    if (!ensureNotStopped()) return;

    const result = await compilaCampi(row);

    if (!result.ok) {
        failBatch(`Compilazione non riuscita alla riga ${st.index + 1}: ${result.msg}`);
        return;
    }

    log('Compilazione completata');
    console.log(result.msg);

    if (!ensureNotStopped()) return;

    const tipologiaRow = getValueCaseInsensitive(row, 'Tipologia');

    if (norm(tipologiaRow) === norm('SI (Collegato)')) {
        setBatchState({
            phase: 'completing',
            lastMessage: `SI (Collegato) compilato. Attendo ${TIMINGS.WAIT_BEFORE_COMPLETE_SI_MS / 1000}s prima di "Completare"...`
        });

        await sleep(TIMINGS.WAIT_BEFORE_COMPLETE_SI_MS);
        if (!ensureNotStopped()) return;
    }

    setBatchState({
        phase: 'completing',
        lastMessage: `Compilazione completata riga ${st.index + 1}/${st.total}. Cerco "Completare"...`
    });

    await sleep(TIMINGS.WAIT_MEDIUM_MS);
    if (!ensureNotStopped()) return;

    const okComplete = await cliccaBottoneDaTesto('Completare', 10000);
    if (!okComplete) {
        failBatch(`Bottone "Completare" non trovato alla riga ${st.index + 1}`);
        return;
    }

    logRiga('OK', 'Compilato e completato');

    if (!ensureNotStopped()) return;

    setBatchState({
        phase: 'going_back',
        lastMessage: `Premuto "Completare". Attendo ${TIMINGS.WAIT_AFTER_COMPLETE_MS / 1000}s prima di "Indietro"...`
    });

    await sleep(TIMINGS.WAIT_AFTER_COMPLETE_MS);
    if (!ensureNotStopped()) return;

    const okBack = await cliccaBottoneDaTesto('Indietro', 10000);
    if (!okBack) {
        failBatch(`Bottone "Indietro" non trovato alla riga ${st.index + 1}`);
        return;
    }

   const nextIndex = st.index + 1;

setBatchState({
    index: nextIndex,
    phase: nextIndex >= st.total ? 'done' : 'preparing_row',
    currentTaskUuid: null,
    currentGlobalId: null,
    lastMessage: nextIndex >= st.total
        ? 'Ultima riga completata'
        : `Riga ${st.index + 1} completata. Passo alla riga ${nextIndex + 1}`
});

if (nextIndex >= st.total) {
    finishBatch('Batch completato');
    return;
}

setTimeout(runBatchLoop, 1500);
return;
}


    /******************************************************************
     * BEARER HOOK
     ******************************************************************/
    function hookBearerToken() {
        const oldOpen = XMLHttpRequest.prototype.open;
        const oldSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;

        XMLHttpRequest.prototype.open = function (method, url, ...rest) {
            this._tm_url = url;
            return oldOpen.call(this, method, url, ...rest);
        };

        XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
            try {
                if (
                    this._tm_url &&
                    this._tm_url.includes('/api/rest/web/v2/') &&
                    String(name).toLowerCase() === 'authorization' &&
                    String(value).startsWith('Bearer ')
                ) {
                    setBearerToken(value);
                }
            } catch (e) {
                console.error(e);
            }

            return oldSetRequestHeader.call(this, name, value);
        };

        log('Hook bearer attivo');
    }

    /******************************************************************
     * INIT
     ******************************************************************/
    async function bootstrap() {
    try {
        console.log('[TM BATCH] bootstrap start');

        if (!isLicenseApproved()) {
            const ok = await requestInstallPassword();
            console.log('[TM BATCH] esito password:', ok);

            if (!ok) {
                console.warn('[TM BATCH] Script bloccato: password non valida o annullata');
                return;
            }
        }

        console.log('[TM BATCH] hookBearerToken');
        hookBearerToken();

        console.log('[TM BATCH] createUI');
        createUI();

        console.log('[TM BATCH] refreshPanel');
        refreshPanel();

        const st = getBatchState();
        if (st.running) {
            log(`Batch in ripresa: fase=${st.phase}, riga=${st.index + 1}/${st.total}`);
            setTimeout(runBatchLoop, 1200);
        }

        console.log('[TM BATCH] bootstrap end');
    } catch (e) {
        console.error('[TM BATCH] errore bootstrap:', e);
        alert('Errore bootstrap: ' + (e && e.message ? e.message : e));
    }
}
    const LOG_KEY = 'twict_batch_log';

function getLog() {
    return GM_getValue(LOG_KEY, []);
}

function addLog(entry) {
    const log = GM_getValue(LOG_KEY, []);
    log.push(entry);
    GM_setValue(LOG_KEY, log);
}

function clearLog() {
    GM_setValue(LOG_KEY, []);
}

function nowString() {
    const d = new Date();
    return d.getFullYear() + '-' +
        String(d.getMonth() + 1).padStart(2, '0') + '-' +
        String(d.getDate()).padStart(2, '0') + ' ' +
        String(d.getHours()).padStart(2, '0') + ':' +
        String(d.getMinutes()).padStart(2, '0') + ':' +
        String(d.getSeconds()).padStart(2, '0');
}
    function logRiga(esito, messaggio) {
    const st = getBatchState();
    if (!st || !st.rows || st.index == null) return;

    const row = st.rows[st.index];
    if (!row) return;

    const entry = {
        time: nowString(),
        riga: st.index + 1,
        globalid: getValueCaseInsensitive(row, 'GlobalID') || '',
        tipologia: getValueCaseInsensitive(row, 'Tipologia') || '',
        esito: esito,
        messaggio: messaggio || ''
    };

    addLog(entry);
}

    if (document.readyState === 'complete' || document.readyState === 'interactive') {
    setTimeout(() => {
        bootstrap();
    }, 300);
} else {
    window.addEventListener('load', () => {
        bootstrap();
    });
}
    window.testTelegram = function () {
    return sendTelegramMessage('Test Twict Batch OK');
};
})();
