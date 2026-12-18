/* ============================================================
   Laundry POS POS — Database (localStorage abstraction)
   Swap functions in this file later to use real backend (PHP/MySQL).
   ============================================================ */

const DB_KEY = 'mrLaundryDB';
const SESSION_KEY = 'mrLaundrySession';
const DB_COMPRESSION_PREFIX = 'MRLDZ1:';

// LocalStorage is much smaller than the browser's overall origin quota. Keep
// the synchronous DB API, but store its serialized snapshot compressed. Raw JSON
// remains supported so existing devices migrate without deleting any records.
function encodeStoredDatabase(json) {
  if (typeof LZString === 'undefined' || typeof LZString.compressToBase64 !== 'function') return json;
  try {
    const candidate = DB_COMPRESSION_PREFIX + LZString.compressToBase64(json);
    return candidate.length < json.length ? candidate : json;
  } catch (error) {
    console.warn('[Laundry POS] Database compression failed; retaining plain JSON for this write:', error);
    return json;
  }
}

function decodeStoredDatabase(raw) {
  if (typeof raw !== 'string' || !raw.startsWith(DB_COMPRESSION_PREFIX)) return JSON.parse(raw);
  if (typeof LZString === 'undefined' || typeof LZString.decompressFromBase64 !== 'function') {
    throw new Error('Compressed POS data was found, but its decoder is unavailable. Do not clear this browser data.');
  }
  const json = LZString.decompressFromBase64(raw.slice(DB_COMPRESSION_PREFIX.length));
  if (typeof json !== 'string') throw new Error('Compressed POS data could not be decoded. The saved value was left untouched.');
  return JSON.parse(json);
}

function isEmbeddedImageData(value) {
  return typeof value === 'string' && /^data:image\//i.test(value);
}

// Product thumbnails belong in the products table, not copied into every
// historical order line. The order keeps its product ID and all sale facts.
function compactOrderItemImages(data) {
  if (!data || !Array.isArray(data.orders)) return 0;
  let compacted = 0;
  data.orders.forEach(order => {
    if (!order || !Array.isArray(order.items)) return;
    order.items.forEach(item => {
      if (item && isEmbeddedImageData(item.image)) {
        item.image = '';
        compacted++;
      }
    });
  });
  return compacted;
}

// Honor the shop's existing photo-retention setting, but do it in one batch.
// This is also the last non-financial recovery step before reporting a quota
// failure; customer, order, payment, and invoice records are never discarded.
function removeExpiredDeliveredOrderPhotos(data, now = Date.now(), force = false) {
  const settings = data && data.settings ? data.settings : {};
  if (!force && settings.photoAutoCleanup === false) return { removed: 0, freed: 0 };
  const retention = Number(settings.photoRetentionDays);
  const retentionDays = Number.isFinite(retention) && retention > 0 ? retention : 30;
  const cutoff = now - retentionDays * 86400000;
  let removed = 0;
  let freed = 0;
  (data && Array.isArray(data.orders) ? data.orders : []).forEach(order => {
    if (!order || String(order.status || '').toLowerCase() !== 'delivered' || !Array.isArray(order.photos) || !order.photos.length) return;
    const createdAt = Date.parse(order.createdAt || '');
    if (!Number.isFinite(createdAt) || createdAt >= cutoff) return;
    removed += order.photos.length;
    freed += order.photos.reduce((sum, photo) => sum + (Number(photo && photo.size) || String(photo && photo.data || '').length), 0);
    order.photos = [];
    order.photoCleanupAt = new Date(now).toISOString();
  });
  return { removed, freed };
}

function isLocalStorageQuotaError(error) {
  return !!error && (
    error.code === 22 || error.code === 1014 ||
    error.name === 'QuotaExceededError' || error.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota|storage.{0,20}(full|exceed)/i.test(String(error.message || ''))
  );
}

function makeLocalStorageQuotaError(cause, charCount, compactedImages, removedPhotos) {
  const error = new Error(
    'Device browser storage is full. This write was not saved. The app tried compressing the database, compacting duplicate order thumbnails, and cleaning only eligible expired delivered-order photos; if none qualify, no photos are removed. Back up this device and contact the administrator before retrying.'
  );
  error.name = 'StorageQuotaError';
  error.code = 'LOCAL_STORAGE_QUOTA';
  error.cause = cause;
  error.requiredChars = charCount;
  error.compactedOrderImages = compactedImages || 0;
  error.removedExpiredPhotos = removedPhotos || 0;
  return error;
}

const PRODUCT_PIECES_PER_ITEM_DEFAULTS = {
  'Suit 2 Pcs': 2,
  'Suit 3 Pcs': 3,
  'Kurta Shalwar': 2,
  'Shalwar Suit': 2,
  'Shalwar Suit (Press)': 2,
  'Suit 2 Pcs (Press)': 2,
  'Suit 3 Pcs (Press)': 3,
  'Shalwar Suit Plain - 3 Pcs': 3,
  'Shalwar Suit Plain - 2 Pcs': 2,
  'Bridal Dress - 3 Pcs Suit': 3,
  'Bridal Dress - 3 Pcs Suit (Press)': 3,
  'Ladies Shalwar Suit Plain - 3 Pcs (Press)': 3,
  'Ladies Shalwar Suit Plain - 2 Pcs (Press)': 2
};

// Normalize product-level physical piece counts after local loads and cloud pulls.
// Existing order lines are intentionally untouched so legacy orders default to 1.
function normalizeProductPiecesPerItem(products) {
  if (!Array.isArray(products)) return false;
  let changed = false;
  products.forEach(product => {
    if (!product || typeof product !== 'object') return;
    const pieces = Number(product.piecesPerItem);
    if (!Number.isInteger(pieces) || pieces < 1) {
      product.piecesPerItem = PRODUCT_PIECES_PER_ITEM_DEFAULTS[product.name] || 1;
      changed = true;
    } else if (typeof product.piecesPerItem !== 'number') {
      product.piecesPerItem = pieces;
      changed = true;
    }
  });
  return changed;
}

function paymentHash(value) {
  let hash = 2166136261;
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function paymentReceiptIdentity(receipt) {
  if (receipt && receipt.source === 'payment-proof' && receipt.sourceId) return `proof:${receipt.sourceId}`;
  return `id:${receipt && receipt.id || ''}`;
}

function normalizePaymentReceipts(orderId, records) {
  const result = [];
  const positions = new Map();
  (Array.isArray(records) ? records : []).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const record = { ...raw };
    if (!record.id) {
      const signature = [orderId, record.at, record.recordedAt, record.amount, record.method, record.note, index].join('|');
      record.id = `legacy_${paymentHash(signature)}`;
    }
    record.amount = Math.max(0, Number(record.amount) || 0);
    const identity = paymentReceiptIdentity(record);
    if (!positions.has(identity)) {
      positions.set(identity, result.length);
      result.push(record);
      return;
    }
    const position = positions.get(identity);
    const previous = result[position];
    const previousTs = Date.parse(previous.recordedAt || previous.at || 0) || 0;
    const recordTs = Date.parse(record.recordedAt || record.at || 0) || 0;
    const chosen = recordTs > previousTs ? record : previous;
    result[position] = {
      ...chosen,
      // A proof is one payment source even if two devices verify it at once.
      amount: identity.startsWith('proof:') ? Math.max(previous.amount, record.amount) : chosen.amount
    };
  });
  return result;
}

function normalizePaymentAdjustments(orderId, records) {
  const result = [];
  const byId = new Map();
  (Array.isArray(records) ? records : []).forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const record = { ...raw };
    if (!record.id) {
      record.id = `legacy_adj_${paymentHash([orderId, record.at, record.amount, record.note, index].join('|'))}`;
    }
    record.amount = Number(record.amount) || 0;
    if (!record.amount) return;
    const previous = byId.get(record.id);
    if (!previous) {
      byId.set(record.id, record);
      result.push(record);
      return;
    }
    const previousTs = Date.parse(previous.updatedAt || previous.at || previous.createdAt || 0) || 0;
    const recordTs = Date.parse(record.updatedAt || record.at || record.createdAt || 0) || 0;
    const chosen = recordTs > previousTs ? record : previous;
    byId.set(record.id, chosen);
    result[result.findIndex(item => item.id === record.id)] = chosen;
  });
  return result;
}

