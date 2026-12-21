/* =========================================
   INKFLOW - APP.JS
   Dashboard Penulis PWA (tampilan & struktur asli InkFlow)
   + fitur WriterLab: editor kaya teks & autosave, jenis chapter,
     panel Bible di editor, sidik gaya, edit info/cover, PDF,
     Lab Deskripsi, backup/restore, mode lokal tanpa login.
   Penyimpanan: Firebase bila login Google berhasil, selain itu
   lokal di perangkat (localStorage inkflow-local-v1).
   ========================================= */

// =========================================
// FIREBASE & STATE (aman bila Firebase tidak tersedia)
// =========================================
const db = window.db || null;
const auth = window.auth || null;
const provider = window.provider || null;
const hasCloud = !!(window.firebase && db && auth && provider);

const LOCAL_KEY = 'inkflow-local-v1';
const LOCAL_SEED_KEY = 'inkflow-local-seeded-v1';
const SETTINGS_KEY = 'inkflow-settings-v1';

let currentUser = null;
let currentStory = null;
let currentChapters = [];
let bibleEntries = [];
let allStories = [];
let isEditingChapter = false;
let isEditingBible = false;
let currentBibleId = null;
let pendingKind = ''; // jenis chapter baru yang belum tersimpan pertama kali

const DEFAULT_SETTINGS = {
    theme: 'dark', goalWords: 500, timerMinutes: 25,
    autoIndent: true, paragraphGap: true,
    backup: { enabled: false, folderName: null, lastAt: 0, lastDatedDay: '' }
};

// state kompatibel dengan blok fitur WriterLab yang disalin (promo/cover/pdf/backup memakai state.ui.* & state.settings.*)
const state = {
    stories: allStories,
    settings: Object.assign({}, DEFAULT_SETTINGS),
    ui: {
        filter: 'all', search: '', sort: 'updated',
        currentStoryId: null, currentChapterId: null,
        bibleFilter: 'all', bibleEditId: null
    }
};
function curStoryId() { return state.ui.currentStoryId; }
function setCurStoryId(id) { state.ui.currentStoryId = id || null; }
function curChapterId() { return state.ui.currentChapterId; }
function setCurChapterId(id) { state.ui.currentChapterId = id || null; }

// Timer & Goal State (nama asli InkFlow)
let writingTimer = null;
let timerSeconds = 25 * 60;
let timerRunning = false;
let wordGoal = 500;
let autosaveTimer = null;
let editorSaveLabelTimer = null;
let confirmResolve = null;
let storeMode = 'local'; // 'local' | 'cloud'
let bootModeKey = '';

// =========================================
// UTILITY FUNCTIONS (SAFE TIMESTAMP)
// =========================================
function formatDate(updatedAt) {
    if (!updatedAt) return '-';
    if (updatedAt instanceof Date) return updatedAt.toLocaleDateString('id-ID');
    if (typeof updatedAt.toDate === 'function') return updatedAt.toDate().toLocaleDateString('id-ID');
    if (typeof updatedAt.seconds !== 'undefined') return new Date(updatedAt.seconds * 1000).toLocaleDateString('id-ID');
    try {
        const d = new Date(updatedAt);
        if (!isNaN(d.getTime())) return d.toLocaleDateString('id-ID');
    } catch (e) {}
    return '-';
}

