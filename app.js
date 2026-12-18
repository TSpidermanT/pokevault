// ============================================================================
// PokéVault TCG Dex PWA v3.2 (+ Google Sheets cloud sync) - Final QA-Verified Production Edition (EN & JP)
// - Separate EN and JP tabs & totals
// - Always displays English card/Pokémon names (even on JP cards)
// - Counts ONLY same-artwork print variants of that exact card ID
// - Local IndexedDB storage + Automatic catalog sync (TCGdex + PokéAPI)
// ============================================================================

const DB_NAME = 'PokeVaultPersonalDB';
const DB_VERSION = 2;

let db = null;
let currentLang = 'EN';
let mediaStream = null;
let torchEnabled = false;
let pokedexEnMap = {};
let setsCatalog = { EN: [], JP: [] };

// Concurrency & UI State Guards
let activeSearchSeq = 0;
let isSyncingCatalog = false;
let isDownloadingSet = false;
let pendingVariantUid = null;
let activeModalLoadSeq = 0;

// Built-in starter seed cards (verified TCGdex asset paths & IDs)
const SEED_CARDS = [
  {
    uid: 'EN_sv03.5-199',
    lang: 'EN',
    cardId: 'sv03.5-199',
    localId: '199',
    printedTotal: '165',
    numberDisplay: '199/165',
    englishName: 'Charizard ex',
    originalName: 'Charizard ex',
    setCode: 'sv03.5',
    setName: '151 (Scarlet & Violet)',
    boxInfo: 'EN Expansion Box / Booster / ETB: 151 [SV03.5]',
    rarity: 'Special Illustration Rare',
    variantsAvailable: ['Holofoil'],
    image: 'https://assets.tcgdex.net/en/sv/sv03.5/199/low.webp',
    imageHigh: 'https://assets.tcgdex.net/en/sv/sv03.5/199/high.webp'
  },
  {
    uid: 'EN_sv03.5-025',
    lang: 'EN',
    cardId: 'sv03.5-025',
    localId: '025',
    printedTotal: '165',
    numberDisplay: '025/165',
    englishName: 'Pikachu',
    originalName: 'Pikachu',
    setCode: 'sv03.5',
    setName: '151 (Scarlet & Violet)',
    boxInfo: 'EN Expansion Box / Booster / ETB: 151 [SV03.5]',
    rarity: 'Common',
    variantsAvailable: ['Normal', 'Reverse Holo', 'Promo Stamp'],
    image: 'https://assets.tcgdex.net/en/sv/sv03.5/025/low.webp',
    imageHigh: 'https://assets.tcgdex.net/en/sv/sv03.5/025/high.webp'
  },
  {
    uid: 'JP_SV2a-025',
    lang: 'JP',
    cardId: 'SV2a-025',
    localId: '025',
    printedTotal: '165',
    numberDisplay: '025/165',
    englishName: 'Pikachu',
    originalName: 'ピカチュウ',
    setCode: 'SV2a',
    setName: 'Pokémon Card 151 (SV2a)',
    boxInfo: 'JP Booster Box / Pack: Pokémon Card 151 [SV2A]',
    rarity: 'C (Common)',
    variantsAvailable: ['Normal', 'Poké Ball Mirror', 'Master Ball Mirror'],
    image: 'https://assets.tcgdex.net/ja/sv/SV2a/025/low.webp',
    imageHigh: 'https://assets.tcgdex.net/ja/sv/SV2a/201/high.webp'.replace('/201/', '/025/')
  },
  {
    uid: 'JP_SV2a-201',
    lang: 'JP',
    cardId: 'SV2a-201',
    localId: '201',
    printedTotal: '165',
    numberDisplay: '201/165',
    englishName: 'Charizard ex',
    originalName: 'リザードンex',
    setCode: 'SV2a',
    setName: 'Pokémon Card 151 (SV2a)',
    boxInfo: 'JP Booster Box / Pack: Pokémon Card 151 [SV2A]',
    rarity: 'SAR (Special Art Rare)',
    variantsAvailable: ['SAR Holofoil'],
    image: 'https://assets.tcgdex.net/ja/sv/SV2a/201/low.webp',
    imageHigh: 'https://assets.tcgdex.net/ja/sv/SV2a/201/high.webp'
  }
];

// Japanese Prefix & Suffix mechanics -> English card naming rules
const JP_PREFIX_RULES = [
  { jp: 'かがやく', en: 'Radiant ' },
  { jp: 'ヒスイの', en: 'Hisuian ' },
  { jp: 'ヒスイ', en: 'Hisuian ' },
  { jp: 'ガラルの', en: 'Galarian ' },
  { jp: 'ガラル', en: 'Galarian ' },
  { jp: 'アローラの', en: 'Alolan ' },
  { jp: 'アローラ', en: 'Alolan ' },
  { jp: 'パルデアの', en: 'Paldean ' },
  { jp: 'パルデア', en: 'Paldean ' },
  { jp: 'メガ', en: 'Mega ' },
  { jp: 'M', en: 'M ' }
];

// Ordered longest-first so VMAX / VSTAR / V-UNION match before single 'V'
const JP_SUFFIX_RULES = [
  { jp: 'V-UNION', en: ' V-UNION' },
  { jp: 'VSTAR', en: ' VSTAR' },
  { jp: 'VMAX', en: ' VMAX' },
  { jp: 'LV.X', en: ' LV.X' },
  { jp: 'BREAK', en: ' BREAK' },
  { jp: 'ex', en: ' ex' },
  { jp: 'EX', en: '-EX' },
  { jp: 'GX', en: '-GX' },
  { jp: 'V', en: ' V' },
  { jp: '☆', en: ' Star' }
];

function escapeHTML(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function debounce(fn, delay = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

// ---------------- INDEXEDDB LAYER (WITH FALLBACK MEMORY STORE) ----------------
const memoryFallback = { collection: {}, card_cache: {}, meta: {} };

function openDB() {
  return new Promise((resolve) => {
    if (!('indexedDB' in window)) {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const d = e.target.result;
        if (!d.objectStoreNames.contains('collection')) {
          const store = d.createObjectStore('collection', { keyPath: 'uid' });
          store.createIndex('lang', 'lang', { unique: false });
        }
        if (!d.objectStoreNames.contains('card_cache')) {
          const cache = d.createObjectStore('card_cache', { keyPath: 'uid' });
          cache.createIndex('lang', 'lang', { unique: false });
        }
        if (!d.objectStoreNames.contains('meta')) {
          d.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = (e) => resolve(e.target.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function dbPut(storeName, val) {
  if (!db) {
    const k = storeName === 'meta' ? val.key : val.uid;
    memoryFallback[storeName][k] = structuredClone ? structuredClone(val) : JSON.parse(JSON.stringify(val));
    return Promise.resolve(true);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(val);
    tx.oncomplete = () => resolve(true);
    tx.onerror = (e) => reject(e.target.error);
  });
}

function dbGet(storeName, key) {
  if (!db) {
    return Promise.resolve(memoryFallback[storeName][key] || null);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = (e) => reject(e.target.error);
  });
}

function dbGetAll(storeName) {
  if (!db) {
    return Promise.resolve(Object.values(memoryFallback[storeName]));
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = (e) => reject(e.target.error);
  });
}

function dbDelete(storeName, key) {
  if (!db) {
    delete memoryFallback[storeName][key];
    return Promise.resolve(true);
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = (e) => reject(e.target.error);
  });
}

// ---------------- APP INITIALIZATION & SAFE EVENT DELEGATION ----------------
window.addEventListener('DOMContentLoaded', async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  updateNetworkBadge();
  window.addEventListener('online', updateNetworkBadge);
  window.addEventListener('offline', updateNetworkBadge);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && mediaStream) stopCamera();
  });

  bindUIEvents();

  db = await openDB();

  const existingCache = await dbGetAll('card_cache');
  if (existingCache.length === 0) {
    for (const c of SEED_CARDS) {
      await dbPut('card_cache', c);
    }
  }

  const savedDex = await dbGet('meta', 'pokedex_en');
  if (savedDex && savedDex.data) pokedexEnMap = savedDex.data;

  const savedSets = await dbGet('meta', 'sets_catalog');
  if (savedSets && savedSets.data) {
    setsCatalog = savedSets.data;
    populateSetDropdown();
  }

  const lastSync = await dbGet('meta', 'last_sync');
  if (lastSync) {
    document.getElementById('sync-status-text').textContent =
      `Đồng bộ gần nhất: ${new Date(lastSync.time).toLocaleString('vi-VN')}`;
  } else if (navigator.onLine) {
    syncOfficialCatalog(false);
  }

  await refreshStatsAndUI();
  initSheetSync();
});