function mergePaymentReceipts(orderId, ...lists) {
  const records = [];
  lists.forEach(list => { if (Array.isArray(list)) records.push(...list); });
  return normalizePaymentReceipts(orderId, records);
}

function mergePaymentAdjustments(orderId, ...lists) {
  const records = [];
  lists.forEach(list => { if (Array.isArray(list)) records.push(...list); });
  return normalizePaymentAdjustments(orderId, records);
}

function sumPaymentReceipts(records) {
  return (Array.isArray(records) ? records : []).reduce((sum, record) => sum + Math.max(0, Number(record && record.amount) || 0), 0);
}

function sumPaymentAdjustments(records) {
  return (Array.isArray(records) ? records : []).reduce((sum, record) => sum + (Number(record && record.amount) || 0), 0);
}

function orderPaymentBaselineCandidate(order) {
  if (!order) return 0;
  const declared = Number(order.paymentBaseline);
  const current = Number.isFinite(declared) ? Math.max(0, declared) : 0;
  const inferred = Math.max(0,
    (Number(order.paid) || 0) -
    sumPaymentReceipts(order.paymentsLog) -
    sumPaymentAdjustments(order.paymentAdjustments)
  );
  return Math.max(current, inferred);
}

function paymentEventId(orderId, kind, sourceId) {
  return `pe_${encodeURIComponent(String(orderId || ''))}_${encodeURIComponent(String(sourceId || kind || ''))}`;
}

function receiptFromPaymentEvent(event) {
  if (!event || event.kind !== 'receipt') return null;
  const receipt = event.receipt && typeof event.receipt === 'object' ? event.receipt : event;
  if (receipt.amount == null) return null;
  return { ...receipt, id: receipt.id || event.receiptId || event.id };
}

function adjustmentFromPaymentEvent(event) {
  if (!event || event.kind !== 'adjustment') return null;
  const adjustment = event.adjustment && typeof event.adjustment === 'object' ? event.adjustment : event;
  if (adjustment.amount == null) return null;
  return { ...adjustment, id: adjustment.id || event.adjustmentId || event.id };
}

function reconcileOrderPaymentLedger(data, order) {
  if (!data || !order || !order.id) return false;
  if (!Array.isArray(data.paymentEvents)) data.paymentEvents = [];

  const oldOrderJson = JSON.stringify(order);
  const oldPaidBefore = Number(order.paid) || 0;
  const oldDueBefore = Number(order.due);
  const targetPaidBefore = Math.max(0, oldPaidBefore);
  const originalReceipts = normalizePaymentReceipts(order.id, order.paymentsLog);
  const originalReceiptAmounts = new Map(originalReceipts.map(receipt => [paymentReceiptIdentity(receipt), receipt.amount]));
  const originalReceiptIdentities = new Set(originalReceiptAmounts.keys());
  let receipts = originalReceipts;
  let adjustments = normalizePaymentAdjustments(order.id, order.paymentAdjustments);
  const originalAdjustmentAmounts = new Map(adjustments.map(adjustment => [adjustment.id, adjustment.amount]));
  const eventsById = new Map();
  data.paymentEvents.forEach(event => {
    if (event && event.id) eventsById.set(event.id, event);
  });
  const baselineId = paymentEventId(order.id, 'baseline', 'baseline');
  const existingBaseline = eventsById.get(baselineId);
  const hasLedgerMarker = Number(order.paymentLedgerVersion) === 1 || !!existingBaseline;
  const hasExternalReceiptEvent = Array.from(eventsById.values()).some(event => {
    if (!event || event.orderId !== order.id || event.kind !== 'receipt') return false;
    const receipt = receiptFromPaymentEvent(event);
    return receipt && !originalReceiptIdentities.has(paymentReceiptIdentity(receipt));
  });

  // Immutable cloud payment events can restore a receipt even when a stale order
  // snapshot no longer contains it.
  eventsById.forEach(event => {
    if (event.orderId !== order.id) return;
    const receipt = receiptFromPaymentEvent(event);
    if (receipt) receipts = mergePaymentReceipts(order.id, receipts, [receipt]);
    const adjustment = adjustmentFromPaymentEvent(event);
    if (adjustment) adjustments = mergePaymentAdjustments(order.id, adjustments, [adjustment]);
  });
  order.paymentsLog = receipts;
  order.paymentAdjustments = adjustments;

  // Preserve old, explicitly lowered paid balances as a non-cash correction.
  // Do not infer a correction when a newer receipt event exists outside this
  // order snapshot: that is precisely the stale-copy case being repaired.
  let migratedLegacyAdjustment = false;
  const preliminaryBaseline = Math.max(
    Math.max(0, Number(order.paymentBaseline) || 0),
    Math.max(0, Number(existingBaseline && existingBaseline.amount) || 0),
    Math.max(0, targetPaidBefore - sumPaymentReceipts(receipts) - sumPaymentAdjustments(adjustments))
  );
  const preliminaryTotal = Math.max(0, Number(order.total) || 0);
  const preliminaryLedger = preliminaryBaseline + sumPaymentReceipts(receipts) + sumPaymentAdjustments(adjustments);
  if (!hasLedgerMarker && !hasExternalReceiptEvent && !adjustments.length && receipts.length &&
      targetPaidBefore < preliminaryTotal && targetPaidBefore < preliminaryLedger) {
    const amount = targetPaidBefore - preliminaryLedger;
    const at = order.updatedAt || order.createdAt || new Date().toISOString();
    adjustments = mergePaymentAdjustments(order.id, adjustments, [{
      id: `legacy_balance_${paymentHash(order.id)}`,
      amount,
      note: 'Legacy paid-balance correction',
      by: 'system',
      byName: 'Legacy migration',
      at,
      updatedAt: at,
      source: 'legacy-migration'
    }]);
    order.paymentAdjustments = adjustments;
    migratedLegacyAdjustment = true;
  }

  const upsertEvent = (event, mergeAmountMax=false) => {
    const previous = eventsById.get(event.id);
    let saved = event;
    if (previous) {
      saved = { ...previous, ...event };
      if (mergeAmountMax) saved.amount = Math.max(Number(previous.amount) || 0, Number(event.amount) || 0);
    }
    eventsById.set(event.id, saved);
  };

  receipts.forEach(receipt => {
    const identity = receipt.source === 'payment-proof' && receipt.sourceId
      ? `proof:${receipt.sourceId}`
      : receipt.id;
    const id = paymentEventId(order.id, 'receipt', identity);
    const existing = eventsById.get(id);
    const receiptForEvent = { ...receipt };
    if (existing && existing.receipt && existing.receipt.id &&
        (Date.parse(existing.receipt.recordedAt || existing.receipt.at || 0) || 0) >
        (Date.parse(receiptForEvent.recordedAt || receiptForEvent.at || 0) || 0)) {
      receiptForEvent.id = existing.receipt.id;
      receiptForEvent.amount = Math.max(Number(receiptForEvent.amount) || 0, Number(existing.receipt.amount) || 0);
    }
    const stamp = receiptForEvent.recordedAt || receiptForEvent.at || order.createdAt || new Date().toISOString();
    upsertEvent({
      ...(existing || {}), id, orderId: order.id, kind: 'receipt', receipt: receiptForEvent,
      amount: Math.max(Number(receiptForEvent.amount) || 0, Number(existing && existing.amount) || 0),
      createdAt: (existing && existing.createdAt) || stamp,
      updatedAt: (Date.parse(existing && existing.updatedAt || 0) || 0) > (Date.parse(stamp) || 0)
        ? existing.updatedAt : stamp
    }, true);
  });

  adjustments.forEach(adjustment => {
    const id = paymentEventId(order.id, 'adjustment', adjustment.id);
    const existing = eventsById.get(id);
    const stamp = adjustment.updatedAt || adjustment.at || adjustment.createdAt || new Date().toISOString();
    upsertEvent({
      ...(existing || {}), id, orderId: order.id, kind: 'adjustment', adjustment: { ...adjustment },
      amount: Number(adjustment.amount) || 0,
      createdAt: (existing && existing.createdAt) || stamp,
      updatedAt: stamp
    });
  });

  const baseline = Math.max(
    orderPaymentBaselineCandidate(order),
    Math.max(0, Number(existingBaseline && existingBaseline.amount) || 0)
  );
  order.paymentBaseline = baseline;
  order.paymentLedgerVersion = 1;
  if (baseline > 0 || existingBaseline) {
    const stamp = existingBaseline && existingBaseline.updatedAt || order.createdAt || new Date().toISOString();
    upsertEvent({
      ...(existingBaseline || {}), id: baselineId, orderId: order.id, kind: 'baseline',
      amount: baseline,
      method: (existingBaseline && existingBaseline.method) || order.initialPaymentMethod || order.paymentMethod || 'cash',
      at: (existingBaseline && existingBaseline.at) || order.initialPaidAt || order.createdAt || stamp,
      createdAt: (existingBaseline && existingBaseline.createdAt) || order.createdAt || stamp,
      updatedAt: (Number(existingBaseline && existingBaseline.amount) || 0) === baseline
        ? stamp : new Date().toISOString()
    }, true);
  }

  data.paymentEvents = Array.from(eventsById.values());
  const ledgerTotal = data.paymentEvents
    .filter(event => event && event.orderId === order.id && ['baseline','receipt','adjustment'].includes(event.kind))
    .reduce((sum, event) => sum + (Number(event.amount) || 0), 0);
  const total = Math.max(0, Number(order.total) || 0);
  order.paid = Math.min(total, Math.max(0, ledgerTotal));
  order.due = Math.max(0, total - order.paid);
  order.isCredit = order.due > 0;
  const changed = oldOrderJson !== JSON.stringify(order);
  const receiptLedgerChanged = receipts.some(receipt =>
    !originalReceiptAmounts.has(paymentReceiptIdentity(receipt)) ||
    Number(originalReceiptAmounts.get(paymentReceiptIdentity(receipt))) !== Number(receipt.amount)
  );
  const adjustmentLedgerChanged = adjustments.some(adjustment =>
    adjustment.source !== 'legacy-migration' &&
    (!originalAdjustmentAmounts.has(adjustment.id) || Number(originalAdjustmentAmounts.get(adjustment.id)) !== Number(adjustment.amount))
  );
  const financialStateChanged = Number(order.paid) !== oldPaidBefore ||
    (Number.isFinite(oldDueBefore) && Number(order.due) !== oldDueBefore) ||
    receiptLedgerChanged || adjustmentLedgerChanged;
  if (financialStateChanged && !migratedLegacyAdjustment) order.updatedAt = new Date().toISOString();
  return changed;
}

