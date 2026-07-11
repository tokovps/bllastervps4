// Popup Suppression middleware (Premium UI policy).
//
// Sebelumnya file ini menampilkan popup "⏳ Memuat..." tiap kali user menekan
// tombol. Kebijakan baru: TIDAK ADA popup loading. Semua feedback ditampilkan
// LANGSUNG di layar via AnimatedUIEngine + editMessage.
//
// Cara kerja:
//   1. Untuk setiap callback query, kita SEGERA balas dengan `answerCbQuery()`
//      kosong — ini menghentikan spinner tombol Telegram *tanpa* memunculkan
//      popup teks.
//   2. Monkey-patch `ctx.answerCbQuery` supaya panggilan selanjutnya oleh
//      handler:
//        • jika `show_alert: true` DAN ada teks → tetap ditampilkan
//          (kebijakan mengizinkan alert utk error/warning/permission/validasi).
//        • jika non-alert atau tanpa teks → di-suppress diam-diam.
//      Dengan cara ini ~300 pemanggilan `answerCbQuery('✅ ...')` /
//      `answerCbQuery('⏳ ...')` di seluruh proyek otomatis tidak lagi
//      memunculkan popup loading/toast.

function loadingFeedback() {
  return async (ctx, next) => {
    if (ctx.callbackQuery) {
      const original = ctx.answerCbQuery.bind(ctx);
      let answered = false;

      // Segera hentikan spinner tombol tanpa popup teks.
      try { original(); answered = true; } catch (_) {}

      // Patch: handler subsequently may call answerCbQuery — only alert
      // popups pass through. Non-alert (loading/toast) di-suppress.
      ctx.answerCbQuery = async (text, extra) => {
        const alert = !!(extra && extra.show_alert);
        if (!alert || !text) {
          // Non-alert: kalau belum dijawab, jawab kosong; lainnya no-op.
          if (answered) return;
          answered = true;
          try { return await original(); } catch (_) { return; }
        }
        // Alert popup di-izinkan (untuk error/warning/permission/validasi).
        if (answered) return; // Telegram only allows one answer per callback.
        answered = true;
        try { return await original(text, extra); } catch (_) {}
      };
    }
    return next();
  };
}

module.exports = { loadingFeedback };