function updateNetworkBadge() {
  const pill = document.getElementById('net-status');
  if (!pill) return;
  if (navigator.onLine) {
    pill.textContent = 'Online';
    pill.classList.remove('offline');
  } else {
    pill.textContent = 'Offline Local';
    pill.classList.add('offline');
  }
}

function syncClearBtnVisibility(inputEl) {
  if (!inputEl) return;
  const btn = document.querySelector(`[data-clear-target="${inputEl.id}"]`);
  if (btn) {
    btn.classList.toggle('visible', inputEl.value.length > 0);
  }
}

function bindUIEvents() {
  // Language tabs
  document.querySelectorAll('.lang-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchLang(btn.dataset.lang));
  });

  // Bottom navigation
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => switchView(btn.dataset.view));
  });

  // Sync & Offline Set download
  document.getElementById('btn-sync-db').addEventListener('click', () => syncOfficialCatalog(true));
  document.getElementById('btn-sync-settings').addEventListener('click', () => syncOfficialCatalog(true));
  document.getElementById('btn-download-set').addEventListener('click', downloadFullSetOffline);

  // Filter & Sort collection (debounced for butter-smooth typing on large binders)
  const filterInput = document.getElementById('filter-collection');
  const debouncedRender = debounce(() => renderCollection(), 100);
  filterInput.addEventListener('input', () => {
    syncClearBtnVisibility(filterInput);
    debouncedRender();
  });
  document.getElementById('sort-collection').addEventListener('change', renderCollection);

  // Track clear ('×') buttons & mobile keyboard focus state
  ['filter-collection', 'manual-query', 'manual-set-filter', 'custom-variant-input'].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('input', () => syncClearBtnVisibility(el));
    el.addEventListener('focus', () => document.body.classList.add('keyboard-open'));
    el.addEventListener('blur', () => {
      setTimeout(() => {
        if (!['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName)) {
          document.body.classList.remove('keyboard-open');
        }
      }, 120);
    });
  });

  document.querySelectorAll('.clear-input-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.dataset.clearTarget;
      const inputEl = document.getElementById(targetId);
      if (!inputEl) return;
      inputEl.value = '';
      syncClearBtnVisibility(inputEl);
      inputEl.focus();
      if (targetId === 'filter-collection') renderCollection();
    });
  });

  // Camera, Native Camera, Gallery Photo OCR & Manual Search
  document.getElementById('btn-toggle-cam').addEventListener('click', toggleCamera);
  document.getElementById('btn-capture-ocr').addEventListener('click', captureAndScan);
  document.getElementById('btn-torch').addEventListener('click', toggleTorch);
  document.getElementById('camera-native-input').addEventListener('change', handlePhotoFileOCR);
  document.getElementById('gallery-ocr-input').addEventListener('change', handlePhotoFileOCR);
  document.getElementById('btn-manual-search').addEventListener('click', () => {
    document.getElementById('manual-query').blur();
    manualSearch();
  });
  document.getElementById('manual-query').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.target.blur();
      manualSearch();
    }
  });
  document.getElementById('manual-set-filter').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.target.blur();
      manualSearch();
    }
  });

  // Backup / Export
  document.getElementById('btn-export-json').addEventListener('click', exportBackupJSON);
  document.getElementById('btn-export-csv').addEventListener('click', exportBackupCSV);
  document.getElementById('import-json-input').addEventListener('change', importBackupJSON);

  // Modal 1: Image preview close
  const imgModal = document.getElementById('img-modal');
  document.getElementById('btn-close-modal').addEventListener('click', closeAllModals);
  imgModal.addEventListener('click', (e) => {
    if (e.target === imgModal) closeAllModals();
  });

  // Modal 2: Custom Variant Dialog
  const varModal = document.getElementById('variant-modal');
  document.getElementById('btn-cancel-variant').addEventListener('click', closeAllModals);
  varModal.addEventListener('click', (e) => {
    if (e.target === varModal) closeAllModals();
  });
  document.getElementById('variant-preset-chips').addEventListener('click', (e) => {
    const chip = e.target.closest('.preset-chip');
    if (!chip) return;
    const inp = document.getElementById('custom-variant-input');
    inp.value = chip.dataset.preset;
    syncClearBtnVisibility(inp);
  });
  document.getElementById('btn-save-variant').addEventListener('click', confirmSaveCustomVariant);
  document.getElementById('custom-variant-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      confirmSaveCustomVariant();
    }
  });

  // Close modals on Escape or Android hardware Back button (popstate)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllModals();
  });
  window.addEventListener('popstate', () => {
    if (
      document.getElementById('img-modal').classList.contains('open') ||
      document.getElementById('variant-modal').classList.contains('open')
    ) {
      closeAllModals(true);
    }
  });

  // Delegated clicks for dynamic card lists (+ / - quantity, add custom variant, zoom image, jump to scan)
  document.body.addEventListener('click', async (e) => {
    const jumpBtn = e.target.closest('[data-action="goto-scan"]');
    if (jumpBtn) {
      switchView('scan');
      return;
    }

    const qtyBtn = e.target.closest('[data-action="qty"]');
    if (qtyBtn) {
      const uid = qtyBtn.dataset.uid;
      const variant = qtyBtn.dataset.variant;
      const delta = Number(qtyBtn.dataset.delta);
      await updateCardQty(uid, variant, delta);
      return;
    }

    const addVarBtn = e.target.closest('[data-action="add-variant"]');
    if (addVarBtn) {
      const uid = addVarBtn.dataset.uid;
      await openCustomVariantModal(uid);
      return;
    }

    const thumbImg = e.target.closest('[data-action="zoom-img"]');
    if (thumbImg) {
      openImageModal(
        thumbImg.dataset.low || thumbImg.src,
        thumbImg.dataset.high || thumbImg.src,
        thumbImg.dataset.caption || '',
        thumbImg.dataset.subcaption || ''
      );
    }
  });
}

// ---------------- PROGRESSIVE FULL-ART IMAGE MODAL & CUSTOM VARIANT MODAL ----------------
function openImageModal(lowSrc, highSrc, caption, subcaption) {
  const modal = document.getElementById('img-modal');
  const img = document.getElementById('modal-img-el');
  const statusBadge = document.getElementById('modal-img-status');

  activeModalLoadSeq += 1;
  const seq = activeModalLoadSeq;

  // Immediately show already-loaded low-res thumbnail so old card image NEVER flashes!
  img.onerror = () => {
    img.onerror = null;
    img.src = './icon-192.png';
  };
  img.src = lowSrc || './icon-192.png';

  document.getElementById('modal-caption').textContent = caption;
  document.getElementById('modal-subcaption').textContent = subcaption;
  document.body.classList.add('modal-open');
  modal.classList.add('open');

  try {
    history.pushState({ modalOpen: true }, '');
  } catch {}

  // Preload high-res artwork in background; swap smoothly if available, keep sharp low-res if offline/404
  if (highSrc && highSrc !== lowSrc) {
    statusBadge.textContent = 'Đang tải ảnh HD...';
    statusBadge.classList.add('visible');
    const hdLoader = new Image();
    hdLoader.onload = () => {
      if (seq !== activeModalLoadSeq) return;
      img.src = highSrc;
      statusBadge.classList.remove('visible');
    };
    hdLoader.onerror = () => {
      if (seq !== activeModalLoadSeq) return;
      statusBadge.classList.remove('visible');
    };
    hdLoader.src = highSrc;
  } else {
    statusBadge.classList.remove('visible');
  }
}

async function openCustomVariantModal(uid) {
  pendingVariantUid = uid;
  const card = (await dbGet('card_cache', uid)) || (await dbGet('collection', uid));
  const lbl = document.getElementById('variant-modal-card-lbl');
  lbl.textContent = card
    ? `Thẻ: ${card.englishName} • #${card.numberDisplay} [${card.lang}]`
    : uid;

  const inp = document.getElementById('custom-variant-input');
  inp.value = '';
  syncClearBtnVisibility(inp);

  document.body.classList.add('modal-open');
  document.getElementById('variant-modal').classList.add('open');
  try {
    history.pushState({ modalOpen: true }, '');
  } catch {}
  setTimeout(() => inp.focus(), 60);
}

async function confirmSaveCustomVariant() {
  const inp = document.getElementById('custom-variant-input');
  const cleanV = (inp.value || '').trim();
  const uid = pendingVariantUid;
  if (!cleanV || !uid) {
    closeAllModals();
    return;
  }
  closeAllModals();

  const card = await dbGet('card_cache', uid);
  if (card && !card.variantsAvailable.includes(cleanV)) {
    card.variantsAvailable.push(cleanV);
    await dbPut('card_cache', card);
  }
  await updateCardQty(uid, cleanV, 1);

  // Refresh matching card node in search results IN-PLACE without triggering a slow network search!
  await refreshSingleCardInSearchResults(uid);
}