// Converts Firestore Timestamp, Date, ISO string, or numeric timestamp to millis.
function getTimestampMillis(value) {
    if (!value) return 0;
    try {
        if (value instanceof Date) return value.getTime() || 0;
        if (typeof value.toDate === 'function') return value.toDate().getTime() || 0;
        if (typeof value.seconds === 'number') return value.seconds * 1000;
        const millis = new Date(value).getTime();
        return Number.isFinite(millis) ? millis : 0;
    } catch (e) { return 0; }
}

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}
function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
}
function formatNumber(num) { return (Number(num) || 0).toLocaleString('id-ID'); }
function $(id) { return document.getElementById(id); }
function uid(p) {
    return (p || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function errText(e) {
    if (!e) return 'terjadi kesalahan';
    return String(e.message || e).slice(0, 220);
}
function lsGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
}
function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { console.error('lsSet', key, e); return false; }
}
function saveSettings() {
    try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify({
            theme: state.settings.theme, goalWords: state.settings.goalWords,
            timerMinutes: state.settings.timerMinutes, autoIndent: state.settings.autoIndent,
            paragraphGap: state.settings.paragraphGap, backup: state.settings.backup
        }));
    } catch (e) {}
}
function loadSettings() {
    const s = lsGet(SETTINGS_KEY, null);
    if (s && typeof s === 'object') {
        state.settings = Object.assign({}, DEFAULT_SETTINGS, s, {
            backup: Object.assign({}, DEFAULT_SETTINGS.backup, s.backup || {})
        });
    }
    wordGoal = Math.max(50, state.settings.goalWords || 500);
    timerSeconds = Math.max(60, (state.settings.timerMinutes || 25) * 60);
}
function downloadFile(filename, content, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} a.remove(); }, 800);
}
function safeName(s) {
    return String(s || 'cerita').toLowerCase().replace(/[^a-z0-9\u00e0-\u024f]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'cerita';
}

// Plugin Perchance (cover generate/upload) — lookup dinamis, aman di luar Perchance.
function pluginObj(name) {
    try {
        const r = (typeof window !== 'undefined' && window.root) ? window.root
            : (typeof root !== 'undefined' ? root : null);
        if (!r) return null;
        const mapped = { generateImage: 'inkGenerateImage', uploadPlugin: 'inkUpload' }[name] || name;
        return r[mapped] || r[name] || null;
    } catch (e) { return null; }
}
function openModal(id) { const m = $(id); if (m) m.classList.remove('hidden'); }
function closeModal(id) { const m = $(id); if (m) m.classList.add('hidden'); }

// =========================================
// JENIS CHAPTER & AKSES STORY (pola WriterLab)
// =========================================
function chapterKind(c) {
    if (!c) return 'chapter';
    if (c.kind === 'about') return 'about';
    if (c.kind === 'epilog') return 'epilog';
    var t = String(c.title || '').trim().toLowerCase();
    if (/^prolog\b/.test(t)) return 'prolog';
    if (/^epilog\b/.test(t)) return 'epilog';
    return 'chapter';
}
function cleanChapterTitle(c) {
    var t = String((c && c.title) || '').trim();
    if (/^(bab|chapter|cha)\s*\d*$/i.test(t)) return '';
    return t.replace(/^(bab|chapter|cha)\s*\d*\s*[-—:–]\s*/i, '');
}
function chaptersOf(s) {
    if (!s) return [];
    if (Array.isArray(s.chapters)) return s.chapters;
    if (s.id && s.id === curStoryId()) return currentChapters || [];
    return [];
}
function storyChapterItems(s) {
    var num = 0;
    return chaptersOf(s).map(function (c, idx) {
        var kind = chapterKind(c);
        if (kind === 'chapter') num++;
        var t = String(c.title || '').trim();
        var display;
        if (kind === 'about') display = 'Tentang Penulis';
        else if (kind === 'epilog' || kind === 'prolog') display = t || (kind === 'epilog' ? 'Epilog' : 'Prolog');
        else display = 'Bab ' + num + (cleanChapterTitle(c) ? ' — ' + cleanChapterTitle(c) : '');
        return { c: c, idx: idx, kind: kind, num: kind === 'chapter' ? num : null, display: display };
    });
}
function storyWords(s) {
    if (!s) return 0;
    if (Array.isArray(s.chapters) || (s.id && s.id === curStoryId() && (currentChapters || []).length)) {
        return chaptersOf(s).reduce(function (a, c) {
            return chapterKind(c) === 'about' ? a : a + countWords(c.content);
        }, 0);
    }
    return s.totalWords || 0;
}
function getStory(id) {
    const sid = id || curStoryId();
    if (!sid) return null;
    const found = (state.stories || []).find(function (s) { return s.id === sid; })
        || (allStories || []).find(function (s) { return s.id === sid; });
    return found || null;
}
function getChapter(s, cid) {
    const chs = chaptersOf(s);
    for (let i = 0; i < chs.length; i++) if (chs[i].id === cid) return chs[i];
    return null;
}
function badgeClass(st) {
    return st === 'Editing' ? 'badge-editing' : st === 'Published' ? 'badge-published' : 'badge-draft';
}

// =========================================
// DOM ELEMENTS - DASHBOARD & LAINNYA
// =========================================
const els = {
    dashboardScreen: document.getElementById('dashboard-screen'),
    storyDetailScreen: document.getElementById('story-detail-screen'),
    editorScreen: document.getElementById('editor-screen'),
    bibleScreen: document.getElementById('bible-screen'),
    bibleEditorScreen: document.getElementById('bible-editor-screen'),
    promoScreen: document.getElementById('promo-screen'),
    syncStatus: document.getElementById('sync-status'),
    userName: document.getElementById('user-name'),
    btnLogin: document.getElementById('btn-login'),
    btnLogout: document.getElementById('btn-logout'),
    btnThemeToggle: document.getElementById('btn-theme-toggle'),
    searchInput: document.getElementById('search-input'),
    btnClearSearch: document.getElementById('btn-clear-search'),
    filterChips: document.querySelectorAll('.chip'),
    sortSelect: document.getElementById('sort-select'),
    projectsContainer: document.getElementById('projects-container'),
    projectCount: document.getElementById('project-count'),
    countDraft: document.getElementById('count-draft'),
    countEditing: document.getElementById('count-editing'),
    countPublished: document.getElementById('count-published'),
    btnNewStory: document.getElementById('btn-new-story'),
    newStoryModal: document.getElementById('new-story-modal'),
    btnCloseModal: document.getElementById('btn-close-modal'),
    btnCancelStory: document.getElementById('btn-cancel-story'),
    btnCreateStory: document.getElementById('btn-create-story'),
    newStoryTitle: document.getElementById('new-story-title'),
    newStoryAuthor: document.getElementById('new-story-author'),
    newStorySynopsis: document.getElementById('new-story-synopsis'),
    newStoryStatus: document.getElementById('new-story-status'),
    detailStoryTitle: document.getElementById('detail-story-title'),
    detailStoryBadge: document.getElementById('detail-story-badge'),
    detailStoryMeta: document.getElementById('detail-story-meta'),
    detailStorySynopsis: document.getElementById('detail-story-synopsis'),
    detailStoryAuthor: document.getElementById('detail-story-author'),
    detailStoryCover: document.getElementById('detail-story-cover'),
    storyStatusDropdown: document.getElementById('story-status-dropdown'),
    btnBackDashboard: document.getElementById('btn-back-dashboard'),
    btnOpenBible: document.getElementById('btn-open-bible'),
    btnEditStory: document.getElementById('btn-edit-story'),
    btnOpenPromo: document.getElementById('btn-open-promo'),
    btnDeleteStory: document.getElementById('btn-delete-story'),
    btnNewChapter: document.getElementById('btn-new-chapter'),
    btnNewAbout: document.getElementById('btn-new-about'),
    btnNewEpilog: document.getElementById('btn-new-epilog'),
    btnExportTxt: document.getElementById('btn-export-txt'),
    btnExportMd: document.getElementById('btn-export-md'),
    btnExportPdf: document.getElementById('btn-export-pdf'),
    chaptersContainer: document.getElementById('chapters-container'),
    detailTotalChapters: document.getElementById('detail-total-chapters'),
    detailTotalWords: document.getElementById('detail-total-words'),
    detailEstRead: document.getElementById('detail-est-read'),
    detailGoalText: document.getElementById('detail-goal-text'),
    detailGoalFill: document.getElementById('detail-goal-fill'),
    editorTitle: document.getElementById('editor-title'),
    editorSaveLabel: document.getElementById('editor-save-label'),
    btnBack: document.getElementById('btn-back'),
    btnSave: document.getElementById('btn-save'),
    btnFocusMode: document.getElementById('btn-focus-mode'),
    btnEditorBible: document.getElementById('btn-editor-bible'),
    chapterTitle: document.getElementById('chapter-title'),
    chapterContent: document.getElementById('chapter-content'),
    wordCount: document.getElementById('word-count'),
    charCount: document.getElementById('char-count'),
    readTime: document.getElementById('read-time'),
    btnEditorMenu: document.getElementById('btn-editor-menu'),
    editorSheet: document.getElementById('editor-sheet'),
    editorSheetBackdrop: document.getElementById('editor-sheet-backdrop'),
    sheetExportTxt: document.getElementById('sheet-export-txt'),
    sheetExportMd: document.getElementById('sheet-export-md'),
    sheetExportPdf: document.getElementById('sheet-export-pdf'),
    sheetExportJson: document.getElementById('sheet-export-json'),
    sheetDeleteChapter: document.getElementById('sheet-delete-chapter'),
    goalBar: document.getElementById('goal-bar'),
    goalDisplay: document.getElementById('goal-display'),
    goalProgressFill: document.getElementById('goal-progress-fill'),
    btnTimerToggle: document.getElementById('btn-timer-toggle'),
    btnTimerReset: document.getElementById('btn-timer-reset'),
    btnGoalSettings: document.getElementById('btn-goal-settings'),
    goalModal: document.getElementById('goal-modal'),
    btnCloseGoal: document.getElementById('btn-close-goal'),
    btnSaveGoal: document.getElementById('btn-save-goal'),
    goalInput: document.getElementById('goal-input'),
    timerInput: document.getElementById('timer-input'),
    focusOverlay: document.getElementById('focus-overlay'),
    btnExitFocus: document.getElementById('btn-exit-focus'),
    btnFocusBible: document.getElementById('btn-focus-bible'),
    focusWordCount: document.getElementById('focus-word-count'),
    focusChapterTitle: document.getElementById('focus-chapter-title'),
    focusChapterContent: document.getElementById('focus-chapter-content'),
    biblePanel: document.getElementById('wl-bible-panel'),
    bibleContainer: document.getElementById('bible-container'),
    btnBackDetailFromBible: document.getElementById('btn-back-detail-from-bible'),
    btnNewBible: document.getElementById('btn-new-bible'),
    bibleFilters: document.querySelectorAll('.bible-filter'),
    bibleEditorTitle: document.getElementById('bible-editor-title'),
    btnCancelBible: document.getElementById('btn-cancel-bible'),
    btnSaveBible: document.getElementById('btn-save-bible'),
    bibleCategory: document.getElementById('bible-category'),
    bibleEntryTitle: document.getElementById('bible-entry-title'),
    bibleEntryContent: document.getElementById('bible-entry-content'),
    offlineBanner: document.getElementById('offline-banner'),
    toastContainer: document.getElementById('toast-container'),
};

// =========================================
// THEME SYSTEM
// =========================================
function initTheme() {
    const savedTheme = localStorage.getItem('inkflow-theme') || state.settings.theme || 'dark';
    state.settings.theme = savedTheme;
    document.documentElement.setAttribute('data-theme', savedTheme);
    updateThemeIcon(savedTheme);
}
function toggleTheme() {
    const current = document.documentElement.getAttribute('data-theme');
    const next = current === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem('inkflow-theme', next);
    state.settings.theme = next;
    saveSettings();
    updateThemeIcon(next);
}
function updateThemeIcon(theme) {
    if (els.btnThemeToggle) els.btnThemeToggle.textContent = theme === 'dark' ? '🌙' : '☀️';
}

// =========================================
// TOAST NOTIFICATIONS
// =========================================
function showToast(message, type = 'info') {
    if (!els.toastContainer) return;
    while (els.toastContainer.children.length >= 3) els.toastContainer.removeChild(els.toastContainer.firstChild);
    const toastEl = document.createElement('div');
    toastEl.className = `toast ${type}`;
    toastEl.textContent = message;
    els.toastContainer.appendChild(toastEl);
    setTimeout(() => { if (toastEl.parentNode) toastEl.remove(); }, 3000);
}
function toast(msg, type) { showToast(msg, type || 'info'); }

// =========================================
// OFFLINE DETECTION
// =========================================
function setSyncLabel(text) { if (els.syncStatus) els.syncStatus.textContent = text; }
function initOfflineDetection() {
    function updateOnlineStatus() {
        if (navigator.onLine) {
            if (els.offlineBanner) els.offlineBanner.classList.add('hidden');
            if (storeMode !== 'cloud') setSyncLabel('💾 Mode lokal • tersimpan di perangkat ini');
            else if (!currentUser) setSyncLabel('💾 Mode lokal • tersimpan di perangkat ini');
            // label cloud diatur saat loadStories selesai
        } else {
            if (els.offlineBanner) els.offlineBanner.classList.remove('hidden');
            setSyncLabel('📡 Offline');
        }
    }
    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    updateOnlineStatus();
}

// =========================================
// SCREEN NAVIGATION
// =========================================
const SCREEN_IDS = ['dashboard-screen', 'story-detail-screen', 'editor-screen', 'bible-screen', 'bible-editor-screen', 'promo-screen'];
function showScreen(screenId) {
    document.querySelectorAll('.screen').forEach(s => {
        s.classList.add('hidden');
        s.classList.remove('slide-in-right', 'slide-in-left');
    });
    const screen = document.getElementById(screenId);
    if (screen) {
        screen.classList.remove('hidden');
        screen.classList.add('slide-in-right');
    }
}
function isScreenVisible(id) {
    const el = document.getElementById(id);
    return !!el && !el.classList.contains('hidden');
}
function goBack() {
    if (els.editorScreen && isScreenVisible('editor-screen')) {
        saveChapter('back');
    } else if (els.promoScreen && isScreenVisible('promo-screen')) {
        showScreen('story-detail-screen');
    } else if (els.storyDetailScreen && isScreenVisible('story-detail-screen')) {
        loadStories();
        showScreen('dashboard-screen');
    } else if (els.bibleScreen && isScreenVisible('bible-screen')) {
        showScreen('story-detail-screen');
    } else if (els.bibleEditorScreen && isScreenVisible('bible-editor-screen')) {
        showScreen('bible-screen');
    }
}

// =========================================
// MODAL KONFIRMASI KUSTOM (pengganti confirm() native)
// =========================================
function askConfirm(title, message, okLabel) {
    const t = $('confirm-title'), m = $('confirm-message'), ok = $('btn-confirm-ok');
    if (!t || !m || !ok) return Promise.resolve(window.confirm(message));
    t.textContent = title || 'Hapus?';
    m.textContent = message || 'Tindakan ini tidak bisa dibatalkan.';
    ok.textContent = okLabel || 'Hapus';
    openModal('confirm-modal');
    return new Promise(function (res) { confirmResolve = res; });
}
function settleConfirm(val) {
    closeModal('confirm-modal');
    if (confirmResolve) { const r = confirmResolve; confirmResolve = null; r(val); }
}

  function countWords(t) {
    t = String(t || '');
    if (looksLikeHTML(t)) {
      t = t.replace(/<br\s*\/?>/gi, ' ')
        .replace(/<\/(p|div|li|h[1-6]|blockquote|ul|ol|tr)>/gi, ' ')
        .replace(/<[^>]*>/g, ' ')
        .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'");
    }
    t = t.trim();
    if (!t) return 0;
    var m = t.match(/[^\s]+/g);
    return m ? m.length : 0;
  }
  function readMinutes(words) { return Math.max(1, Math.ceil(words / 200)); }

  /* ---------- rich text: HTML (tersimpan) <-> teks polos / markdown (export) ---------- */
  function looksLikeHTML(s) { return /<\/?[a-z][^>]*>/i.test(String(s || '')); }
  var RICH_BLOCKS = { P: 1, DIV: 1, H1: 1, H2: 1, H3: 1, H4: 1, BLOCKQUOTE: 1, UL: 1, OL: 1, LI: 1, TR: 1 };
  var RICH_DROP = { SCRIPT: 1, STYLE: 1, IFRAME: 1, OBJECT: 1, EMBED: 1, LINK: 1, META: 1, TITLE: 1 };
  var RICH_KEEP = { P: 1, DIV: 1, BR: 1, B: 1, STRONG: 1, I: 1, EM: 1, U: 1, S: 1, STRIKE: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, UL: 1, OL: 1, LI: 1, A: 1, CODE: 1, MARK: 1 };
  // Rapikan HTML dari editor / file backup: allowlist tag, buang atribut (kecuali
  // class scene-break/para-indent di P) dan tag di luar daftar (isinya dipertahankan).
  function sanitizeRichHTML(html) {
    var str = String(html || '');
    if (!str.trim()) return '';
    var doc;
    try { doc = new DOMParser().parseFromString(str, 'text/html'); } catch (e) { return ''; }
    var root = doc.body;
    function clean(node) {
      var kids = Array.prototype.slice.call(node.childNodes || []);
      kids.forEach(function (child) {
        if (child.nodeType === 1) {
          var tag = child.tagName;
          if (RICH_DROP[tag]) { child.remove(); return; }
          if (!RICH_KEEP[tag]) {
            // SPAN/FONT bergaya dari sebagian browser -> ubah jadi tag semantik bila jelas.
            var st = (child.getAttribute('style') || '').toLowerCase().replace(/\s+/g, '');
            var rep = null;
            if (tag === 'SPAN' || tag === 'FONT') {
              if (st.indexOf('font-weight:bold') > -1 || st.indexOf('font-weight:700') > -1 || st.indexOf('font-weight:800') > -1) rep = 'strong';
              else if (st.indexOf('font-style:italic') > -1) rep = 'em';
              else if (st.indexOf('line-through') > -1) rep = 's';
              else if (st.indexOf('underline') > -1) rep = 'u';
            } else if (tag === 'H1' || tag === 'H4') { rep = 'h2'; }
            else if (tag === 'H5' || tag === 'H6') { rep = 'h3'; }
            if (rep) {
              var ne = doc.createElement(rep);
              while (child.firstChild) ne.appendChild(child.firstChild);
              child.replaceWith(ne); clean(ne); return;
            }
            clean(child);
            while (child.firstChild) child.before(child.firstChild);
            child.remove(); return;
          }
          // tag diizinkan: bersihkan atribut, class align-* dipertahankan/ditangkap dari align/style
          var keepClass = '';
          var clsAllowed = { P: 1, DIV: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, LI: 1 };
          if (clsAllowed[tag]) {
            var clList = (child.getAttribute('class') || '').split(/\s+/).filter(function (c) {
              return c === 'scene-break' || c === 'para-indent' || c === 'code-block' ||
                c === 'align-left' || c === 'align-center' || c === 'align-justify' || c === 'align-right';
            });
            var al = (child.getAttribute('align') || '').toLowerCase();
            if (!al) {
              var stm = (child.getAttribute('style') || '').match(/text-align\s*:\s*(left|center|right|justify)/i);
              if (stm) al = stm[1].toLowerCase();
            }
            if (al === 'left' || al === 'center' || al === 'right' || al === 'justify') {
              clList = clList.filter(function (c) { return c.indexOf('align-') !== 0; });
              clList.push('align-' + al);
            }
            keepClass = clList.join(' ');
          }
          var keepHref = '';
          if (tag === 'A') {
            var href = (child.getAttribute('href') || '').trim();
            if (/^(https?:\/\/|mailto:)/i.test(href)) keepHref = href;
          }
          var attrs = Array.prototype.slice.call(child.attributes || []);
          attrs.forEach(function (a) { child.removeAttribute(a.name); });
          if (keepClass) child.setAttribute('class', keepClass);
          if (keepHref) child.setAttribute('href', keepHref);
          if (tag === 'DIV') { var p = doc.createElement('p'); while (child.firstChild) p.appendChild(child.firstChild); if (keepClass) p.setAttribute('class', keepClass); child.replaceWith(p); clean(p); return; }
          clean(child);
        } else if (child.nodeType === 3) {
          /* teks: aman */
        }
      });
    }
    clean(root);
    return root.innerHTML.replace(/^\s+|\s+$/g, '');
  }
  function decodeEntitiesLight(s) {
    return s
      .replace(/&nbsp;/gi, ' ')
      .replace(/&mdash;/gi, '—').replace(/&ndash;/gi, '–').replace(/&hellip;/gi, '…')
      .replace(/&ldquo;/gi, '“').replace(/&rdquo;/gi, '”').replace(/&lsquo;/gi, '‘').replace(/&rsquo;/gi, '’')
      .replace(/&copy;/gi, '©').replace(/&reg;/gi, '®').replace(/&trade;/gi, '™')
      .replace(/&#(\d+);/g, function (m, n) {
        var c = parseInt(n, 10);
        return (c >= 32 && c < 128 && '<>&"\''.indexOf(String.fromCharCode(c)) === -1) ? String.fromCharCode(c) : m;
      });
  }
  function safeHref(url) {
    var u = String(url || '').replace(/&amp;/gi, '&').trim();
    return /^(https?:\/\/|mailto:)[^\s"'<>]+$/i.test(u) ? u : '';
  }
  // escaped = sudah lewat esc(). Urutan: entity -> code span (placeholder) -> gambar/link
  // referensi -> emphasis (**/__/***/*/_(batas kata)/~~/==) -> link inline/autolink -> URL polos.
  function inlineMarkdownToHTML(escaped, refs) {
    var s = decodeEntitiesLight(String(escaped || ''));
    var stash = [];
    function keep(html) { stash.push(html); return '\u0001' + (stash.length - 1) + '\u0002'; }
    s = s.replace(/`([^`\n]+)`/g, function (m, c) { return keep('<code>' + c + '</code>'); });
    // gambar ![alt](url) -> teks alt miring (gambar tidak dimuat ke editor)
    s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, function (m, alt) { return alt.trim() ? keep('<em>' + alt.trim() + '</em>') : ''; });
    // link referensi [teks][id] dan shortcut [id]
    if (refs) {
      s = s.replace(/\[([^\]]+)\]\[([^\]]+)\]/g, function (m, label, id) {
        var u = refs[String(id).toLowerCase()];
        return u ? keep('<a href="' + esc(u) + '">' + label + '</a>') : label;
      });
    }
    s = s.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>')
      .replace(/___([^_]+)___/g, '<strong><em>$1</em></strong>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
      .replace(/~~([^~]+)~~/g, '<s>$1</s>')
      .replace(/==([^=\n]+)==/g, '<mark>$1</mark>')
      .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
      .replace(/(^|[^\w])_([^_\n]+)_([^\w]|$)/g, '$1<em>$2</em>$3');
    // link inline [teks](url) — hanya http/https/mailto
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*)?\)/g, function (m, label, url) {
      var u = safeHref(url);
      return u ? keep('<a href="' + esc(u) + '">' + label + '</a>') : label;
    });
    // autolink <https://...> (sudah ter-escape jadi &lt;...&gt;)
    s = s.replace(/&lt;(https?:\/\/[^&<\s]+)&gt;/gi, function (m, url) {
      var u = safeHref(url);
      return u ? keep('<a href="' + esc(u) + '">' + esc(u) + '</a>') : m;
    });
    // URL polos
    s = s.replace(/(https?:\/\/[^\s<]+)/gi, function (m, url) {
      var tail = '';
      var u = url;
      while (u && /[.,;:!?]$/.test(u)) { tail = u.slice(-1) + tail; u = u.slice(0, -1); }
      if (u.slice(-1) === ')' && u.indexOf('(') === -1) { tail = ')' + tail; u = u.slice(0, -1); }
      var hs2 = safeHref(u);
      return hs2 ? keep('<a href="' + esc(hs2) + '">' + esc(hs2) + '</a>') + tail : m;
    });
    // escape backslash sebelum tanda baca markdown: \* \_ \` dll
    s = s.replace(/\\([\\`*_[\]{}()#+\-.!>~|=])/g, '$1');
    s = s.replace(/\u0001(\d+)\u0002/g, function (m, n) { return stash[parseInt(n, 10)] || ''; });
    return s;
  }
  // Teks polos lama -> HTML editor. Paragraf dipisah baris kosong; baris tunggal
  // di dalam paragraf jadi <br>. #{1,3}, >, - / 1., dan sela adegan dikenali.
  function plainToRichHTML(text) {
    var raw = String(text || '').replace(/\r\n?/g, '\n');
    if (!raw.trim()) return '';
    // definisi link referensi: [id]: https://...
    var refs = {};
    raw = raw.replace(/^\s{0,3}\[([^\]]+)\]:\s*(\S+)\s*$/gm, function (m, id, url) {
      var u = safeHref(url);
      if (!u) return m;
      refs[String(id).trim().toLowerCase()] = u;
      return '';
    });
    var lines = raw.split('\n');
    var out = '';
    var i = 0;
    function isBlank(l) { return /^\s*$/.test(l); }
    function isScene(l) { var t = l.trim(); return /^(\*\s*){3,}$/.test(t) || /^\*{3,}$/.test(t) || /^-{3,}$/.test(t) || /^·{3,}$/.test(t) || /^_{3,}$/.test(t); }
    function cleanLine(l) { return l.replace(/^\t+/, '').replace(/^ {1,3}(?=\S)/, ''); }
    function inl(s) { return inlineMarkdownToHTML(esc(s), refs); }
    function isHeading(l) { return /^\s{0,3}#{1,6}\s+/.test(l); }
    function isQuote(l) { return /^\s{0,3}>\s?/.test(l); }
    function isListItem(l) { return /^\s*([-*•])\s+/.test(l) || /^\s*\d+[.)]\s+/.test(l); }
    function isOrderedItem(l) { return /^\s*\d+[.)]\s+/.test(l); }
    function isFence(l) { return /^\s*```/.test(l); }
    function isTableSep(l) { return /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.indexOf('-') > -1 && l.indexOf('|') > -1; }
    function isTableRow(l) { return l.indexOf('|') > -1 && /\S/.test(l.replace(/\|/g, ' ')); }
    while (i < lines.length) {
      var line = lines[i];
      if (isBlank(line)) { i++; continue; }
      if (isScene(line)) { out += '<p class="scene-break">* * *</p>'; i++; continue; }
      if (isFence(line)) {
        i++;
        var codeLines = [];
        while (i < lines.length && !isFence(lines[i])) { codeLines.push(esc(lines[i])); i++; }
        if (i < lines.length) i++; // tutup fence
        out += '<p class="code-block">' + codeLines.join('<br>') + '</p>'; continue;
      }
      var hm = line.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
      if (hm) {
        var tag = hm[1].length >= 3 ? 'h3' : 'h2';
        out += '<' + tag + '>' + inl(hm[2].trim().replace(/\s+#+$/, '')) + '</' + tag + '>'; i++; continue;
      }
      if (isQuote(line)) {
        var qs = [];
        while (i < lines.length && !isBlank(lines[i])) {
          if (isQuote(lines[i])) { qs.push('<p>' + inl(cleanLine(lines[i].replace(/^\s{0,3}>\s?/, ''))) + '</p>'); i++; }
          else if (qs.length) {
            // baris lanjutan kutipan tanpa '>' (lazy) — gabung ke paragraf terakhir
            var last = qs[qs.length - 1];
            qs[qs.length - 1] = last.replace(/<\/p>$/, '<br>' + inl(cleanLine(lines[i])) + '</p>'); i++;
          } else break;
        }
        out += '<blockquote>' + qs.join('') + '</blockquote>'; continue;
      }
      if (isTableRow(line) && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        var rows = [];
        function rowCells(l, strong) {
          var cells = l.trim().split('|').map(function (c) { return c.trim(); });
          if (cells.length && cells[0] === '') cells.shift();
          if (cells.length && cells[cells.length - 1] === '') cells.pop();
          return cells.map(function (c) { return strong ? '<strong>' + inl(c) + '</strong>' : inl(c); }).join(' · ');
        }
        rows.push('<p>' + rowCells(line, true) + '</p>'); i += 2;
        while (i < lines.length && isTableRow(lines[i]) && !isBlank(lines[i])) {
          rows.push('<p>' + rowCells(lines[i], false) + '</p>'); i++;
        }
        out += rows.join(''); continue;
      }
      if (isListItem(line)) {
        var ordered = isOrderedItem(line);
        var items = [];
        while (i < lines.length && !isBlank(lines[i])) {
          var li = lines[i];
          if (ordered && !isOrderedItem(li)) break;
          if (!ordered && !( /^\s*([-*•])\s+/.test(li) )) break;
          var itemText = cleanLine(li.replace(/^\s*([-*•]|\d+[.)])\s+/, ''));
          itemText = itemText.replace(/^\[( |x|X)\]\s+/, function (m, c) { return (c === ' ' ? '☐ ' : '☑ '); });
          items.push('<li>' + inl(itemText) + '</li>'); i++;
        }
        out += ordered ? '<ol>' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>'; continue;
      }
      var para = [];
      while (i < lines.length && !isBlank(lines[i]) && !isScene(lines[i]) && !isFence(lines[i]) &&
        !isHeading(lines[i]) && !isQuote(lines[i]) && !isListItem(lines[i]) &&
        !(isTableRow(lines[i]) && i + 1 < lines.length && isTableSep(lines[i + 1]))) {
        para.push(inl(cleanLine(lines[i]))); i++;
      }
      if (para.length) out += '<p>' + para.join('<br>') + '</p>';
      else i++;
    }
    return out;
  }
  function contentToEditorHTML(content) {
    var s = String(content || '');
    if (!s.trim()) return '';
    return looksLikeHTML(s) ? normalizeRichHTMLString(s) : plainToRichHTML(s);
  }
  function richNodeToString(node, md) {
    var out = '';
    var codeDepth = 0;
    function walk(n, listTag, listIdx) {
      if (n.nodeType === 3) { out += (md && !codeDepth) ? n.nodeValue.replace(/([\\`*])/g, '\\$1') : n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      var tag = n.tagName;
      var isCodeCtx = tag === 'CODE' || (tag === 'P' && (n.getAttribute('class') || '').indexOf('code-block') > -1);
      if (isCodeCtx) codeDepth++;
      if (tag === 'BR') { out += '\n'; return; }
      var inner0 = out.length;
      if (tag === 'UL' || tag === 'OL') {
        var kids = n.childNodes;
        for (var k = 0; k < kids.length; k++) walk(kids[k], tag, k + 1);
        out += '\n'; return;
      }
      if (tag === 'LI' && listTag) {
        out += md ? (listTag === 'OL' ? (listIdx || 1) + '. ' : '- ') : '- ';
        var lic = n.childNodes;
        for (var j = 0; j < lic.length; j++) walk(lic[j], null, 0);
        out += '\n'; return;
      }
      var kids2 = n.childNodes;
      for (var m = 0; m < kids2.length; m++) walk(kids2[m], null, 0);
      if (md) {
        var inner = out.slice(inner0);
        if (tag === 'B' || tag === 'STRONG') { out = out.slice(0, inner0) + '**' + inner + '**'; }
        else if (tag === 'I' || tag === 'EM') { out = out.slice(0, inner0) + '*' + inner + '*'; }
        else if (tag === 'U') { out = out.slice(0, inner0) + '<u>' + inner + '</u>'; }
        else if (tag === 'S' || tag === 'STRIKE') { out = out.slice(0, inner0) + '~~' + inner + '~~'; }
        else if (tag === 'CODE') { out = out.slice(0, inner0) + '`' + inner.replace(/`/g, "'") + '`'; }
        else if (tag === 'MARK') { out = out.slice(0, inner0) + '==' + inner + '=='; }
        else if (tag === 'A') {
          var href = safeHref(n.getAttribute('href') || '');
          out = out.slice(0, inner0) + (href && inner.trim() !== href ? '[' + inner + '](' + href + ')' : inner);
        }
        else if (tag === 'P' && (n.getAttribute('class') || '').indexOf('scene-break') > -1) {
          out = out.slice(0, inner0) + '* * *';
        } else if ((tag === 'H2' || tag === 'H3') && (n.getAttribute('class') || '').indexOf('scene-break') > -1) {
          out = out.slice(0, inner0) + '* * *';
        } else if (tag === 'H2') { out = out.slice(0, inner0) + '## ' + inner.trim(); }
        else if (tag === 'H3') { out = out.slice(0, inner0) + '### ' + inner.trim(); }
        else if (tag === 'BLOCKQUOTE') {
          var q = inner.replace(/\n+$/, '').split('\n').map(function (l) { return l.trim() ? '> ' + l : '>'; }).join('\n');
          out = out.slice(0, inner0) + q;
        } else if (tag === 'P' && (n.getAttribute('class') || '').indexOf('scene-break') > -1) {
          out = out.slice(0, inner0) + '* * *';
        } else if (tag === 'P' && (n.getAttribute('class') || '').indexOf('code-block') > -1) {
          out = out.slice(0, inner0) + '```\n' + inner.trim() + '\n```';
        }
      }
      if (RICH_BLOCKS[tag]) out += (tag === 'LI' ? '\n' : '\n\n');
      if (isCodeCtx) codeDepth--;
    }
    walk(node, null, 0);
    return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function htmlContentToText(content) {
    var s = String(content || '');
    if (!looksLikeHTML(s)) return s;
    var d = document.createElement('div');
    d.innerHTML = sanitizeRichHTML(s);
    return richNodeToString(d, false);
  }
  function htmlContentToMD(content) {
    var s = String(content || '');
    if (!looksLikeHTML(s)) return s.replace(/^\t+/gm, '').replace(/^\s{1,3}(?=\S)/gm, '');
    var d = document.createElement('div');
    d.innerHTML = sanitizeRichHTML(s);
    return richNodeToString(d, true);
  }
  function editorPlainText(el) { return el ? richNodeToString(el, false) : ''; }
  // Bungkus teks/inline lepas di root jadi <p> dan buang blok kosong — untuk hasil simpan yang bersih.
  function normalizeRichHTMLString(html) {
    var clean = sanitizeRichHTML(html);
    if (!clean) return '';
    var d = document.createElement('div');
    d.innerHTML = clean;
    var blocks = { P: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, UL: 1, OL: 1 };
    var out = document.createElement('div');
    var buf = [];
    function flush() {
      var has = buf.some(function (n) { return n.nodeType === 1 ? true : (n.nodeValue || '').trim() !== ''; });
      if (buf.length && has) {
        var p = document.createElement('p');
        buf.forEach(function (n) { p.appendChild(n); });
        if (p.textContent.trim()) out.appendChild(p);
      }
      buf = [];
    }
    Array.prototype.slice.call(d.childNodes).forEach(function (n) {
      if (n.nodeType === 3) { buf.push(n); return; }
      if (n.nodeType !== 1) return;
      if (blocks[n.tagName]) { flush(); if (n.textContent.trim()) out.appendChild(n); return; }
      buf.push(n);
    });
    flush();
    return out.innerHTML;
  }
  function editorStoredHTML(el) {
    if (!el || !el.textContent.trim()) return '';
    return normalizeRichHTMLString(el.innerHTML);
  }
  function timeAgo(ts) {
    if (!ts) return '-';
    var d = Date.now() - ts;
    var m = Math.floor(d / 60000);
    if (m < 1) return 'baru saja';
    if (m < 60) return m + ' mnt lalu';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' jam lalu';
    var days = Math.floor(h / 24);
    if (days < 30) return days + ' hari lalu';
    return new Date(ts).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function fmtDate(ts) {
    if (!ts) return '-';
    return new Date(ts).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
// =========================================
// STORE ADAPTER — Firebase (cloud) atau lokal (tanpa login)
// =========================================
let localDB = { stories: [] };

function saveLocalDB() {
    if (storeMode !== 'local') return false;
    return lsSet(LOCAL_KEY, localDB);
}
function syncStoriesCache() { state.stories = allStories; }
function storyDoc(id) { return storiesCol().doc(id); }
function storiesCol() { return db.collection('users').doc(currentUser.uid).collection('stories'); }
function chaptersCol(storyId) { return storyDoc(storyId).collection('chapters'); }
function bibleCol(storyId) { return storyDoc(storyId).collection('bible'); }
function serverNow() { return window.firebase.firestore.FieldValue.serverTimestamp(); }

function normalizeChapter(raw) {
    raw = raw || {};
    return {
        id: raw.id || '',
        title: String(raw.title || ''),
        kind: (raw.kind === 'about' || raw.kind === 'epilog') ? raw.kind : '',
        content: String(raw.content || ''),
        order: (raw.order !== undefined && raw.order !== null && Number.isFinite(Number(raw.order))) ? Number(raw.order) : undefined,
        createdAt: getTimestampMillis(raw.createdAt),
        updatedAt: getTimestampMillis(raw.updatedAt)
    };
}
function normalizeBible(raw) {
    raw = raw || {};
    return {
        id: raw.id || '',
        category: String(raw.category || 'Lainnya'),
        title: String(raw.title || ''),
        content: String(raw.content || ''),
        createdAt: getTimestampMillis(raw.createdAt),
        updatedAt: getTimestampMillis(raw.updatedAt)
    };
}
function normalizeStoryMeta(raw) {
    raw = raw || {};
    return {
        id: raw.id || '',
        title: String(raw.title || 'Tanpa Judul'),
        author: String(raw.author || ''),
        synopsis: String(raw.synopsis || ''),
        status: ['Draft', 'Editing', 'Published'].indexOf(raw.status) >= 0 ? raw.status : 'Draft',
        cover: String(raw.cover || ''),
        bio: String(raw.bio || ''),
        promo: (raw.promo && typeof raw.promo === 'object') ? raw.promo : undefined,
        totalWords: Number(raw.totalWords) || 0,
        chapterCount: Number(raw.chapterCount) || 0,
        createdAt: getTimestampMillis(raw.createdAt),
        updatedAt: getTimestampMillis(raw.updatedAt)
    };
}
function sortChapters(arr) {
    return (arr || []).slice().sort(function (a, b) {
        const orderA = Number.isFinite(Number(a.order)) && a.order !== undefined ? Number(a.order) : Number.MAX_SAFE_INTEGER;
        const orderB = Number.isFinite(Number(b.order)) && b.order !== undefined ? Number(b.order) : Number.MAX_SAFE_INTEGER;
        return (orderA - orderB) || (getTimestampMillis(a.createdAt) - getTimestampMillis(b.createdAt));
    });
}

function seedLocalIfEmpty() {
    if (localDB.stories.length || localStorage.getItem(LOCAL_SEED_KEY)) return;
    const now = Date.now();
    localDB.stories.push({
        id: uid('story'), title: 'Contoh: Hujan di Atas Atap', author: '', status: 'Draft',
        synopsis: 'Nara pulang ke rumah masa kecilnya tepat saat hujan turun. Di loteng berdebu, ia menemukan kotak surat yang tak pernah dikirim — dan satu keputusan yang menunggu sepuluh tahun.',
        cover: '', createdAt: now, updatedAt: now, totalWords: 0, chapterCount: 2,
        chapters: [
            { id: uid('ch'), title: 'Bab 1 — Kepulangan', kind: '', content: '<p>Hujan turun tepat ketika bus berhenti di ujung gang. Nara menarik ranselnya lebih rapat dan berlari kecil menuju rumah bercat hijau itu.</p><p>Tidak ada yang berubah, pikirnya. Lalu ia melihat jemuran yang kosong, pot yang retak, dan menyadari: semuanya berubah.</p>', createdAt: now, updatedAt: now },
            { id: uid('ch'), title: 'Bab 2 — Kotak di Loteng', kind: '', content: '<p>Tangga loteng berderit seperti biasa. Di sudut, sebuah kotak sepatu berdebu menunggunya dengan tulisan tangan ibunya: "Untuk Nara, kalau sudah berani."</p><p>Tangannya gemetar saat membuka tutupnya.</p>', createdAt: now, updatedAt: now }
        ],
        bible: [
            { id: uid('b'), category: 'Karakter', title: 'Nara', content: '26 tahun, arsitek di kota. Keras kepala, menyimpan rasa bersalah pada ibunya. Takut pada petir sejak kecil.', createdAt: now, updatedAt: now },
            { id: uid('b'), category: 'Lokasi', title: 'Rumah bercat hijau', content: 'Rumah masa kecil Nara di ujung gang. Lotengnya menyimpan kotak surat. Atapnya bocor di sisi barat — bunyinya khas saat hujan.', createdAt: now, updatedAt: now }
        ]
    });
    try { localStorage.setItem(LOCAL_SEED_KEY, '1'); } catch (e) {}
    saveLocalDB();
}

async function storeLoadStories() {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        const snapshot = await storiesCol().get();
        allStories = snapshot.docs.map(doc => normalizeStoryMeta(Object.assign({ id: doc.id }, doc.data())))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } else {
        localDB = lsGet(LOCAL_KEY, { stories: [] });
        if (!localDB || !Array.isArray(localDB.stories)) localDB = { stories: [] };
        seedLocalIfEmpty();
        allStories = localDB.stories;
    }
    syncStoriesCache();
    return allStories;
}

async function storeUpdateStoryMeta(id, patch) {
    const s = allStories.find(x => x.id === id);
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        const clean = {};
        Object.keys(patch || {}).forEach(k => { if (patch[k] !== undefined) clean[k] = patch[k]; });
        clean.updatedAt = serverNow();
        await storyDoc(id).update(clean);
        if (s) Object.assign(s, patch, { updatedAt: Date.now() });
    } else {
        if (s) Object.assign(s, patch, { updatedAt: Date.now() });
        saveLocalDB();
    }
    syncStoriesCache();
    return s;
}

async function storeDeleteStory(id) {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        for (const sub of ['chapters', 'bible']) {
            const snap = await storyDoc(id).collection(sub).get();
            for (let i = 0; i < snap.docs.length; i += 400) {
                const batch = db.batch();
                snap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
                await batch.commit();
            }
        }
        await storyDoc(id).delete();
    } else {
        localDB.stories = (localDB.stories || []).filter(s => s.id !== id);
        allStories = localDB.stories;
        saveLocalDB();
    }
    allStories = (allStories || []).filter(s => s.id !== id);
    syncStoriesCache();
}

async function storeLoadChapters(storyId) {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        const snapshot = await chaptersCol(storyId).get();
        currentChapters = sortChapters(snapshot.docs.map(doc => normalizeChapter(Object.assign({ id: doc.id }, doc.data()))));
    } else {
        const s = (localDB.stories || []).find(x => x.id === storyId);
        currentChapters = s ? sortChapters(s.chapters || []) : [];
        // simpan urutan hasil sort kembali ke array lokal agar referensi tetap sama
        if (s) s.chapters = currentChapters;
    }
    return currentChapters;
}

