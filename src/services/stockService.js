// Simple Stock Management — 2 counters (VPS & RDP).
// SUMBER TUNGGAL KEBENARAN: `Setting.vpsStock` & `Setting.rdpStock` di MongoDB.
//
// VPS Stock:
//   • TIDAK BOLEH diedit manual. Admin harus menekan tombol "🔄 Update Stock VPS"
//     yang akan menghitung ulang quota REAL dari SELURUH token DigitalOcean
//     (jumlah `quotaAvailable` dari semua ProviderApi enabled+digitalocean),
//     lalu menyimpan hasilnya ke MongoDB (Setting.vpsStock) dan mem-post
//     postingan BARU ke channel stock.
//   • Banner User, Dashboard, Menu User membaca dari MongoDB (cache) — bukan
//     provider secara langsung.
//   • BUY VPS juga membaca MongoDB. Jika Stock VPS = 0 → user tidak boleh order.
//
// RDP Stock:
//   • Tetap MANUAL. Admin bisa edit via tombol "🖥 Edit Stock RDP".
//   • Setiap perubahan otomatis mem-post ke channel.

const Setting = require('../models/Setting');
const StockHistory = require('../models/StockHistory');
const ProviderApi = require('../models/ProviderApi');
const { config } = require('../config');

let botRef = null;
function attachBot(b) { botRef = b; }