function closeAllModals(fromPopState = false) {
  activeModalLoadSeq += 1;
  pendingVariantUid = null;
  document.getElementById('img-modal').classList.remove('open');
  document.getElementById('variant-modal').classList.remove('open');
  document.getElementById('modal-img-status').classList.remove('visible');
  document.body.classList.remove('modal-open');
  if (!fromPopState && history.state && history.state.modalOpen) {
    try {
      history.back();
    } catch {}
  }
}

// ---------------- VIEW & TAB SWITCHING ----------------
function switchLang(lang) {
  if (currentLang === lang) return;
  currentLang = lang;
  activeSearchSeq += 1; // Cancel any in-flight search from previous language tab
  document.querySelectorAll('.lang-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === lang);
  });
  document.querySelectorAll('.cur-lang-lbl').forEach((el) => {
    el.textContent = lang;
  });
  populateSetDropdown();
  document.getElementById('search-results').innerHTML = '';
  showAlert('scan-alert', '');
  refreshStatsAndUI();
}

function switchView(viewName) {
  document.querySelectorAll('.view-section').forEach((s) => s.classList.remove('active'));
  document.getElementById(`view-${viewName}`).classList.add('active');
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  if (viewName !== 'scan' && mediaStream) {
    stopCamera();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function showAlert(elId, msg, type = 'info') {
  const el = document.getElementById(elId);
  if (!el) return;
  if (!msg) {
    el.style.display = 'none';
    el.className = 'alert-banner';
    return;
  }
  el.textContent = msg;
  el.className = `alert-banner ${type}`;
  el.style.display = 'block';
}

// ---------------- OFFICIAL CATALOG AUTO-SYNC (TCGdex + PokéAPI) ----------------
function formatPokemonSlugToEnglish(slug) {
  const specialMap = {
    'mr-mime': 'Mr. Mime',
    'mr-rime': 'Mr. Rime',
    'mime-jr': 'Mime Jr.',
    'type-null': 'Type: Null',
    'ho-oh': 'Ho-Oh',
    'porygon-z': 'Porygon-Z',
    'jangmo-o': 'Jangmo-o',
    'hakamo-o': 'Hakamo-o',
    'kommo-o': 'Kommo-o',
    'chien-pao': 'Chien-Pao',
    'ting-lu': 'Ting-Lu',
    'chi-yu': 'Chi-Yu',
    'wo-chien': 'Wo-Chien',
    'nidoran-f': 'Nidoran♀',
    'nidoran-m': 'Nidoran♂',
    'flabebe': 'Flabébé'
  };
  if (specialMap[slug]) return specialMap[slug];
  return slug
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

async function ensurePokedexLoaded() {
  if (Object.keys(pokedexEnMap).length >= 1000 || !navigator.onLine) return;
  try {
    const pokeRes = await fetch('https://pokeapi.co/api/v2/pokemon-species?limit=1050');
    if (pokeRes.ok) {
      const pokeJson = await pokeRes.json();
      pokeJson.results.forEach((item, idx) => {
        const matchId = item.url.match(/\/pokemon-species\/(\d+)\//);
        const dexNumber = matchId ? Number(matchId[1]) : idx + 1;
        pokedexEnMap[dexNumber] = formatPokemonSlugToEnglish(item.name);
      });
      await dbPut('meta', { key: 'pokedex_en', data: pokedexEnMap });
    }
  } catch (e) {
    console.warn('Pokédex sync skipped:', e);
  }
}

async function syncOfficialCatalog(showFeedback = true) {
  if (isSyncingCatalog) return;
  if (!navigator.onLine) {
    if (showFeedback) {
      showAlert(
        'global-alert',
        'Đang ở chế độ Offline. Ứng dụng vẫn hoạt động mượt với dữ liệu đã lưu trên máy.',
        'warning'
      );
    }
    return;
  }

  isSyncingCatalog = true;
  const syncBtnTop = document.getElementById('btn-sync-db');
  const syncBtnSettings = document.getElementById('btn-sync-settings');
  const syncLbl = document.getElementById('btn-sync-label');
  syncBtnTop.disabled = true;
  syncBtnSettings.disabled = true;
  if (syncLbl) syncLbl.textContent = 'Đang tải...';

  try {
    if (showFeedback) {
      showAlert('global-alert', '⏳ Đang cập nhật danh sách Box/Set (EN & JP) và từ điển Pokédex tiếng Anh...', 'info');
    }

    await ensurePokedexLoaded();

    const [enSetsRes, jpSetsRes] = await Promise.all([
      fetch('https://api.tcgdex.net/v2/en/sets'),
      fetch('https://api.tcgdex.net/v2/ja/sets')
    ]);

    if (enSetsRes.ok) setsCatalog.EN = (await enSetsRes.json()).reverse();
    if (jpSetsRes.ok) setsCatalog.JP = (await jpSetsRes.json()).reverse();

    await dbPut('meta', { key: 'sets_catalog', data: setsCatalog });
    const now = Date.now();
    await dbPut('meta', { key: 'last_sync', time: now });

    populateSetDropdown();
    document.getElementById('sync-status-text').textContent =
      `Đã đồng bộ ${setsCatalog.EN.length} Set EN & ${setsCatalog.JP.length} Set JP (${new Date(now).toLocaleString('vi-VN')})`;

    if (showFeedback) {
      showAlert(
        'global-alert',
        `✅ Đã cập nhật ${setsCatalog.EN.length} Box/Set EN & ${setsCatalog.JP.length} Box/Set JP về máy!`,
        'success'
      );
      setTimeout(() => showAlert('global-alert', ''), 3800);
    }
    await refreshStatsAndUI();
  } catch {
    if (showFeedback) {
      showAlert('global-alert', 'Không thể kết nối máy chủ cập nhật lúc này. Vẫn dùng dữ liệu Local.', 'warning');
    }
  } finally {
    isSyncingCatalog = false;
    syncBtnTop.disabled = false;
    syncBtnSettings.disabled = false;
    if (syncLbl) syncLbl.textContent = 'Cập nhật DB';
  }
}

function populateSetDropdown() {
  const select = document.getElementById('offline-set-select');
  if (!select) return;
  const list = setsCatalog[currentLang] || [];
  select.innerHTML = `<option value="">-- Chọn Box / Set (${currentLang}) để tải sẵn về máy --</option>`;
  list.slice(0, 160).forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    const total = s.cardCount?.total || s.cardCount?.official || '?';
    opt.textContent = `[${String(s.id).toUpperCase()}] ${s.name} (${total} lá)`;
    select.appendChild(opt);
  });
}

async function downloadFullSetOffline() {
  if (isDownloadingSet) return;
  const setId = document.getElementById('offline-set-select').value;
  if (!setId) {
    showAlert('global-alert', 'Hãy chọn 1 Box / Set trong danh sách trước khi bấm Tải Set.', 'warning');
    return;
  }
  if (!navigator.onLine) {
    showAlert('global-alert', 'Cần kết nối mạng để tải trọn bộ Set mới về máy.', 'warning');
    return;
  }

  isDownloadingSet = true;
  const dlBtn = document.getElementById('btn-download-set');
  dlBtn.disabled = true;

  const targetLang = currentLang;
  const apiLang = targetLang === 'EN' ? 'en' : 'ja';
  const progressWrap = document.getElementById('set-progress-wrap');
  const progressBar = document.getElementById('set-progress-bar');
  progressWrap.style.display = 'block';
  progressBar.style.width = '4%';

  showAlert('global-alert', `⏳ Đang tải dữ liệu Set ${setId.toUpperCase()} (${targetLang}) về Local...`, 'info');
  try {
    await ensurePokedexLoaded();
    const res = await fetch(`https://api.tcgdex.net/v2/${apiLang}/sets/${encodeURIComponent(setId)}`);
    if (!res.ok) throw new Error('Set fetch failed');
    const setDetail = await res.json();
    const cards = setDetail.cards || [];

    let savedCount = 0;
    const batchSize = 8;
    for (let i = 0; i < cards.length; i += batchSize) {
      const slice = cards.slice(i, i + batchSize);
      await Promise.all(
        slice.map(async (brief) => {
          const detailRes = await fetch(`https://api.tcgdex.net/v2/${apiLang}/cards/${encodeURIComponent(brief.id)}`);
          if (detailRes.ok) {
            const fullCard = await detailRes.json();
            const normalized = normalizeApiCard(fullCard, targetLang, setDetail);
            await dbPut('card_cache', normalized);
            savedCount++;
          }
        })
      );
      const pct = Math.min(100, Math.round(((i + slice.length) / Math.max(1, cards.length)) * 100));
      progressBar.style.width = `${pct}%`;
    }

    showAlert(
      'global-alert',
      `✅ Hoàn tất! Đã lưu ${savedCount} thẻ của "${setDetail.name}" vào bộ nhớ máy để dùng Offline.`,
      'success'
    );
    setTimeout(() => {
      progressWrap.style.display = 'none';
      progressBar.style.width = '0%';
    }, 1500);
    await refreshStatsAndUI();
  } catch {
    progressWrap.style.display = 'none';
    showAlert('global-alert', 'Có lỗi khi tải Set. Vui lòng kiểm tra mạng và thử lại.', 'warning');
  } finally {
    isDownloadingSet = false;
    dlBtn.disabled = false;
  }
}

// ---------------- ENGLISH DISPLAY NAME & SAME-ART VARIANT ENGINE ----------------
function resolveEnglishName(rawCard, lang) {
  const rawName = String(rawCard.name || '').trim();
  if (lang === 'EN') return rawName || 'Unknown Card';

  if (Array.isArray(rawCard.dexId) && rawCard.dexId.length > 0) {
    const names = rawCard.dexId
      .map((id) => pokedexEnMap[Number(id)])
      .filter(Boolean);

    if (names.length > 0) {
      let baseEn = names.join(' & ');

      for (const pre of JP_PREFIX_RULES) {
        if (rawName.startsWith(pre.jp)) {
          baseEn = pre.en + baseEn;
          break;
        }
      }

      for (const suf of JP_SUFFIX_RULES) {
        if (rawName.endsWith(suf.jp)) {
          baseEn = baseEn + suf.en;
          break;
        }
      }
      return baseEn;
    }
  }

  if (rawCard.category === 'Trainer') return `Trainer (${rawName})`;
  if (rawCard.category === 'Energy') return `Energy (${rawName})`;
  return rawName || 'Unknown JP Card';
}

function extractSameArtworkVariants(rawCard, lang, setId = '') {
  const list = [];
  const v = rawCard.variants || {};
  const upperSet = String(setId || rawCard.set?.id || '').toUpperCase();
  const rarity = String(rawCard.rarity || '').toUpperCase();

  if (lang === 'EN') {
    if (v.normal) list.push('Normal');
    if (v.holo) list.push('Holofoil');
    if (v.reverse) list.push('Reverse Holo');
    if (v.firstEdition) list.push('1st Edition');
    if (v.wPromo) list.push('Promo Stamp');
    if ((upperSet === 'SV08.5' || upperSet === 'SV8PT5') && v.reverse) {
      list.push('Poké Ball Etched', 'Master Ball Etched');
    }
  } else {
    const isHighSecret = ['SAR', 'SR', 'UR', 'AR', 'CHR', 'CSR', 'HR', 'MUR'].includes(rarity);
    if (upperSet === 'SV2A' && !isHighSecret && !rarity.includes('RR')) {
      list.push('Normal / Holo', 'Poké Ball Mirror', 'Master Ball Mirror');
    } else if (upperSet === 'SV8A' && !isHighSecret && !rarity.includes('RR')) {
      list.push('Normal / Holo', 'Poké Ball Mirror', 'Master Ball Mirror');
    } else {
      if (v.normal) list.push('Normal');
      if (v.holo) list.push('Holofoil');
      if (v.reverse) list.push('Mirror / Reverse Holo');
      if (v.firstEdition) list.push('1st Edition (JP)');
    }
  }

  if (list.length === 0) {
    if (rarity && !['NONE', 'COMMON', 'UNCOMMON', 'C', 'U'].includes(rarity)) {
      list.push('Holofoil');
    } else {
      list.push('Standard Print');
    }
  }

  return Array.from(new Set(list));
}

function normalizeApiCard(rawCard, lang, setDetail = null) {
  const setCode = rawCard.set?.id || setDetail?.id || 'SET';
  const printedTotal =
    rawCard.set?.cardCount?.official ||
    setDetail?.cardCount?.official ||
    rawCard.set?.cardCount?.total ||
    setDetail?.cardCount?.total ||
    '?';
  const localId = String(rawCard.localId || '');
  const englishName = resolveEnglishName(rawCard, lang);
  const variantsAvailable = extractSameArtworkVariants(rawCard, lang, setCode);
  const imgLow = rawCard.image ? `${rawCard.image}/low.webp` : './icon-192.png';
  const imgHigh = rawCard.image ? `${rawCard.image}/high.webp` : imgLow;

  const setName = setDetail?.name || rawCard.set?.name || setCode;
  const boxInfo =
    lang === 'JP'
      ? `JP Booster Box / Pack: ${setName} [${String(setCode).toUpperCase()}]`
      : `EN Expansion Box / Booster / ETB: ${setName} [${String(setCode).toUpperCase()}]`;

  return {
    uid: `${lang}_${rawCard.id}`,
    lang,
    cardId: rawCard.id,
    localId,
    printedTotal: String(printedTotal),
    numberDisplay: `${localId}/${printedTotal}`,
    englishName,
    originalName: rawCard.name || englishName,
    setCode: String(setCode),
    setName: String(setName),
    boxInfo,
    rarity: rawCard.rarity || 'Promo / Unspecified',
    variantsAvailable,
    image: imgLow,
    imageHigh: imgHigh
  };
}

// ---------------- SMART SEARCH (RACE-GUARDED, LOCAL CACHE + LIVE TCGDEX) ----------------
async function manualSearch(prefilledQuery = null) {
  const queryInput = document.getElementById('manual-query');
  if (prefilledQuery !== null && queryInput) {
    queryInput.value = prefilledQuery;
    syncClearBtnVisibility(queryInput);
  }
  const qRaw = (prefilledQuery !== null ? prefilledQuery : queryInput.value).trim();
  const setFilterRaw = document.getElementById('manual-set-filter').value.trim().toLowerCase();

  if (!qRaw) {
    showAlert('scan-alert', 'Vui lòng nhập tên tiếng Anh (VD: Charizard, Pikachu) hoặc mã số thẻ (VD: 025/165).', 'warning');
    return;
  }

  activeSearchSeq += 1;
  const searchSeq = activeSearchSeq;
  const searchLang = currentLang;
  const searchBtn = document.getElementById('btn-manual-search');
  searchBtn.disabled = true;

  showAlert('scan-alert', `🔍 Đang tìm thẻ bản ${searchLang} cho "${qRaw}"...`, 'info');
  document.getElementById('search-results').innerHTML = '';

  try {
    const slashMatch = qRaw.match(/(?:([A-Za-z]{1,5}\d[A-Za-z0-9.]*)\s+)?([A-Za-z]{0,3}\d{1,4})\s*\/\s*([A-Za-z]{0,3}\d{1,4})/);
    const inlineSetHint = slashMatch && slashMatch[1] ? slashMatch[1].toLowerCase() : '';
    const effectiveSetFilter = setFilterRaw || inlineSetHint;
    const alnumCodeOnly = !slashMatch && /^[A-Za-z]{0,3}\d{1,4}$/.test(qRaw) ? qRaw : null;

    const stripZeros = (s) => String(s || '').toUpperCase().replace(/^0+(\d)/, '$1');

    // 1. Query Local IndexedDB cache immediately
    const allCached = (await dbGetAll('card_cache')).filter((c) => c.lang === searchLang);
    const matched = allCached.filter((c) => {
      if (
        effectiveSetFilter &&
        !c.setCode.toLowerCase().includes(effectiveSetFilter) &&
        !c.setCode.toLowerCase().replace(/\./g, '').includes(effectiveSetFilter.replace(/\./g, '')) &&
        !c.setName.toLowerCase().includes(effectiveSetFilter)
      ) {
        return false;
      }
      if (slashMatch) {
        const num = stripZeros(slashMatch[2]);
        const tot = stripZeros(slashMatch[3]);
        return stripZeros(c.localId) === num && (c.printedTotal === '?' || stripZeros(c.printedTotal) === tot);
      }
      if (alnumCodeOnly) {
        return stripZeros(c.localId) === stripZeros(alnumCodeOnly);
      }
      return (
        c.englishName.toLowerCase().includes(qRaw.toLowerCase()) ||
        c.originalName.toLowerCase().includes(qRaw.toLowerCase()) ||
        c.cardId.toLowerCase().includes(qRaw.toLowerCase())
      );
    });

    // Render cached hits right away if available while checking live updates
    if (matched.length > 0 && searchSeq === activeSearchSeq) {
      await renderSearchResults(matched);
    }

    // 2. Live query to TCGdex if online
    if (navigator.onLine) {
      try {
        await ensurePokedexLoaded();
        if (searchSeq !== activeSearchSeq) return;
        const apiLang = searchLang === 'EN' ? 'en' : 'ja';

        if (slashMatch) {
          const rawLocal = slashMatch[2];
          const trimmedLocal = rawLocal.replace(/^0+(\d)/, '$1');
          let res = await fetch(`https://api.tcgdex.net/v2/${apiLang}/cards?localId=${encodeURIComponent(rawLocal)}`);
          let list = res.ok ? await res.json() : [];
          if (trimmedLocal !== rawLocal) {
            const res2 = await fetch(`https://api.tcgdex.net/v2/${apiLang}/cards?localId=${encodeURIComponent(trimmedLocal)}`);
            if (res2.ok) list = [...list, ...(await res2.json())];
          }
          await hydrateAndMergeCards(list, matched, apiLang, searchLang, effectiveSetFilter, slashMatch[3]);
        } else if (alnumCodeOnly) {
          const trimmed = alnumCodeOnly.replace(/^0+(\d)/, '$1');
          const res = await fetch(`https://api.tcgdex.net/v2/${apiLang}/cards?localId=${encodeURIComponent(alnumCodeOnly)}`);
          let list = res.ok ? await res.json() : [];
          if (trimmed !== alnumCodeOnly) {
            const res2 = await fetch(`https://api.tcgdex.net/v2/${apiLang}/cards?localId=${encodeURIComponent(trimmed)}`);
            if (res2.ok) list = [...list, ...(await res2.json())];
          }
          await hydrateAndMergeCards(list, matched, apiLang, searchLang, effectiveSetFilter, null);
        } else if (searchLang === 'EN') {
          const res = await fetch(`https://api.tcgdex.net/v2/en/cards?name=${encodeURIComponent(qRaw)}`);
          if (res.ok) {
            const list = await res.json();
            await hydrateAndMergeCards(list, matched, 'en', searchLang, effectiveSetFilter, null);
          }
        } else {
          const cleanSpeciesQuery = qRaw
            .toLowerCase()
            .replace(/^(radiant|hisuian|galarian|alolan|paldean|mega|m)\s+/i, '')
            .replace(/[\s-]+(ex|gx|vmax|vstar|v-union|v|lv\.x|break|star)$/i, '')
            .trim();

          const exactDex = [];
          const partialDex = [];
          for (const [id, enName] of Object.entries(pokedexEnMap)) {
            const low = enName.toLowerCase();
            if (low === cleanSpeciesQuery) exactDex.push(id);
            else if (cleanSpeciesQuery.length >= 3 && low.includes(cleanSpeciesQuery)) partialDex.push(id);
          }
          const targetDexIds = [...exactDex, ...partialDex].slice(0, 3);

          for (const dexId of targetDexIds) {
            const res = await fetch(`https://api.tcgdex.net/v2/ja/cards?dexId=${encodeURIComponent(dexId)}`);
            if (res.ok) {
              const list = await res.json();
              await hydrateAndMergeCards(list, matched, 'ja', searchLang, effectiveSetFilter, null);
            }
          }

          const directRes = await fetch(`https://api.tcgdex.net/v2/ja/cards?name=${encodeURIComponent(qRaw)}`);
          if (directRes.ok) {
            const directList = await directRes.json();
            await hydrateAndMergeCards(directList, matched, 'ja', searchLang, effectiveSetFilter, null);
          }
        }
      } catch (e) {
        console.warn('Live search fallback to IndexedDB cache:', e);
      }
    }

    if (searchSeq !== activeSearchSeq) return;

    if (matched.length === 0) {
      showAlert(
        'scan-alert',
        `Không tìm thấy thẻ "${qRaw}" ở bản ${searchLang}. Hãy kiểm tra lại tab EN/JP hoặc gõ mã số dạng 025/165.`,
        'warning'
      );
      return;
    }

    showAlert('scan-alert', `✅ Tìm thấy ${matched.length} thẻ bản ${searchLang} (đã tự lưu vào máy).`, 'success');
    await renderSearchResults(matched);
  } finally {
    if (searchSeq === activeSearchSeq) {
      searchBtn.disabled = false;
    }
  }
}

async function hydrateAndMergeCards(briefList, targetArray, apiLang, cardLang, setFilter, expectedPrintedTotal) {
  if (!Array.isArray(briefList) || briefList.length === 0) return;

  const seenIds = new Set();
  let uniqueBriefs = [];
  for (let i = briefList.length - 1; i >= 0; i--) {
    const b = briefList[i];
    if (b && b.id && !seenIds.has(b.id)) {
      seenIds.add(b.id);
      uniqueBriefs.push(b);
    }
  }

  if (setFilter) {
    const normFilter = setFilter.replace(/\./g, '').toLowerCase();
    const setMatched = uniqueBriefs.filter((b) => {
      const idLow = b.id.toLowerCase();
      return idLow.includes(setFilter) || idLow.replace(/\./g, '').includes(normFilter);
    });
    if (setMatched.length > 0) uniqueBriefs = setMatched;
  }

  const stripZeros = (s) => String(s || '').toUpperCase().replace(/^0+(\d)/, '$1');
  const maxInspect = expectedPrintedTotal ? 36 : 16;
  const slice = uniqueBriefs.slice(0, maxInspect);

  const hydrated = await Promise.all(
    slice.map(async (b) => {
      const uid = `${cardLang}_${b.id}`;
      const cached = await dbGet('card_cache', uid);
      if (cached) return cached;
      try {
        const r = await fetch(`https://api.tcgdex.net/v2/${apiLang}/cards/${encodeURIComponent(b.id)}`);
        if (!r.ok) return null;
        const full = await r.json();
        const norm = normalizeApiCard(full, cardLang);
        await dbPut('card_cache', norm);
        return norm;
      } catch {
        return null;
      }
    })
  );

  for (const item of hydrated) {
    if (!item) continue;
    if (expectedPrintedTotal) {
      const exp = stripZeros(expectedPrintedTotal);
      const got = stripZeros(item.printedTotal);
      if (got !== '?' && got !== exp) continue;
    }
    if (!targetArray.some((x) => x.uid === item.uid)) {
      targetArray.push(item);
    }
  }
}

// ---------------- CARD RENDERING & QUANTITY / VARIANT MANAGEMENT ----------------
// Uses data-card-uid, data-total-for, data-qty-uid, data-qty-variant (ZERO duplicate DOM IDs across views!)
async function renderSearchResults(cards) {
  const container = document.getElementById('search-results');
  container.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const card of cards) {
    const owned = (await dbGet('collection', card.uid)) || { ...card, quantities: {} };
    frag.appendChild(createCardDOM(card, owned));
  }
  container.appendChild(frag);
}

async function refreshSingleCardInSearchResults(uid) {
  const container = document.getElementById('search-results');
  if (!container) return;
  const existingNode = Array.from(container.querySelectorAll('.tcg-item')).find(
    (el) => el.dataset.cardUid === uid
  );
  if (!existingNode) return;
  const card = (await dbGet('card_cache', uid)) || (await dbGet('collection', uid));
  if (!card) return;
  const owned = (await dbGet('collection', uid)) || { ...card, quantities: {} };
  container.replaceChild(createCardDOM(card, owned), existingNode);
}

function createCardDOM(card, ownedRecord) {
  const div = document.createElement('div');
  div.className = 'tcg-item';
  div.dataset.cardUid = card.uid;

  const langBadgeClass = card.lang === 'EN' ? 'en' : 'jp';
  const allVariants = Array.from(
    new Set([...(card.variantsAvailable || []), ...Object.keys(ownedRecord.quantities || {})])
  );
  const variantCount = allVariants.length;
  const totalCardOwned = Object.values(ownedRecord.quantities || {}).reduce((a, b) => a + b, 0);

  const subOriginal =
    card.lang === 'JP' && card.originalName && card.originalName !== card.englishName
      ? `<span class="jp-orig-name">(${escapeHTML(card.originalName)})</span>`
      : '';

  const ownedBadge =
    totalCardOwned > 0
      ? `<span class="badge total-owned" data-total-for="${escapeHTML(card.uid)}">Đang có: ${totalCardOwned}</span>`
      : `<span class="badge total-owned" data-total-for="${escapeHTML(card.uid)}" style="display:none;">Đang có: 0</span>`;

  let variantsHTML = '';
  allVariants.forEach((vName) => {
    const qty = ownedRecord.quantities?.[vName] || 0;
    variantsHTML += `
      <div class="variant-row">
        <span class="variant-label"><svg width="13" height="13" viewBox="0 0 24 24" style="vertical-align:-2px;"><circle cx="12" cy="12" r="10" fill="#EF4444" stroke="#1F2430" stroke-width="2.2"/><path d="M2 12a10 10 0 0 0 20 0Z" fill="#FFFFFF" stroke="#1F2430" stroke-width="2.2"/><circle cx="12" cy="12" r="3" fill="#FFCB05" stroke="#1F2430" stroke-width="2"/></svg> <span>${escapeHTML(vName)}</span></span>
        <div class="qty-controls">
          <button class="qty-btn" type="button" data-action="qty" data-uid="${escapeHTML(card.uid)}" data-variant="${escapeHTML(vName)}" data-delta="-1" aria-label="Giảm">−</button>
          <span class="qty-val" data-qty-uid="${escapeHTML(card.uid)}" data-qty-variant="${escapeHTML(vName)}">${qty}</span>
          <button class="qty-btn plus" type="button" data-action="qty" data-uid="${escapeHTML(card.uid)}" data-variant="${escapeHTML(vName)}" data-delta="1" aria-label="Tăng">+</button>
        </div>
      </div>
    `;
  });

  const captionText = `${card.englishName} • #${card.numberDisplay} [${card.lang}]`;
  const subCaptionText = `${card.rarity} • ${card.setName}`;

  div.innerHTML = `
    <div class="thumb-wrap">
      <img
        class="tcg-thumb"
        src="${escapeHTML(card.image)}"
        data-low="${escapeHTML(card.image)}"
        data-high="${escapeHTML(card.imageHigh || card.image)}"
        data-caption="${escapeHTML(captionText)}"
        data-subcaption="${escapeHTML(subCaptionText)}"
        data-action="zoom-img"
        alt="${escapeHTML(card.englishName)}"
        loading="lazy"
        onerror="this.onerror=null; this.src='./icon-192.png';"
      />
      <span class="zoom-hint-pill">🔍 HD</span>
    </div>
    <div class="tcg-info">
      <h3>
        <span>${escapeHTML(card.englishName)}</span>
        ${subOriginal}
        <span class="badge ${langBadgeClass}">${escapeHTML(card.lang)}</span>
      </h3>
      <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:6px;">
        <span class="badge rarity">★ ${escapeHTML(card.rarity)}</span>
        <span class="badge variants">${variantCount} phiên bản in</span>
        ${ownedBadge}
      </div>
      <div class="meta-line"><b>Mã thẻ:</b> #${escapeHTML(card.numberDisplay)} (${escapeHTML(card.setCode.toUpperCase())})</div>
      <div class="meta-line"><b>Box / Set:</b> ${escapeHTML(card.boxInfo)}</div>
      <div style="margin-top:6px;">${variantsHTML}</div>
      <button class="add-variant-btn" type="button" data-action="add-variant" data-uid="${escapeHTML(card.uid)}">
        + Thêm bản in đặc biệt (Stamp / Promo / Ball Foil)
      </button>
    </div>
  `;
  return div;
}

async function updateCardQty(uid, variantName, delta) {
  let card = await dbGet('card_cache', uid);
  let record = await dbGet('collection', uid);

  if (!record) {
    if (!card) return;
    record = { ...card, quantities: {}, updatedAt: Date.now() };
  }
  if (!card) card = record;

  const current = record.quantities[variantName] || 0;
  const next = Math.max(0, current + delta);
  if (next === 0) {
    delete record.quantities[variantName];
  } else {
    record.quantities[variantName] = next;
  }
  record.updatedAt = Date.now();

  const totalRemaining = Object.values(record.quantities).reduce((a, b) => a + b, 0);
  if (totalRemaining === 0) {
    await dbDelete('collection', uid);
  } else {
    await dbPut('collection', record);
  }
  queueSheetOp(uid, totalRemaining === 0 ? null : record);

  // Update ALL matching counters & badges across both Search Results & Collection views cleanly!
  document.querySelectorAll('.qty-val').forEach((el) => {
    if (el.dataset.qtyUid === uid && el.dataset.qtyVariant === variantName) {
      el.textContent = next;
    }
  });

  document.querySelectorAll('[data-total-for]').forEach((badge) => {
    if (badge.dataset.totalFor === uid) {
      if (totalRemaining > 0) {
        badge.style.display = 'inline-block';
        badge.textContent = `Đang có: ${totalRemaining}`;
      } else {
        badge.style.display = 'none';
      }
    }
  });

  await refreshStatsAndUI();
}

async function refreshStatsAndUI() {
  const allOwned = await dbGetAll('collection');
  const allCache = await dbGetAll('card_cache');

  let totalEN = 0;
  let totalJP = 0;
  let uniqueCurLang = 0;

  allOwned.forEach((item) => {
    const sum = Object.values(item.quantities || {}).reduce((a, b) => a + b, 0);
    if (item.lang === 'EN') totalEN += sum;
    if (item.lang === 'JP') totalJP += sum;
    if (item.lang === currentLang && sum > 0) uniqueCurLang++;
  });

  document.getElementById('tab-count-en').textContent = totalEN;
  document.getElementById('tab-count-jp').textContent = totalJP;
  document.getElementById('stat-total-qty').textContent = currentLang === 'EN' ? totalEN : totalJP;
  document.getElementById('stat-unique-cards').textContent = uniqueCurLang;

  const downloadedSetsCount = (setsCatalog[currentLang] || []).length;
  const cachedSetCodes = new Set(allCache.filter((c) => c.lang === currentLang).map((c) => c.setCode)).size;
  document.getElementById('stat-cached-sets').textContent =
    downloadedSetsCount > 0 ? `${cachedSetCodes}/${downloadedSetsCount}` : cachedSetCodes;

  await renderCollection();
}

async function renderCollection() {
  const container = document.getElementById('collection-container');
  const filterVal = (document.getElementById('filter-collection')?.value || '').trim().toLowerCase();
  const sortMode = document.getElementById('sort-collection')?.value || 'recent';
  const allOwned = (await dbGetAll('collection')).filter((item) => item.lang === currentLang);

  const filtered = allOwned.filter((c) => {
    if (!filterVal) return true;
    const cleanNum = filterVal.replace(/^#/, '');
    return (
      c.englishName.toLowerCase().includes(filterVal) ||
      (c.originalName || '').toLowerCase().includes(filterVal) ||
      c.numberDisplay.toLowerCase().includes(cleanNum) ||
      c.setCode.toLowerCase().includes(filterVal) ||
      c.boxInfo.toLowerCase().includes(filterVal) ||
      c.rarity.toLowerCase().includes(filterVal)
    );
  });

  const sumQty = (item) => Object.values(item.quantities || {}).reduce((a, b) => a + b, 0);

  filtered.sort((a, b) => {
    if (sortMode === 'qty_desc') return sumQty(b) - sumQty(a);
    if (sortMode === 'name_asc') return a.englishName.localeCompare(b.englishName);
    if (sortMode === 'num_asc') {
      const na = parseInt(String(a.localId).replace(/\D/g, ''), 10) || 0;
      const nb = parseInt(String(b.localId).replace(/\D/g, ''), 10) || 0;
      return na - nb;
    }
    return (b.updatedAt || 0) - (a.updatedAt || 0);
  });

  container.innerHTML = '';
  if (filtered.length === 0) {
    const isFiltering = filterVal.length > 0 && allOwned.length > 0;
    container.innerHTML = isFiltering
      ? `
        <div class="card-box" style="text-align:center; padding:24px 16px;">
          <p style="font-weight:800; margin-bottom:6px;">Không có thẻ ${currentLang} nào khớp với "${escapeHTML(filterVal)}"</p>
          <p class="small-hint">Hãy thử từ khóa khác hoặc bấm nút × trên ô lọc.</p>
        </div>
      `
      : `
        <div class="card-box" style="text-align:center; padding:28px 16px;">
          <div><svg width="54" height="54" viewBox="0 0 64 64" style="margin-bottom:8px;"><circle cx="32" cy="32" r="28" fill="#EF4444" stroke="#1F2430" stroke-width="4"/><path d="M4 32a28 28 0 0 0 56 0Z" fill="#FFFFFF" stroke="#1F2430" stroke-width="4"/><line x1="4" y1="32" x2="60" y2="32" stroke="#1F2430" stroke-width="4.5"/><circle cx="32" cy="32" r="9" fill="#FFFFFF" stroke="#1F2430" stroke-width="4"/><circle cx="32" cy="32" r="4" fill="#38BDF8"/></svg></div>
          <p style="font-weight:800; margin-bottom:6px;">Chưa có thẻ bản ${currentLang} nào trong Binder</p>
          <p class="small-hint" style="margin-bottom:14px;">Bấm sang mục <b>Quét PokéDex</b> để quét camera, chọn ảnh thẻ hoặc tra cứu nhanh theo mã số.</p>
          <button class="primary-btn" type="button" data-action="goto-scan">+ Quét / Thêm thẻ ${currentLang} ngay</button>
        </div>
      `;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const item of filtered) {
    frag.appendChild(createCardDOM(item, item));
  }
  container.appendChild(frag);
}

// ---------------- CAMERA STREAM, TORCH, FOIL GLARE CHECK & PREPROCESSED OCR ----------------
async function toggleCamera() {
  if (mediaStream) {
    stopCamera();
    return;
  }
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1440 }
      },
      audio: false
    });
    const video = document.getElementById('camera-stream');
    video.srcObject = mediaStream;
    document.getElementById('camera-box').style.display = 'block';
    document.getElementById('btn-capture-ocr').style.display = 'inline-block';
    document.getElementById('btn-toggle-cam').textContent = 'Tắt Camera';

    const track = mediaStream.getVideoTracks()[0];
    const caps = track && track.getCapabilities ? track.getCapabilities() : {};
    if (caps.torch) {
      document.getElementById('btn-torch').style.display = 'inline-block';
    }

    showAlert('scan-alert', 'Đưa góc dưới thẻ (có mã số như 025/165) vào khung vàng rồi bấm Chụp & Quét mã.', 'info');
  } catch {
    showAlert(
      'scan-alert',
      'Không mở được Camera trực tiếp (cần chạy qua HTTPS/localhost và cấp quyền Camera). Bạn có thể bấm "📷 Chụp nét" hoặc "🖼️ Chọn từ Thư viện" ngay bên cạnh!',
      'warning'
    );
  }
}

