// Home caption builder — used by /start (first render) and renderHome() (edit).
// All data pulled REALTIME. Layout editable via Admin Panel → 🏠 Kelola Home.

const { getSettings } = require('./settingService');
const userService = require('./userService');
const orderService = require('./orderService');
const stockService = require('./stockService');
const PaymentConfig = require('../models/PaymentConfig');

const SEP = '━━━━━━━━━━━━━━━━━━━━';

function _emoji(state) {
  return state === 'online' ? '🟢' : state === 'limited' ? '🟡' : '🔴';
}
function _label(state) {
  return state === 'online' ? 'Online' : state === 'limited' ? 'Terbatas' : 'Offline';
}
function _stateFromStock(n) {
  if (n > 5) return 'online';
  if (n >= 1) return 'limited';
  return 'offline';
}
async function _paymentState() {
  try {
    const on = await PaymentConfig.countDocuments({ enabled: true });
    return on > 0 ? 'online' : 'offline';
  } catch (_) { return 'offline'; }
}

async function buildHomeCaption(ctx) {
  const [s, totalUsers, txSuccess, myTx, stocks, payState] = await Promise.all([
    getSettings(),
    userService.countUsers(),
    orderService.countAllSuccess(),
    orderService.countUserSuccess(ctx.from.id),
    stockService.getBothStocks(),
    _paymentState(),
  ]);

  const userName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(' ') || '-';
  const vpsN = Number(stocks.vps) || 0;
  const rdpN = Number(stocks.rdp) || 0;
  const vpsState = _stateFromStock(vpsN);
  const rdpState = _stateFromStock(rdpN);
  const etaText = (s.homeActivationOverride && String(s.homeActivationOverride).trim()) || 'Instant';

  const parts = [
    SEP,
    '',
    (s.homeTitle || 'SELAMAT DATANG 🔥'),
    '',
    (s.homeSubtitle || ''),
    '',
  ];
  // Promo block (only shown when active). Block sudah mengandung SEP di awal/akhir.
  let hasPromoBlock = false;
  try {
    const promoBlock = await require('./promoService').homeBlockText();
    if (promoBlock) { parts.push(promoBlock); parts.push(''); hasPromoBlock = true; }
  } catch (_) {}
  if (!hasPromoBlock) parts.push(SEP);
  parts.push(...[
    '',
    'INFORMASI USER 👤',
    '',
    `🆔 ID User : \`${ctx.from.id}\``,
    '',
    `👤 Nama User : ${userName}`,
    '',
    `💰 Transaksi User : ${myTx}`,
    '',
    SEP,
    '',
    'INFORMASI BOT 🤖',
    '',
    `👥 Total User : ${totalUsers}`,
    '',
    `💯 Transaksi Sukses : ${txSuccess}`,
    '',
    SEP,
    '',
    'STATUS LAYANAN 🟢',
    '',
    `☁️ VPS : ${_emoji(vpsState)} ${_label(vpsState)}`,
    '',
    `🖥️ RDP : ${_emoji(rdpState)} ${_label(rdpState)}`,
    '',
    `💳 Payment : ${_emoji(payState)} ${_label(payState)}`,
    '',
    SEP,
    '',
    'STOCK READY 📦',
    '',
    `☁️ VPS : ${vpsN}`,
    '',
    `🖥️ RDP : ${rdpN}`,
    '',
    `⚡ Estimasi Aktivasi : ±${etaText}`,
    '',
    SEP,
  ]);
  if (s.homeFooter && String(s.homeFooter).trim()) {
    parts.push('');
    parts.push(String(s.homeFooter));
    parts.push(SEP);
  }
  parts.push('');
  parts.push(s.homeMenuPrompt || 'Silakan Pilih Menu Dibawah 👇');
  return parts.filter(x => x !== null && x !== undefined).join('\n');
}

module.exports = { buildHomeCaption };