function nowWIB() {
  return new Date().toLocaleTimeString('id-ID', {
    timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

async function getStock(category) {
  const s = await Setting.findOne({ key: 'global' }) || await Setting.create({ key: 'global' });
  return category === 'vps' ? (s.vpsStock || 0) : (s.rdpStock || 0);
}

async function getBothStocks() {
  const s = await Setting.findOne({ key: 'global' }) || await Setting.create({ key: 'global' });
  return { vps: s.vpsStock || 0, rdp: s.rdpStock || 0 };
}

// Atomic decrement — only decrements when currentStock > 0.
async function lockStock(category, { orderId = '', reason = 'invoice_lock' } = {}) {
  const field = category === 'vps' ? 'vpsStock' : 'rdpStock';
  const before = await getStock(category);
  const s = await Setting.findOneAndUpdate(
    { key: 'global', [field]: { $gt: 0 } },
    { $inc: { [field]: -1 } },
    { new: true },
  );
  if (!s) return { ok: false, newStock: before };
  const newStock = s[field];
  await StockHistory.create({
    category, oldStock: before, newStock, delta: -1,
    actor: 'system', reason, orderId,
  });
  return { ok: true, newStock };
}

// Atomic increment — restore stok (mis. order dibatalkan/expired/failed).
async function releaseStock(category, { orderId = '', reason = 'restore_cancel' } = {}) {
  const field = category === 'vps' ? 'vpsStock' : 'rdpStock';
  const before = await getStock(category);
  const s = await Setting.findOneAndUpdate(
    { key: 'global' },
    { $inc: { [field]: 1 } },
    { new: true, upsert: true },
  );
  const newStock = s[field];
  await StockHistory.create({
    category, oldStock: before, newStock, delta: +1,
    actor: 'system', reason, orderId,
  });
  return { ok: true, newStock };
}

// Manual set oleh admin — untuk RDP saja. VPS tidak boleh set manual.
async function setStockByAdmin(category, newVal, { adminId = '', adminName = '' } = {}) {
  if (category === 'vps') {
    // Guard: VPS tidak boleh manual. Panggilan ini seharusnya tidak terjadi.
    return { ok: false, error: 'VPS stock is auto-computed from provider quota. Use refreshVpsStockFromProviders().' };
  }
  const field = 'rdpStock';
  const n = Math.max(0, parseInt(newVal, 10) || 0);
  const before = await getStock(category);
  if (before === n) return { ok: true, changed: false, oldStock: before, newStock: n };
  const s = await Setting.findOneAndUpdate(
    { key: 'global' },
    { $set: { [field]: n } },
    { new: true, upsert: true },
  );
  const newStock = s[field];
  await StockHistory.create({
    category, oldStock: before, newStock, delta: newStock - before,
    actor: 'admin', adminId: String(adminId || ''), adminName: adminName || '',
    reason: 'manual_edit',
  });
  postStockUpdate(category, before, newStock).catch(() => {});
  try { require('./catalogService').scheduleUpdate(); } catch (_) {}
  return { ok: true, changed: true, oldStock: before, newStock };
}

// ═══ VPS: refresh stock dari REAL quota SELURUH token DigitalOcean ═══
// Iterates all enabled DigitalOcean providers, calls each provider's quota API,
// sums the `available` counts, saves the sum to Setting.vpsStock, logs history,
// and posts a NEW message to the stock channel.
async function refreshVpsStockFromProviders({ adminId = '', adminName = '' } = {}) {
  const apis = await ProviderApi.find({ enabled: true, provider: 'digitalocean' }).lean();
  const quota = require('../providers/quota');
  const breakdown = [];
  let total = 0;
  const errors = [];
  for (const api of apis) {
    let q = { available: 0, used: 0, limit: 0 };
    let err = '';
    try { q = await quota.forApi(api); } catch (e) { err = e && e.message || String(e); }
    breakdown.push({
      id: String(api._id),
      label: api.label || String(api._id).slice(-6),
      available: Number(q.available) || 0,
      used: Number(q.used) || 0,
      limit: Number(q.limit) || 0,
      error: err,
    });
    if (err) errors.push(`${api.label || api._id}: ${err}`);
    total += Number(q.available) || 0;
    // Also mirror into ProviderApi.quotaAvailable for consistency w/ health system.
    try {
      await ProviderApi.findByIdAndUpdate(api._id, {
        $set: {
          quotaAvailable: Number(q.available) || 0,
          lastCheckAt: new Date(),
          ...(err ? { lastError: err.slice(0, 500) } : { lastError: '' }),
        },
      });
    } catch (_) {}
  }

  const before = await getStock('vps');
  await Setting.findOneAndUpdate(
    { key: 'global' },
    { $set: { vpsStock: total } },
    { new: true, upsert: true },
  );
  await StockHistory.create({
    category: 'vps',
    oldStock: before,
    newStock: total,
    delta: total - before,
    actor: 'admin',
    adminId: String(adminId || ''),
    adminName: adminName || '',
    reason: 'refresh_provider',
  });

  // Post BARU ke channel (bukan edit) sesuai spesifikasi.
  postVpsAutoUpdate(total).catch(() => {});

  // Trigger catalog refresh so any catalog channel is also up-to-date.
  try { require('./catalogService').scheduleUpdate(); } catch (_) {}

  return {
    ok: true,
    oldStock: before,
    newStock: total,
    breakdown,
    tokensChecked: apis.length,
    errors,
  };
}

// ═══ Channel post: VPS auto-update (NEW format per spesifikasi) ═══
async function postVpsAutoUpdate(newStock) {
  const b = botRef;
  if (!b) return { ok: false, error: 'bot not attached' };
  const s = await Setting.findOne({ key: 'global' });
  const chan = String((s && s.stockChannelId) || '').trim();
  if (!chan) return { ok: false, error: 'stockChannelId not set' };
  const target = /^-?\d+$/.test(chan) ? Number(chan) : chan;

  const botUsername = await getBotUsername(b);
  const deepLink = `https://t.me/${botUsername}?start=buy_vps`;

  const text =
`━━━━━━━━━━━━━━━━━━
☁ *UPDATE STOCK VPS*
━━━━━━━━━━━━━━━━━━

📦 *Stock VPS*

*${newStock}* Unit Ready

🕒 ${nowWIB()} WIB

━━━━━━━━━━━━━━━━━━
🔥 VPS siap dibeli

Klik tombol di bawah.
━━━━━━━━━━━━━━━━━━`;

  const reply_markup = {
    inline_keyboard: [[{ text: '🚀 BUY VPS', url: deepLink }]],
  };

  try {
    const sent = await b.telegram.sendMessage(target, text, {
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      reply_markup,
    });
    return { ok: true, messageId: sent.message_id };
  } catch (e) {
    console.error('[stockService] postVpsAutoUpdate failed:', e && e.message);
    return { ok: false, error: e && e.message };
  }
}

// Post generic (RDP manual edit) — old two-arrow style tetap dipertahankan.
async function postStockUpdate(category, oldStock, newStock) {
  const b = botRef;
  if (!b) return;
  const s = await Setting.findOne({ key: 'global' });
  const chan = String((s && s.stockChannelId) || '').trim();
  if (!chan) return;
  const target = /^-?\d+$/.test(chan) ? Number(chan) : chan;

  const isVps = category === 'vps';
  const header = isVps ? '📦 UPDATE STOCK VPS' : '🖥 UPDATE STOCK RDP';
  const label  = isVps ? 'Stock VPS' : 'Stock RDP';
  const emoji  = newStock > 0 ? '🟢' : '🔴';

  const botUsername = await getBotUsername(b);
  const deepLink = isVps
    ? `https://t.me/${botUsername}?start=buy_vps`
    : `https://t.me/${botUsername}?start=buy_rdp`;
  const btnLabel = isVps ? '🚀 BUY VPS' : '🖥 BUY RDP';

  const text =
`━━━━━━━━━━━━━━━━━━
${header}
━━━━━━━━━━━━━━━━━━

${emoji} *${label}*

${oldStock} ➜ ${newStock} Unit

🕒 ${nowWIB()} WIB

━━━━━━━━━━━━━━━━━━
🔥 Stock siap dibeli!

Klik tombol di bawah
untuk melakukan pembelian.
━━━━━━━━━━━━━━━━━━`;

  const reply_markup = {
    inline_keyboard: [[{ text: btnLabel, url: deepLink }]],
  };

  try {
    await b.telegram.sendMessage(target, text, {
      parse_mode: 'Markdown',
      disable_web_page_preview: true,
      reply_markup,
    });
  } catch (e) {
    console.error('[stockService] post channel failed:', e && e.message);
  }
}

let _cachedBotUsername = '';
async function getBotUsername(b) {
  if (_cachedBotUsername) return _cachedBotUsername;
  try {
    const me = await b.telegram.getMe();
    _cachedBotUsername = me.username || '';
  } catch (_) {}
  return _cachedBotUsername || (config.adminUsername || 'bot');
}

async function recentHistory(limit = 20, category = null) {
  const q = category ? { category } : {};
  return StockHistory.find(q).sort({ createdAt: -1 }).limit(limit).lean();
}

module.exports = {
  attachBot, getStock, getBothStocks,
  lockStock, releaseStock, setStockByAdmin,
  refreshVpsStockFromProviders, postVpsAutoUpdate,
  recentHistory,
};