async function toggleTorch() {
  if (!mediaStream) return;
  try {
    const track = mediaStream.getVideoTracks()[0];
    torchEnabled = !torchEnabled;
    await track.applyConstraints({ advanced: [{ torch: torchEnabled }] });
    document.getElementById('btn-torch').textContent = torchEnabled ? '⚡ Tắt Flash' : '⚡ Đèn Flash';
  } catch {
    torchEnabled = false;
    showAlert('scan-alert', 'Thiết bị này không hỗ trợ bật đèn Flash từ trình duyệt.', 'warning');
  }
}

function stopCamera() {
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  torchEnabled = false;
  document.getElementById('camera-box').style.display = 'none';
  document.getElementById('btn-capture-ocr').style.display = 'none';
  document.getElementById('btn-torch').style.display = 'none';
  document.getElementById('btn-torch').textContent = '⚡ Đèn Flash';
  document.getElementById('btn-toggle-cam').textContent = 'Bật Camera';
}

function analyzeAndEnhanceCanvas(ctx, width, height) {
  const imageData = ctx.getImageData(0, 0, width, height);
  const d = imageData.data;
  let brightPixels = 0;
  let sumLum = 0;
  let edgeEnergy = 0;
  const totalPixels = width * height;

  const gray = new Float32Array(totalPixels);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const r = d[i];
    const g = d[i + 1];
    const b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[p] = lum;
    sumLum += lum;
    if (r > 244 && g > 244 && b > 244) brightPixels++;
  }

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const gx = Math.abs(gray[idx + 1] - gray[idx - 1]);
      const gy = Math.abs(gray[idx + width] - gray[idx - width]);
      edgeEnergy += gx + gy;
    }
  }

  const glareRatio = brightPixels / Math.max(1, totalPixels);
  const avgLum = sumLum / Math.max(1, totalPixels);
  const sharpness = edgeEnergy / Math.max(1, totalPixels);

  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    let norm = ((gray[p] - avgLum) * 1.65) + 128;
    norm = Math.max(0, Math.min(255, norm));
    d[i] = norm;
    d[i + 1] = norm;
    d[i + 2] = norm;
  }
  ctx.putImageData(imageData, 0, 0);

  return {
    hasGlare: glareRatio > 0.24,
    tooDark: avgLum < 36,
    tooBlurry: sharpness < 7.5,
    glarePercent: Math.round(glareRatio * 100)
  };
}