async function storeSaveChapter(storyId, chapterId, data) {
    const now = Date.now();
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        if (chapterId) {
            await chaptersCol(storyId).doc(chapterId).update({
                title: data.title, kind: data.kind || '', content: data.content, updatedAt: serverNow()
            });
            return chapterId;
        }
        const snap = await chaptersCol(storyId).get();
        const ref = await chaptersCol(storyId).add({
            title: data.title, kind: data.kind || '', content: data.content,
            order: snap.size, createdAt: serverNow(), updatedAt: serverNow()
        });
        return ref.id;
    }
    const s = (localDB.stories || []).find(x => x.id === storyId);
    if (!s) return chapterId;
    s.chapters = s.chapters || [];
    let ch = chapterId ? s.chapters.find(c => c.id === chapterId) : null;
    if (ch) {
        ch.title = data.title; ch.content = data.content;
        if (data.kind) ch.kind = data.kind;
        ch.updatedAt = now;
    } else {
        ch = {
            id: chapterId || uid('ch'), title: data.title, kind: data.kind || '',
            content: data.content, order: s.chapters.length, createdAt: now, updatedAt: now
        };
        s.chapters.push(ch);
    }
    s.updatedAt = now;
    currentChapters = sortChapters(s.chapters);
    s.chapters = currentChapters;
    saveLocalDB();
    return ch.id;
}

async function storeDeleteChapter(storyId, chapterId) {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        await chaptersCol(storyId).doc(chapterId).delete();
    } else {
        const s = (localDB.stories || []).find(x => x.id === storyId);
        if (s) {
            s.chapters = (s.chapters || []).filter(c => c.id !== chapterId);
            s.updatedAt = Date.now();
            currentChapters = s.chapters;
            saveLocalDB();
        }
    }
    currentChapters = (currentChapters || []).filter(c => c.id !== chapterId);
}

async function storeReorderChapters(storyId, orderedIds) {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        const batch = db.batch();
        orderedIds.forEach((cid, i) => batch.update(chaptersCol(storyId).doc(cid), { order: i }));
        await batch.commit();
        currentChapters.forEach((c, i) => { c.order = i; });
    } else {
        const s = (localDB.stories || []).find(x => x.id === storyId);
        if (s) {
            const byId = {};
            (s.chapters || []).forEach(c => { byId[c.id] = c; });
            const next = [];
            orderedIds.forEach((cid, i) => { if (byId[cid]) { byId[cid].order = i; next.push(byId[cid]); } });
            (s.chapters || []).forEach(c => { if (next.indexOf(c) < 0) next.push(c); });
            s.chapters = next;
            s.updatedAt = Date.now();
            currentChapters = next;
            saveLocalDB();
        }
    }
}

async function storeLoadBible(storyId) {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        const snapshot = await bibleCol(storyId).get();
        bibleEntries = snapshot.docs.map(doc => normalizeBible(Object.assign({ id: doc.id }, doc.data())))
            .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } else {
        const s = (localDB.stories || []).find(x => x.id === storyId);
        bibleEntries = s ? (s.bible || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) : [];
    }
    return bibleEntries;
}

async function storeSaveBible(storyId, bibleId, data) {
    const now = Date.now();
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        if (bibleId) {
            await bibleCol(storyId).doc(bibleId).update(Object.assign({}, data, { updatedAt: serverNow() }));
            return bibleId;
        }
        const ref = await bibleCol(storyId).add(Object.assign({}, data, { createdAt: serverNow(), updatedAt: serverNow() }));
        return ref.id;
    }
    const s = (localDB.stories || []).find(x => x.id === storyId);
    if (!s) return bibleId;
    s.bible = s.bible || [];
    let b = bibleId ? s.bible.find(x => x.id === bibleId) : null;
    if (b) {
        b.title = data.title; b.category = data.category; b.content = data.content; b.updatedAt = now;
    } else {
        b = { id: bibleId || uid('b'), category: data.category, title: data.title, content: data.content, createdAt: now, updatedAt: now };
        s.bible.unshift(b);
    }
    s.updatedAt = now;
    saveLocalDB();
    return b.id;
}

async function storeDeleteBible(storyId, bibleId) {
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        await bibleCol(storyId).doc(bibleId).delete();
    } else {
        const s = (localDB.stories || []).find(x => x.id === storyId);
        if (s) {
            s.bible = (s.bible || []).filter(x => x.id !== bibleId);
            s.updatedAt = Date.now();
            saveLocalDB();
        }
    }
    bibleEntries = (bibleEntries || []).filter(x => x.id !== bibleId);
}

async function storeFullStory(storyId) {
    const metaSrc = getStory(storyId) || {};
    let full;
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        const [chSnap, biSnap] = await Promise.all([chaptersCol(storyId).get(), bibleCol(storyId).get()]);
        full = normalizeStoryMeta(Object.assign({}, metaSrc, { id: storyId }));
        full.chapters = sortChapters(chSnap.docs.map(d => normalizeChapter(Object.assign({ id: d.id }, d.data()))));
        full.bible = biSnap.docs.map(d => normalizeBible(Object.assign({ id: d.id }, d.data())));
    } else {
        const s = (localDB.stories || []).find(x => x.id === storyId) || metaSrc;
        full = normalizeStoryMeta(s);
        full.chapters = sortChapters((s.chapters || []).map(c => normalizeChapter(c)));
        full.bible = (s.bible || []).map(b => normalizeBible(b));
        if (s.cover) full.cover = s.cover;
        if (s.promo) full.promo = s.promo;
        if (s.bio) full.bio = s.bio;
    }
    full.chapters.forEach((c, i) => { c.order = i; });
    return full;
}

async function cloudCreateFullStory(s, existingId) {
    const meta = {
        title: s.title, author: s.author || '', synopsis: s.synopsis || '', status: s.status || 'Draft',
        cover: s.cover || '', bio: s.bio || '', promo: s.promo || null,
        totalWords: storyWords(s), chapterCount: (s.chapters || []).length,
        createdAt: s.createdAt || Date.now(), updatedAt: s.updatedAt || Date.now()
    };
    let ref;
    if (existingId) { await storyDoc(existingId).update(meta); ref = storyDoc(existingId); }
    else { ref = await storiesCol().add(meta); }
    const sid = ref.id;
    for (const sub of ['chapters', 'bible']) {
        const snap = await storyDoc(sid).collection(sub).get();
        for (let i = 0; i < snap.docs.length; i += 400) {
            const batch = db.batch();
            snap.docs.slice(i, i + 400).forEach(d => batch.delete(d.ref));
            await batch.commit();
        }
    }
    let i = 0;
    for (const c of (s.chapters || [])) {
        await chaptersCol(sid).add({
            title: c.title, kind: c.kind || '', content: c.content, order: i++,
            createdAt: c.createdAt || Date.now(), updatedAt: c.updatedAt || Date.now()
        });
    }
    for (const b of (s.bible || [])) {
        await bibleCol(sid).add({
            category: b.category, title: b.title, content: b.content,
            createdAt: b.createdAt || b.updatedAt || Date.now(), updatedAt: b.updatedAt || Date.now()
        });
    }
    return sid;
}

async function storeImportStories(stories, mode) {
    const clean = (stories || []).map(sanitizeStory).filter(Boolean);
    if (storeMode === 'cloud' && currentUser && hasCloud) {
        let added = 0, updated = 0;
        if (mode === 'replace') {
            const existing = (await storiesCol().get()).docs.map(d => d.id);
            for (const id of existing) await storeDeleteStory(id);
            for (const s of clean) { await cloudCreateFullStory(s, null); added++; }
        } else {
            const existing = (await storiesCol().get()).docs.map(d => normalizeStoryMeta(Object.assign({ id: d.id }, d.data())));
            for (const s of clean) {
                const match = existing.find(x => x.id === s.id)
                    || existing.find(x => String(x.title || '').toLowerCase() === String(s.title || '').toLowerCase());
                if (match && (s.updatedAt || 0) > (match.updatedAt || 0)) { await cloudCreateFullStory(s, match.id); updated++; }
                else if (!match) { await cloudCreateFullStory(s, null); added++; }
            }
        }
        await storeLoadStories();
        return { added, updated };
    }
    let added = 0, updated = 0;
    if (mode === 'replace') {
        localDB.stories = clean;
        added = clean.length;
    } else {
        const byId = {};
        (localDB.stories || []).forEach(s => { byId[s.id] = s; });
        clean.forEach(s => {
            if (!byId[s.id]) { localDB.stories.unshift(s); byId[s.id] = s; added++; }
            else if ((s.updatedAt || 0) > (byId[s.id].updatedAt || 0)) {
                const i = localDB.stories.indexOf(byId[s.id]);
                if (i >= 0) localDB.stories[i] = s;
                byId[s.id] = s; updated++;
            }
        });
    }
    allStories = localDB.stories;
    syncStoriesCache();
    saveLocalDB();
    return { added, updated };
}

// persistSoon: kait pusat semua mutasi (dipakai blok promo/cover/editor WriterLab)
let persistTimer = null;
function persistSoon() {
    saveSettings();
    if (storeMode === 'local') {
        saveLocalDB();
    } else if (currentUser && curStoryId()) {
        if (persistTimer) clearTimeout(persistTimer);
        persistTimer = setTimeout(function () {
            const s = getStory(curStoryId());
            if (!s) return;
            const patch = {
                title: s.title || 'Tanpa Judul', author: s.author || '', synopsis: s.synopsis || '',
                status: s.status || 'Draft', cover: s.cover || ''
            };
            if (s.promo) patch.promo = s.promo;
            storeUpdateStoryMeta(s.id, patch).catch(function () {});
        }, 600);
    }
    scheduleBackup();
}

// =========================================
// AUTHENTICATION + BOOT MODE
// =========================================
function clearSessionCaches() {
    setCurStoryId(null);
    setCurChapterId(null);
    currentStory = null;
    currentChapters = [];
    bibleEntries = [];
}
function bootLocalMode() {
    if (bootModeKey === 'local') return;
    bootModeKey = 'local';
    storeMode = 'local';
    currentUser = null;
    clearSessionCaches();
    if (els.userName) els.userName.textContent = '';
    if (els.btnLogin) els.btnLogin.classList.remove('hidden');
    if (els.btnLogout) els.btnLogout.classList.add('hidden');
    setSyncLabel('💾 Mode lokal • tersimpan di perangkat ini');
    loadStories();
}
function initAuth() {
    if (!hasCloud) { bootLocalMode(); return; }
    auth.onAuthStateChanged((user) => {
        if (user) {
            const key = 'cloud:' + user.uid;
            const changed = bootModeKey !== key;
            currentUser = user;
            storeMode = 'cloud';
            if (changed) clearSessionCaches();
            bootModeKey = key;
            if (els.userName) els.userName.textContent = user.displayName || user.email || '';
            if (els.btnLogin) els.btnLogin.classList.add('hidden');
            if (els.btnLogout) els.btnLogout.classList.remove('hidden');
            setSyncLabel('⏳ Memuat data…');
            loadStories();
        } else {
            bootLocalMode();
        }
    });
}

// =========================================
// STORIES: LOAD, RENDER, FILTER/SORT, CRUD
// =========================================
async function loadStories() {
    const uidAtStart = storeMode === 'cloud' && currentUser ? currentUser.uid : null;
    try {
        if (storeMode === 'cloud' && els.projectsContainer && !allStories.length) {
            els.projectsContainer.innerHTML = `
                <div class="skeleton-card"><div class="skeleton-line w-60"></div><div class="skeleton-line w-40"></div></div>
                <div class="skeleton-card"><div class="skeleton-line w-60"></div><div class="skeleton-line w-40"></div></div>
                <div class="skeleton-card"><div class="skeleton-line w-60"></div><div class="skeleton-line w-40"></div></div>
            `;
        }
        await storeLoadStories();
        if (storeMode === 'cloud' && uidAtStart && (!currentUser || currentUser.uid !== uidAtStart)) return;
        if (storeMode === 'cloud') setSyncLabel('✅ Data dimuat');
        else if (navigator.onLine) setSyncLabel('💾 Mode lokal • tersimpan di perangkat ini');
        filterStories();
        updateStats(allStories);
    } catch (err) {
        console.error('loadStories error:', err);
        if (storeMode === 'cloud' && uidAtStart && (!currentUser || currentUser.uid !== uidAtStart)) return;
        setSyncLabel('⚠️ Gagal memuat data');
        showToast('Riwayat gagal dimuat. Data belum tentu hilang.', 'error');
        if (allStories.length > 0) {
            filterStories();
        } else if (els.projectsContainer) {
            els.projectsContainer.innerHTML = `
                <div style="text-align:center; padding:30px 20px; color:var(--text-tertiary);">
                    <p>Riwayat belum berhasil dimuat. Cek akun Google, koneksi, dan Firestore Rules, lalu muat ulang.</p>
                    <button class="btn-primary" id="btn-retry-load-stories" type="button">Coba lagi</button>
                </div>
            `;
            const retryButton = document.getElementById('btn-retry-load-stories');
            if (retryButton) retryButton.addEventListener('click', loadStories);
        }
    }
    if (typeof refreshBackupStatus === 'function') { try { refreshBackupStatus(); } catch (e) {} }
}

function updateStats(stories) {
    const draft = stories.filter(s => s.status === 'Draft').length;
    const editing = stories.filter(s => s.status === 'Editing').length;
    const published = stories.filter(s => s.status === 'Published').length;
    animateNumber(els.countDraft, draft);
    animateNumber(els.countEditing, editing);
    animateNumber(els.countPublished, published);
}
function animateNumber(el, target) {
    if (!el) return;
    const start = parseInt(el.textContent) || 0;
    if (start === target) return;
    const duration = 500;
    const startTime = performance.now();
    function update(currentTime) {
        const elapsed = currentTime - startTime;
        const progress = Math.min(elapsed / duration, 1);
        const ease = 1 - Math.pow(1 - progress, 3);
        el.textContent = Math.round(start + (target - start) * ease);
        if (progress < 1) requestAnimationFrame(update);
    }
    requestAnimationFrame(update);
}

function filterStories() {
    let filtered = (allStories || []).slice();
    const f = state.ui.filter;
    if (f !== 'all') filtered = filtered.filter(s => s.status === f);
    const q = String(state.ui.search || '').trim().toLowerCase();
    if (q) {
        filtered = filtered.filter(s =>
            String(s.title || '').toLowerCase().includes(q) ||
            String(s.author || '').toLowerCase().includes(q) ||
            String(s.synopsis || '').toLowerCase().includes(q)
        );
    }
    const sort = state.ui.sort;
    filtered.sort(function (a, b) {
        if (sort === 'created') return (a.createdAt || 0) - (b.createdAt || 0);
        if (sort === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'id');
        if (sort === 'words') return storyWords(b) - storyWords(a);
        return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    // sinkronkan chips + kartu statistik
    document.querySelectorAll('#filter-chips .chip').forEach(c => c.classList.toggle('active', c.dataset.filter === state.ui.filter));
    document.querySelectorAll('.focus-block').forEach(b => b.classList.toggle('active-filter', b.dataset.status === state.ui.filter));
    renderStories(filtered);
}

function renderStories(stories) {
    if (!els.projectsContainer) return;
    els.projectsContainer.innerHTML = '';
    if (els.projectCount) els.projectCount.textContent = `${stories.length} cerita`;
    if (stories.length === 0) {
        const hasAny = (allStories || []).length > 0;
        els.projectsContainer.innerHTML = `
            <div class="empty-state">
                <div class="empty-art">📚</div>
                <h3>${hasAny ? 'Tidak ada hasil' : 'Belum ada cerita'}</h3>
                <p>${hasAny ? 'Coba kata kunci atau filter lain.' : 'Mulai naskah pertamamu — butuh waktu kurang dari semenit.'}</p>
                ${hasAny ? '' : '<button class="btn-primary" id="btn-empty-new" type="button">+ Buat Cerita Pertama</button>'}
            </div>
        `;
        const b = document.getElementById('btn-empty-new');
        if (b) b.addEventListener('click', openNewStoryModal);
        return;
    }
    stories.forEach(story => {
        const card = document.createElement('div');
        card.className = 'project-card';
        card.setAttribute('data-status', story.status || 'Draft');
        card.setAttribute('data-id', story.id);
        const date = formatDate(story.updatedAt);
        const chapterCount = Array.isArray(story.chapters) ? story.chapters.filter(c => chapterKind(c) !== 'about').length : (story.chapterCount || 0);
        const words = storyWords(story);
        const status = story.status || 'Draft';
        const statusClass = status.toLowerCase();
        const coverHtml = story.cover
            ? `<img class="project-cover" src="${esc(story.cover)}" alt="" loading="lazy">` : '';
        card.innerHTML = `
            <div class="project-card-top">
                ${coverHtml}
                <div class="project-card-top-main">
                    <h3>${escapeHtml(story.title || 'Tanpa Judul')}</h3>
                    <p class="project-synopsis">${escapeHtml(story.synopsis || 'Belum ada sinopsis.')}</p>
                    <p class="meta-data" style="margin-bottom:0;">📅 ${date} • ${chapterCount} bab • ${formatNumber(words)} kata • ${esc(timeAgo(story.updatedAt))}${story.author ? ' • ' + escapeHtml(story.author) : ''}</p>
                </div>
            </div>
            <div class="card-actions">
                <span class="badge badge-${statusClass}">${status}</span>
                <button class="btn-small btn-edit" data-action="edit" data-id="${story.id}">✏️ Edit</button>
                <button class="btn-small btn-delete" data-action="delete" data-id="${story.id}">🗑️ Hapus</button>
            </div>
        `;
        card.addEventListener('click', (e) => {
            if (e.target.closest('[data-action]')) return;
            openStoryDetail(story.id);
        });
        const editBtn = card.querySelector('[data-action="edit"]');
        if (editBtn) editBtn.addEventListener('click', (e) => { e.stopPropagation(); editStory(story.id); });
        const deleteBtn = card.querySelector('[data-action="delete"]');
        if (deleteBtn) deleteBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteStory(story.id); });
        els.projectsContainer.appendChild(card);
    });
}

function openNewStoryModal() {
    if (els.newStoryTitle) els.newStoryTitle.value = '';
    if (els.newStoryAuthor) els.newStoryAuthor.value = '';
    if (els.newStorySynopsis) els.newStorySynopsis.value = '';
    if (els.newStoryStatus) els.newStoryStatus.value = 'Draft';
    if (els.newStoryModal) els.newStoryModal.classList.remove('hidden');
    setTimeout(function () { if (els.newStoryTitle) els.newStoryTitle.focus(); }, 60);
}
function closeNewStoryModal() {
    if (els.newStoryModal) els.newStoryModal.classList.add('hidden');
}

async function createStory(title, author, synopsis, status) {
    title = String(title || '').trim();
    if (!title) { showToast('Judul cerita wajib diisi', 'error'); return null; }
    const now = Date.now();
    try {
        let newId;
        if (storeMode === 'cloud' && currentUser && hasCloud) {
            const ref = await storiesCol().add({
                title: title, author: String(author || '').trim(), synopsis: String(synopsis || '').trim(),
                status: status || 'Draft', cover: '', totalWords: 0, chapterCount: 0,
                createdAt: serverNow(), updatedAt: serverNow()
            });
            newId = ref.id;
            await loadStories();
        } else {
            newId = uid('story');
            const story = {
                id: newId, title: title, author: String(author || '').trim(),
                synopsis: String(synopsis || '').trim(), status: status || 'Draft', cover: '',
                totalWords: 0, chapterCount: 0, createdAt: now, updatedAt: now,
                chapters: [], bible: []
            };
            localDB.stories = localDB.stories || [];
            localDB.stories.unshift(story);
            allStories = localDB.stories;
            syncStoriesCache();
            saveLocalDB();
            filterStories();
            updateStats(allStories);
        }
        showToast('Cerita berhasil dibuat!', 'success');
        closeNewStoryModal();
        scheduleBackup();
        openStoryDetail(newId);
        return newId;
    } catch (err) {
        console.error('createStory error:', err);
        showToast('Gagal membuat cerita', 'error');
        return null;
    }
}

function editStory(storyId) {
    const s = getStory(storyId);
    if (!s) return;
    setCurStoryId(storyId);
    currentStory = s;
    openEditStory();
}

async function deleteStory(storyId) {
    const s = getStory(storyId);
    const chCount = s ? chaptersOf(s).length : 0;
    const ok = await askConfirm('Hapus cerita?',
        `"${(s && s.title) || 'Tanpa judul'}" beserta ${chCount} chapter akan dihapus permanen.`, 'Hapus');
    if (!ok) return;
    try {
        await storeDeleteStory(storyId);
        showToast('Cerita dihapus', 'success');
        if (curStoryId() === storyId) clearSessionCaches();
        scheduleBackup();
        await loadStories();
        if (isScreenVisible('story-detail-screen')) showScreen('dashboard-screen');
    } catch (err) {
        console.error('deleteStory error:', err);
        showToast('Gagal menghapus cerita', 'error');
    }
}

// =========================================
// STORY DETAIL & CHAPTERS
// =========================================
async function openStoryDetail(storyId) {
    setCurStoryId(storyId);
    currentStory = getStory(storyId);
    if (!currentStory) return;
    showScreen('story-detail-screen');
    await renderDetail();
}

async function loadChaptersData() {
    try {
        await storeLoadChapters(curStoryId());
    } catch (err) {
        console.error('loadChapters error:', err);
        showToast('Gagal memuat chapter', 'error');
    }
}

async function renderDetail() {
    const story = getStory(curStoryId());
    if (!story) { showScreen('dashboard-screen'); return; }
    currentStory = story;
    if (els.detailStoryTitle) els.detailStoryTitle.textContent = story.title || 'Tanpa Judul';
    if (els.detailStoryAuthor) {
        els.detailStoryAuthor.hidden = !story.author;
        els.detailStoryAuthor.textContent = story.author || '';
    }
    if (els.detailStoryCover) {
        if (story.cover) { els.detailStoryCover.src = story.cover; els.detailStoryCover.hidden = false; }
        else { els.detailStoryCover.hidden = true; els.detailStoryCover.removeAttribute('src'); }
    }
    if (els.detailStoryMeta) els.detailStoryMeta.textContent = `Terakhir diubah: ${fmtDate(story.updatedAt)} • Dibuat: ${fmtDate(story.createdAt)}`;
    if (els.detailStorySynopsis) els.detailStorySynopsis.textContent = story.synopsis || 'Belum ada sinopsis. Klik “Edit info” untuk menambahkannya.';
    if (els.storyStatusDropdown) els.storyStatusDropdown.value = story.status || 'Draft';
    if (els.detailStoryBadge) {
        els.detailStoryBadge.className = `badge ${badgeClass(story.status || 'Draft')}`;
        els.detailStoryBadge.textContent = story.status || 'Draft';
    }
    await loadChaptersData();
    renderChapters(currentChapters || []);
    updateDetailStats(currentChapters || []);
}

