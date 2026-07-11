const mongoose = require('mongoose');

// Riwayat perubahan stock VPS/RDP.
// Setiap perubahan (manual admin, lock saat invoice, restore saat cancel/fail)
// dicatat di sini.
const stockHistorySchema = new mongoose.Schema({
  category: { type: String, enum: ['vps', 'rdp'], required: true, index: true },
  oldStock: { type: Number, required: true },
  newStock: { type: Number, required: true },
  delta:    { type: Number, required: true },
  actor:    { type: String, default: 'admin' },     // 'admin' | 'system'
  adminId:  { type: String, default: '' },
  adminName:{ type: String, default: '' },
  reason:   { type: String, default: '' },          // 'manual_edit' | 'invoice_lock' | 'restore_cancel' | 'restore_expired' | 'restore_failed'
  orderId:  { type: String, default: '' },
}, { timestamps: true });

module.exports = mongoose.model('StockHistory', stockHistorySchema);