async function runOCROnCanvas(canvas) {
  if (!canvas.width || !canvas.height) return;
  const ctx = canvas.getContext('2d');
  const quality = analyzeAndEnhanceCanvas(ctx, canvas.width, canvas.height);

  if (quality.hasGlare) {
    showAlert(
      'scan-alert',
      `⚠️ Phát hiện thẻ Foil bị lóa sáng (${quality.glarePercent}% vùng phản chiếu trắng). Hãy nghiêng nhẹ thẻ khoảng 15° tránh ánh đèn rồi chụp lại, hoặc nhập tay mã số bên dưới!`,
      'warning'
    );
    return;
  }
  if (quality.tooDark) {
    showAlert('scan-alert', '⚠️ Ảnh quá tối nên khó đọc mã thẻ. Hãy bật đèn/đưa ra chỗ sáng rồi quét lại.', 'warning');
    return;
  }
  if (quality.tooBlurry) {
    showAlert('scan-alert', '⚠️ Ảnh đang bị rung hoặc out nét. Hãy giữ máy ổn định cách thẻ ~12cm rồi chụp lại.', 'warning');
    return;
  }

  if (typeof Tesseract === 'undefined') {
    showAlert('scan-alert', 'Thư viện OCR chưa tải xong (cần mạng ở lần mở đầu tiên). Vui lòng nhập mã số thẻ ở ô bên dưới.', 'warning');
    return;
  }

  const capBtn = document.getElementById('btn-capture-ocr');
  if (capBtn) capBtn.disabled = true;
  showAlert('scan-alert', '⏳ Đang nhận diện mã số thẻ & mã Set...', 'info');

  try {
    const { data } = await Tesseract.recognize(canvas, 'eng');
    const rawText = (data.text || '').replace(/\s+/g, ' ').trim();

    const numMatch = rawText.match(/([A-Za-z]{0,3}\d{1,4})\s*\/\s*([A-Za-z]{0,3}\d{1,4})/);
    const textWithoutNum = numMatch ? rawText.replace(numMatch[0], ' ') : rawText;
    const setMatch = textWithoutNum.match(/\b([A-Za-z]{1,5}\d[A-Za-z0-9.]{0,4})\b/);

    if (numMatch) {
      const detectedCode = `${numMatch[1]}/${numMatch[2]}`;
      const qEl = document.getElementById('manual-query');
      qEl.value = detectedCode;
      syncClearBtnVisibility(qEl);
      if (setMatch) {
        const sEl = document.getElementById('manual-set-filter');
        sEl.value = setMatch[1];
        syncClearBtnVisibility(sEl);
      }
      await manualSearch(detectedCode);
    } else {
      showAlert(
        'scan-alert',
        `⚠️ Hoa văn Foil che khuất mã thẻ nên chưa bắt chuẩn dạng XXX/YYY (đọc được: "${rawText.slice(0, 30) || 'không rõ'}"). Hãy chụp lại góc dưới thẻ hoặc gõ nhanh mã số bên dưới!`,
        'warning'
      );
    }
  } catch {
    showAlert('scan-alert', '⚠️ Không đọc được chữ từ ảnh. Vui lòng chụp lại hoặc nhập tay mã số.', 'warning');
  } finally {
    if (capBtn) capBtn.disabled = false;
  }
}

