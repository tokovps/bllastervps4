// Central "order became paid" pipeline. Both the AutoGoPay/Binance webhook AND
// the manual "Cek Status" button funnel through this single function so the
// behaviour is guaranteed identical: no possible state where the user has paid
// but the VPS is never created.
//
// Contract:
//   processPaidOrder(bot, orderOrId, { gateway, gatewayRef, actor }) -> {
//     ok: bool, status: 'processed'|'already'|'not_found'|'not_waiting'|'error',
//     order?, error?,
//   }
//
// Idempotent: repeated calls for the same order return status='already' after
// the first successful invocation and never trigger a second provisioning run.
//
const Order = require('../models/Order');
const audit = require('./auditService');
const { tryLock, clearLock } = require('../utils/locks');
const { provisionOrder } = require('../provision/orchestrator');
const { config } = require('../config');

async function processPaidOrder(bot, orderOrId, opts = {}) {
  const id = typeof orderOrId === 'string' || typeof orderOrId === 'number'
    ? String(orderOrId)
    : String(orderOrId && orderOrId._id);
  if (!id) return { ok: false, status: 'not_found' };

  // Serialize per-order to prevent race between webhook & Cek Status.
  const lockKey = `paid:${id}`;
  if (!tryLock(lockKey, 15000)) {
    return { ok: false, status: 'busy' };
  }

  try {
    const order = await Order.findById(id);
    if (!order) return { ok: false, status: 'not_found' };

    if (order.status !== 'waiting_payment') {
      // Already processed once — this is normal for webhook retries or a
      // "Cek Status" click that arrives after the webhook.
      return { ok: true, status: 'already', order };
    }

    const patch = {
      status: 'processing',
      paidAt: new Date(),
    };
    if (opts.gateway)    patch.paymentGateway = opts.gateway;
    if (opts.gatewayRef) patch.paymentGatewayRef = opts.gatewayRef;

    await Order.findByIdAndUpdate(order._id, { $set: patch });
    await audit.log('payment.paid', {
      refId: order._id,
      message: opts.gateway || order.paymentGateway || 'unknown',
      actor: opts.actor || 'processPaidOrder',
    });

    const fresh = await Order.findById(order._id);
    console.log('[processPaidOrder] paid → provisioning', String(fresh._id),
      { gateway: fresh.paymentGateway, ref: fresh.paymentGatewayRef, via: opts.actor });

    // Admin activity notify — payment success (auto-delete)
    try {
      require('./adminNotifyService').notifyActivity(
        { telegramId: fresh.userId, username: fresh.username, firstName: fresh.userName || fresh.firstName },
        `Pembayaran BERHASIL (${(fresh.paymentGateway || opts.gateway || '-').toUpperCase()})`,
        { '🧾 Invoice:': `\`${fresh.invoice}\``, '📦 Paket:': fresh.productName, '💰 Total:': String(fresh.total) },
      );
    } catch (_) {}

    // ═══ RDP delivery is MANUAL by admin — do NOT auto-provision. ═══
    // VPS Linux tetap FULL AUTO. RDP hanya payment-auto, delivery manual.
    if (order.category === 'rdp') {
      await Order.findByIdAndUpdate(order._id, { $set: { status: 'pending_admin', provisionStatus: 'pending_admin' } });
      const freshRdp = await Order.findById(order._id);
      console.log('[processPaidOrder] RDP paid → queued for admin', String(freshRdp._id));

      // Notify user in-place (edit anchor invoice) — no auto-provision.
      if (bot) {
        const waitingMsg =
`━━━━━━━━━━━━━━━━━━
✅ *Pembayaran berhasil diterima.*

Pesanan Windows RDP Anda telah masuk ke antrian.
Mohon menunggu, Admin sedang menyiapkan RDP Anda.

Anda akan menerima detail login secara otomatis setelah proses selesai.

Terima kasih atas kesabarannya.
━━━━━━━━━━━━━━━━━━

🧾 Invoice: \`${freshRdp.invoice}\`
📦 Paket   : ${freshRdp.productName}
🕒 Status  : ⏳ PENDING_ADMIN`;
        try {
          if (freshRdp.progressChatId && freshRdp.progressMessageId) {
            await bot.telegram.editMessageCaption(
              freshRdp.progressChatId, freshRdp.progressMessageId, undefined,
              waitingMsg, { parse_mode: 'Markdown' },
            ).catch(async () => {
              await bot.telegram.editMessageText(
                freshRdp.progressChatId, freshRdp.progressMessageId, undefined,
                waitingMsg, { parse_mode: 'Markdown' }).catch(() => {});
            });
          } else {
            await bot.telegram.sendMessage(freshRdp.userId, waitingMsg, { parse_mode: 'Markdown' });
          }
        } catch (e) { console.error('RDP waiting notify:', e.message); }

        // Notify admin — one message (allowed per single-message spec: important event).
        try {
          const adminMsg =
`━━━━━━━━━━━━━━━━━━
🖥 *ORDER RDP BARU MENUNGGU*

🧾 Invoice : \`${freshRdp.invoice}\`
👤 User    : @${freshRdp.username || '-'} (\`${freshRdp.userId}\`)
📦 Paket   : ${freshRdp.productName}
💰 Total   : ${freshRdp.total}
━━━━━━━━━━━━━━━━━━

_Buka /admin → 🖥 RDP Management → Pending._`;
          if (config.adminId) await bot.telegram.sendMessage(config.adminId, adminMsg, { parse_mode: 'Markdown' });
        } catch (_) {}

        // Send receipt to channel (RDP paid)
        try {
          const { sendReceipt } = require('../handlers/adminHandler');
          await sendReceipt(bot, freshRdp, 'paid');
        } catch (_) {}
      }
      return { ok: true, status: 'processed', order: freshRdp };
    }

    // Fire-and-forget. The orchestrator sends the "VPS SIAP DIGUNAKAN" message
    // to the user on success and marks the order failed otherwise.
    if (bot) {
      provisionOrder(bot, fresh).catch((err) =>
        console.error('[processPaidOrder] provisionOrder error:', err && err.message));
    }
    return { ok: true, status: 'processed', order: fresh };
  } catch (err) {
    console.error('[processPaidOrder] error:', err && err.message);
    return { ok: false, status: 'error', error: err && err.message };
  } finally {
    clearLock(lockKey);
  }
}

module.exports = { processPaidOrder };