function renderChapters(chapters) {
    if (!els.chaptersContainer) return;
    els.chaptersContainer.innerHTML = '';
    if (!chapters.length) {
        els.chaptersContainer.innerHTML = `<div class="chapter-empty">Belum ada chapter. Klik "+ Bab Baru" untuk mulai!</div>`;
        return;
    }
    let num = 0;
    chapters.forEach((chapter, index) => {
        const kind = chapterKind(chapter);
        let badgeTxt;
        if (kind === 'about') badgeTxt = 'T';
        else if (kind === 'epilog') badgeTxt = 'E';
        else if (kind === 'prolog') badgeTxt = 'P';
        else { num++; badgeTxt = String(num); }
        const kindTag = kind === 'about' ? '<span class="kind-tag">Tentang Penulis</span>'
            : kind === 'epilog' ? '<span class="kind-tag">Epilog</span>'
            : kind === 'prolog' ? '<span class="kind-tag">Prolog</span>' : '';
        let cardTitle = String(chapter.title || '').trim();
        if (kind === 'about') cardTitle = 'Tentang Penulis';
        else if (!cardTitle) cardTitle = kind === 'chapter' ? `Bab ${num}` : (kind === 'epilog' ? 'Epilog' : 'Prolog');
        const wordCount = countWords(chapter.content || '');

        const card = document.createElement('div');
        card.className = 'chapter-card';
        card.setAttribute('data-id', chapter.id);
        card.innerHTML = `
            <div class="chapter-number">${badgeTxt}</div>
            <div class="chapter-main">
                <h4>${escapeHtml(cardTitle)}${kindTag}</h4>
                <span>${formatNumber(wordCount)} kata • ${esc(timeAgo(chapter.updatedAt))}</span>
            </div>
            <div class="chapter-ops">
                <button class="op-btn" data-op="up" title="Naikkan urutan" ${index === 0 ? 'disabled style="opacity:.35"' : ''}>↑</button>
                <button class="op-btn" data-op="down" title="Turunkan urutan" ${index === chapters.length - 1 ? 'disabled style="opacity:.35"' : ''}>↓</button>
                <button class="op-btn" data-op="del" title="Hapus chapter">🗑</button>
            </div>
        `;
        card.addEventListener('click', () => openEditor(chapter.id, chapter));
        const upBtn = card.querySelector('[data-op="up"]');
        if (upBtn) upBtn.addEventListener('click', (e) => { e.stopPropagation(); moveChapter(chapter.id, -1); });
        const downBtn = card.querySelector('[data-op="down"]');
        if (downBtn) downBtn.addEventListener('click', (e) => { e.stopPropagation(); moveChapter(chapter.id, 1); });
        const delBtn = card.querySelector('[data-op="del"]');
        if (delBtn) delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteChapterById(chapter.id); });
        els.chaptersContainer.appendChild(card);
    });
}

function updateDetailStats(chapters) {
    const totalChapters = (chapters || []).filter(c => chapterKind(c) !== 'about').length;
    const totalWords = (chapters || []).reduce((sum, c) => sum + (chapterKind(c) === 'about' ? 0 : countWords(c.content || '')), 0);
    const estRead = readMinutes(totalWords);
    if (els.detailTotalChapters) els.detailTotalChapters.textContent = totalChapters;
    if (els.detailTotalWords) els.detailTotalWords.textContent = formatNumber(totalWords);
    if (els.detailEstRead) els.detailEstRead.textContent = `${estRead}m`;
    const goal = Math.max(50, state.settings.goalWords || wordGoal || 500);
    if (els.detailGoalText) els.detailGoalText.textContent = `${formatNumber(totalWords)} / ${formatNumber(goal)} kata`;
    if (els.detailGoalFill) {
        const pct = Math.min(100, Math.round((totalWords / goal) * 100));
        els.detailGoalFill.style.width = pct + '%';
        els.detailGoalFill.classList.toggle('done', pct >= 100);
    }
}

async function syncStoryTotals(storyId) {
    if (storeMode === 'cloud') {
        try { await storeLoadChapters(storyId); } catch (e) {}
    }
    const chs = currentChapters || [];
    const totalWords = chs.reduce((sum, c) => sum + (chapterKind(c) === 'about' ? 0 : countWords(c.content || '')), 0);
    const chapterCount = chs.filter(c => chapterKind(c) !== 'about').length;
    const s = getStory(storyId);
    if (s) { s.totalWords = totalWords; s.chapterCount = chapterCount; }
    try { await storeUpdateStoryMeta(storyId, { totalWords, chapterCount }); } catch (e) { console.error('syncStoryTotals', e); }
}

async function moveChapter(cid, dir) {
    const arr = (currentChapters || []).slice();
    const i = arr.findIndex(c => c.id === cid);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) return;
    const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    currentChapters = arr;
    try {
        await storeReorderChapters(curStoryId(), arr.map(c => c.id));
    } catch (err) {
        console.error('moveChapter error:', err);
        showToast('Gagal mengubah urutan', 'error');
    }
    renderChapters(currentChapters);
}

async function deleteChapterById(cid) {
    const c = (currentChapters || []).find(x => x.id === cid);
    const ok = await askConfirm('Hapus chapter?', `"${(c && c.title) || 'Tanpa judul'}" akan dihapus permanen.`, 'Hapus');
    if (!ok) return;
    try {
        await storeDeleteChapter(curStoryId(), cid);
        await syncStoryTotals(curStoryId());
        showToast('Chapter dihapus', 'success');
        await renderDetail();
    } catch (err) {
        console.error('deleteChapterById error:', err);
        showToast('Gagal menghapus chapter', 'error');
    }
}

function openNewChapter() {
    pendingKind = 'chapter';
    openEditor(null, null);
}
function addSpecialChapter(kind) {
    const all = currentChapters || [];
    if (kind === 'about') {
        const existing = all.find(c => chapterKind(c) === 'about');
        if (existing) {
            showToast('Tentang Penulis sudah ada — dibuka di editor.', 'info');
            openEditor(existing.id, existing);
            return;
        }
        pendingKind = 'about';
        openEditor(null, { title: 'Tentang Penulis', kind: 'about', content: '' });
        return;
    }
    const epCount = all.filter(c => chapterKind(c) === 'epilog').length;
    pendingKind = 'epilog';
    openEditor(null, { title: epCount ? 'Epilog ' + (epCount + 1) : 'Epilog', kind: 'epilog', content: '' });
}

// =========================================
// EDITOR (kaya teks) + AUTOSAVE
// =========================================
function isFocusOpen() { return !!els.focusOverlay && !els.focusOverlay.classList.contains('hidden'); }
function readEditor() {
    const inFocus = isFocusOpen();
    const titleEl = inFocus ? els.focusChapterTitle : els.chapterTitle;
    const contentEl = inFocus ? els.focusChapterContent : els.chapterContent;
    return { title: titleEl ? titleEl.value : '', el: contentEl };
}
function syncBothEditors(html, title) {
    if (els.chapterContent) els.chapterContent.innerHTML = html || '';
    if (els.focusChapterContent) els.focusChapterContent.innerHTML = html || '';
    if (typeof title === 'string') {
        if (els.chapterTitle) els.chapterTitle.value = title;
        if (els.focusChapterTitle) els.focusChapterTitle.value = title;
    }
}
function setEditorSaveLabel(saving, text) {
    const el = els.editorSaveLabel;
    if (!el) return;
    el.classList.toggle('saving', !!saving);
    el.textContent = text || (saving ? 'Menyimpan…' : 'Tersimpan ✓');
}

function openEditor(chapterId, chapterData) {
    setCurChapterId(chapterId || null);
    isEditingChapter = !!chapterId;
    if (!chapterId) pendingKind = pendingKind || (chapterData && chapterData.kind) || 'chapter';
    else pendingKind = '';

    const story = getStory(curStoryId());
    if (els.editorTitle) els.editorTitle.textContent = (story && story.title) || currentStory?.title || 'Editor';
    const title = (chapterData && chapterData.title) || '';
    const html = contentToEditorHTML((chapterData && chapterData.content) || '');
    syncBothEditors(html, title);

    resetTimer();
    if (typeof paintEditorPrefs === 'function') paintEditorPrefs();
    if (typeof wlBiblePanelRefresh === 'function') wlBiblePanelRefresh();
    updateEditorStats();
    setEditorSaveLabel(false, 'Tersimpan');
    showScreen('editor-screen');
    setTimeout(function () { if (els.chapterContent) els.chapterContent.focus(); }, 80);
}

async function saveChapter(mode) {
    mode = mode || 'manual';
    const storyId = curStoryId();
    if (!storyId) return false;
    const { title, el } = readEditor();
    const content = el ? editorStoredHTML(el) : '';
    const cleanTitle = String(title || '').trim();

    if (!content.trim() && !cleanTitle) {
        if (mode === 'manual') showToast('Chapter kosong, tidak disimpan', 'info');
        if (mode === 'back') await refreshDetailAfterEditor();
        return false;
    }

    let kind = pendingKind || 'chapter';
    if (curChapterId()) {
        const existing = (currentChapters || []).find(c => c.id === curChapterId());
        if (existing) kind = chapterKind(existing);
    }
    const finalTitle = cleanTitle || (kind === 'about' ? 'Tentang Penulis' : kind === 'epilog' ? 'Epilog' : kind === 'prolog' ? 'Prolog' : 'Bab Baru');

    setEditorSaveLabel(true);
    try {
        const id = await storeSaveChapter(storyId, curChapterId(), {
            title: finalTitle,
            kind: kind === 'chapter' ? '' : kind,
            content: content
        });
        if (!curChapterId()) {
            setCurChapterId(id);
            isEditingChapter = true;
            pendingKind = '';
        }
        syncBothEditors(content, finalTitle);
        await syncStoryTotals(storyId);
        if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
        const stamp = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
        setTimeout(function () { setEditorSaveLabel(false, 'Tersimpan ✓ ' + stamp); }, 350);
        if (mode === 'manual') showToast('Chapter disimpan!', 'success');
        if (mode === 'back') await refreshDetailAfterEditor();
        return true;
    } catch (err) {
        console.error('saveChapter error:', err);
        setEditorSaveLabel(false, 'Gagal menyimpan');
        showToast('Gagal menyimpan', 'error');
        return false;
    }
}

async function refreshDetailAfterEditor() {
    await loadChaptersData();
    const s = getStory(curStoryId());
    if (s) currentStory = s;
    showScreen('story-detail-screen');
    renderChapters(currentChapters || []);
    updateDetailStats(currentChapters || []);
    if (s && els.detailStoryTitle) els.detailStoryTitle.textContent = s.title || 'Tanpa Judul';
}

function queueAutosave() {
    setEditorSaveLabel(true);
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(function () { saveChapter('auto'); }, 900);
}

function updateEditorStats() {
    const inFocus = isFocusOpen();
    const el = inFocus ? els.focusChapterContent : els.chapterContent;
    const text = el ? (editorPlainText(el) || '') : '';
    const words = countWords(text);
    const chars = text.length;
    const readTime = readMinutes(words);
    if (els.wordCount) els.wordCount.textContent = `${formatNumber(words)} kata`;
    if (els.charCount) els.charCount.textContent = `${formatNumber(chars)} karakter`;
    if (els.readTime) els.readTime.textContent = `${readTime}m baca`;
    if (els.focusWordCount) els.focusWordCount.textContent = `${formatNumber(words)} kata`;
    updateGoalProgress(words);
}

function updateGoalProgress(wordsOverride) {
    const words = typeof wordsOverride === 'number' ? wordsOverride
        : countWords(els.chapterContent ? (editorPlainText(els.chapterContent) || '') : '');
    const goal = Math.max(50, state.settings.goalWords || wordGoal || 500);
    const percent = Math.min((words / goal) * 100, 100);
    if (els.goalDisplay) els.goalDisplay.textContent = `Target: ${formatNumber(words)}/${formatNumber(goal)} kata (${Math.round(percent)}%)`;
    if (els.goalProgressFill) {
        els.goalProgressFill.style.width = `${percent}%`;
        els.goalProgressFill.classList.toggle('done', percent >= 100);
    }
}

// =========================================
// GOAL & TIMER
// =========================================
function updateTimerDisplay() {
    const mins = Math.floor(Math.max(0, timerSeconds) / 60);
    const secs = Math.max(0, timerSeconds) % 60;
    const timeStr = `${mins}:${secs.toString().padStart(2, '0')}`;
    if (els.btnTimerToggle) els.btnTimerToggle.textContent = timerRunning ? `⏸️ ${timeStr}` : `▶️ ${timeStr}`;
}
function stopTimer() {
    timerRunning = false;
    if (writingTimer) { clearInterval(writingTimer); writingTimer = null; }
    if (els.btnTimerToggle) els.btnTimerToggle.classList.remove('active');
    updateTimerDisplay();
}
function resetTimer() {
    stopTimer();
    timerSeconds = Math.max(60, (state.settings.timerMinutes || 25) * 60);
    updateTimerDisplay();
}
function beep() {
    try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        var ctx = new AC();
        var o = ctx.createOscillator(), g = ctx.createGain();
        o.connect(g); g.connect(ctx.destination);
        o.frequency.value = 880; o.type = 'sine';
        g.gain.setValueAtTime(0.001, ctx.currentTime);
        g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + 0.05);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.8);
        o.start(); o.stop(ctx.currentTime + 0.85);
    } catch (e) {}
}
function toggleTimer() {
    if (timerRunning) { stopTimer(); return; }
    if (timerSeconds <= 0) resetTimer();
    timerRunning = true;
    if (els.btnTimerToggle) els.btnTimerToggle.classList.add('active');
    updateTimerDisplay();
    writingTimer = setInterval(() => {
        timerSeconds--;
        updateTimerDisplay();
        if (timerSeconds <= 0) {
            stopTimer();
            showToast('⏰ Waktu habis! Istirahat dulu yuk.', 'info');
            beep();
            resetTimer();
        }
    }, 1000);
}