async function captureAndScan() {
  const video = document.getElementById('camera-stream');
  if (!video || !video.videoWidth) return;

  const canvas = document.getElementById('capture-canvas');
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const cropW = Math.floor(vw * 0.84);
  const cropH = Math.floor(vh * 0.28);
  const cropX = Math.floor((vw - cropW) / 2);
  const cropY = Math.floor(vh * 0.66);

  canvas.width = cropW;
  canvas.height = cropH;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

  await runOCROnCanvas(canvas);
}

async function handlePhotoFileOCR(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  const img = new Image();
  const objectUrl = URL.createObjectURL(file);
  img.onload = async () => {
    const canvas = document.getElementById('capture-canvas');
    const isPortraitFullCard = img.height > img.width * 1.15;
    const sx = 0;
    const sy = isPortraitFullCard ? Math.floor(img.height * 0.62) : 0;
    const sw = img.width;
    const sh = isPortraitFullCard ? Math.floor(img.height * 0.38) : img.height;

    const scale = Math.min(1, 1400 / Math.max(1, sw));
    canvas.width = Math.max(1, Math.floor(sw * scale));
    canvas.height = Math.max(1, Math.floor(sh * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(objectUrl);
    event.target.value = '';
    await runOCROnCanvas(canvas);
  };
  img.onerror = () => {
    URL.revokeObjectURL(objectUrl);
    event.target.value = '';
    showAlert('scan-alert', '⚠️ Định dạng ảnh không hỗ trợ (hãy chọn ảnh JPG, PNG hoặc WebP).', 'warning');
  };
  img.src = objectUrl;
}

// ---------------- BACKUP & EXPORT (JSON + CSV) ----------------
async function exportBackupJSON() {
  const collection = await dbGetAll('collection');
  const payload = {
    exportedAt: new Date().toISOString(),
    app: 'PokeVaultTCGDex_v3.1',
    collection
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pokevault-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

async function exportBackupCSV() {
  const collection = await dbGetAll('collection');
  if (collection.length === 0) {
    showAlert('global-alert', 'Bộ sưu tập đang trống, chưa có dữ liệu để xuất CSV.', 'warning');
    return;
  }
  const rows = [
    ['Language', 'English Name', 'Original Name', 'Collector Number', 'Set Code', 'Box / Set', 'Rarity', 'Print Variant', 'Quantity']
  ];
  collection.forEach((item) => {
    Object.entries(item.quantities || {}).forEach(([variant, qty]) => {
      rows.push([
        item.lang,
        item.englishName,
        item.originalName || item.englishName,
        item.numberDisplay,
        item.setCode,
        item.boxInfo,
        item.rarity,
        variant,
        String(qty)
      ]);
    });
  });

  const csvContent =
    '\uFEFF' +
    rows
      .map((r) => r.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(','))
      .join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pokevault-collection-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

async function importBackupJSON(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    if (!Array.isArray(parsed.collection)) throw new Error('Invalid JSON');
    let importedCount = 0;
    for (const item of parsed.collection) {
      if (!item || !item.uid || !item.lang || typeof item.quantities !== 'object') continue;
      await dbPut('collection', item);
      await dbPut('card_cache', item);
      queueSheetOp(item.uid, item);
      importedCount++;
    }
    event.target.value = '';
    showAlert('global-alert', `✅ Đã khôi phục thành công ${importedCount} mã thẻ vào máy!`, 'success');
    await refreshStatsAndUI();
  } catch {
    event.target.value = '';
    showAlert('global-alert', 'File JSON không đúng định dạng sao lưu của PokéVault.', 'warning');
  }
}

// ---------------- GOOGLE SHEETS CLOUD SYNC (Apps Script Web App) ----------------
const SHEET_LINK_KEY = 'pv_sheet_link';
const SHEET_QUEUE_KEY = 'pv_sheet_queue';
const SHEET_LINKED_KEY = 'pv_sheet_linked';
let sheetFlushTimer = null;
let sheetSyncBusy = false;
let sheetLastPull = 0;

function lsGet(key, fallback = null) {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v;
  } catch {
    return fallback;
  }
}
function lsSet(key, val) {
  try {
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, val);
  } catch {}
}

function parseSheetLink(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    const k = u.searchParams.get('k');
    if (u.protocol !== 'https:' || !/(^|\.)script\.google\.com$/.test(u.hostname)) return null;
    if (!/\/exec$/.test(u.pathname) || !k) return null;
    return { base: u.origin + u.pathname, k };
  } catch {
    return null;
  }
}
function getSheetConn() {
  return parseSheetLink(lsGet(SHEET_LINK_KEY));
}
function loadSheetQueue() {
  try {
    return JSON.parse(lsGet(SHEET_QUEUE_KEY, '{}')) || {};
  } catch {
    return {};
  }
}
function saveSheetQueue(q) {
  lsSet(SHEET_QUEUE_KEY, Object.keys(q).length ? JSON.stringify(q) : null);
}

function setSheetStatus(msg) {
  const el = document.getElementById('sheet-sync-status');
  if (el) el.textContent = msg;
}
function describeSheetState() {
  const conn = getSheetConn();
  if (!conn) return 'Chưa kết nối Google Sheets — dữ liệu chỉ lưu trên máy này.';
  const pending = Object.keys(loadSheetQueue()).length;
  if (pending > 0) return `☁️ Đã kết nối • còn ${pending} thay đổi chờ gửi lên Google Sheets.`;
  return '☁️ Đã kết nối Google Sheets • mọi thay đổi đã được lưu online.';
}

function queueSheetOp(uid, record) {
  if (!getSheetConn()) return;
  const q = loadSheetQueue();
  q[uid] = record ? JSON.parse(JSON.stringify(record)) : null;
  saveSheetQueue(q);
  setSheetStatus(describeSheetState());
  clearTimeout(sheetFlushTimer);
  sheetFlushTimer = setTimeout(() => flushSheetQueue(), 1200);
}

async function flushSheetQueue() {
  const conn = getSheetConn();
  if (!conn || !navigator.onLine) return false;
  const q = loadSheetQueue();
  const uids = Object.keys(q);
  if (uids.length === 0) return true;
  const ops = uids.map((uid) => ({ uid, record: q[uid] }));
  try {
    const res = await fetch(conn.base, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ k: conn.k, ops }),
      cache: 'no-store'
    });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error || 'write failed');
    // Remove only the ops we sent (newer edits made meanwhile stay queued)
    const latest = loadSheetQueue();
    uids.forEach((uid) => {
      if (JSON.stringify(latest[uid]) === JSON.stringify(q[uid])) delete latest[uid];
    });
    saveSheetQueue(latest);
    setSheetStatus(describeSheetState());
    return true;
  } catch (err) {
    setSheetStatus(`⚠️ Chưa gửi được lên Google Sheets (${uids.length} thay đổi đang chờ, app sẽ tự thử lại).`);
    return false;
  }
}

