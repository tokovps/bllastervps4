const { mainMenu } = require('../keyboards/user');
const { adminMenu } = require('../keyboards/admin');
const { getSettings } = require('../services/settingService');
const orderService = require('../services/orderService');
const userService = require('../services/userService');
const { isAdmin } = require('../middlewares/auth');
const { setPanel } = require('../handlers/adminPanelStore');
const User = require('../models/User');
const rewardService = require('../services/rewardService');

async function startCommand(ctx) {
  // Capture "isNew" indicator BEFORE we touch firstSeenAt below.
  let _isNewUser = false;
  try {
    const pre = await User.findOne({ telegramId: String(ctx.from.id) }, { firstSeenAt: 1 }).lean();
    _isNewUser = !pre || !pre.firstSeenAt;
  } catch (_) {}

  // ===== Referral capture (before anything else) =====
  try {
    const u = await User.findOne({ telegramId: String(ctx.from.id) });
    if (u) {
      if (!u.firstSeenAt) {
        u.firstSeenAt = u.createdAt || new Date();
        await u.save();
      }
      if (ctx.startPayload && !u.referredBy) {
        const r = await rewardService.tryAttachReferrer(u, ctx.startPayload);
        if (r.ok) {
          try { await ctx.reply(`✅ Anda bergabung melalui referral \`${ctx.startPayload}\``, { parse_mode: 'Markdown' }); } catch (_) {}
        }
      }
      await rewardService.ensureReferralCode(u);
    }
  } catch (e) { console.error('start:referral capture:', e.message); }

  // ===== Admin notify: user ran /start (auto-delete via adminNotifyService TTL) =====
  try {
    require('../services/adminNotifyService').notifyStart(ctx.from, _isNewUser);
  } catch (_) {}

  if (await isAdmin(ctx.from.id)) {
    const msg = await ctx.reply(
`👑 *ADMIN PANEL*

Selamat datang, Admin.
Pilih menu di bawah untuk mengelola toko.`,
      { parse_mode: 'Markdown', ...adminMenu() });
    setPanel(ctx.from.id, msg.chat.id, msg.message_id);
    return;
  }

  const s = await getSettings();
  const caption = await require('../services/homeCaptionService').buildHomeCaption(ctx);

  // ═══ Deep-link handling from channel button (buy_vps / buy_rdp) ═══
  // Send the home banner as a photo message first (so subsequent editMessage
  // callbacks can edit-in-place per single-message spec), then simulate the
  // BUY VPS / BUY RDP flow with loading animation and stock check.
  const payload = String(ctx.startPayload || '').toLowerCase();
  if (payload === 'buy_vps' || payload === 'buy_rdp') {
    const cat = payload === 'buy_vps' ? 'vps' : 'rdp';
    const label = cat === 'vps' ? '📦 *Mengecek Stock VPS...*' : '🖥 *Mengecek Stock RDP...*';
    const initialCap = cat === 'vps' ? '📦 *Membuka BUY VPS...*' : '🖥 *Membuka BUY RDP...*';
    const sent = await ctx.replyWithPhoto(s.homeBanner, {
      caption: initialCap, parse_mode: 'Markdown',
    });
    // Fake callbackQuery.message so downstream edit-message helpers target it.
    ctx.callbackQuery = { message: { chat: { id: sent.chat.id }, message_id: sent.message_id, photo: sent.photo || [{}] } };
    // Block if active order exists.
    const orderService = require('../services/orderService');
    const active = await orderService.userActiveOrders(ctx.from.id);
    if (active.length) {
      const userHandler = require('../handlers/userHandler');
      return userHandler.renderActiveOrderBlocker(ctx);
    }
    await require('../utils/loadingAnim').playLoading(ctx, label);
    const stockService = require('../services/stockService');
    const stock = await stockService.getStock(cat);
    const userHandler = require('../handlers/userHandler');
    if (stock <= 0) return userHandler.renderStockEmpty(ctx, cat);
    return userHandler.renderTiers(ctx, cat);
  }

  return ctx.replyWithPhoto(s.homeBanner, {
    caption, parse_mode: 'Markdown', ...mainMenu(),
  });
}

module.exports = { startCommand };