// =========================================
// FOCUS MODE
// =========================================
function enterFocus() {
    if (els.focusChapterTitle) els.focusChapterTitle.value = els.chapterTitle ? els.chapterTitle.value : '';
    if (els.focusChapterContent) els.focusChapterContent.innerHTML = els.chapterContent ? els.chapterContent.innerHTML : '';
    if (els.focusOverlay) els.focusOverlay.classList.remove('hidden');
    if (typeof paintEditorPrefs === 'function') paintEditorPrefs();
    updateEditorStats();
    setTimeout(function () {
        if (els.focusChapterContent) els.focusChapterContent.focus();
        if (typeof paintFormatButtons === 'function') paintFormatButtons();
    }, 60);
}
function exitFocus() {
    if (els.chapterTitle) els.chapterTitle.value = els.focusChapterTitle ? els.focusChapterTitle.value : '';
    if (els.chapterContent) els.chapterContent.innerHTML = els.focusChapterContent ? els.focusChapterContent.innerHTML : '';
    if (els.focusOverlay) els.focusOverlay.classList.add('hidden');
    queueAutosave();
    updateEditorStats();
}
function toggleFocusView() {
    if (isFocusOpen()) exitFocus(); else enterFocus();
}

  /* ---------- toolbar format (Bold/Miring/dll) ---------- */
  function focusOverlayOpen() {
    var fo = $('focus-overlay');
    return !!(fo && !fo.classList.contains('hidden'));
  }
  function activeEditorEl() {
    return focusOverlayOpen() ? $('focus-chapter-content') : $('chapter-content');
  }
  function caretBlockEl(ed) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    var n = sel.getRangeAt(0).startContainer;
    while (n && n !== ed && n.parentNode !== ed) n = n.parentNode;
    if (!n || n === ed) {
      // caret tepat di root editor
      var r = sel.getRangeAt(0);
      var first = ed.firstElementChild;
      if (r.startContainer === ed && first) return first;
      return null;
    }
    return n.nodeType === 1 ? n : null;
  }
  function toggleBlockFormat(ed, tag) {
    var blk = caretBlockEl(ed);
    var cur = blk ? blk.tagName : '';
    try { document.execCommand('formatBlock', false, cur === tag ? 'P' : tag); } catch (e) { /* abaikan */ }
  }
  function fireEditorInput(ed) {
    var ev;
    try { ev = new Event('input', { bubbles: true }); } catch (e) { ev = document.createEvent('Event'); ev.initEvent('input', true, false); }
    ed.dispatchEvent(ev);
  }
  function applyFormatCommand(cmd) {
    var ed = activeEditorEl();
    if (!ed) return;
    try { ed.focus(); } catch (e) {}
    try {
      if (cmd === 'heading') toggleBlockFormat(ed, 'H2');
      else if (cmd === 'quote') toggleBlockFormat(ed, 'BLOCKQUOTE');
      else if (cmd === 'alignLeft' || cmd === 'alignCenter' || cmd === 'alignJustify' || cmd === 'alignRight') {
        var clsMap = { alignLeft: 'align-left', alignCenter: 'align-center', alignJustify: 'align-justify', alignRight: 'align-right' };
        var ablk = caretBlockEl(ed);
        if (ablk) {
          ['align-left', 'align-center', 'align-justify', 'align-right'].forEach(function (c) { ablk.classList.remove(c); });
          ablk.classList.add(clsMap[cmd]);
        }
      }
      else if (cmd === 'clear') {
        document.execCommand('removeFormat', false, null);
        var blk = caretBlockEl(ed);
        if (blk && blk.tagName !== 'P' && blk.tagName !== 'LI') document.execCommand('formatBlock', false, 'P');
      } else if (cmd === 'scene') {
        var okScene = false;
        try {
          okScene = document.execCommand('insertParagraph', false, null);
          if (okScene) {
            document.execCommand('insertText', false, '* * *');
            var sb = caretBlockEl(ed);
            if (sb) { sb.classList.add('scene-break'); sb.textContent = '* * *'; }
            document.execCommand('insertParagraph', false, null);
          }
        } catch (e) { okScene = false; }
        if (!okScene) {
          if (!document.execCommand('insertHTML', false, '<p class="scene-break">* * *</p><p><br></p>')) {
            document.execCommand('insertText', false, '\n* * *\n');
          }
        }
      } else {
        document.execCommand(cmd, false, null);
      }
    } catch (e) { /* browser menolak, abaikan */ }
    paintFormatButtons();
    fireEditorInput(ed);
  }
  function paintFormatButtons() {
    var ed = activeEditorEl();
    if (!ed) return;
    var sel = window.getSelection();
    var inEd = sel && sel.rangeCount && ed.contains(sel.getRangeAt(0).startContainer);
    var blk = inEd ? caretBlockEl(ed) : null;
    var blkTag = blk ? blk.tagName : '';
    document.querySelectorAll('[data-cmd]').forEach(function (btn) {
      var cmd = btn.getAttribute('data-cmd');
      var on = false;
      if (inEd) {
        if (cmd === 'heading') on = (blkTag === 'H2' || blkTag === 'H3');
        else if (cmd === 'quote') on = (blkTag === 'BLOCKQUOTE');
        else if (cmd === 'alignLeft' || cmd === 'alignCenter' || cmd === 'alignJustify' || cmd === 'alignRight') {
          var want = { alignLeft: 'align-left', alignCenter: 'align-center', alignJustify: 'align-justify', alignRight: 'align-right' }[cmd];
          var hasAny = blk && /align-(left|center|justify|right)/.test(blk.className || '');
          if (cmd === 'alignJustify') on = !!(blk && (blk.classList.contains('align-justify') || (!hasAny && blkTag === 'P')));
          else on = !!(blk && blk.classList.contains(want));
        }
        else if (cmd === 'bold' || cmd === 'italic' || cmd === 'underline' || cmd === 'strikeThrough' || cmd === 'insertUnorderedList' || cmd === 'insertOrderedList') {
          try { on = !!document.queryCommandState(cmd); } catch (e) { on = false; }
        }
      }
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function paintEditorPrefs() {
    var s = state.settings;
    document.querySelectorAll('[data-pref]').forEach(function (ch) {
      var k = ch.getAttribute('data-pref');
      ch.setAttribute('aria-pressed', s[k] === false ? 'false' : 'true');
    });
    document.querySelectorAll('.rich-scope').forEach(function (el) {
      el.classList.toggle('indent-off', s.autoIndent === false);
      el.classList.toggle('gap-off', s.paragraphGap === false);
    });
  }
  function caretTextOffset(ed) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !ed.contains(sel.getRangeAt(0).startContainer)) return -1;
    var r = sel.getRangeAt(0).cloneRange();
    r.selectNodeContents(ed);
    r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
    return r.toString().length;
  }
  function restoreCaretByOffset(ed, off) {
    if (off < 0) return;
    var walker = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT, null);
    var node, left = off;
    while ((node = walker.nextNode())) {
      if (left <= node.nodeValue.length) {
        var r = document.createRange();
        var sel = window.getSelection();
        r.setStart(node, Math.max(0, left)); r.collapse(true);
        sel.removeAllRanges(); sel.addRange(r);
        return;
      }
      left -= node.nodeValue.length;
    }
    var r2 = document.createRange();
    r2.selectNodeContents(ed); r2.collapse(false);
    var sel2 = window.getSelection();
    sel2.removeAllRanges(); sel2.addRange(r2);
  }
  // Rapikan: teks lepas dibungkus <p>, DIV jadi P, blok kosong dibuang, hasil disanitasi.
  function normalizeRichEditor(ed) {
    if (!ed) return;
    var off = caretTextOffset(ed);
    var blocks = { P: 1, H2: 1, H3: 1, BLOCKQUOTE: 1, UL: 1, OL: 1 };
    var out = document.createDocumentFragment();
    var buf = [];
    function flush() {
      var hasText = buf.some(function (n) { return n.nodeType === 1 ? true : (n.nodeValue || '').trim() !== ''; });
      if (buf.length && hasText) {
        var p = document.createElement('p');
        buf.forEach(function (n) { p.appendChild(n); });
        if (p.textContent.trim()) out.appendChild(p);
      }
      buf = [];
    }
    Array.prototype.slice.call(ed.childNodes).forEach(function (n) {
      if (n.nodeType === 3) { buf.push(n); return; }
      if (n.nodeType !== 1) return;
      if (blocks[n.tagName]) { flush(); if (n.textContent.trim()) out.appendChild(n); return; }
      if (n.tagName === 'DIV') {
        flush();
        var p2 = document.createElement('p');
        while (n.firstChild) p2.appendChild(n.firstChild);
        if (p2.textContent.trim()) out.appendChild(p2);
        return;
      }
      buf.push(n);
    });
    flush();
    ed.innerHTML = '';
    ed.appendChild(out);
    ed.innerHTML = sanitizeRichHTML(ed.innerHTML);
    restoreCaretByOffset(ed, off);
  }
  function toggleParaIndent(ed, turnOn) {
    var blk = caretBlockEl(ed);
    if (!blk) {
      try { document.execCommand('insertText', false, turnOn ? '\t' : ''); } catch (e) {}
      return;
    }
    if (blk.tagName === 'P') blk.classList.toggle('para-indent', !!turnOn);
  }
  function bindEditorTools() {
    document.querySelectorAll('[data-cmd]').forEach(function (btn) {
      btn.addEventListener('mousedown', function (e) {
        e.preventDefault();
        btn.setAttribute('data-handled-at', String(Date.now()));
        applyFormatCommand(btn.getAttribute('data-cmd'));
      });
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        var at = parseInt(btn.getAttribute('data-handled-at') || '0', 10);
        if (Date.now() - at < 600) return;
        applyFormatCommand(btn.getAttribute('data-cmd'));
      });
    });
    document.querySelectorAll('[data-pref]').forEach(function (ch) {
      ch.addEventListener('click', function () {
        var k = ch.getAttribute('data-pref');
        state.settings[k] = state.settings[k] === false ? true : false;
        paintEditorPrefs(); persistSoon();
      });
    });
    var rap = $('btn-rapikan');
    if (rap) rap.addEventListener('click', function () {
      normalizeRichEditor(activeEditorEl());
      fireEditorInput(activeEditorEl());
      toast('Paragraf dirapikan', 'success');
    });
    [$('chapter-content'), $('focus-chapter-content')].forEach(function (ed) {
      if (!ed) return;
      ed.addEventListener('paste', function (e) {
        var cd = e.clipboardData || window.clipboardData;
        var t = cd ? cd.getData('text/plain') : '';
        if (!t) return;
        e.preventDefault();
        var html = null;
        // Tempelan HTML murni (bukan Markdown): sanitasi langsung. Tanda MD yang
        // kuat (** / ## / ```) berarti sumber Markdown — pakai parser MD.
        var mdSignals = (t.match(/\*\*|^\s*#{1,6}\s|```/gm) || []).length;
        if (mdSignals < 3 && looksLikeHTML(t) && /<(p|div|br|ul|ol|li|h[1-6]|blockquote|table)[\s>]/i.test(t)) {
          html = normalizeRichHTMLString(t);
        }
        if (!html) html = plainToRichHTML(t);
        try { document.execCommand('insertHTML', false, html); } catch (err) { /* abaikan */ }
        fireEditorInput(ed);
      });
      ed.addEventListener('keydown', function (e) {
        if (e.key === 'Tab') {
          e.preventDefault();
          toggleParaIndent(ed, !e.shiftKey);
          fireEditorInput(ed);
        }
      });
      ed.addEventListener('blur', function () {
        if (!ed.textContent.trim()) ed.innerHTML = '';
      });
      ed.addEventListener('keyup', paintFormatButtons);
      ed.addEventListener('mouseup', paintFormatButtons);
    });
    document.addEventListener('selectionchange', function () {
      var ed = activeEditorEl();
      var sel = window.getSelection();
      if (ed && sel && sel.rangeCount && ed.contains(sel.getRangeAt(0).startContainer)) paintFormatButtons();
    });
  }
// =========================================
// EXPORT TXT / MD / JSON (isi kaya teks -> teks polos/Markdown)
// =========================================
function openSheet() {
    if (els.editorSheet) els.editorSheet.classList.remove('hidden');
    if (els.editorSheetBackdrop) els.editorSheetBackdrop.classList.remove('hidden');
}
function closeSheet() {
    if (els.editorSheet) els.editorSheet.classList.add('hidden');
    if (els.editorSheetBackdrop) els.editorSheetBackdrop.classList.add('hidden');
}

function storyTXT(s) {
    let out = (s.title || 'Tanpa judul') + '\n';
    if (s.author) out += 'oleh ' + s.author + '\n';
    if (s.synopsis) out += '\n' + s.synopsis + '\n';
    out += '\n' + '─'.repeat(24) + '\n\n';
    const items = storyChapterItems(s);
    items.filter(it => it.kind !== 'about').forEach(it => {
        const head = it.kind === 'chapter' ? 'BAB ' + it.num + (cleanChapterTitle(it.c) ? ': ' + cleanChapterTitle(it.c) : '') : it.display.toUpperCase();
        out += head + '\n\n' + htmlContentToText(it.c.content || '') + '\n\n\n';
    });
    const abouts = items.filter(it => it.kind === 'about');
    if (abouts.length) {
        out += 'TENTANG PENULIS\n\n';
        if (s.author) out += s.author + '\n\n';
        abouts.forEach(it => { out += htmlContentToText(it.c.content || '') + '\n\n'; });
    } else if (String(s.bio || '').trim()) {
        out += 'TENTANG PENULIS\n\n' + (s.author ? s.author + '\n\n' : '') + String(s.bio).trim() + '\n';
    }
    return out;
}
function storyMD(s) {
    let out = '# ' + (s.title || 'Tanpa judul') + '\n\n';
    if (s.author) out += 'oleh ' + s.author + '\n\n';
    if (s.synopsis) out += '> ' + String(s.synopsis).replace(/\n+/g, ' ') + '\n\n';
    out += '---\n\n';
    const items = storyChapterItems(s);
    items.filter(it => it.kind !== 'about').forEach(it => {
        out += '## ' + it.display + '\n\n' + htmlContentToMD(it.c.content || '') + '\n\n';
    });
    const abouts = items.filter(it => it.kind === 'about');
    if (abouts.length) {
        out += '## Tentang Penulis\n\n';
        if (s.author) out += '**' + s.author + '**\n\n';
        abouts.forEach(it => { out += htmlContentToMD(it.c.content || '') + '\n\n'; });
    } else if (String(s.bio || '').trim()) {
        out += '## Tentang Penulis\n\n' + String(s.bio).trim() + '\n';
    }
    return out;
}

async function exportStory(format) {
    const s = getStory(curStoryId());
    if (!s) return;
    await loadChaptersData();
    const content = format === 'md' ? storyMD(s) : storyTXT(s);
    downloadFile(safeName(s.title || 'Cerita') + '.' + format, content, format === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8');
    showToast(`Cerita diekspor sebagai ${format.toUpperCase()}`, 'success');
}

function exportChapter(format) {
    const inFocus = isFocusOpen();
    const titleEl = inFocus ? els.focusChapterTitle : els.chapterTitle;
    const contentEl = inFocus ? els.focusChapterContent : els.chapterContent;
    const title = titleEl ? titleEl.value : 'Untitled';
    const rawHTML = contentEl ? contentEl.innerHTML : '';
    const text = htmlContentToText(rawHTML);
    const story = getStory(curStoryId());
    const base = safeName(title || 'chapter');
    if (format === 'json') {
        downloadFile(base + '.json', JSON.stringify({
            title: title, chapter: title, story: story ? story.title : '',
            content: text, words: countWords(text), exportedAt: new Date().toISOString()
        }, null, 2), 'application/json');
    } else if (format === 'md') {
        downloadFile(base + '.md', '# ' + (title || 'Tanpa judul') + '\n\n' + htmlContentToMD(rawHTML) + '\n', 'text/markdown;charset=utf-8');
    } else {
        downloadFile(base + '.txt', (title || '') + '\n\n' + text + '\n', 'text/plain;charset=utf-8');
    }
    showToast(`Chapter diekspor sebagai ${format.toUpperCase()}`, 'success');
    closeSheet();
}

async function deleteCurrentChapter() {
    const cid = curChapterId();
    if (!cid) { showToast('Chapter ini belum tersimpan', 'info'); closeSheet(); return; }
    const c = (currentChapters || []).find(x => x.id === cid);
    const ok = await askConfirm('Hapus chapter?', `"${(c && c.title) || 'Tanpa judul'}" akan dihapus permanen.`, 'Hapus');
    if (!ok) return;
    try {
        closeSheet();
        await storeDeleteChapter(curStoryId(), cid);
        setCurChapterId(null);
        isEditingChapter = false;
        pendingKind = 'chapter';
        await syncStoryTotals(curStoryId());
        showToast('Chapter dihapus', 'success');
        await refreshDetailAfterEditor();
    } catch (err) {
        console.error('deleteChapter error:', err);
        showToast('Gagal menghapus chapter', 'error');
    }
}

// =========================================
// STORY BIBLE
// =========================================
async function loadBibleEntries() {
    try {
        await storeLoadBible(curStoryId());
        renderBibleEntries();
    } catch (err) {
        console.error('loadBibleEntries error:', err);
        showToast('Gagal memuat Story Bible', 'error');
    }
}

function renderBibleEntries() {
    if (!els.bibleContainer) return;
    renderSidikGaya();
    document.querySelectorAll('.bible-filter').forEach(f =>
        f.classList.toggle('active', f.dataset.category === state.ui.bibleFilter));
    let filtered = bibleEntries || [];
    if (state.ui.bibleFilter !== 'all') filtered = filtered.filter(e => e.category === state.ui.bibleFilter);
    els.bibleContainer.innerHTML = '';
    if (!filtered.length) {
        els.bibleContainer.innerHTML = `
            <div class="empty-state">
                <div class="empty-art">📖</div>
                <h3>Belum ada catatan</h3>
                <p>Catat tokoh, tempat, atau aturan duniamu di sini.</p>
                <button class="btn-primary" id="btn-bible-empty-new" type="button">+ Tambah Entri</button>
            </div>
        `;
        const b = document.getElementById('btn-bible-empty-new');
        if (b) b.addEventListener('click', () => openBibleEditor(null));
        if (typeof wlBiblePanelRefresh === 'function') wlBiblePanelRefresh();
        return;
    }
    filtered.forEach(entry => {
        const card = document.createElement('div');
        card.className = 'bible-card';
        card.setAttribute('data-id', entry.id);
        card.innerHTML = `
            <div class="bible-card-top">
                <span class="badge-bible">${escapeHtml(entry.category || 'Lainnya')}</span>
                <div class="bible-ops">
                    <button class="op-btn" data-op="edit" title="Edit">✎</button>
                    <button class="op-btn" data-op="del" title="Hapus">🗑</button>
                </div>
            </div>
            <h4>${escapeHtml(entry.title || 'Tanpa Judul')}</h4>
            <p>${escapeHtml(entry.content || '')}</p>
        `;
        card.addEventListener('click', () => openBibleEditor(entry));
        card.querySelector('[data-op="edit"]').addEventListener('click', (e) => { e.stopPropagation(); openBibleEditor(entry); });
        card.querySelector('[data-op="del"]').addEventListener('click', (e) => { e.stopPropagation(); deleteBibleEntry(entry); });
        els.bibleContainer.appendChild(card);
    });
    if (typeof wlBiblePanelRefresh === 'function') wlBiblePanelRefresh();
}

function openBibleEditor(entry) {
    isEditingBible = !!entry;
    currentBibleId = entry ? entry.id : null;
    state.ui.bibleEditId = currentBibleId;
    if (els.bibleEditorTitle) els.bibleEditorTitle.textContent = entry ? 'Edit Entri' : 'Entri Baru';
    if (els.bibleCategory) els.bibleCategory.value = (entry && entry.category) || 'Karakter';
    if (els.bibleEntryTitle) els.bibleEntryTitle.value = (entry && entry.title) || '';
    if (els.bibleEntryContent) els.bibleEntryContent.value = (entry && entry.content) || '';
    showScreen('bible-editor-screen');
    setTimeout(function () { if (els.bibleEntryTitle) els.bibleEntryTitle.focus(); }, 60);
}

async function saveBibleEntry() {
    const title = els.bibleEntryTitle ? els.bibleEntryTitle.value.trim() : '';
    if (!title) { showToast('Judul entri wajib diisi', 'error'); return; }
    const data = {
        title: title,
        category: els.bibleCategory ? els.bibleCategory.value : 'Lainnya',
        content: els.bibleEntryContent ? els.bibleEntryContent.value : ''
    };
    try {
        await storeSaveBible(curStoryId(), isEditingBible ? currentBibleId : null, data);
        showToast('Entri Bible disimpan!', 'success');
        scheduleBackup();
        await loadBibleEntries();
        showScreen('bible-screen');
    } catch (err) {
        console.error('saveBible error:', err);
        showToast('Gagal menyimpan entri', 'error');
    }
}

async function deleteBibleEntry(entry) {
    const ok = await askConfirm('Hapus entri?', `Catatan "${entry.title || 'Tanpa judul'}" akan dihapus permanen.`, 'Hapus');
    if (!ok) return;
    try {
        await storeDeleteBible(curStoryId(), entry.id);
        showToast('Entri Bible dihapus', 'success');
        scheduleBackup();
        renderBibleEntries();
    } catch (err) {
        console.error('deleteBible error:', err);
        showToast('Gagal menghapus entri', 'error');
    }
}

// =========================================
// SIDIK GAYA BAHASA (statistik lokal, pola WriterLab)
// =========================================
const SIDIK_STOPWORDS = new Set(('yang dan di ke dari untuk dengan adalah itu ini tidak akan pada juga saya kamu dia mereka kita kami anda ia itu ini tersebut dalam sebagai oleh karena ketika saat telah sudah belum dapat bisa harus sangat lebih paling hanya saja pun lah kah si para agar supaya bila jika kalau namun tetapi tapi atau serta antara tentang seperti tanpa menjadi ada adalah were was the of a an to in on for and or but not').split(/\s+/));
function computeSidikGaya(chapters) {
    const texts = (chapters || [])
        .filter(c => chapterKind(c) !== 'about')
        .map(c => htmlContentToText(c.content || ''))
        .filter(t => t.trim());
    const full = texts.join('\n\n');
    const words = countWords(full);
    if (words < 50) {
        return `Baru ${formatNumber(words)} kata terbaca dari ${texts.length} bab cerita ini — belum cukup untuk sidik gaya. Tulis lebih panjang dulu, lalu buka kartu ini lagi.`;
    }
    const sentences = (full.match(/[^.!?…]+[.!?…]+/g) || []).map(s => s.trim()).filter(s => countWords(s) >= 1);
    const sentWords = sentences.map(s => countWords(s));
    const avgSent = sentences.length ? words / Math.max(1, sentences.length) : 0;
    const longPct = sentWords.length ? Math.round(100 * sentWords.filter(w => w > 25).length / sentWords.length) : 0;
    const paras = full.split(/\n{2,}/).map(p => p.trim()).filter(Boolean);
    const avgPara = paras.length ? words / paras.length : 0;
    const dialogParas = paras.filter(p => /^["“‘]/.test(p) || p.includes('“')).length;
    const dialogPct = paras.length ? Math.round(100 * dialogParas / paras.length) : 0;
    const per1000 = function (re) { const m = full.match(re); return m ? Math.round(10 * m.length / words) / 10 : 0; };
    const comma = per1000(/,/g), bang = per1000(/!/g), quest = per1000(/\?/g), ellipsis = per1000(/…|\.\.\./g);
    const tokens = (full.toLowerCase().match(/[a-zà-ÿ]{4,}/g) || []);
    const freq = {};
    tokens.forEach(w => { if (!SIDIK_STOPWORDS.has(w)) freq[w] = (freq[w] || 0) + 1; });
    const topWords = Object.keys(freq).sort((a, b) => freq[b] - freq[a]).slice(0, 10)
        .map(w => w + ' (' + freq[w] + ')').join(', ');
    const samples = texts.filter(t => t.length > 300).length;
    const lines = [
        `${formatNumber(words)} kata dari ${texts.length} bab (±${samples} bab cukup panjang sebagai sampel).`,
        `Kalimat: rata-rata ${avgSent.toFixed(1)} kata/kalimat; ${longPct}% kalimat panjang (>25 kata).`,
        `Paragraf: rata-rata ${avgPara.toFixed(1)} kata/paragraf; ±${dialogPct}% paragraf dialog.`,
        `Per 1.000 kata: koma ${comma}, tanda seru ${bang}, tanda tanya ${quest}, elipsis ${ellipsis}.`,
        topWords ? `Kata isi tersering: ${topWords}.` : ''
    ];
    return lines.filter(Boolean).join('\n');
}
function renderSidikGaya() {
    const el = $('sidik-gaya-isi');
    if (!el) return;
    const stats = computeSidikGaya(currentChapters || []);
    try {
        const raw = localStorage.getItem('nlStyleFingerprint_v1');
        const fp = raw ? JSON.parse(raw) : null;
        if (fp && String(fp.profile || '').trim()) {
            const when = fp.updatedAt ? new Date(fp.updatedAt).toLocaleString('id-ID') : '-';
            el.textContent = 'Diperbarui ' + when + ' • ' + ((fp.sources || []).length) + ' teks sumber\n\n'
                + String(fp.profile).slice(0, 1400)
                + '\n\n— Statistik lokal cerita ini —\n' + stats;
            return;
        }
    } catch (e) {}
    el.textContent = stats + '\n\nDihitung otomatis di perangkat ini dari bab cerita ini (pola sidik gaya WriterLab).';
}

// =========================================
// PANEL STORY BIBLE DI EDITOR (pola WriterLab)
// =========================================
let wlBiblePanelSelId = null;
function wlBiblePanelEntries() {
    return (bibleEntries || []).slice().sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
}
function wlBiblePanelRefresh() {
    const sel = $('wl-bible-panel-select');
    const det = $('wl-bible-panel-detail');
    if (!sel || !det) return;
    const list = wlBiblePanelEntries();
    const cats = ['Karakter', 'Lokasi', 'World-Building', 'Lainnya'];
    const extra = [];
    list.forEach(function (b) { if (cats.indexOf(b.category) < 0 && extra.indexOf(b.category) < 0) extra.push(b.category); });
    sel.innerHTML = '';
    if (!list.length) {
        const o0 = document.createElement('option'); o0.value = ''; o0.textContent = 'Belum ada entri'; sel.appendChild(o0);
        det.innerHTML = '<p class="wl-bp-empty">Story cerita ini belum punya entri bible.<br>Buat lewat <strong>Buka Story Bible penuh</strong> di bawah.</p>';
        wlBiblePanelSelId = null;
        return;
    }
    cats.concat(extra).forEach(function (cat) {
        const inCat = list.filter(function (b) { return b.category === cat; });
        if (!inCat.length) return;
        const g = document.createElement('optgroup'); g.label = cat;
        inCat.forEach(function (b) {
            const o = document.createElement('option'); o.value = b.id; o.textContent = b.title || 'Tanpa judul'; g.appendChild(o);
        });
        sel.appendChild(g);
    });
    const has = list.some(function (b) { return b.id === wlBiblePanelSelId; });
    if (!has) wlBiblePanelSelId = list[0].id;
    sel.value = wlBiblePanelSelId;
    wlBiblePanelShow(wlBiblePanelSelId);
}
function wlBiblePanelShow(bid) {
    const det = $('wl-bible-panel-detail'); if (!det) return;
    const list = wlBiblePanelEntries();
    let b = null;
    for (let i = 0; i < list.length; i++) if (list[i].id === bid) b = list[i];
    if (!b) { det.innerHTML = '<p class="wl-bp-empty">Pilih entri di dropdown atas.</p>'; return; }
    const when = b.updatedAt ? '<div class="wl-bp-when">Diperbarui ' + esc(new Date(b.updatedAt).toLocaleString('id-ID')) + '</div>' : '';
    det.innerHTML = '<span class="badge-bible">' + esc(b.category || 'Lainnya') + '</span><h4>' + esc(b.title || 'Tanpa judul') + '</h4><p>' + esc(b.content || '(deskripsi kosong)') + '</p>' + when;
}
function wlBiblePanelToggle(force) {
    const p = els.biblePanel; if (!p) return;
    const open = typeof force === 'boolean' ? force : p.classList.contains('hidden');
    p.classList.toggle('hidden', !open);
    [els.btnEditorBible, els.btnFocusBible].forEach(function (bt) { if (bt) bt.setAttribute('aria-pressed', open ? 'true' : 'false'); });
    if (open) wlBiblePanelRefresh();
}
function wlBiblePanelInsert() {
    const list = wlBiblePanelEntries();
    let b = null;
    for (let i = 0; i < list.length; i++) if (list[i].id === wlBiblePanelSelId) b = list[i];
    if (!b) { toast('Pilih entri dulu', 'error'); return; }
    const ed = (typeof activeEditorEl === 'function') ? activeEditorEl() : (isFocusOpen() ? els.focusChapterContent : els.chapterContent);
    if (!ed) return;
    const title = b.title || 'Tanpa judul';
    const bodyHtml = esc(b.content || '').replace(/\n+/g, '<br>');
    const html = '<p><strong>[Catatan Bible: ' + esc(title) + ']</strong></p><p>' + bodyHtml + '</p>';
    let done = false;
    try {
        ed.focus();
        const selRef = window.getSelection();
        if (selRef && selRef.rangeCount && ed.contains(selRef.anchorNode)) {
            done = document.execCommand('insertHTML', false, html);
        }
    } catch (e) {}
    if (!done) {
        const wrap = document.createElement('div');
        wrap.innerHTML = html;
        while (wrap.firstChild) ed.appendChild(wrap.firstChild);
        try { ed.focus(); } catch (e) {}
    }
    if (typeof fireEditorInput === 'function') fireEditorInput(ed);
    toast('Entri “' + title + '” disisipkan ke chapter', 'success');
}

  /* ---------- lab deskripsi: deskripsi jualan Lynk.id + Blogger ---------- */
  var promoMode = 'lynk';
  var PROMO_DEFAULT_BENEFITS = [
    '1 file ebook digital format PDF.',
    'Bisa dibaca melalui HP, tablet, atau komputer.',
    'Praktis dibawa dan dibaca kapan saja.',
    'Pembelianmu turut mendukung karya independen Pustaka Sahawn.'
  ].join('\n');
  var PROMO_DEFAULT_PREVIEW = 'https://pustakasahawn.blogspot.com/';
  var PROMO_DEFAULT_PRODUCT = 'https://lynk.id/shawnn';
  function promoSafeUrl(v) {
    var raw = String(v || '').trim();
    if (!raw) return '';
    try {
      var parsed = new URL(raw);
      return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : '';
    } catch (e) { return ''; }
  }
  function promoFmtNum(n) { return Number(n || 0).toLocaleString('id-ID'); }
  function promoAutoChapters(s) {
    return storyChapterItems(s).filter(function (it) { return it.kind !== 'about'; });
  }
  function promoAutoChapterTitles(s) {
    return promoAutoChapters(s).map(function (it) {
      return it.kind === 'chapter' ? (cleanChapterTitle(it.c) || it.display) : it.display;
    });
  }
  function promoEstimatePages(s) {
    var w = storyWords(s);
    return w > 0 ? String(Math.max(1, Math.round(w / 220))) : '';
  }
  function sanitizePromo(raw) {
    var p = (raw && typeof raw === 'object') ? raw : {};
    return {
      subtitle: String(p.subtitle || '').slice(0, 200),
      previewUrl: String(p.previewUrl || '').slice(0, 500),
      productUrl: String(p.productUrl || '').slice(0, 500),
      benefits: String(p.benefits || '').slice(0, 2000),
      chapterMode: p.chapterMode === 'list' ? 'list' : 'count',
      pages: String(p.pages || '').replace(/[^\d]/g, '').slice(0, 7),
      chapterList: String(p.chapterList || '').slice(0, 4000)
    };
  }
  function promoSettingsOf(s) {
    var p = (s && s.promo && typeof s.promo === 'object') ? s.promo : {};
    return {
      subtitle: typeof p.subtitle === 'string' ? p.subtitle : '',
      previewUrl: ('previewUrl' in p) ? String(p.previewUrl || '') : PROMO_DEFAULT_PREVIEW,
      productUrl: ('productUrl' in p) ? String(p.productUrl || '') : PROMO_DEFAULT_PRODUCT,
      benefits: ('benefits' in p) ? String(p.benefits || '') : PROMO_DEFAULT_BENEFITS,
      chapterMode: p.chapterMode === 'list' ? 'list' : 'count',
      pages: typeof p.pages === 'string' ? p.pages : '',
      chapterList: typeof p.chapterList === 'string' ? p.chapterList : ''
    };
  }
  function promoCollectSettings() {
    return {
      subtitle: $('promo-subtitle').value.trim().slice(0, 200),
      previewUrl: $('promo-preview-url').value.trim().slice(0, 500),
      productUrl: $('promo-product-url').value.trim().slice(0, 500),
      benefits: $('promo-benefits').value.slice(0, 2000),
      chapterMode: $('promo-chapter-mode').value === 'list' ? 'list' : 'count',
      pages: $('promo-pages').value.replace(/[^\d]/g, '').slice(0, 7),
      chapterList: $('promo-chapter-list').value.slice(0, 4000)
    };
  }
  function promoTouch() {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    s.promo = promoCollectSettings();
    persistSoon();
  }
  function promoFillForm(s) {
    var p = promoSettingsOf(s);
    $('promo-story-title').textContent = s.title || 'Tanpa judul';
    $('promo-title').value = s.title || '';
    $('promo-subtitle').value = p.subtitle;
    $('promo-preview-url').value = p.previewUrl;
    $('promo-product-url').value = p.productUrl;
    $('promo-description').value = s.synopsis || '';
    $('promo-pages').value = p.pages || promoEstimatePages(s);
    $('promo-words-auto').textContent = promoFmtNum(storyWords(s)) + ' kata';
    var items = promoAutoChapters(s);
    $('promo-chapters-auto').textContent = items.length + ' bab';
    $('promo-chapter-mode').value = p.chapterMode;
    $('promo-chapter-list').value = p.chapterList || promoAutoChapterTitles(s).join('\n');
    $('promo-benefits').value = p.benefits;
  }
  function getPromoData() {
    var s = getStory(state.ui.currentStoryId);
    function lines(el) {
      return el.value.split('\n').map(function (x) {
        return x.replace(/^\s*(?:[-•*]|\d+[.)])\s*/, '').trim();
      }).filter(Boolean);
    }
    return {
      title: $('promo-title').value.trim() || 'Judul Ebook Kamu',
      subtitle: $('promo-subtitle').value.trim(),
      previewUrl: promoSafeUrl($('promo-preview-url').value),
      rawPreviewUrl: $('promo-preview-url').value.trim(),
      productUrl: promoSafeUrl($('promo-product-url').value),
      rawProductUrl: $('promo-product-url').value.trim(),
      description: $('promo-description').value.trim(),
      pages: $('promo-pages').value.trim(),
      words: promoFmtNum(s ? storyWords(s) : 0),
      autoChapters: s ? promoAutoChapters(s).length : 0,
      chapterMode: $('promo-chapter-mode').value,
      chapterList: lines($('promo-chapter-list')),
      benefits: lines($('promo-benefits'))
    };
  }
  function promoChapterTotal(d) { return d.chapterMode === 'list' ? d.chapterList.length : d.autoChapters; }
  function promoParagraphs(value, color) {
    color = color || '#39322d';
    return String(value || '').trim().split(/\n\s*\n/).map(function (x) { return x.trim(); }).filter(Boolean)
      .map(function (x) { return '<p style="margin:0 0 13px 0;font-size:14px;line-height:1.72;color:' + color + ';">' + esc(x).replace(/\n/g, '<br>') + '</p>'; }).join('\n');
  }
  function promoStatCards(d, dark) {
    var stats = [];
    if (d.pages) stats.push(['HALAMAN', esc(d.pages), 'hlm']);
    if (d.words && d.words !== '0') stats.push(['JUMLAH KATA', esc(d.words), 'kata']);
    var total = promoChapterTotal(d);
    if (total) stats.push(['JUMLAH BAB', esc(total), 'bab']);
    if (!stats.length) return '';
    var bg = dark ? '#342d28' : '#f4f0e9';
    var label = dark ? '#c4b5a7' : '#8b7b6d';
    var value = dark ? '#fff7ed' : '#2d2824';
    return '<div style="margin:18px 0 4px 0;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' + stats.map(function (x) {
      return '<td width="' + (100 / stats.length) + '%" valign="top" style="padding:0 7px 7px 0;"><div style="padding:12px 10px;background:' + bg + ';border-left:3px solid #f05a24;"><div style="font-size:9px;letter-spacing:.12em;font-weight:800;color:' + label + ';">' + x[0] + '</div><div style="font-size:16px;font-weight:900;color:' + value + ';margin-top:3px;">' + x[1] + ' ' + x[2] + '</div></div></td>';
    }).join('') + '</tr></table></div>';
  }
  function promoChapterBlock(d, dark) {
    if (d.chapterMode !== 'list' || !d.chapterList.length) return '';
    var bg = dark ? '#302a25' : '#fbf8f3';
    var color = dark ? '#eee3d8' : '#39322d';
    var border = dark ? '#51443a' : '#e8dfd5';
    var heading = dark ? '#f0c83e' : '#9a4a25';
    return '<div style="margin-top:17px;"><div style="font-size:11px;font-weight:900;letter-spacing:.13em;color:' + heading + ';margin-bottom:9px;">DAFTAR BAB</div><ol style="margin:0;padding:13px 16px 13px 34px;border:1px solid ' + border + ';background:' + bg + ';color:' + color + ';font-size:13px;line-height:1.7;">' + d.chapterList.map(function (ch) { return '<li style="padding:2px 0;">' + esc(ch) + '</li>'; }).join('') + '</ol></div>';
  }
  function promoBenefitsBlock(d, dark) {
    if (!d.benefits.length) return '';
    var bg = dark ? '#302a25' : '#fbf8f3';
    var color = dark ? '#eee3d8' : '#39322d';
    var border = dark ? '#51443a' : '#e8dfd5';
    var heading = dark ? '#f0c83e' : '#9a4a25';
    return '<div style="margin-top:21px;"><div style="font-size:11px;font-weight:900;letter-spacing:.13em;color:' + heading + ';margin-bottom:9px;">YANG KAMU DAPATKAN</div><div style="border:1px solid ' + border + ';background:' + bg + ';padding:13px 14px;">' + d.benefits.map(function (b) { return '<div style="margin:0 0 8px 0;font-size:13px;line-height:1.55;color:' + color + ';"><span style="color:#ed5a24;font-weight:900;padding-right:7px;">✓</span>' + esc(b) + '</div>'; }).join('') + '</div></div>';
  }
  function makePromoLynkHtml(d) {
    var title = esc(d.title);
    var subtitle = d.subtitle ? '<div style="display:inline-block;margin-top:10px;padding:5px 9px;background:#49372c;color:#f4cf48;font-size:11px;font-weight:700;letter-spacing:.04em;">' + esc(d.subtitle) + '</div>' : '';
    var preview = d.previewUrl ? '<div style="margin-top:20px;padding:15px;background:#292522;text-align:center;"><div style="font-size:10px;letter-spacing:.16em;color:#f1c940;font-weight:800;margin-bottom:6px;">SEBELUM MEMBELI</div><div style="font-size:13px;color:#f7f0e8;margin-bottom:11px;">Intip cuplikan ceritanya terlebih dahulu.</div><a href="' + esc(d.previewUrl) + '" style="display:inline-block;padding:10px 16px;background:#f05a24;color:#211d1a;text-decoration:none;font-size:12px;font-weight:900;letter-spacing:.04em;">BACA PREVIEW &nbsp;›</a></div>' : '';
    return '<div style="width:100%;max-width:680px;margin:0 auto;font-family:Arial,Helvetica,sans-serif;color:#292522;line-height:1.6;">\n' +
      '<div style="padding:22px 20px;background:#292522;border-bottom:5px solid #f05a24;">\n' +
      '<div style="font-size:10px;font-weight:900;letter-spacing:.2em;color:#aab1b5;">PUSTAKA SAHAWN™ &nbsp; / &nbsp; EBOOK DIGITAL</div>\n' +
      '<div style="margin-top:10px;font-size:25px;line-height:1.18;font-weight:900;color:#fff;">' + title + '</div>\n' + subtitle + '\n' +
      '<div style="margin-top:13px;font-size:11px;letter-spacing:.08em;color:#efc83d;font-weight:800;">CERITA PILIHAN • FORMAT PDF</div>\n' +
      '</div>\n' +
      '<div style="padding:19px 18px 20px;background:#ffffff;">\n' +
      '<div style="font-size:11px;font-weight:900;letter-spacing:.14em;color:#ed5a24;margin-bottom:10px;">SINOPSIS CERITA</div>\n' +
      (promoParagraphs(d.description) || '<p style="margin:0 0 13px 0;font-size:14px;line-height:1.72;color:#81776f;">Sinopsis cerita akan tampil di bagian ini.</p>') + '\n' +
      promoStatCards(d, false) + '\n' + promoChapterBlock(d, false) + '\n' + promoBenefitsBlock(d, false) + '\n' + preview + '\n' +
      '<div style="margin-top:20px;padding-top:12px;border-top:1px solid #e8dfd5;text-align:center;font-size:10px;letter-spacing:.12em;color:#8b8178;font-weight:800;">PUSTAKA SAHAWN™ &nbsp; • &nbsp; THANK YOU FOR READING</div>\n' +
      '</div>\n</div>';
  }
  function promoBloggerParagraphs(value) {
    return String(value || '').trim().split(/\n\s*\n/).map(function (x) { return x.trim(); }).filter(Boolean)
      .map(function (x) { return '<p>' + esc(x).replace(/\n/g, '<br>') + '</p>'; }).join('\n');
  }
  function promoBloggerStats(d) {
    var stats = [];
    if (d.pages) stats.push(['HALAMAN', esc(d.pages), 'hlm']);
    if (d.words && d.words !== '0') stats.push(['JUMLAH KATA', esc(d.words), 'kata']);
    var total = promoChapterTotal(d);
    if (total) stats.push(['JUMLAH BAB', esc(total), 'bab']);
    if (!stats.length) return '';
    return '<div class="ps-product-stats" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:10px;margin:24px 0;">' +
      stats.map(function (x) {
        return '<div style="min-width:0;padding:14px 13px;background:var(--bg-tertiary);border:1px solid var(--border-light);border-left:3px solid var(--accent-primary);border-radius:var(--radius-md);"><div style="font-family:var(--font-ui);font-size:9px;letter-spacing:.12em;font-weight:800;color:var(--text-muted);">' + x[0] + '</div><div style="font-family:var(--font-ui);font-size:17px;font-weight:800;color:var(--text-primary);margin-top:4px;">' + x[1] + ' <span style="font-size:11px;font-weight:500;color:var(--text-secondary);">' + x[2] + '</span></div></div>';
      }).join('') + '</div>';
  }
  function promoBloggerChapterBlock(d) {
    if (d.chapterMode !== 'list' || !d.chapterList.length) return '';
    return '<div id="chapter-list-container">' + d.chapterList.map(function (ch, i) {
      return '<div class="chapter-item"><span class="chapter-number">' + String(i + 1).padStart(2, '0') + '. ' + esc(ch) + '</span></div>';
    }).join('') + '</div>';
  }
  function promoBloggerBenefitsBlock(d) {
    if (!d.benefits.length) return '';
    return '<section class="ps-product-benefits" style="margin-top:26px;padding:18px 20px;background:var(--bg-card);border:1px solid var(--border-light);border-radius:var(--radius-lg);box-shadow:var(--shadow-sm);">' +
      '<h3 class="ps-product-section-title" style="font-family:var(--font-ui);font-size:var(--text-sm);font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--accent-primary);margin:0 0 13px;">Yang Kamu Dapatkan</h3>' +
      '<ul style="list-style:none;margin:0;padding:0;display:grid;gap:10px;">' + d.benefits.map(function (b) {
        return '<li style="display:flex;align-items:flex-start;gap:10px;font-family:var(--font-ui);font-size:var(--text-sm);line-height:1.65;color:var(--text-secondary);"><span style="flex:0 0 auto;color:var(--accent-primary);font-weight:900;">✓</span><span>' + esc(b) + '</span></li>';
      }).join('') + '</ul></section>';
  }
  function makePromoBloggerHtml(d) {
    var title = esc(d.title);
    var subtitle = d.subtitle ? '<div style="display:inline-flex;align-items:center;justify-content:center;margin:0 auto 10px;padding:6px 12px;border:1px solid var(--border-light);border-radius:100px;background:var(--accent-light);color:var(--accent-primary);font-family:var(--font-ui);font-size:var(--text-xs);font-weight:700;letter-spacing:.03em;">' + esc(d.subtitle) + '</div>' : '';
    var buyButton = d.productUrl
      ? '<a class="btn-beli-pdf" href="' + esc(d.productUrl) + '" target="_blank" rel="noopener noreferrer">BELI EBOOK DI LYNK.ID &nbsp;›</a>'
      : '<span class="btn-beli-pdf" style="opacity:.65;cursor:default;">TAMBAHKAN LINK PRODUK LYNK.ID</span>';
    var synopsis = promoBloggerParagraphs(d.description) || '<p>Sinopsis cerita akan tampil di bagian ini.</p>';
    return '<!-- PUSTAKA SAHAWN | Tempel isi ini pada editor postingan Blogger dalam mode HTML. -->\n' +
      '<div class="ps-product-description" style="max-width:100%;margin:0 auto;color:var(--text-primary);font-family:var(--font-ui);">\n' +
      '  <header class="chapter-header ps-product-header">\n' +
      '    <div class="chapter-novel-title">PUSTAKA SAHAWN™ · EBOOK DIGITAL</div>\n' +
      '    <h2 class="chapter-title">' + title + '</h2>\n' +
      (subtitle ? '    ' + subtitle + '\n' : '') +
      '    <div class="chapter-meta-info"><span>📘 Format PDF</span><span>Digital Publication</span></div>\n' +
      '  </header>\n' +
      '  <section class="ps-product-synopsis-section">\n' +
      '    <h3 class="ps-product-section-title" style="font-family:var(--font-ui);font-size:var(--text-sm);font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:var(--accent-primary);margin:0 0 12px;">Tentang Cerita</h3>\n' +
      '    <div class="reading-content ps-product-synopsis">\n' + synopsis + '\n' +
      '    </div>\n' +
      '  </section>\n' +
      promoBloggerStats(d) + '\n' +
      promoBloggerChapterBlock(d) + '\n' +
      promoBloggerBenefitsBlock(d) + '\n' +
      '  <section class="ps-product-cta" style="margin-top:30px;padding:24px 18px;background:var(--bg-tertiary);border:1px solid var(--border-color);border-radius:var(--radius-lg);text-align:center;">\n' +
      '    <div style="font-family:var(--font-ui);font-size:var(--text-xs);color:var(--accent-primary);font-weight:800;letter-spacing:.14em;margin-bottom:8px;">SIAP MEMBACA?</div>\n' +
      '    <p style="font-family:var(--font-ui);font-size:var(--text-sm);line-height:1.7;color:var(--text-secondary);margin:0 0 15px;">Dapatkan versi lengkapnya melalui halaman produk resmi Pustaka Sahawn.</p>\n' +
      '    ' + buyButton + '\n' +
      '  </section>\n' +
      '  <div class="ps-product-signoff" style="margin-top:25px;padding-top:14px;border-top:1px solid var(--border-light);text-align:center;font-family:var(--font-ui);font-size:10px;font-weight:700;letter-spacing:.12em;color:var(--text-muted);">PUSTAKA SAHAWN™ &nbsp; · &nbsp; STORIES FOR YOUR IMAGINATION</div>\n' +
      '</div>';
  }
  function makePromoText(d) {
    var lines = ['PUSTAKA SAHAWN™ | EBOOK DIGITAL', '', d.title, d.subtitle, '', 'SINOPSIS CERITA', d.description, ''];
    var chapterTotal = promoChapterTotal(d);
    if (d.pages || (d.words && d.words !== '0') || chapterTotal) {
      lines.push('DETAIL EBOOK');
      if (d.pages) lines.push('Jumlah halaman: ' + d.pages);
      if (d.words && d.words !== '0') lines.push('Jumlah kata: ' + d.words);
      if (chapterTotal) lines.push('Jumlah bab: ' + chapterTotal);
      lines.push('');
    }
    if (d.chapterMode === 'list' && d.chapterList.length) {
      lines.push('DAFTAR BAB');
      d.chapterList.forEach(function (chapter, i) { lines.push((i + 1) + '. ' + chapter); });
      lines.push('');
    }
    if (d.benefits.length) { lines.push('YANG KAMU DAPATKAN'); d.benefits.forEach(function (b) { lines.push('✓ ' + b); }); lines.push(''); }
    if (d.previewUrl) lines.push('Baca preview cerita: ' + d.previewUrl);
    if (d.productUrl) lines.push('Beli ebook di Lynk.id: ' + d.productUrl);
    return lines.filter(function (line, i) { return !(line === '' && lines[i - 1] === ''); }).join('\n').trim();
  }
  function renderPromo() {
    var pv = $('promo-preview');
    if (!pv) return;
    var d = getPromoData();
    var html = promoMode === 'blogger' ? makePromoBloggerHtml(d) : makePromoLynkHtml(d);
    pv.className = promoMode === 'blogger' ? 'promo-blogger' : '';
    pv.innerHTML = html;
    $('promo-output').value = promoMode === 'text' ? makePromoText(d) : html;
    $('promo-copy').textContent = promoMode === 'text' ? 'Salin teks biasa' : (promoMode === 'blogger' ? 'Salin HTML Blogger' : 'Salin HTML Lynk.id');
    document.querySelectorAll('.promo-tab').forEach(function (t) { t.classList.toggle('active', t.dataset.mode === promoMode); });
    $('promo-chapter-count-field').hidden = d.chapterMode !== 'count';
    $('promo-chapter-list-field').hidden = d.chapterMode !== 'list';
    var status = '';
    if (d.rawPreviewUrl && !d.previewUrl) status = 'Link preview belum valid. Gunakan URL lengkap yang diawali http:// atau https://.';
    if (d.rawProductUrl && !d.productUrl) status = 'Link produk Lynk.id belum valid. Gunakan URL lengkap yang diawali http:// atau https://.';
    if (promoMode === 'blogger' && !d.productUrl) status = 'Isi Link produk Lynk.id agar tombol BELI EBOOK di Blogger menuju produk yang benar.';
    $('promo-form-status').textContent = status;
    $('promo-output-hint').textContent = promoMode === 'lynk'
      ? 'HTML deskripsi produk Lynk.id. Memakai link preview cerita jika diisi — tempel di editor deskripsi produk.'
      : (promoMode === 'blogger'
        ? 'HTML isi postingan Blogger memakai komponen template Pustaka Sahawn. Tempel di editor postingan dalam mode HTML.'
        : 'Versi teks biasa sebagai cadangan bila editor tidak merender HTML.');
  }
  // openPromoLab versi InkFlow didefinisikan di bagian akhir berkas (tanpa hash-router).
  function copyPromoOutput() {
    var out = $('promo-output');
    var statusEl = $('promo-copy-status');
    function done() {
      statusEl.textContent = 'Tersalin!';
      toast('Hasil disalin — tempel di Lynk.id atau Blogger.', 'success');
      setTimeout(function () { statusEl.textContent = ''; }, 2600);
    }
    function fail() {
      out.focus(); out.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      if (ok) done();
      else statusEl.textContent = 'Gagal menyalin otomatis. Pilih semua teks lalu salin manual.';
    }
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(out.value).then(done, fail);
    else fail();
  }
  /* ---------- edit info cerita + cover + penulis ---------- */
  var pendingCover = null; // {kind:'file',file} | {kind:'data',dataUrl} | {kind:'url',url} | {kind:'remove'}
  var pendingCoverObjUrl = null;
  function coverStatus(msg) { var el = $('cover-status'); if (el) el.textContent = msg || ''; }
  function coverEffectiveUrl(s) {
    if (!pendingCover) return (s && s.cover) || '';
    if (pendingCover.kind === 'remove') return '';
    if (pendingCover.kind === 'url') return pendingCover.url || '';
    if (pendingCover.kind === 'data') return pendingCover.dataUrl || '';
    if (pendingCover.kind === 'file') {
      if (!pendingCoverObjUrl) { try { pendingCoverObjUrl = URL.createObjectURL(pendingCover.file); } catch (e) { pendingCoverObjUrl = ''; } }
      return pendingCoverObjUrl || '';
    }
    return '';
  }
  function clearPendingCover() {
    pendingCover = null;
    if (pendingCoverObjUrl) { try { URL.revokeObjectURL(pendingCoverObjUrl); } catch (e) {} pendingCoverObjUrl = null; }
  }
  function paintCoverBox(s) {
    var url = coverEffectiveUrl(s);
    var img = $('edit-cover-preview');
    var empty = $('edit-cover-empty');
    var rm = $('btn-cover-remove');
    if (img) { if (url) { img.src = url; img.hidden = false; } else { img.hidden = true; img.removeAttribute('src'); } }
    if (empty) empty.hidden = !!url;
    if (rm) rm.hidden = !url;
  }
  function setCoverBusy(busy) {
    [$('btn-cover-upload'), $('btn-cover-generate')].forEach(function (b) { if (b) b.disabled = !!busy; });
  }
  function uploadCoverBlob(blob) {
    var up = pluginObj('uploadPlugin');
    if (!up) return compressImageBlob(blob);
    return Promise.resolve(up(blob)).then(function (res) {
      if (!res || res.error || !res.url) throw new Error((res && res.error) || 'unggah gagal');
      return res.url;
    });
  }
  function openEditStory() {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    clearPendingCover();
    $('edit-story-title').value = s.title || '';
    $('edit-story-author').value = s.author || '';
    $('edit-story-synopsis').value = s.synopsis || '';
    if ($('edit-story-bio')) $('edit-story-bio').value = s.bio || '';
    coverStatus('');
    paintCoverBox(s);
    openModal('edit-story-modal');
    setTimeout(function () { $('edit-story-title').focus(); }, 60);
  }
  function onCoverFileChosen(file) {
    if (!file) return;
    if (pendingCoverObjUrl) { try { URL.revokeObjectURL(pendingCoverObjUrl); } catch (e) {} pendingCoverObjUrl = null; }
    pendingCover = { kind: 'file', file: file };
    paintCoverBox(getStory(state.ui.currentStoryId));
    coverStatus('Dipilih: ' + file.name + ' — akan diunggah saat kamu menyimpan.');
  }
  function onCoverGenerate() {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    var gen = pluginObj('generateImage');
    if (!gen) { coverStatus('Generator cover tidak tersedia.'); return; }
    var title = ($('edit-story-title') && $('edit-story-title').value.trim()) || s.title || 'Novel';
    var syn = ($('edit-story-synopsis') && $('edit-story-synopsis').value.trim()) || s.synopsis || '';
    setCoverBusy(true);
    coverStatus('Membuat cover dari judul & sinopsis…');
    var prompt = 'Book cover artwork for an Indonesian novel titled "' + title + '". ' +
      (syn ? 'Story: ' + syn.slice(0, 600) + ' ' : '') +
      'Cinematic digital painting, portrait composition, atmospheric lighting, no text, no letters, no typography.';
    Promise.resolve(gen(prompt, { resolution: '512x768' })).then(function (result) {
      var du = result && (result.dataUrl || String(result || ''));
      if (!du || du.indexOf('data:image') !== 0) throw new Error('hasil cover kosong');
      if (pendingCoverObjUrl) { try { URL.revokeObjectURL(pendingCoverObjUrl); } catch (e) {} pendingCoverObjUrl = null; }
      pendingCover = { kind: 'data', dataUrl: du };
      paintCoverBox(s);
      coverStatus('Cover dibuat — akan diunggah saat kamu menyimpan.');
    }).catch(function (e) {
      console.warn('[WriterLab] generate cover gagal:', e);
      coverStatus('Gagal membuat cover: ' + errText(e));
    }).then(function () { setCoverBusy(false); });
  }
  function resolvePendingCover(s) {
    if (!pendingCover) return Promise.resolve(undefined);
    if (pendingCover.kind === 'remove') return Promise.resolve('');
    if (pendingCover.kind === 'url') return Promise.resolve(pendingCover.url || '');
    if (pendingCover.kind === 'file') return uploadCoverBlob(pendingCover.file);
    if (pendingCover.kind === 'data') {
      return fetch(pendingCover.dataUrl).then(function (r) { return r.blob(); }).then(uploadCoverBlob);
    }
    return Promise.resolve(undefined);
  }
  function saveEditStory() {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    var t = $('edit-story-title').value.trim();
    if (!t) { toast('Judul tidak boleh kosong', 'error'); return; }
    var btn = $('btn-save-edit-story');
    var prevLabel = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan…'; }
    resolvePendingCover(s).then(function (coverUrl) {
      s.title = t;
      s.author = $('edit-story-author').value.trim().slice(0, 200);
      s.synopsis = $('edit-story-synopsis').value.trim();
      if ($('edit-story-bio')) s.bio = $('edit-story-bio').value.trim().slice(0, 6000);
      if (coverUrl !== undefined) s.cover = coverUrl || '';
      clearPendingCover();
      s.updatedAt = Date.now();
      persistSoon(); renderDetail();
      closeModal('edit-story-modal');
      toast('Info cerita diperbarui', 'success');
    }).catch(function (e) {
      console.warn('[WriterLab] simpan cover gagal:', e);
      coverStatus('Cover gagal diunggah: ' + errText(e) + ' — coba lagi atau hapus cover.');
      toast('Info belum tersimpan karena cover gagal diunggah.', 'error');
    }).then(function () {
      if (btn) { btn.disabled = false; btn.textContent = prevLabel; }
    });
  }
  /* ---------- PDF / cetak ---------- */
  var PDF_PAPERS = {
    a5: { w: 148, h: 210, label: 'A5' },
    a4: { w: 210, h: 297, label: 'A4' },
    f4: { w: 215, h: 330, label: 'F4' },
    letter: { w: 215.9, h: 279.4, label: 'Letter' }
  };
  var jsPdfCtor = null;
  // footer promo penulis, tampil di semua PDF (unduh & cetak)
  var PDF_PROMO_LINKS = [
    { label: 'lynk.id/shawnn', url: 'https://lynk.id/shawnn' },
    { label: 'pustakasahawn.blogspot.com', url: 'https://pustakasahawn.blogspot.com' }
  ];
  var PDF_PROMO_TEXT = PDF_PROMO_LINKS.map(function (p) { return p.label; }).join('  •  ');
  function pdfWatermarkText(s) {
    var handle = String((s && s.author) || '').replace(/\s+/g, '');
    return 'karya tulis @' + (handle || 'penulis');
  }
  function pdfSelectedChapters(s, opts) {
    var items = storyChapterItems(s);
    if (opts.scope === 'chapter') {
      var one = getChapter(s, state.ui.currentChapterId);
      if (!one) return [];
      return items.filter(function (it) { return it.c.id === one.id; });
    }
    return items.filter(function (it) { return it.kind !== 'about'; });
  }
  function pdfAboutItems(s, opts) {
    var items = storyChapterItems(s);
    if (opts.scope === 'chapter') {
      return pdfSelectedChapters(s, opts).filter(function (it) { return it.kind === 'about'; });
    }
    return items.filter(function (it) { return it.kind === 'about'; });
  }
  function pdfOptions() {
    var s = getStory(state.ui.currentStoryId);
    var scope = $('pdf-scope') ? $('pdf-scope').value : 'story';
    if (scope === 'chapter' && (!s || !getChapter(s, state.ui.currentChapterId))) scope = 'story';
    var sizeMap = { s: '11pt', m: '12.5pt', l: '14pt' };
    var ptMap = { s: 11, m: 12.5, l: 14 };
    var sizeKey = ($('pdf-size') && $('pdf-size').value) || 'm';
    return {
      scope: scope,
      paper: ($('pdf-paper') && $('pdf-paper').value) || 'a5',
      font: ($('pdf-font') && $('pdf-font').value) || 'serif',
      sizePt: ptMap[sizeKey] || 12.5,
      sizeCss: sizeMap[sizeKey] || '12.5pt',
      indent: $('pdf-indent') ? $('pdf-indent').checked : true,
      gap: $('pdf-gap') ? $('pdf-gap').checked : true,
      watermark: $('pdf-watermark') ? $('pdf-watermark').checked : true
    };
  }
  function pdfLiveChapterHTML(c) {
    if (c && state.ui.currentChapterId === c.id && !document.getElementById('editor-screen').classList.contains('hidden')) {
      return focusOverlayOpen() ? $('focus-chapter-content').innerHTML : $('chapter-content').innerHTML;
    }
    return (c && c.content) || '';
  }
  // HTML isi chapter untuk PDF: paragraf pertama / setelah heading & sela adegan tanpa indentasi.
  function pdfProcessedHTML(c) {
    var html = contentToEditorHTML(pdfLiveChapterHTML(c));
    if (!html) return '';
    var d = document.createElement('div');
    d.innerHTML = html;
    var prev = null;
    Array.prototype.forEach.call(d.children, function (n) {
      var tag = n.tagName;
      var cls = n.getAttribute('class') || '';
      if (tag === 'P') {
        if (cls.indexOf('scene-break') === -1 && cls.indexOf('code-block') === -1 &&
          (prev === null || prev === 'heading' || prev === 'scene' || prev === 'code')) {
          n.classList.add('no-indent');
        }
        prev = cls.indexOf('scene-break') > -1 ? 'scene' : (cls.indexOf('code-block') > -1 ? 'code' : 'p');
      } else if (tag === 'H2' || tag === 'H3') { prev = 'heading'; }
      else if (tag === 'BLOCKQUOTE') { n.querySelectorAll('p').forEach(function (p) { p.classList.add('no-indent'); }); prev = 'quote'; }
      else if (tag === 'UL' || tag === 'OL') { prev = 'list'; }
      else { prev = 'other'; }
    });
    return d.innerHTML;
  }
  function pdfChapterSectionHTML(s, item) {
    return '<section class="pdf-chapter" id="wl-' + esc(item.c.id) + '">' +
      '<h2 class="pdf-chapter-title">' + esc(item.display) + '</h2>' +
      pdfProcessedHTML(item.c) + '</section>';
  }
  function pdfAboutHTML(s, aboutItems) {
    var about = '<div class="pdf-about-page"><p class="pdf-about-title align-center">Tentang Penulis</p>';
    if (s.author) about += '<p class="pdf-about-name align-center">' + esc(s.author) + '</p>';
    if (aboutItems && aboutItems.length) {
      aboutItems.forEach(function (item) { about += pdfProcessedHTML(item.c); });
    } else if (String(s.bio || '').trim()) {
      String(s.bio).split(/\n{2,}/).forEach(function (para) {
        if (para.trim()) about += '<p class="pdf-about-bio no-indent">' + esc(para.trim()).replace(/\n/g, '<br>') + '</p>';
      });
    }
    return about + '</div>';
  }
  function buildPdfHTML(s, opts, mode) {
    var parts = [];
    var sel = pdfSelectedChapters(s, opts);
    if (opts.watermark) parts.push('<div class="pdf-watermark">' + esc(pdfWatermarkText(s)) + '</div>');
    if (opts.scope === 'story') {
      var cover = '<div class="pdf-coverpage">';
      if (s.cover) cover += '<img class="pdf-cover-img" src="' + esc(s.cover) + '" alt="Cover">';
      else {
        cover += '<div class="pdf-cover-fallback"><h1>' + esc(s.title || 'Tanpa judul') + '</h1>' +
          (s.author ? '<p class="pdf-author">' + esc(s.author) + '</p>' : '') + '</div>';
      }
      cover += '</div>';
      parts.push(cover);
      parts.push('<div class="pdf-titlepage"><h1>' + esc(s.title || 'Tanpa judul') + '</h1>' +
        (s.author ? '<p class="pdf-author">' + esc(s.author) + '</p>' : '') + '</div>');
      if (String(s.synopsis || '').trim()) {
        parts.push('<div class="pdf-synopsis-page"><p class="pdf-synopsis no-indent">' +
          esc(s.synopsis).replace(/\n/g, '<br>') + '</p></div>');
      }
      var toc = '<div class="pdf-toc-page"><p class="pdf-toc-title no-indent">Daftar Isi</p>';
      sel.forEach(function (item) {
        toc += '<a class="pdf-toc-row" href="#wl-' + esc(item.c.id) + '"><span>' +
          esc(item.display) + '</span><span class="pdf-toc-dots"></span></a>';
      });
      toc += '</div>';
      parts.push(toc);
    }
    sel.forEach(function (item) {
      if (item.kind === 'about') parts.push(pdfAboutHTML(s, [item]));
      else parts.push(pdfChapterSectionHTML(s, item));
    });
    if (opts.scope === 'story') {
      var aboutItems = pdfAboutItems(s, opts);
      if (aboutItems.length) parts.push(pdfAboutHTML(s, aboutItems));
      else if (String(s.bio || '').trim()) parts.push(pdfAboutHTML(s, []));
    }
    return parts.join('');
  }
  function applyPdfVars(el, opts) {
    if (!el) return;
    el.style.setProperty('--pdf-font', opts.font === 'sans'
      ? "'Plus Jakarta Sans', Helvetica, Arial, sans-serif"
      : "'Lora', Georgia, 'Times New Roman', serif");
    el.style.setProperty('--pdf-size', opts.sizeCss);
    el.style.setProperty('--pdf-lh', '1.8');
    el.style.setProperty('--pdf-gap', opts.gap ? '0.75em' : '0.2em');
    el.style.setProperty('--pdf-indent', opts.indent ? '1.6em' : '0em');
    el.style.setProperty('--pdf-align', 'justify');
  }
  function renderPdfPreview() {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    var opts = pdfOptions();
    if ($('pdf-scope') && $('pdf-scope').value !== opts.scope) $('pdf-scope').value = opts.scope;
    var el = $('pdf-preview-content');
    el.innerHTML = buildPdfHTML(s, opts, 'preview');
    applyPdfVars(el, opts);
    var cap = $('pdf-preview-caption');
    if (cap) {
      var paper = PDF_PAPERS[opts.paper] ? PDF_PAPERS[opts.paper].label : opts.paper.toUpperCase();
      cap.textContent = (opts.scope === 'chapter' ? 'Pratinjau — chapter ini' : 'Pratinjau — keseluruhan naskah (dimulai dari cover)') +
        ' · ' + paper + ' · ' + (opts.font === 'sans' ? 'Sans' : 'Serif');
    }
  }
  function openPdfModal(defaultScope) {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    var hasCh = !!getChapter(s, state.ui.currentChapterId);
    if ($('pdf-scope')) $('pdf-scope').value = (defaultScope === 'chapter' && hasCh) ? 'chapter' : 'story';
    renderPdfPreview();
    openModal('pdf-modal');
  }
  function printPdf() {
    var s = getStory(state.ui.currentStoryId);
    if (!s) return;
    var opts = pdfOptions();
    var docEl = $('inkflow-print-doc');
    if (!docEl) {
      docEl = document.createElement('div');
      docEl.id = 'inkflow-print-doc';
      document.body.appendChild(docEl);
    }
    docEl.innerHTML = buildPdfHTML(s, opts, 'print');
    applyPdfVars(docEl, opts);
    var dims = PDF_PAPERS[opts.paper] || PDF_PAPERS.a5;
    // ukuran watermark mengikuti lebar kertas (target lebar teks ~72% kertas)
    var wmText = pdfWatermarkText(s);
    var wmPt = Math.round((dims.w * 2.83465 * 0.72) / (0.45 * Math.max(8, wmText.length)));
    wmPt = Math.max(26, Math.min(54, wmPt));
    var st = $('ink-print-style');
    if (st) st.remove();
    st = document.createElement('style');
    st.id = 'ink-print-style';
    st.textContent =
      '@page { size: ' + dims.w + 'mm ' + dims.h + 'mm; margin: 18mm 16mm 20mm 16mm; ' +
      '@bottom-center { content: "' + PDF_PROMO_TEXT + '  ·  " counter(page); font-family: Georgia, serif; font-size: 8.5pt; color: #777; } }' +
      '@page front { @bottom-center { content: none; } }' +
      '@page about { @bottom-center { content: "' + PDF_PROMO_TEXT + '"; font-family: Georgia, serif; font-size: 8.5pt; color: #777; } }' +
      '#inkflow-print-doc .pdf-chapter:first-of-type { counter-reset: page 1; }' +
      '#inkflow-print-doc .pdf-toc-row::after { content: target-counter(attr(href), page); }' +
      '@media print { #inkflow-print-doc .pdf-watermark { font-size: ' + wmPt + 'pt; } }';
    document.head.appendChild(st);
    closeModal('pdf-modal');
    document.documentElement.classList.add('ink-printing');
    var cleanup = function () { document.documentElement.classList.remove('ink-printing'); };
    window.addEventListener('afterprint', cleanup, { once: true });
    setTimeout(function () { window.print(); setTimeout(cleanup, 1200); }, 80);
  }
  function sanitizeChapter(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var now = Date.now();
    return {
      id: String(raw.id || uid('ch')),
      title: String(raw.title || 'Tanpa judul').slice(0, 200),
      kind: (raw.kind === 'about' || raw.kind === 'epilog') ? raw.kind : '',
      content: (function () {
        var c = String(raw.content || '').slice(0, 500000);
        return looksLikeHTML(c) ? sanitizeRichHTML(c) : c;
      })(),
      createdAt: +raw.createdAt || now, updatedAt: +raw.updatedAt || now
    };
  }
  function sanitizeBible(raw) {
    if (!raw || typeof raw !== 'object') return null;
    return {
      id: String(raw.id || uid('b')),
      category: ['Karakter', 'Lokasi', 'World-Building', 'Lainnya'].indexOf(raw.category) >= 0 ? raw.category : 'Lainnya',
      title: String(raw.title || 'Tanpa judul').slice(0, 200),
      content: String(raw.content || '').slice(0, 100000),
      updatedAt: +raw.updatedAt || Date.now()
    };
  }
  function sanitizeStory(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var now = Date.now();
    var cover = String(raw.cover || '').slice(0, 600000);
    return {
      id: String(raw.id || uid('story')),
      title: String(raw.title || 'Tanpa judul').slice(0, 200),
      synopsis: String(raw.synopsis || '').slice(0, 8000),
      author: String(raw.author || '').slice(0, 200),
      bio: String(raw.bio || '').slice(0, 6000),
      cover: /^(https?:\/\/|data:image\/)/i.test(cover) ? cover : '',
      promo: sanitizePromo(raw.promo),
      status: ['Draft', 'Editing', 'Published'].indexOf(raw.status) >= 0 ? raw.status : 'Draft',
      createdAt: +raw.createdAt || now, updatedAt: +raw.updatedAt || now,
      chapters: (Array.isArray(raw.chapters) ? raw.chapters : []).map(sanitizeChapter).filter(Boolean),
      bible: (Array.isArray(raw.bible) ? raw.bible : []).map(sanitizeBible).filter(Boolean)
    };
  }
  function parseBackupFile(text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { return { error: 'File bukan JSON yang valid.' }; }
    if (!data || !Array.isArray(data.stories)) return { error: 'Format backup tidak dikenal.' };
    var stories = data.stories.map(sanitizeStory).filter(Boolean);
    return { stories: stories };
  }
// =========================================
// LAB DESKRIPSI: buka layar (builder HTML disalin dari WriterLab)
// =========================================
async function openPromoLab() {
    const s = getStory(curStoryId());
    if (!s) return;
    await loadChaptersData();
    promoFillForm(s);
    renderPromo();
    showScreen('promo-screen');
}

// =========================================
// COVER: kompres gambar lokal bila plugin unggah tidak tersedia
// =========================================
function compressImageBlob(blob, maxW) {
    maxW = maxW || 720;
    return new Promise(function (resolve, reject) {
        const url = URL.createObjectURL(blob);
        const img = new Image();
        img.onload = function () {
            try {
                const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
                const c = document.createElement('canvas');
                c.width = Math.max(1, Math.round(img.naturalWidth * scale));
                c.height = Math.max(1, Math.round(img.naturalHeight * scale));
                c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
                URL.revokeObjectURL(url);
                resolve(c.toDataURL('image/jpeg', 0.82));
            } catch (e) { URL.revokeObjectURL(url); reject(e); }
        };
        img.onerror = function (e) { URL.revokeObjectURL(url); reject(e); };
        img.src = url;
    });
}

// =========================================
// BACKUP OTOMATIS & RESTORE (pola WriterLab, payload InkFlow)
// =========================================
let backupTimer = null;
let backupWriting = false;
let cachedDirHandle = null;
let pendingRestore = null;
const BACKUP_IDB = 'inkflow-backup-handles-v1';

function backupSettings() {
    state.settings.backup = Object.assign(
        { enabled: false, folderName: null, lastAt: 0, lastDatedDay: '' },
        state.settings.backup || {});
    return state.settings.backup;
}
function fsSupported() {
    return typeof window.showDirectoryPicker === 'function' && typeof indexedDB !== 'undefined';
}
function idbOpen() {
    return new Promise(function (res, rej) {
        try {
            const req = indexedDB.open(BACKUP_IDB, 1);
            req.onupgradeneeded = function () { req.result.createObjectStore('handles'); };
            req.onsuccess = function () { res(req.result); };
            req.onerror = function () { rej(req.error); };
        } catch (e) { rej(e); }
    });
}
function idbGet(key) {
    return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
            try {
                const tx = db.transaction('handles', 'readonly').objectStore('handles').get(key);
                tx.onsuccess = function () { res(tx.result || null); };
                tx.onerror = function () { rej(tx.error); };
            } catch (e) { rej(e); }
        });
    });
}
function idbSet(key, val) {
    return idbOpen().then(function (db) {
        return new Promise(function (res, rej) {
            try {
                const tx = db.transaction('handles', 'readwrite').objectStore('handles').put(val, key);
                tx.onsuccess = function () { res(true); };
                tx.onerror = function () { rej(tx.error); };
            } catch (e) { rej(e); }
        });
    });
}
async function buildBackupPayload() {
    const stories = [];
    for (const s of (allStories || [])) {
        try { stories.push(await storeFullStory(s.id)); } catch (e) { console.error('backup story', s.id, e); }
    }
    return {
        app: 'InkFlow', version: 1,
        exportedAt: new Date().toISOString(),
        settings: { goalWords: state.settings.goalWords, timerMinutes: state.settings.timerMinutes, theme: state.settings.theme },
        stories: stories
    };
}
function backupFileName(dated) {
    function p(n) { return (n < 10 ? '0' : '') + n; }
    const d = new Date();
    const stamp = d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + '-' + p(d.getMinutes());
    return dated ? 'InkFlow-backup-' + stamp + '.json' : 'InkFlow-backup.json';
}
function paintBackupStatus(msg) {
    const el = $('backup-status');
    if (el) el.textContent = msg;
    const t = $('backup-toggle');
    if (t) t.checked = !!backupSettings().enabled;
}
function refreshBackupStatus() {
    const b = backupSettings();
    if (b.lastAt) {
        paintBackupStatus('Terakhir: ' + fmtDate(b.lastAt) + (b.folderName ? ' • ke folder "' + b.folderName + '"' : ' • file unduhan'));
    } else if (b.enabled) {
        paintBackupStatus(fsSupported() ? 'Aktif — folder backup belum dipilih.' : 'Aktif — mode unduh file (browser ini tak mendukung tulis folder).');
    } else {
        paintBackupStatus('Belum ada backup.');
    }
}
function getBackupDir() { return idbGet('dir'); }
function dirHandle() {
    if (cachedDirHandle) return Promise.resolve(cachedDirHandle);
    return getBackupDir().then(function (h) { cachedDirHandle = h || null; return cachedDirHandle; });
}
function ensureDirPermission(handle) {
    return new Promise(function (res) {
        try {
            if (!handle || !handle.queryPermission) return res(false);
            handle.queryPermission({ mode: 'readwrite' }).then(function (st) {
                if (st === 'granted') return res(true);
                handle.requestPermission({ mode: 'readwrite' }).then(function (st2) { res(st2 === 'granted'); }).catch(function () { res(false); });
            }).catch(function () { res(false); });
        } catch (e) { res(false); }
    });
}
function writePayloadToDir(handle, payload, name) {
    return handle.getFileHandle(name, { create: true }).then(function (fh) {
        return fh.createWritable().then(function (w) {
            return w.write(JSON.stringify(payload)).then(function () { return w.close(); });
        });
    });
}
async function pruneDatedBackups(handle) {
    if (!handle.values) return;
    const dated = [];
    try {
        for await (const entry of handle.values()) {
            if (entry.kind === 'file' && /^InkFlow-backup-\d{4}-\d{2}-\d{2}_\d{2}-\d{2}\.json$/.test(entry.name)) dated.push(entry.name);
        }
    } catch (e) { return; }
    dated.sort().reverse();
    for (let i = 5; i < dated.length; i++) {
        try { await handle.removeEntry(dated[i]); } catch (e) {}
    }
}
function downloadPayload(payload, name) {
    downloadFile(name, JSON.stringify(payload, null, 2), 'application/json');
}
function runBackup(manual) {
    if (backupWriting) return Promise.resolve(false);
    const b = backupSettings();
    backupWriting = true;
    return buildBackupPayload().then(function (payload) {
        function done(ok, msg) {
            backupWriting = false;
            if (ok) { b.lastAt = Date.now(); saveSettings(); if (storeMode === 'local') saveLocalDB(); }
            refreshBackupStatus();
            if (msg) toast(msg, ok ? 'success' : 'error');
            return ok;
        }
        return dirHandle().then(function (handle) {
            if (handle) {
                return ensureDirPermission(handle).then(function (granted) {
                    if (!granted) {
                        if (manual) { downloadPayload(payload, backupFileName(true)); return done(true, 'Izin folder ditolak — backup diunduh sebagai file.'); }
                        paintBackupStatus('Izin folder backup dicabut — klik "Backup sekarang".');
                        backupWriting = false;
                        return false;
                    }
                    return writePayloadToDir(handle, payload, 'InkFlow-backup.json').then(function () {
                        const day = new Date().toISOString().slice(0, 10);
                        let chain = Promise.resolve();
                        if (manual || !b.lastDatedDay || b.lastDatedDay !== day) {
                            chain = chain.then(function () { return writePayloadToDir(handle, payload, backupFileName(true)); }).then(function () {
                                b.lastDatedDay = day;
                                return pruneDatedBackups(handle);
                            }).catch(function () {});
                        }
                        return chain.then(function () { return done(true, manual ? 'Backup tersimpan di folder "' + (b.folderName || '') + '"' : null); });
                    }).catch(function (e) {
                        console.warn('[InkFlow] tulis backup gagal:', e);
                        if (manual) { downloadPayload(payload, backupFileName(true)); return done(true, 'Gagal tulis folder (' + errText(e) + ') — backup diunduh sebagai file.'); }
                        backupWriting = false;
                        paintBackupStatus('Gagal menulis folder (' + errText(e) + ') — klik "Backup sekarang".');
                        return false;
                    });
                });
            }
            if (manual) { downloadPayload(payload, backupFileName(true)); return done(true, 'Backup diunduh — pindahkan ke Google Drive agar selamat dari powerwash.'); }
            backupWriting = false;
            return false;
        });
    }).catch(function (e) {
        backupWriting = false;
        console.error('runBackup error:', e);
        if (manual) toast('Backup gagal dibuat', 'error');
        return false;
    });
}
function scheduleBackup() {
    if (!backupSettings().enabled) return;
    if (backupTimer) clearTimeout(backupTimer);
    backupTimer = setTimeout(function () { runBackup(false); }, 15000);
}
function pickBackupFolder() {
    if (!fsSupported()) {
        toast('Browser ini tak mendukung tulis folder — backup akan diunduh sebagai file.', 'info');
        paintBackupStatus('Browser tak mendukung tulis folder — pakai "Backup sekarang" (unduh file).');
        return Promise.resolve(false);
    }
    // Penting: panggil picker langsung dari gesture klik, tanpa await di depannya.
    return window.showDirectoryPicker({ mode: 'readwrite' }).then(function (handle) {
        return ensureDirPermission(handle).then(function (granted) {
            if (!granted) {
                toast('Izin folder ditolak — tanpa izin, backup otomatis tak bisa jalan.', 'error');
                paintBackupStatus('Izin folder ditolak — coba lagi dan klik "Izinkan".');
                return false;
            }
            return idbSet('dir', handle).then(function () {
                cachedDirHandle = handle;
                const b = backupSettings();
                b.folderName = handle.name || 'folder pilihan';
                saveSettings(); refreshBackupStatus();
                toast('Folder backup: "' + b.folderName + '"', 'success');
                return runBackup(true);
            });
        });
    }).catch(function (e) {
        if (e && e.name === 'AbortError') return false;
        console.warn('[InkFlow] pilih folder gagal:', e);
        let msg = errText(e);
        if (/cross origin|sub frame|permissions? policy/i.test(msg)) {
            msg = 'Browser memblokir pemilih folder di dalam pratinjau. Buka halaman generator di tab sendiri, lalu coba lagi.';
        }
        toast('Gagal memilih folder (' + msg + ')', 'error');
        paintBackupStatus('Gagal memilih folder: ' + msg);
        return false;
    });
}
async function doRestore() {
    if (!pendingRestore || !pendingRestore.stories) return;
    const mode = ($('restore-mode') && $('restore-mode').value) || 'merge';
    const btn = $('btn-do-restore');
    const prev = btn ? btn.textContent : '';
    try {
        if (btn) { btn.disabled = true; btn.textContent = 'Memulihkan…'; }
        if (mode === 'replace' && (allStories || []).length) {
            const safety = await buildBackupPayload();
            downloadPayload(safety, 'InkFlow-sebelum-restore.json');
        }
        const result = await storeImportStories(pendingRestore.stories, mode);
        closeModal('restore-modal');
        pendingRestore = null;
        clearSessionCaches();
        await loadStories();
        showScreen('dashboard-screen');
        toast(mode === 'replace'
            ? `Pulihkan selesai: ${result.added} cerita dari file backup.`
            : `Pulihkan selesai: ${result.added} cerita ditambah, ${result.updated} diperbarui.`, 'success');
        scheduleBackup();
    } catch (e) {
        console.error('doRestore error:', e);
        toast('Pulihkan gagal: ' + errText(e), 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = prev; }
    }
}