function reconcilePaymentLedger(data) {
  if (!data || typeof data !== 'object') return false;
  if (!Array.isArray(data.orders)) data.orders = [];
  if (!Array.isArray(data.paymentEvents)) data.paymentEvents = [];
  let changed = false;
  data.orders.forEach(order => {
    if (order && !order._deleted && reconcileOrderPaymentLedger(data, order)) changed = true;
  });
  return changed;
}

const DB = {
  _data: null,
  _loading: false,
  _storageQuotaError: null,
  _lastSavedChars: 0,

  load() {
    this._loading = true;
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      try { this._data = decodeStoredDatabase(raw); }
      catch(e){
        if (raw.startsWith(DB_COMPRESSION_PREFIX)) {
          this._loading = false;
          const safeError = new Error('Saved POS data could not be decoded. The original browser data was left untouched; do not clear it. Contact the administrator.');
          safeError.cause = e;
          console.error('[Laundry POS] Compressed local database was not modified:', e);
          if (typeof alert === 'function') alert(safeError.message);
          throw safeError;
        }
        this._data = this._seed();
        this.save();
      }
      // One-time migration: remove duplicated base64 thumbnails from old order
      // lines. Product records still retain their original catalog images.
      const compactedOrderImages = compactOrderItemImages(this._data);
      if (compactedOrderImages) {
        const saved = this.save();
        if (!saved && this._storageQuotaError) console.warn('[Laundry POS] Local DB image compaction could not be persisted yet:', this._storageQuotaError.message);
        else console.info(`[Laundry POS] Compacted ${compactedOrderImages} duplicated order thumbnails.`);
      }
      // Migration: ensure new top-level tables exist
      const seed = this._seed();
    const now = '2024-01-01T00:00:00.000Z'; // Fixed date so remote data always overwrites local defaults on a fresh device!
      // Ensure default Hanger & Shopper inventory items exist (auto-add if missing)
      const inv = this._data.inventory;
      if (!inv.find(i => i.autoDeduct === 'hanger')) {
        inv.push({ id: 'inv_hanger', name: 'Hangers', unit: 'pcs', stock: 100, minStock: 20, unitCost: 5, autoDeduct: 'hanger', createdAt: '2024-01-01T00:00:00.000Z' });
      }
      if (!inv.find(i => i.autoDeduct === 'shopper')) {
        inv.push({ id: 'inv_shopper', name: 'Shoppers (Plastic Bags)', unit: 'pcs', stock: 100, minStock: 20, unitCost: 3, autoDeduct: 'shopper', createdAt: '2024-01-01T00:00:00.000Z' });
      }
      ['vendors_dummy_skip'].forEach(t => { if (!this._data[t]) this._data[t] = seed[t]; });
      this._data.settings = Object.assign({}, seed.settings, this._data.settings);
      // Payment receiving details start locked on older installs as well as fresh ones.
      if (this._data.settings.portalPaymentDetailsLocked == null) {
        this._data.settings.portalPaymentDetailsLocked = true;
        this.save();
      }
      // Smart fill: if payment fields are empty/missing, copy defaults from seed
      ['jazzcashName','jazzcashNumber','easypaisaName','easypaisaNumber','portalTerms'].forEach(k => {
        if (!this._data.settings[k] || this._data.settings[k] === '') {
          this._data.settings[k] = seed.settings[k];
        }
      });
      this._data._counters = this._data._counters || { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000 };
      if (!this._data.branches || !this._data.branches.length) {
        this._data.branches = [{ id: 'main', name: 'Main Branch', address: '', phone: '', color: '#4f7cff', isActive: true, createdAt: '2024-01-01T00:00:00.000Z' }];
      }
      
      
      // Client Migration: Update credentials
      if (this._data.users) {
        let adminUser = this._data.users.find(u => u.username === 'demo' || u.role === 'admin');
        if (adminUser && typeof CLIENT_CONFIG !== 'undefined') {
          adminUser.username = CLIENT_CONFIG.adminUsername;
          adminUser.password = CLIENT_CONFIG.adminPassword;
          adminUser.name = CLIENT_CONFIG.adminName;
        }
      }
      // Migrate the previous bundled default logo → new black/cyan brand logo
      if (this._data.settings && this._data.settings.logoImage === 'assets/img/logo.jpeg') {
        this._data.settings.logoImage = 'assets/img/mr-laundry-logo.jpg';
      }
      if (this._data.settings && this._data.settings.invoiceFooter === 'Thank you for choosing Laundry POS!') {
        this._data.settings.invoiceFooter = 'Thank you for choosing Mr Laundry!';
      }
      if (this._data.settings && (this._data.settings.shopName === 'Laundry POS' || this._data.settings.shopName === 'Mr Laundry')) {
        this._data.settings.shopName = typeof CLIENT_CONFIG !== 'undefined' ? CLIENT_CONFIG.shopName : 'Laundry POS';
        this._data.settings.tagline = typeof CLIENT_CONFIG !== 'undefined' ? CLIENT_CONFIG.tagline : '';
        this._data.settings.phone = typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.phone || '') : '';
        this._data.settings.address = typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.address || '') : '';
        this._data.settings.facebook = typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.facebook || '') : '';
      }

      if (this._data._counters.po == null) this._data._counters.po = 1000;
      if (this._data._counters.expense == null) this._data._counters.expense = 1000;

      // Expense categories became editable — seed the table for older installs
      if (!Array.isArray(this._data.expenseCategories) || !this._data.expenseCategories.length) {
        this._data.expenseCategories = [
          { id:'rent',        label:'🏠 Rent',                        color:'#ef4444', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'salary',      label:'👤 Salary / Wages',              color:'#f59e0b', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'utilities',   label:'💡 Utilities (Bills)',           color:'#3b82f6', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'supplies',    label:'🧴 Supplies (Detergent, etc.)',  color:'#06b6d4', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'maintenance', label:'🔧 Maintenance / Repair',        color:'#8b5cf6', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'transport',   label:'🚚 Transport / Fuel',            color:'#ec4899', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'marketing',   label:'📢 Marketing / Ads',             color:'#10b981', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'tax',         label:'🧾 Tax / Govt Fee',              color:'#dc2626', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'food',        label:'🍵 Food / Tea for Staff',        color:'#eab308', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'rawmaterial', label:'🧺 Raw Material',                color:'#0ea5e9', createdAt:'2024-01-01T00:00:00.000Z' },
          { id:'other',       label:'📦 Other',                       color:'#6b7280', createdAt:'2024-01-01T00:00:00.000Z' }
        ];
        this.save();
      }

      // Thermal printer defaults — applied once, never overrides a client's own choice.
      // This makes an existing install plug & play with a receipt printer too.
      const st = this._data.settings;
      if (st && !st._thermalDefaults) {
        if (st.invoicePaper == null)    st.invoicePaper = '80';
        if (st.invoiceLogoSize == null) st.invoiceLogoSize = 62;
        if (st.invoiceLogoMono == null) st.invoiceLogoMono = true;
        if (st.invoiceMarginMm == null) st.invoiceMarginMm = 2;
        if (st.invoiceShowLogo == null) st.invoiceShowLogo = true;
        st._thermalDefaults = 1;
        this.save();
      }
    } else {
      this._data = this._seed();
      this.save();
    }

    if (normalizeProductPiecesPerItem(this._data.products)) this.save();

    if (!Array.isArray(this._data.paymentEvents)) this._data.paymentEvents = [];
    const paymentLedgerBefore = JSON.stringify({ orders: this._data.orders, paymentEvents: this._data.paymentEvents });
    reconcilePaymentLedger(this._data);
    if (paymentLedgerBefore !== JSON.stringify({ orders: this._data.orders, paymentEvents: this._data.paymentEvents })) this.save();

    // Migrate an existing plain-JSON database in place when compression makes it
    // smaller. This replacement is non-destructive: if the browser rejects it,
    // the original localStorage value remains and the app can still load it.
    try {
      const currentRaw = localStorage.getItem(DB_KEY);
      if (currentRaw && !currentRaw.startsWith(DB_COMPRESSION_PREFIX)) {
        const json = JSON.stringify(this._data);
        const compressed = encodeStoredDatabase(json);
        if (compressed.startsWith(DB_COMPRESSION_PREFIX) && compressed.length < currentRaw.length) {
          localStorage.setItem(DB_KEY, compressed);
          this._lastSavedChars = compressed.length;
          this._storageQuotaError = null;
          console.info(`[Laundry POS] Compressed the local database from ${currentRaw.length} to ${compressed.length} characters.`);
        }
      }
    } catch (error) {
      console.warn('[Laundry POS] Could not persist the compressed database migration; original local data was kept:', error && error.message ? error.message : error);
    }

    this._loading = false;
    return this._data;
  },

  isStorageQuotaError(error) {
    return !!error && (error.code === 'LOCAL_STORAGE_QUOTA' || isLocalStorageQuotaError(error));
  },

  storageStats(data = this._data) {
    const sizes = {};
    for (const [table, records] of Object.entries(data || {})) {
      try { sizes[table] = JSON.stringify(records).length; }
      catch (e) { sizes[table] = 0; }
    }
    return {
      totalChars: Object.values(sizes).reduce((sum, size) => sum + size, 0),
      tables: Object.entries(sizes).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([table, chars]) => ({ table, chars }))
    };
  },

  save(data) {
    const target = data && typeof data === 'object' ? data : this._data;
    if (!target || typeof target !== 'object') throw new Error('Local database is not loaded.');
    const compactedOrderImages = compactOrderItemImages(target);
    let serialized;
    let storedValue;
    const prepareStoredValue = () => {
      serialized = JSON.stringify(target);
      storedValue = encodeStoredDatabase(serialized);
    };
    try {
      prepareStoredValue();
      localStorage.setItem(DB_KEY, storedValue);
    } catch (error) {
      if (!isLocalStorageQuotaError(error)) throw error;
      const cleanup = removeExpiredDeliveredOrderPhotos(target);
      if (!cleanup.removed) {
        const quotaError = makeLocalStorageQuotaError(error, storedValue ? storedValue.length : (serialized ? serialized.length : 0), compactedOrderImages, 0);
        quotaError.storageStats = this.storageStats(target);
        this._storageQuotaError = quotaError;
        if (this._loading) return false;
        throw quotaError;
      }
      try {
        prepareStoredValue();
        localStorage.setItem(DB_KEY, storedValue);
      } catch (retryError) {
        if (!isLocalStorageQuotaError(retryError)) throw retryError;
        const quotaError = makeLocalStorageQuotaError(retryError, storedValue ? storedValue.length : (serialized ? serialized.length : 0), compactedOrderImages, cleanup.removed);
        quotaError.storageStats = this.storageStats(target);
        this._storageQuotaError = quotaError;
        if (this._loading) return false;
        throw quotaError;
      }
      console.warn(`[Laundry POS] Local storage recovery removed ${cleanup.removed} expired photos from delivered orders (${Math.round(cleanup.freed / 1024)} KB).`);
      if (typeof toast === 'function') toast(`Freed storage by clearing ${cleanup.removed} expired delivered-order photo(s). Order and payment data were kept.`, 'warning');
    }
    if (target !== this._data) this._data = target;
    this._lastSavedChars = storedValue.length;
    this._storageQuotaError = null;
    return true;
  },

  reset() {
    this._data = this._seed();
    this.save();
  },

  _seed() {
    const now = new Date().toISOString();
    return {
      expenseCategories: [
        { id:'rent',        label:'🏠 Rent',                        color:'#ef4444', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'salary',      label:'👤 Salary / Wages',              color:'#f59e0b', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'utilities',   label:'💡 Utilities (Bills)',           color:'#3b82f6', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'supplies',    label:'🧴 Supplies (Detergent, etc.)',  color:'#06b6d4', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'maintenance', label:'🔧 Maintenance / Repair',        color:'#8b5cf6', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'transport',   label:'🚚 Transport / Fuel',            color:'#ec4899', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'marketing',   label:'📢 Marketing / Ads',             color:'#10b981', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'tax',         label:'🧾 Tax / Govt Fee',              color:'#dc2626', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'food',        label:'🍵 Food / Tea for Staff',        color:'#eab308', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'rawmaterial', label:'🧺 Raw Material',                color:'#0ea5e9', createdAt:'2024-01-01T00:00:00.000Z' },
        { id:'other',       label:'📦 Other',                       color:'#6b7280', createdAt:'2024-01-01T00:00:00.000Z' }
      ],
      _counters: { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000, expense: 1000 },
      users: [
        { id: 'u1', name: typeof CLIENT_CONFIG !== 'undefined' ? CLIENT_CONFIG.adminName : 'Admin', username: typeof CLIENT_CONFIG !== 'undefined' ? CLIENT_CONFIG.adminUsername : 'admin', password: typeof CLIENT_CONFIG !== 'undefined' ? CLIENT_CONFIG.adminPassword : 'password', role: 'admin', createdAt: now },
        { id: 'u2', name: 'AI Bot Cashier', username: 'aibot', password: 'aibot123', role: 'cashier', createdAt: now }
      ],
      categories: [
        { id: 'cgents',  name: 'Gents Wear',  icon: '👔' },
        { id: 'cladies', name: 'Ladies Wear', icon: '🥻' },
        { id: 'cothers', name: 'Others',      icon: '🧺' },
        { id: 'cpress',  name: 'Press / Ironing', icon: '♨️' }
      ],
      products: getMrLaundryRateList(),
      customers: [
        { id: 'cu1', name: 'Walk-in Customer', phone: '', address: '', loyaltyNo: '', loyaltyDiscountPercent: 0, loyaltyActive: false, createdAt: now }
      ],
      orders: [],
      paymentEvents: [],
      expenses: [],
      ownerDrawings: [],     // Owner's personal withdrawals from shop money
      vendors: [
        { id: 'v1', name: 'Sample Laundry Vendor', contactPerson: '', phone: '', address: '', openingBalance: 0, createdAt: now }
      ],
      branches: [
        { id: 'main', name: 'Main Branch', address: '', phone: '', color: '#4f7cff', isActive: true, createdAt: '2024-01-01T00:00:00.000Z' }
      ],
      purchaseOrders: [],
      inventory: [
        { id: 'inv_hanger',  name: 'Hangers',  unit: 'pcs', stock: 100, minStock: 20, unitCost: 5,  autoDeduct: 'hanger',  createdAt: '2024-01-01T00:00:00.000Z' },
        { id: 'inv_shopper', name: 'Shoppers (Plastic Bags)', unit: 'pcs', stock: 100, minStock: 20, unitCost: 3, autoDeduct: 'shopper', createdAt: '2024-01-01T00:00:00.000Z' }
      ],
      inventoryMovements: [],
      dayClosures: [],
      auditLog: [],
      messages: [],
      paymentProofs: [],
      promoCodes: [],
      reviews: [],
      pushSubs: [],
      claims: [],
      vouchers: [],
      drivers: [],
      pickupRequests: [],
      refundReasons: [],
      autoReplyRules: [
        { id:'ar1', trigger:'order|status|where', reply:'Thank you for contacting us! Please share your invoice number and we will check the status immediately.', active:true },
        { id:'ar2', trigger:'price|rate|cost|kitna', reply:'For pricing, please visit our portal or send us the item name. Standard rates: Shirt Rs.150, Pant Rs.150, Suit Rs.1000.', active:true },
        { id:'ar3', trigger:'closed|hours|timing|open', reply:'We are open Mon-Sat: 9:00 AM - 9:00 PM, Sunday Closed. Thank you!', active:true }
      ],
      reportTemplates: [],
      settings: {
        shopName: typeof CLIENT_CONFIG !== 'undefined' ? CLIENT_CONFIG.shopName : 'Laundry POS',
        tagline: typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.tagline || '') : '',
        address: typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.address || '') : '',
        phone: typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.phone || '') : '',
        facebook: typeof CLIENT_CONFIG !== 'undefined' ? (CLIENT_CONFIG.facebook || '') : '',
        currency: 'Rs.',
        taxPercent: 0,
        logo: '🧺',
        logoImage: 'assets/img/mr-laundry-logo.jpg',
        invoiceFooter: 'Thank you for choosing Mr Laundry!',
        baseUrl: '',
        defaultDeliveryDays: 2,
        loyaltyPrefix: 'MRL',
        defaultLoyaltyDiscountPercent: 10,
        autoBackupReminder: true,
        poPrefix: 'PO',
        // ===== INVOICE CUSTOMIZATION =====
        invoiceFontSize: 13,           // base font size in px
        invoiceWidth: 360,             // max width in px (thermal=300, A6=420, A5=560)
        // ===== THERMAL RECEIPT DEFAULTS (plug & play) =====
        invoicePaper: '80',            // '58' = 58mm roll, '80' = 80mm roll
        invoiceLogoSize: 62,           // logo width as % of printable area
        invoiceLogoMono: true,         // 1-bit black & white for thermal heads
        invoiceMarginMm: 2,            // page margin in mm
        _thermalDefaults: 1,           // marks that defaults were applied
        invoiceQtyCircle: true,        // show big quantity circle
        invoiceShowLogo: true,
        invoiceShowAddress: true,
        invoiceShowPhone: true,
        invoiceShowTagline: true,
        invoiceShowCashier: true,
        invoiceShowQR: true,
        invoiceShowDeliveryType: true, // Hanger/Fold
        invoiceShowItemBreakdown: true,
        invoiceShowPaymentMethod: true,
        invoiceShowDiscount: true,
        invoiceShowNotes: true,
        invoiceShowFooter: true,
        invoiceShowEditedBadge: true,
        invoiceTerms: 'Items not collected within 30 days are non-refundable.',
        invoiceShowTerms: false,
        // Office-copy & WhatsApp settings
        printDualCopy: true,           // when true, prints customer + office copy together
        officeCopyWidth: 280,          // small slip for office
        officeCopyFontSize: 11,
        photoRetentionDays: 30,        // auto-cleanup photos older than X days after delivery
        photoAutoCleanup: true,
        // === Portal-specific settings ===
        shopHours: 'Mon-Sat: 9:00 AM - 9:00 PM\nSunday: Closed',
        shopLocation: '',
        shopMapUrl: '',
        portalLang: 'en',
        // === Payment settings ===
        portalPaymentDetailsLocked: true, // admin must deliberately unlock before changing receiving details
        bankName: '',
        bankAccountTitle: 'Shahzeb Vakani',
        bankAccountNumber: '',
        jazzcashName: 'Shahzeb Vakani',
        jazzcashNumber: '0302 8244803',
        easypaisaName: 'Shahzeb Vakani',
        easypaisaNumber: '0302 8244803',
        paymentInstructions: 'Please pay to the above account and upload screenshot below. We will verify and mark your invoice as PAID within 30 minutes.',
        // === Loyalty / Referral ===
        referralDiscountPercent: 10,
        // === Claims Policy ===
        claimPolicyPercent: 30,
        claimVoucherFreeCount: 7,
        claimVoucherValidDays: 180,
        claimPrefix: 'CLM',
        voucherPrefix: 'VCH',
        // === Cash close lock ===
        forceCashClose: true,             // require day close before logout
        // === Sound effects ===
        soundEffects: true,
        // === Suspicious alerts ===
        suspiciousAlerts: true,
        largeDiscountThreshold: 500,      // alert if discount > Rs.500
        largeRefundThreshold: 1000,
        // === Auto-reply ===
        autoReplyEnabled: true,
        // === Public reviews ===
        showPublicReviews: true,
        minReviewStars: 4,                // only show reviews with 4+ stars publicly
        claimTerms: 'Claim valid only with original purchase slip. Voucher valid for 7 free wash services within 6 months from issue date. Non-transferable. Cannot be exchanged for cash.',
        portalTerms: '1. Customer is requested to check articles before delivery; complaints will not be entertained afterwards.\n2. Articles not collected within 30 days from delivery date will not be the responsibility of Laundry POS.\n3. We are not responsible for shrinkage, color fading, or damage to delicate fabrics (silk, wool, embroidery, beads, sequins, leather).\n4. Buttons, beads, or any decorative items that come off during washing/cleaning are not our responsibility.\n5. In case of any loss or damage caused by us, compensation will be limited to a maximum of 5 times the laundry charge of that article, OR as per our Claim Policy (30% of original purchase price with valid receipt).\n6. Pre-existing stains, tears, color bleeding, or hidden damage are NOT our liability.\n7. We take all reasonable care, but articles are accepted at the owner\'s risk.\n8. Payment must be made at the time of delivery unless agreed otherwise.\n9. Pickup & delivery timing may vary on Sundays, public holidays, and during heavy load.\n10. Cash on Delivery (COD) orders must be paid in full to the rider.\n11. By giving us your articles for service, you agree to these Terms & Conditions.\n12. Management reserves the right to update these terms at any time without prior notice.',
        // === Push notifications ===
        pushVapidPublicKey: '',
        whatsappTemplate: 'Hello {name}, thank you for your order at {shop}!\n\nInvoice: {invoice}\nTotal Pcs: {pcs}\nAmount: {total}\nPaid: {paid}\nDue: {due}\nDelivery: {delivery} ({type})\n\n{footer}'
      }
    };
  },

  all(table)  { return this._data[table] || []; },
  get(table, id) { return (this._data[table] || []).find(r => r.id === id); },
  insert(table, record) {
    record = record || {};
    const stamp = new Date().toISOString();
    record.id = record.id || (table[0] + Date.now().toString(36) + Math.floor(Math.random()*1000));
    record.createdAt = record.createdAt || stamp;
    record.updatedAt = record.updatedAt || stamp;
    const hadTable = Array.isArray(this._data[table]);
    if (!hadTable) this._data[table] = [];
    const rows = this._data[table];
    const previousPaymentEvents = table === 'orders'
      ? JSON.parse(JSON.stringify(this._data.paymentEvents || []))
      : null;
    rows.push(record);
    if (table === 'orders') reconcileOrderPaymentLedger(this._data, record);
    try {
      this.save();
    } catch (error) {
      const index = rows.indexOf(record);
      if (index >= 0) rows.splice(index, 1);
      if (!hadTable && !rows.length) delete this._data[table];
      if (table === 'orders') this._data.paymentEvents = previousPaymentEvents;
      throw error;
    }
    return record;
  },
  update(table, id, patch) {
    const rows = this._data[table] || [];
    const i = rows.findIndex(r => r.id === id);
    if (i === -1) return null;
    patch = patch || {};
    const stamp = new Date().toISOString();
    const current = rows[i];
    const previousPaymentEvents = table === 'orders'
      ? JSON.parse(JSON.stringify(this._data.paymentEvents || []))
      : null;
    const next = { ...current, ...patch, updatedAt: stamp };
    if (table === 'orders') {
      next.paymentsLog = mergePaymentReceipts(id,
        current && current.paymentsLog,
        Object.prototype.hasOwnProperty.call(patch, 'paymentsLog') ? patch.paymentsLog : current && current.paymentsLog
      );
      next.paymentAdjustments = mergePaymentAdjustments(id,
        current && current.paymentAdjustments,
        Object.prototype.hasOwnProperty.call(patch, 'paymentAdjustments') ? patch.paymentAdjustments : current && current.paymentAdjustments
      );
      next.paymentBaseline = Math.max(
        Number(current && current.paymentBaseline) || 0,
        Number(patch.paymentBaseline) || 0
      );
      rows[i] = next;
      reconcileOrderPaymentLedger(this._data, next);
    } else {
      rows[i] = next;
    }
    try {
      this.save();
    } catch (error) {
      rows[i] = current;
      if (table === 'orders') this._data.paymentEvents = previousPaymentEvents;
      throw error;
    }
    return rows[i];
  },
  // Persist a business update and its audit record in one localStorage write.
  // This is useful for payments: a second full-DB save for logging can be slow
  // or fail at quota after the payment itself already committed.
  updateWithAudit(table, id, patch, action, details) {
    const previousAuditLog = this._data.auditLog;
    const hadAuditLog = Object.prototype.hasOwnProperty.call(this._data, 'auditLog');
    const user = this.currentUser();
    let auditRecorded = false;
    if (user) {
      const stamp = new Date().toISOString();
      const nextAuditLog = Array.isArray(previousAuditLog) ? previousAuditLog.slice() : [];
      nextAuditLog.push({
        id: 'a' + Date.now().toString(36) + Math.floor(Math.random() * 1000),
        action: action || '',
        details: details || '',
        userId: user.id,
        userName: user.name,
        username: user.username,
        role: user.role,
        timestamp: stamp,
        createdAt: stamp,
        updatedAt: stamp
      });
      this._data.auditLog = nextAuditLog.length > 5000 ? nextAuditLog.slice(-5000) : nextAuditLog;
      auditRecorded = true;
    }

    const restoreAuditLog = () => {
      if (!auditRecorded) return;
      if (hadAuditLog) this._data.auditLog = previousAuditLog;
      else delete this._data.auditLog;
    };
    try {
      const updated = this.update(table, id, patch);
      if (!updated) {
        restoreAuditLog();
        return null;
      }
      return { record: updated, auditRecorded };
    } catch (error) {
      restoreAuditLog();
      throw error;
    }
  },
  remove(table, id) {
    const rows = this._data[table] || [];
    const i = rows.findIndex(r => r.id === id);
    if (i === -1) return false;
    const removed = rows.splice(i, 1)[0];
    try {
      this.save();
    } catch (error) {
      rows.splice(i, 0, removed);
      throw error;
    }
    return true;
  },

  nextLoyaltyNumber() {
    if (!this._data._counters) this._data._counters = { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000 };
    this._data._counters.loyalty += 1;
    this.save();
    const prefix = (this._data.settings.loyaltyPrefix || 'MRL').toUpperCase();
    return `${prefix}-${this._data._counters.loyalty}`;
  },
  
  nextInvoiceNumber() {
    if (!this._data._counters) this._data._counters = { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000 };
    
    // Find highest existing invoice number in orders array to prevent ANY duplication
    let maxExisting = 1000;
    if (this._data.orders && this._data.orders.length > 0) {
      for (let o of this._data.orders) {
        if (o.invoiceNo && !isNaN(o.invoiceNo) && parseInt(o.invoiceNo) > maxExisting) {
          maxExisting = parseInt(o.invoiceNo);
        }
      }
    }
    
    const previousCounter = this._data._counters.invoice;
    let nextVal = Math.max(this._data._counters.invoice || 1000, maxExisting) + 1;
    this._data._counters.invoice = nextVal;
    try {
      this.save();
    } catch (error) {
      if (previousCounter == null) delete this._data._counters.invoice;
      else this._data._counters.invoice = previousCounter;
      throw error;
    }
    return nextVal;
  },

  nextClaimNumber() {
    if (!this._data._counters) this._data._counters = { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000 };
    this._data._counters.claim = (this._data._counters.claim || 1000) + 1;
    this.save();
    const prefix = (this._data.settings.claimPrefix || 'CLM').toUpperCase();
    return `${prefix}-${this._data._counters.claim}`;
  },
  nextVoucherNumber() {
    if (!this._data._counters) this._data._counters = { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000 };
    this._data._counters.voucher = (this._data._counters.voucher || 1000) + 1;
    this.save();
    const prefix = (this._data.settings.voucherPrefix || 'VCH').toUpperCase();
    return `${prefix}-${this._data._counters.voucher}`;
  },
  nextPONumber() {
    if (!this._data._counters) this._data._counters = { loyalty: 1000, invoice: 1000, po: 1000, claim: 1000, voucher: 1000 };
    this._data._counters.po = (this._data._counters.po || 1000) + 1;
    this.save();
    const prefix = (this._data.settings.poPrefix || 'PO').toUpperCase();
    return `${prefix}-${this._data._counters.po}`;
  },

  settings() { return this._data.settings; },
  saveSettings(patch) {
    patch = patch || {};
    const safePatch = { ...patch };
    const paymentKeys = ['jazzcashName','jazzcashNumber','easypaisaName','easypaisaNumber','bankName','bankAccountTitle','bankAccountNumber','paymentInstructions'];
    const paymentLocked = !!(this._data.settings && this._data.settings.portalPaymentDetailsLocked !== false);
    // Refuse payment-detail edits unless the same explicit save unlocks them.
    // This protects against other settings forms accidentally overwriting them.
    if (paymentLocked && patch.portalPaymentDetailsLocked !== false) {
      paymentKeys.forEach(k => { delete safePatch[k]; });
    }
    safePatch._settingsUpdatedAt = new Date().toISOString();
    this._data.settings = { ...this._data.settings, ...safePatch };
    this.save();
    // Brand logo / paper settings changed → rebuild the thermal print logo
    if (window.THERMAL && ('logoImage' in patch || 'invoicePaper' in patch ||
        'invoiceLogoSize' in patch || 'invoiceLogoMono' in patch)) {
      try { THERMAL.clearCache(); THERMAL.prime(); } catch (e) {}
    }
  },

  login(username, password) {
    const un = username.toLowerCase();
    const u = this._data.users.find(x => x.username.toLowerCase() === un && x.password === password);
    if (!u) {
      // Log failed attempt
      try {
        this._data.auditLog = this._data.auditLog || [];
        this._data.auditLog.push({
          id: 'a'+Date.now().toString(36),
          action: 'login.failed',
          details: 'Username: '+username,
          username, userName: username, role: 'unknown',
          timestamp: new Date().toISOString(),
          createdAt: new Date().toISOString()
        });
        this.save();
      } catch(e){}
      return null;
    }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ id: u.id, name: u.name, username: u.username, role: u.role }));
    // Log successful login
    try {
      this._data.auditLog = this._data.auditLog || [];
      this._data.auditLog.push({
        id: 'a'+Date.now().toString(36),
        action: 'login',
        details: '',
        userId: u.id, username: u.username, userName: u.name, role: u.role,
        timestamp: new Date().toISOString(),
        createdAt: new Date().toISOString()
      });
      this.save();
    } catch(e){}
    return u;
  },
  logout() {
    const u = this.currentUser();
    if (u) {
      try {
        this._data.auditLog = this._data.auditLog || [];
        this._data.auditLog.push({
          id: 'a'+Date.now().toString(36),
          action: 'logout',
          details: '',
          userId: u.id, username: u.username, userName: u.name, role: u.role,
          timestamp: new Date().toISOString(),
          createdAt: new Date().toISOString()
        });
        this.save();
      } catch(e){}
    }
    sessionStorage.removeItem(SESSION_KEY);
  },
  currentUser() {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch(e){ return null; }
  },

  exportJSON() { return JSON.stringify(this._data, null, 2); },
  importJSON(json) {
    const parsed = typeof json === 'string' ? JSON.parse(json) : json;
    this._data = parsed || this._seed();
    if (!Array.isArray(this._data.paymentEvents)) this._data.paymentEvents = [];
    reconcilePaymentLedger(this._data);
    this.save();
  }
};

