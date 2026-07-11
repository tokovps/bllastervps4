// Loading animation — thin wrapper around AnimatedUIEngine.
//
// Interface tetap kompatibel dengan pemanggil lama:
//   await playLoading(ctx, '📦 *Mengecek Stock VPS...*')
// Sekarang menggunakan AnimatedUIEngine untuk tampilan progress premium
// yang konsisten di seluruh bot (satu message, editMessage saja, tanpa popup).

const anim = require('../ui/AnimatedUIEngine');

function stripMarkdown(s) {
  return String(s || '').replace(/[*_`]/g, '').trim();
}

async function playLoading(ctx, headerLine, { frameDelayMs = 180 } = {}) {
  const title = stripMarkdown(headerLine).toUpperCase();
  const p = await anim.progress(ctx, {
    title,
    frameDelayMs,
    steps: [
      { icon: '🔍', label: 'Mengecek stock...' },
      { icon: '🔄', label: 'Mengambil data...' },
      { icon: '💾', label: 'Menyiapkan tampilan...' },
    ],
  });
  await p.next();
  await p.next();
  // Caller akan melanjutkan render menu berikutnya via editMessage.
}

module.exports = { playLoading };