// =========================================
// KEYBOARD SHORTCUTS
// =========================================
function modalOpen(id) { const m = $(id); return !!m && !m.classList.contains('hidden'); }
document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (isScreenVisible('editor-screen')) saveChapter('manual');
        return;
    }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'F' || e.key === 'f')) {
        e.preventDefault();
        if (isScreenVisible('editor-screen')) toggleFocusView();
        return;
    }
    if (e.key === 'Escape') {
        if (modalOpen('confirm-modal')) { settleConfirm(false); return; }
        if (modalOpen('pdf-modal')) { closeModal('pdf-modal'); return; }
        if (modalOpen('edit-story-modal')) { clearPendingCover(); closeModal('edit-story-modal'); return; }
        if (modalOpen('restore-modal')) { closeModal('restore-modal'); pendingRestore = null; return; }
        if (modalOpen('goal-modal')) { closeModal('goal-modal'); return; }
        if (modalOpen('new-story-modal')) { closeNewStoryModal(); return; }
        if (els.editorSheet && !els.editorSheet.classList.contains('hidden')) { closeSheet(); return; }
        if (els.biblePanel && !els.biblePanel.classList.contains('hidden')) { wlBiblePanelToggle(false); return; }
        if (isFocusOpen()) { exitFocus(); return; }
        goBack();
    }
});