/* ============================================================
   MR LAUNDRY OFFICIAL RATE LIST
   Update prices here, then click "Import/Reset Price List" in admin Products page.
   ============================================================ */
function getMrLaundryRateList() {
  const G = 'cgents', L = 'cladies', O = 'cothers', P = 'cpress';
  const list = [
    // ===== GENTS WEAR =====
    { name: 'Suit 2 Pcs',            category: G, price: 800,  image: '🤵', piecesPerItem: 2 },
    { name: 'Suit 3 Pcs',            category: G, price: 1000, image: '🤵', piecesPerItem: 3 },
    { name: 'Coat',                  category: G, price: 600,  image: '🧥' },
    { name: 'Dress Pant',            category: G, price: 200,  image: '👖' },
    { name: 'Trouser',               category: G, price: 200,  image: '👖' },
    { name: 'Waist Coat',            category: G, price: 300,  image: '🦺' },
    { name: 'Shalwar Suit',          category: G, price: 250,  image: '🥻', piecesPerItem: 2 },
    { name: 'Kurta',                 category: G, price: 125,  image: '👘' },
    { name: 'Shalwar / Pajama',      category: G, price: 125,  image: '👖' },
    { name: 'Boski Shalwar Suit',    category: G, price: 500,  image: '🥻' },
    { name: 'T-Shirt',               category: G, price: 150,  image: '👕' },
    { name: 'Polo / Collar Shirt',   category: G, price: 150,  image: '👕' },
    { name: 'Open Shirt',            category: G, price: 150,  image: '👔' },
    { name: 'Tie',                   category: G, price: 100,  image: '👔' },
    { name: 'Safari Suit',           category: G, price: 400,  image: '🤵' },
    { name: 'Vest',                  category: G, price: 60,   image: '👕' },
    { name: 'Under Wear',            category: G, price: 60,   image: '🩲' },
    { name: 'Sherwani',              category: G, price: 1000, image: '🤴' },
    { name: 'Kurta Saya / Lab Coat', category: G, price: 200,  image: '🥼' },
    { name: 'Kandurah',              category: G, price: 200,  image: '👘' },
    { name: 'Shorts',                category: G, price: 150,  image: '🩳' },
    { name: 'Kids T-Shirt',          category: G, price: 120,  image: '👕' },
    { name: 'Kids Shorts',           category: G, price: 120,  image: '🩳' },
    { name: 'Kids Shirt',            category: G, price: 120,  image: '👔' },
    { name: 'Kids Trouser / Jeans',  category: G, price: 120,  image: '👖' },

    // ===== LADIES WEAR =====
    { name: 'Shalwar Suit Plain - 3 Pcs', category: L, price: 400, image: '🥻', piecesPerItem: 3 },
    { name: 'Shalwar Suit Plain - 2 Pcs', category: L, price: 300, image: '🥻', piecesPerItem: 2 },
    { name: 'Dupatta',                    category: L, price: 150, image: '🧣' },
    { name: 'Ladies Shirt',               category: L, price: 150, image: '👚' },
    { name: 'Ladies Shalwar / Pajama',    category: L, price: 150, image: '👖' },
    { name: 'Fancy / Kamdar Shirt',       category: L, price: 600, image: '👚' },
    { name: 'Fancy / Kamdar Dupatta',     category: L, price: 800, image: '🧣' },
    { name: 'Gharara / Maxi',             category: L, price: 1500, image: '👗' },
    { name: 'Saree Plain',                category: L, price: 600,  image: '🥻' },
    { name: 'Saree Fancy / Kamdar',       category: L, price: 800,  image: '🥻' },
    { name: 'Burqa / Abaya Plain',        category: L, price: 500,  image: '🧕' },
    { name: 'Burqa / Abaya Fancy / Kamdar', category: L, price: 700, image: '🧕' },
    { name: 'Frock',                      category: L, price: 1200, image: '👗' },
    { name: 'Blouse Plain',               category: L, price: 500,  image: '👚' },
    { name: 'Petty Coat',                 category: L, price: 150,  image: '👗' },
    { name: 'Scarf / Stole',              category: L, price: 150,  image: '🧣' },
    { name: 'Skirt Suit',                 category: L, price: 400,  image: '👗' },
    { name: 'Short Coat',                 category: L, price: 400,  image: '🧥' },
    { name: 'Bridal Dress - Maxi',        category: L, price: 6000, image: '👰' },
    { name: 'Bridal Dress - 3 Pcs Suit',  category: L, price: 6000, image: '👰', piecesPerItem: 3 },
    { name: 'Ladies Undergarments (BRA)', category: L, price: 80,   image: '🩲' },

    // ===== OTHERS =====
    { name: 'Hoodie / Cardigan / Sweater', category: O, price: 600,  image: '🧥' },
    { name: 'Heavy Jacket',               category: O, price: 800,  image: '🧥' },
    { name: 'Jacket Leather',             category: O, price: 1000, image: '🧥' },
    { name: 'Over Coat',                  category: O, price: 1200, image: '🧥' },
    { name: 'Socks',                      category: O, price: 60,   image: '🧦' },
    { name: 'Track Suit',                 category: O, price: 400,  image: '🏃' },
    { name: 'Shawl',                      category: O, price: 800,  image: '🧣' },
    { name: 'Ajrak',                      category: O, price: 300,  image: '🧣' },
    { name: 'Apron',                      category: O, price: 100,  image: '🥼' },
    { name: 'Stuffed Toys - Small',       category: O, price: 1000, image: '🧸' },
    { name: 'Stuffed Toys - Large',       category: O, price: 2500, image: '🧸' },
    { name: 'Shoes',                      category: O, price: 400,  image: '👟' },
    { name: 'School Bag',                 category: O, price: 400,  image: '🎒' },
    { name: 'Carpet Woolen / Synthetic (Per Sq.Ft)',       category: O, price: 40,  image: '🧶' },
    { name: 'Carpet Centerpiece / Hand Knotted (Per Sq.Ft)', category: O, price: 120, image: '🧶' },
    { name: 'Vertical Blinds',            category: O, price: 1000, image: '🪟' },
    { name: 'Blanket Single',             category: O, price: 1000, image: '🛌' },
    { name: 'Blanket Double',             category: O, price: 1400, image: '🛌' },
    { name: 'Quilt / Comforter',          category: O, price: 0,    image: '🛌' },
    { name: 'Quilt Cover / Bed Sheet',    category: O, price: 400,  image: '🛏️' },
    { name: 'Bedsheet Single',            category: O, price: 100,  image: '🛏️' },
    { name: 'Bedsheet Double',            category: O, price: 180,  image: '🛏️' },
    { name: 'Table Cloth Plain',          category: O, price: 100,  image: '🍽️' },
    { name: 'Table Cloth Fancy',          category: O, price: 250,  image: '🍽️' },
    { name: 'Bath Gown / Bath Robe',      category: O, price: 250,  image: '🛁' },
    { name: 'Bath Towel',                 category: O, price: 120,  image: '🧖' },
    { name: 'Hand Towel / Napkin',        category: O, price: 50,   image: '🧖' },
    { name: 'Curtain (Per Panel)',        category: O, price: 300,  image: '🪟' },
    { name: 'Palmets (Per Running Ft)',   category: O, price: 150,  image: '🪟' },
    { name: 'Cushion Cover - Plain',      category: O, price: 80,   image: '🛋️' },
    { name: 'Cushion Cover - Fancy',      category: O, price: 120,  image: '🛋️' },
    { name: 'Door Mat',                   category: O, price: 200,  image: '🚪' },
    { name: 'Ja Namaz',                   category: O, price: 0,    image: '🕌' },
    { name: 'Daree Small',                category: O, price: 600,  image: '🧶' },
    { name: 'Daree Large',                category: O, price: 800,  image: '🧶' },
    { name: 'Sweater Full Sleeve',        category: O, price: 300,  image: '🧶' },
    { name: 'Sleeveless Sweater',         category: O, price: 200,  image: '🧶' },
    { name: 'Membership Card',            category: O, price: 1000, image: '💳' },
    { name: 'Pillow Cover',               category: O, price: 120,  image: '🛏️' },
    { name: 'Rafooh',                     category: O, price: 0,    image: '🧵' },
    { name: 'Sofa',                       category: O, price: 0,    image: '🛋️' },

    // ===== PRESS / IRONING ONLY (rates can be set later) =====
    { name: 'Suit 2 Pcs (Press)',           category: P, price: 0, image: '🤵', piecesPerItem: 2 },
    { name: 'Suit 3 Pcs (Press)',           category: P, price: 0, image: '🤵', piecesPerItem: 3 },
    { name: 'Coat (Press)',                 category: P, price: 0, image: '🧥' },
    { name: 'Dress Pant (Press)',           category: P, price: 0, image: '👖' },
    { name: 'Trouser (Press)',              category: P, price: 0, image: '👖' },
    { name: 'Waist Coat (Press)',           category: P, price: 0, image: '🦺' },
    { name: 'Shalwar Suit (Press)',         category: P, price: 0, image: '🥻', piecesPerItem: 2 },
    { name: 'Kurta (Press)',                category: P, price: 0, image: '👘' },
    { name: 'Shalwar / Pajama (Press)',     category: P, price: 0, image: '👖' },
    { name: 'Boski Shalwar Suit (Press)',   category: P, price: 0, image: '🥻' },
    { name: 'T-Shirt (Press)',              category: P, price: 0, image: '👕' },
    { name: 'Polo / Collar Shirt (Press)',  category: P, price: 0, image: '👕' },
    { name: 'Open Shirt (Press)',           category: P, price: 0, image: '👔' },
    { name: 'Tie (Press)',                  category: P, price: 0, image: '👔' },
    { name: 'Safari Suit (Press)',          category: P, price: 0, image: '🤵' },
    { name: 'Sherwani (Press)',             category: P, price: 0, image: '🤴' },
    { name: 'Kurta Saya / Lab Coat (Press)',category: P, price: 0, image: '🥼' },
    { name: 'Kandurah (Press)',             category: P, price: 0, image: '👘' },
    { name: 'Vest (Press)',                 category: P, price: 0, image: '👕' },
    { name: 'Scarf / Stole (Press)',        category: P, price: 0, image: '🧣' },
    { name: 'Skirt Suit (Press)',           category: P, price: 0, image: '👗' },
    { name: 'Ladies Short Coat (Press)',    category: P, price: 0, image: '🧥' },
    { name: 'Bridal Dress - Maxi (Press)',  category: P, price: 0, image: '👰' },
    { name: 'Bridal Dress - 3 Pcs Suit (Press)', category: P, price: 0, image: '👰', piecesPerItem: 3 },
    { name: 'Ladies Shalwar Suit Plain - 3 Pcs (Press)', category: P, price: 0, image: '🥻', piecesPerItem: 3 },
    { name: 'Ladies Shalwar Suit Plain - 2 Pcs (Press)', category: P, price: 0, image: '🥻', piecesPerItem: 2 },
    { name: 'Ladies Dupatta (Press)',       category: P, price: 0, image: '🧣' },
    { name: 'Ladies Shirt (Press)',         category: P, price: 0, image: '👚' },
    { name: 'Ladies Shalwar / Pajama (Press)', category: P, price: 0, image: '👖' },
    { name: 'Ladies Fancy / Kamdar Shirt (Press)', category: P, price: 0, image: '👚' },
    { name: 'Ladies Fancy / Kamdar Dupatta (Press)', category: P, price: 0, image: '🧣' },
    { name: 'Ladies Gharara / Maxi (Press)',category: P, price: 0, image: '👗' },
    { name: 'Ladies Saree Plain (Press)',   category: P, price: 0, image: '🥻' },
    { name: 'Ladies Saree Fancy / Kamdar (Press)', category: P, price: 0, image: '🥻' },
    { name: 'Burqa / Abaya Plain (Press)',  category: P, price: 0, image: '🧕' },
    { name: 'Burqa / Abaya Fancy / Kamdar (Press)', category: P, price: 0, image: '🧕' },
    { name: 'Frock (Press)',                category: P, price: 0, image: '👗' },
    { name: 'Blouse Plain (Press)',         category: P, price: 0, image: '👚' }
  ];
  return list.map((p, idx) => ({
    id: 'p' + (idx + 1),
    ...p,
    piecesPerItem: Number.isInteger(p.piecesPerItem) && p.piecesPerItem > 0 ? p.piecesPerItem : 1,
    active: true
  }));
}
DB.load();

