const Order = require('../models/Order');
const { generateInvoice } = require('../utils/invoice');
const stockService = require('./stockService');

// Hanya 2 status yang dianggap "aktif" (tampil di Pesanan Saya & blokir double order)
const ACTIVE_STATUSES = ['waiting_payment', 'waiting_review'];

async function createOrder({ from, category, tier, slot, spec, price, region, osType, osFamily, osVersion, warranty, replace }) {
  // ═══ LOCK STOCK atomically — abort if empty ═══
  const lockRes = await stockService.lockStock(category, { reason: 'invoice_lock' });
  if (!lockRes.ok) {
    const err = new Error('STOCK_EMPTY');
    err.code = 'STOCK_EMPTY';
    err.category = category;
    throw err;
  }
  const productName = `${category.toUpperCase()} ${tier.toUpperCase()} - Spec ${slot}`;
  try {
    const order = await Order.create({
      invoice: generateInvoice(),
      userId: String(from.id),
      username: from.username || '',
      name: [from.first_name, from.last_name].filter(Boolean).join(' '),
      category, tier, slot,
      productName,
      description: spec,
      region: region || '',
      osType: osType || '',
      osFamily: osFamily || '',
      osVersion: osVersion || '',
      warranty: warranty || '',
      replace: replace || '',
      price,
      qty: 1,
      total: price,
      status: 'waiting_payment',
      stockLocked: true,
    });
    // record orderId in latest history (best-effort)
    try {
      const StockHistory = require('../models/StockHistory');
      await StockHistory.findOneAndUpdate(
        { category, reason: 'invoice_lock', orderId: '' },
        { $set: { orderId: String(order._id) } },
        { sort: { createdAt: -1 } },
      );
    } catch (_) {}
    return order;
  } catch (err) {
    // Rollback the lock if Order creation itself failed.
    try { await stockService.releaseStock(category, { reason: 'restore_failed' }); } catch (_) {}
    throw err;
  }
}

const getById = (id) => Order.findById(id);

async function userActiveOrders(userId) {
  return Order.find({
    userId: String(userId),
    status: { $in: ACTIVE_STATUSES },
  }).sort({ createdAt: -1 });
}

async function setStatus(id, status, patch = {}) {
  return Order.findByIdAndUpdate(id, { status, ...patch }, { new: true });
}

async function findExistingProofUid(uid) {
  if (!uid) return null;
  return Order.findOne({
    paymentProofUid: uid,
    status: { $nin: ['cancelled', 'rejected'] },
  });
}

async function cancelStaleOrders(thresholdMinutes) {
  if (!thresholdMinutes || thresholdMinutes <= 0) return { cancelled: 0 };
  const cutoff = new Date(Date.now() - thresholdMinutes * 60 * 1000);
  // Fetch first so we can release stock for each.
  const stale = await Order.find(
    { status: 'waiting_payment', createdAt: { $lt: cutoff } },
    { _id: 1, category: 1, stockLocked: 1, stockReleased: 1 },
  ).lean();
  let cancelled = 0;
  for (const o of stale) {
    const r = await Order.findOneAndUpdate(
      { _id: o._id, status: 'waiting_payment' },
      { $set: { status: 'cancelled' } },
    );
    if (r) {
      cancelled++;
      await maybeReleaseStock(o, 'restore_expired');
    }
  }
  return { cancelled };
}

// Release stock only if this order previously locked one and hasn't released yet.
async function maybeReleaseStock(order, reason = 'restore_cancel') {
  if (!order || !order.stockLocked || order.stockReleased) return;
  try {
    await stockService.releaseStock(order.category, {
      orderId: String(order._id), reason,
    });
    await Order.findByIdAndUpdate(order._id, { $set: { stockReleased: true } });
  } catch (e) { console.error('maybeReleaseStock error:', e && e.message); }
}

async function countUserSuccess(userId) {
  return Order.countDocuments({ userId: String(userId), status: { $in: ['processing', 'success'] } });
}

async function countAllSuccess() {
  return Order.countDocuments({ status: { $in: ['processing', 'success'] } });
}

async function dashboardStats() {
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const [totalOrders, todayOrders, waitingPayment, waitingReview, processing, success, revenueAgg] = await Promise.all([
    Order.countDocuments(),
    Order.countDocuments({ createdAt: { $gte: startOfDay } }),
    Order.countDocuments({ status: 'waiting_payment' }),
    Order.countDocuments({ status: 'waiting_review' }),
    Order.countDocuments({ status: 'processing' }),
    Order.countDocuments({ status: 'success' }),
    Order.aggregate([{ $match: { status: { $in: ['success', 'processing'] } } }, { $group: { _id: null, total: { $sum: '$total' } } }]),
  ]);
  return {
    totalOrders, todayOrders, waitingPayment, waitingReview, processing, success,
    revenue: (revenueAgg[0] && revenueAgg[0].total) || 0,
  };
}

module.exports = {
  ACTIVE_STATUSES,
  createOrder, getById, userActiveOrders, setStatus,
  countUserSuccess, countAllSuccess, dashboardStats,
  findExistingProofUid, cancelStaleOrders, maybeReleaseStock,
};