// =========================================
// SWIPE GESTURES (Mobile) — perilaku asli InkFlow
// =========================================
let touchStartX = 0;
let touchEndX = 0;
document.addEventListener('touchstart', (e) => {
    touchStartX = e.changedTouches[0].screenX;
}, { passive: true });
document.addEventListener('touchend', (e) => {
    touchEndX = e.changedTouches[0].screenX;
    if (isFocusOpen()) return;
    const threshold = 100;
    const diff = touchEndX - touchStartX;
    if (diff > threshold && touchStartX < 50) goBack();
}, { passive: true });
window.addEventListener('beforeunload', function () {
    if (storeMode === 'local' && isScreenVisible('editor-screen')) {
        saveChapter('auto'); // jalur lokal menulis sinkron sebelum await pertama
    }
});

// =========================================
// SERVICE WORKER (hanya di luar Perchance; di Perchance dilewati)
// =========================================
if (!window.generatorName && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js')
        .then(reg => console.log('SW registered'))
        .catch(err => console.log('SW error:', err));
}

// =========================================
// EVENT BINDINGS & INITIALIZATION
// =========================================
function bindAll() {
    if (els.btnThemeToggle) els.btnThemeToggle.addEventListener('click', toggleTheme);

    if (els.btnLogin) els.btnLogin.addEventListener('click', () => {
        if (!hasCloud || !auth || !provider) {
            showToast('Login Firebase tidak tersedia di halaman ini — mode lokal tetap bisa dipakai.', 'info');
            return;
        }
        auth.signInWithPopup(provider).catch(err => {
            console.error('login error:', err);
            showToast('Gagal login: ' + err.message + ' (di domain ini gunakan mode lokal)', 'error');
        });
    });
    if (els.btnLogout) els.btnLogout.addEventListener('click', () => {
        if (!hasCloud || !auth) return;
        auth.signOut().then(() => showToast('Berhasil logout', 'success'));
    });

    // Search & filter & sort
    if (els.searchInput) els.searchInput.addEventListener('input', (e) => {
        state.ui.search = e.target.value.trim();
        if (els.btnClearSearch) els.btnClearSearch.classList.toggle('hidden', !state.ui.search);
        filterStories();
    });
    if (els.btnClearSearch) els.btnClearSearch.addEventListener('click', () => {
        if (els.searchInput) els.searchInput.value = '';
        state.ui.search = '';
        if (els.btnClearSearch) els.btnClearSearch.classList.add('hidden');
        filterStories();
        if (els.searchInput) els.searchInput.focus();
    });
    if (els.filterChips) els.filterChips.forEach(chip => {
        chip.addEventListener('click', () => {
            state.ui.filter = chip.dataset.filter;
            filterStories();
        });
    });
    document.querySelectorAll('.focus-block').forEach(block => {
        block.addEventListener('click', () => {
            const st = block.dataset.status;
            state.ui.filter = (state.ui.filter === st) ? 'all' : st;
            filterStories();
        });
    });
    if (els.sortSelect) els.sortSelect.addEventListener('change', () => {
        state.ui.sort = els.sortSelect.value || 'updated';
        filterStories();
    });

    // Cerita baru
    if (els.btnNewStory) els.btnNewStory.addEventListener('click', openNewStoryModal);
    if (els.btnCloseModal) els.btnCloseModal.addEventListener('click', closeNewStoryModal);
    if (els.btnCancelStory) els.btnCancelStory.addEventListener('click', closeNewStoryModal);
    if (els.newStoryModal) els.newStoryModal.addEventListener('click', (e) => { if (e.target === els.newStoryModal) closeNewStoryModal(); });
    if (els.btnCreateStory) els.btnCreateStory.addEventListener('click', () => {
        createStory(
            els.newStoryTitle ? els.newStoryTitle.value : '',
            els.newStoryAuthor ? els.newStoryAuthor.value : '',
            els.newStorySynopsis ? els.newStorySynopsis.value : '',
            els.newStoryStatus ? els.newStoryStatus.value : 'Draft');
    });
    if (els.newStoryTitle) els.newStoryTitle.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); if (els.btnCreateStory) els.btnCreateStory.click(); }
    });

    // Detail cerita
    if (els.btnBackDashboard) els.btnBackDashboard.addEventListener('click', () => { loadStories(); showScreen('dashboard-screen'); });
    if (els.btnOpenBible) els.btnOpenBible.addEventListener('click', async () => {
        showScreen('bible-screen');
        await loadBibleEntries();
    });
    if (els.btnEditStory) els.btnEditStory.addEventListener('click', () => editStory(curStoryId()));
    if (els.btnOpenPromo) els.btnOpenPromo.addEventListener('click', () => openPromoLab());
    if (els.btnDeleteStory) els.btnDeleteStory.addEventListener('click', () => deleteStory(curStoryId()));
    if (els.storyStatusDropdown) els.storyStatusDropdown.addEventListener('change', async () => {
        if (!curStoryId()) return;
        const newStatus = els.storyStatusDropdown.value;
        try {
            await storeUpdateStoryMeta(curStoryId(), { status: newStatus });
            if (els.detailStoryBadge) {
                els.detailStoryBadge.className = `badge ${badgeClass(newStatus)}`;
                els.detailStoryBadge.textContent = newStatus;
            }
            showToast(`Status diubah ke ${newStatus}`, 'success');
            updateStats(allStories);
            scheduleBackup();
        } catch (err) {
            console.error('updateStatus error:', err);
            showToast('Gagal mengubah status', 'error');
        }
    });
    if (els.btnNewChapter) els.btnNewChapter.addEventListener('click', openNewChapter);
    if (els.btnNewAbout) els.btnNewAbout.addEventListener('click', () => addSpecialChapter('about'));
    if (els.btnNewEpilog) els.btnNewEpilog.addEventListener('click', () => addSpecialChapter('epilog'));
    if (els.btnExportTxt) els.btnExportTxt.addEventListener('click', () => exportStory('txt'));
    if (els.btnExportMd) els.btnExportMd.addEventListener('click', () => exportStory('md'));
    if (els.btnExportPdf) els.btnExportPdf.addEventListener('click', () => openPdfModal('story'));

    // Editor
    if (els.btnBack) els.btnBack.addEventListener('click', () => saveChapter('back'));
    if (els.btnSave) els.btnSave.addEventListener('click', () => saveChapter('manual'));
    if (els.btnFocusMode) els.btnFocusMode.addEventListener('click', enterFocus);
    if (els.btnExitFocus) els.btnExitFocus.addEventListener('click', exitFocus);
    if (els.btnEditorBible) els.btnEditorBible.addEventListener('click', () => wlBiblePanelToggle());
    if (els.btnFocusBible) els.btnFocusBible.addEventListener('click', () => wlBiblePanelToggle());
    const bpClose = $('btn-wl-bible-panel-close');
    if (bpClose) bpClose.addEventListener('click', () => wlBiblePanelToggle(false));
    const bpSel = $('wl-bible-panel-select');
    if (bpSel) bpSel.addEventListener('change', function () { wlBiblePanelSelId = bpSel.value; wlBiblePanelShow(bpSel.value); });
    const bpInsert = $('btn-wl-bible-panel-insert');
    if (bpInsert) bpInsert.addEventListener('click', wlBiblePanelInsert);
    const bpOpen = $('btn-wl-bible-panel-open');
    if (bpOpen) bpOpen.addEventListener('click', async () => {
        wlBiblePanelToggle(false);
        showScreen('bible-screen');
        await loadBibleEntries();
    });
    if (els.chapterContent) els.chapterContent.addEventListener('input', () => { updateEditorStats(); queueAutosave(); });
    if (els.chapterTitle) els.chapterTitle.addEventListener('input', () => { updateEditorStats(); queueAutosave(); });
    if (els.focusChapterContent) els.focusChapterContent.addEventListener('input', () => { updateEditorStats(); queueAutosave(); });
    if (els.focusChapterTitle) els.focusChapterTitle.addEventListener('input', queueAutosave);
    [els.chapterContent, els.focusChapterContent].forEach(function (ed) {
        if (!ed) return;
        ed.addEventListener('blur', function () { if (!ed.textContent.trim()) ed.innerHTML = ''; });
    });

    // Bottom sheet editor
    if (els.btnEditorMenu) els.btnEditorMenu.addEventListener('click', openSheet);
    if (els.editorSheetBackdrop) els.editorSheetBackdrop.addEventListener('click', closeSheet);
    if (els.sheetExportTxt) els.sheetExportTxt.addEventListener('click', () => exportChapter('txt'));
    if (els.sheetExportMd) els.sheetExportMd.addEventListener('click', () => exportChapter('md'));
    if (els.sheetExportPdf) els.sheetExportPdf.addEventListener('click', () => { closeSheet(); openPdfModal('chapter'); });
    if (els.sheetExportJson) els.sheetExportJson.addEventListener('click', () => exportChapter('json'));
    if (els.sheetDeleteChapter) els.sheetDeleteChapter.addEventListener('click', deleteCurrentChapter);

    // Goal & timer
    if (els.btnGoalSettings) els.btnGoalSettings.addEventListener('click', () => {
        if (els.goalInput) els.goalInput.value = state.settings.goalWords || wordGoal;
        if (els.timerInput) els.timerInput.value = state.settings.timerMinutes || Math.round(timerSeconds / 60) || 25;
        if (els.goalModal) els.goalModal.classList.remove('hidden');
    });
    if (els.btnCloseGoal) els.btnCloseGoal.addEventListener('click', () => closeModal('goal-modal'));
    if (els.goalModal) els.goalModal.addEventListener('click', (e) => { if (e.target === els.goalModal) closeModal('goal-modal'); });
    if (els.btnSaveGoal) els.btnSaveGoal.addEventListener('click', () => {
        wordGoal = Math.max(50, parseInt(els.goalInput ? els.goalInput.value : 500) || 500);
        const mins = Math.max(1, parseInt(els.timerInput ? els.timerInput.value : 25) || 25);
        state.settings.goalWords = wordGoal;
        state.settings.timerMinutes = mins;
        saveSettings();
        localStorage.setItem('inkflow-goal', String(wordGoal));
        localStorage.setItem('inkflow-timer', String(mins * 60));
        resetTimer();
        updateEditorStats();
        updateDetailStats(currentChapters || []);
        closeModal('goal-modal');
        showToast('Pengaturan disimpan', 'success');
    });
    if (els.btnTimerToggle) els.btnTimerToggle.addEventListener('click', toggleTimer);
    if (els.btnTimerReset) els.btnTimerReset.addEventListener('click', function () { resetTimer(); showToast('Timer diulang', 'info'); });

    // Bible
    if (els.btnBackDetailFromBible) els.btnBackDetailFromBible.addEventListener('click', () => showScreen('story-detail-screen'));
    if (els.btnNewBible) els.btnNewBible.addEventListener('click', () => openBibleEditor(null));
    if (els.bibleFilters) els.bibleFilters.forEach(filter => {
        filter.addEventListener('click', () => {
            state.ui.bibleFilter = filter.dataset.category;
            renderBibleEntries();
        });
    });
    if (els.btnCancelBible) els.btnCancelBible.addEventListener('click', () => showScreen('bible-screen'));
    if (els.btnSaveBible) els.btnSaveBible.addEventListener('click', saveBibleEntry);

    // Promo / Lab Deskripsi
    const bpBack = $('btn-back-detail-from-promo');
    if (bpBack) bpBack.addEventListener('click', () => showScreen('story-detail-screen'));
    const bpReset = $('btn-promo-reset');
    if (bpReset) bpReset.addEventListener('click', function () {
        const s = getStory(curStoryId());
        if (!s) return;
        promoFillForm(s);
        renderPromo();
        toast('Form diisi ulang dari cerita terbaru.', 'info');
    });
    ['promo-title', 'promo-subtitle', 'promo-preview-url', 'promo-product-url', 'promo-description',
     'promo-pages', 'promo-chapter-mode', 'promo-chapter-list', 'promo-benefits'].forEach(function (id) {
        const el = $(id);
        if (!el) return;
        el.addEventListener('input', function () { promoTouch(); renderPromo(); });
        el.addEventListener('change', function () { promoTouch(); renderPromo(); });
    });
    document.querySelectorAll('.promo-tab').forEach(function (t) {
        t.addEventListener('click', function () { promoMode = t.dataset.mode || 'lynk'; renderPromo(); });
    });
    const promoCopyBtn = $('promo-copy');
    if (promoCopyBtn) promoCopyBtn.addEventListener('click', copyPromoOutput);

    // Edit info + cover
    const closeEdit = function () { clearPendingCover(); closeModal('edit-story-modal'); };
    const ec1 = $('btn-close-edit-story'); if (ec1) ec1.addEventListener('click', closeEdit);
    const ec2 = $('btn-cancel-edit-story'); if (ec2) ec2.addEventListener('click', closeEdit);
    const em = $('edit-story-modal');
    if (em) em.addEventListener('click', function (e) { if (e.target === em) closeEdit(); });
    const es = $('btn-save-edit-story'); if (es) es.addEventListener('click', saveEditStory);
    const cu = $('btn-cover-upload'); if (cu) cu.addEventListener('click', function () { const f = $('cover-file-input'); if (f) f.click(); });
    const cg = $('btn-cover-generate'); if (cg) cg.addEventListener('click', onCoverGenerate);
    const cr = $('btn-cover-remove');
    if (cr) cr.addEventListener('click', function () {
        pendingCover = { kind: 'remove' };
        paintCoverBox(getStory(curStoryId()));
        coverStatus('Cover akan dihapus saat kamu menyimpan.');
    });
    const cf = $('cover-file-input');
    if (cf) cf.addEventListener('change', function () {
        const file = cf.files && cf.files[0];
        cf.value = '';
        if (!file) return;
        if (file.type && file.type.indexOf('image/') !== 0) { toast('File harus berupa gambar', 'error'); return; }
        onCoverFileChosen(file);
    });

    // PDF modal
    const pc1 = $('btn-close-pdf'); if (pc1) pc1.addEventListener('click', () => closeModal('pdf-modal'));
    const pc2 = $('btn-cancel-pdf'); if (pc2) pc2.addEventListener('click', () => closeModal('pdf-modal'));
    const pm = $('pdf-modal');
    if (pm) pm.addEventListener('click', function (e) { if (e.target === pm) closeModal('pdf-modal'); });
    ['pdf-scope', 'pdf-paper', 'pdf-font', 'pdf-size'].forEach(function (id) {
        const el = $(id); if (el) el.addEventListener('change', renderPdfPreview);
    });
    ['pdf-indent', 'pdf-gap', 'pdf-watermark'].forEach(function (id) {
        const el = $(id); if (el) el.addEventListener('change', renderPdfPreview);
    });
    const pp = $('btn-print-pdf'); if (pp) pp.addEventListener('click', printPdf);

    // Confirm modal
    const cc = $('btn-confirm-cancel'); if (cc) cc.addEventListener('click', () => settleConfirm(false));
    const co = $('btn-confirm-ok'); if (co) co.addEventListener('click', () => settleConfirm(true));
    const cm = $('confirm-modal');
    if (cm) cm.addEventListener('click', function (e) { if (e.target === cm) settleConfirm(false); });

    // Backup & restore
    refreshBackupStatus();
    dirHandle().then(function () { refreshBackupStatus(); }).catch(function () {});
    const bt = $('backup-toggle');
    if (bt) bt.addEventListener('change', function () {
        const b = backupSettings();
        if (bt.checked) {
            if (cachedDirHandle) {
                b.enabled = true;
                saveSettings(); refreshBackupStatus(); runBackup(false);
            } else {
                pickBackupFolder().then(function (ok) {
                    const bb = backupSettings();
                    if (ok) { bb.enabled = true; saveSettings(); refreshBackupStatus(); }
                    else {
                        bb.enabled = false;
                        bt.checked = false;
                        saveSettings(); refreshBackupStatus();
                        if (fsSupported()) toast('Backup otomatis butuh folder — pilih folder dulu.', 'info');
                    }
                });
            }
        } else {
            b.enabled = false;
            if (backupTimer) clearTimeout(backupTimer);
            saveSettings(); refreshBackupStatus();
            toast('Backup otomatis dimatikan.', 'info');
        }
    });
    const bf = $('btn-backup-folder'); if (bf) bf.addEventListener('click', pickBackupFolder);
    const bn = $('btn-backup-now'); if (bn) bn.addEventListener('click', function () { runBackup(true); });
    const br = $('btn-backup-restore');
    if (br) br.addEventListener('click', function () { const f = $('backup-file-input'); if (f) f.click(); });
    const bfi = $('backup-file-input');
    if (bfi) bfi.addEventListener('change', function () {
        const f = bfi.files && bfi.files[0];
        bfi.value = '';
        if (!f) return;
        const rd = new FileReader();
        rd.onload = function () {
            const parsed = parseBackupFile(String(rd.result || ''));
            if (parsed.error) { toast(parsed.error, 'error'); return; }
            pendingRestore = parsed;
            const n = parsed.stories.length;
            $('restore-info').textContent = 'File "' + f.name + '" berisi ' + n + ' cerita' + (n ? ': ' + parsed.stories.slice(0, 3).map(function (s) { return '“' + s.title + '”'; }).join(', ') + (n > 3 ? '…' : '') : '') + '.';
            openModal('restore-modal');
        };
        rd.onerror = function () { toast('Gagal membaca file.', 'error'); };
        rd.readAsText(f);
    });
    const rc1 = $('btn-close-restore'); if (rc1) rc1.addEventListener('click', function () { closeModal('restore-modal'); pendingRestore = null; });
    const rc2 = $('btn-cancel-restore'); if (rc2) rc2.addEventListener('click', function () { closeModal('restore-modal'); pendingRestore = null; });
    const rd2 = $('btn-do-restore'); if (rd2) rd2.addEventListener('click', doRestore);
    const rm2 = $('restore-modal');
    if (rm2) rm2.addEventListener('click', function (e) { if (e.target === rm2) { closeModal('restore-modal'); pendingRestore = null; } });
}

let inited = false;
function init() {
    if (inited) return;
    inited = true;
    loadSettings();
    // warisan pengaturan InkFlow lama (inkflow-goal / inkflow-timer)
    try {
        const og = parseInt(localStorage.getItem('inkflow-goal') || '', 10);
        if (og) { wordGoal = og; state.settings.goalWords = og; }
        const ot = parseInt(localStorage.getItem('inkflow-timer') || '', 10);
        if (ot) { timerSeconds = ot; state.settings.timerMinutes = Math.max(1, Math.round(ot / 60)); }
    } catch (e) {}
    state.ui.filter = 'all';
    initTheme();
    initOfflineDetection();
    bindAll();
    if (typeof bindEditorTools === 'function') bindEditorTools();
    if (typeof paintEditorPrefs === 'function') paintEditorPrefs();
    updateTimerDisplay();
    updateGoalProgress(0);
    initAuth();
    document.body.style.overscrollBehavior = 'none';
}

// Run when DOM ready
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
} else {
    init();
}