/* === Auto-cleanup photos from delivered orders older than X days === */
function cleanupOldPhotos(force) {
  const result = removeExpiredDeliveredOrderPhotos(DB._data, Date.now(), !!force);
  if (result.removed) DB.save();
  return result;
}

/* Run auto-cleanup once per day. A storage exception must never prevent POS boot. */
(function autoCleanupCheck() {
  try {
    const lastRun = localStorage.getItem('mrLaundryLastPhotoCleanup');
    if (lastRun && Date.now() - new Date(lastRun).getTime() < 24*60*60*1000) return;
    const result = cleanupOldPhotos(false);
    if (result.removed > 0) console.log(`[Laundry POS] Auto-cleanup: removed ${result.removed} old photos (${Math.round(result.freed/1024)} KB freed)`);
    try { localStorage.setItem('mrLaundryLastPhotoCleanup', new Date().toISOString()); } catch (e) {}
  } catch (error) {
    console.warn('[Laundry POS] Photo cleanup was deferred:', error && error.message ? error.message : error);
  }
})();

function brandLogoHTML(size = 40, rounded = true) {
  const s = DB.settings();
  const radius = Math.max(10, Math.round(size * 0.2));
  if (s.logoImage) {
    return `<img class="logo" src="${s.logoImage}" alt="logo" style="width:${size}px;height:${size}px;object-fit:contain;${rounded?'border-radius:'+radius+'px;':''}background:#000;padding:${Math.round(size*0.07)}px;box-shadow:0 8px 22px rgba(0,0,0,0.18);" onerror="this.outerHTML='<div class=\\'logo\\' style=\\'width:${size}px;height:${size}px;border-radius:${radius}px;background:linear-gradient(135deg,#4f7cff,#6a5cff);display:flex;align-items:center;justify-content:center;color:#fff;font-size:${Math.round(size*0.55)}px;\\'>${s.logo||'🧺'}</div>'"/>`;
  }
  return `<div class="logo" style="width:${size}px;height:${size}px;border-radius:${radius}px;background:linear-gradient(135deg,#4f7cff,#6a5cff);display:flex;align-items:center;justify-content:center;color:#fff;font-size:${Math.round(size*0.55)}px;box-shadow:0 8px 22px rgba(79,124,255,0.35);">${s.logo||'🧺'}</div>`;
}