async function pullFromSheet() {
  const conn = getSheetConn();
  const url = `${conn.base}?k=${encodeURIComponent(conn.k)}&t=${Date.now()}`;
  const res = await fetch(url, { cache: 'no-store' });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'read failed');
  return Array.isArray(data.records) ? data.records : [];
}

async function syncWithSheet(showFeedback = false) {
  const conn = getSheetConn();
  if (!conn || sheetSyncBusy) return;
  if (!navigator.onLine) {
    if (showFeedback) showAlert('global-alert', 'Đang offline — app sẽ đồng bộ Google Sheets khi có mạng lại.', 'warning');
    return;
  }
  sheetSyncBusy = true;
  setSheetStatus('⏳ Đang đồng bộ với Google Sheets...');
  try {
    await flushSheetQueue();
    const remote = await pullFromSheet();
    const firstLink = lsGet(SHEET_LINKED_KEY) !== '1';
    const queue = loadSheetQueue();
    const remoteMap = {};
    remote.forEach((r) => {
      if (r && r.uid) remoteMap[r.uid] = r;
    });
    const local = await dbGetAll('collection');
    const localMap = {};
    local.forEach((r) => (localMap[r.uid] = r));

    // Remote -> local (newer wins, pending local edits are kept)
    for (const uid of Object.keys(remoteMap)) {
      if (uid in queue) continue;
      const r = remoteMap[uid];
      const l = localMap[uid];
      if (!l || Number(r.updatedAt || 0) >= Number(l.updatedAt || 0)) {
        await dbPut('collection', r);
        const cached = await dbGet('card_cache', uid);
        if (!cached) await dbPut('card_cache', r);
      } else {
        queueSheetOp(uid, l);
      }
    }
    // Local-only cards
    for (const uid of Object.keys(localMap)) {
      if (uid in remoteMap || uid in queue) continue;
      if (firstLink) queueSheetOp(uid, localMap[uid]); // first connection: upload what this phone has
      else await dbDelete('collection', uid); // removed on another device
    }
    lsSet(SHEET_LINKED_KEY, '1');
    clearTimeout(sheetFlushTimer);
    await flushSheetQueue();
    sheetLastPull = Date.now();
    setSheetStatus(`${describeSheetState()} (đồng bộ lúc ${new Date().toLocaleTimeString('vi-VN')})`);
    if (showFeedback) showAlert('global-alert', `✅ Đã đồng bộ ${Object.keys(remoteMap).length} mã thẻ với Google Sheets.`, 'success');
    await refreshStatsAndUI();
  } catch (err) {
    setSheetStatus('⚠️ Không đọc được Google Sheets. Kiểm tra lại Link kết nối hoặc mạng.');
    if (showFeedback) showAlert('global-alert', 'Không kết nối được Google Sheets. Hãy kiểm tra lại Link kết nối.', 'warning');
  } finally {
    sheetSyncBusy = false;
  }
}

async function connectSheet() {
  const inp = document.getElementById('sheet-link-input');
  const raw = (inp?.value || '').trim();
  if (!parseSheetLink(raw)) {
    showAlert('global-alert', 'Link kết nối chưa đúng. Link phải có dạng https://script.google.com/macros/s/.../exec?k=...', 'warning');
    return;
  }
  lsSet(SHEET_LINK_KEY, raw);
  lsSet(SHEET_LINKED_KEY, null);
  if (inp) inp.value = '';
  await syncWithSheet(true);
}

function disconnectSheet() {
  if (!getSheetConn()) return;
  if (!window.confirm('Ngắt kết nối Google Sheets trên máy này? Dữ liệu trên Sheet vẫn được giữ nguyên.')) return;
  lsSet(SHEET_LINK_KEY, null);
  lsSet(SHEET_LINKED_KEY, null);
  saveSheetQueue({});
  setSheetStatus(describeSheetState());
}

function initSheetSync() {
  document.getElementById('btn-sheet-connect')?.addEventListener('click', connectSheet);
  document.getElementById('btn-sheet-sync')?.addEventListener('click', () => syncWithSheet(true));
  document.getElementById('btn-sheet-disconnect')?.addEventListener('click', disconnectSheet);
  window.addEventListener('online', () => flushSheetQueue());
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && getSheetConn() && Date.now() - sheetLastPull > 20000) syncWithSheet(false);
  });
  setSheetStatus(describeSheetState());
  if (getSheetConn()) syncWithSheet(false);
}
