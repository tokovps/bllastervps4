// ═══════════════════════════════════════════════════════════════════════════
// AnimatedUIEngine — global screen-based progress animations.
//
// Kebijakan UX Premium:
//   • Semua loading & progress ditampilkan LANGSUNG di layar (editMessage).
//   • TIDAK menggunakan popup Telegram (answerCbQuery text) untuk loading.
//   • answerCbQuery hanya dipakai untuk: permission denied, error, warning,
//     maintenance, validasi (via `answerCb(ctx, text, true)` dari safeEdit).
//   • Satu message — loading → progress → success → menu berikutnya.
//
// API:
//   const anim = require('../ui/AnimatedUIEngine');
//
//   // Progress dengan urutan steps (label yang muncul untuk tiap frame).
//   const p = await anim.progress(ctx, {
//     title: '🚀 BUY VPS',
//     steps: [
//       { icon: '🔍', label: 'Mengecek stock...' },
//       { icon: '🔄', label: 'Mengambil data...' },
//       { icon: '💾', label: 'Menyiapkan invoice...' },
//     ],
//   });
//   await p.next();            // advance ke step berikutnya
//   await p.done('✅ Stock ditemukan\n20 Unit');  // final frame
//   // atau:
//   await p.fail('❌ Stock habis');
//
//   // Cepat: satu-shot loading singkat sebelum ganti layar.
//   await anim.quickLoad(ctx, '🚀 BUY VPS', '🔍 Mengecek stock...');
//   // ... setelah selesai:
//   await renderMenuBerikutnya(ctx);
// ═══════════════════════════════════════════════════════════════════════════

const { safeEditText } = require('../utils/safeEdit');

const BAR_WIDTH = 8;
const FRAMES = [
  '▱▱▱▱▱▱▱▱',
  '█▱▱▱▱▱▱▱',
  '██▱▱▱▱▱▱',
  '███▱▱▱▱▱',
  '████▱▱▱▱',
  '█████▱▱▱',
  '██████▱▱',
  '███████▱',
  '████████',
];

const SPINNERS = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];

function line() { return '━━━━━━━━━━━━━━━━━━'; }

function progressBar(pct) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const filled = Math.round((p / 100) * BAR_WIDTH);
  return '█'.repeat(filled) + '▱'.repeat(BAR_WIDTH - filled);
}

function frameForStep(i, total) {
  // Map step index onto FRAMES range.
  if (total <= 1) return FRAMES[4];
  const idx = Math.round((i / (total - 1)) * (FRAMES.length - 1));
  return FRAMES[idx];
}

function pctForStep(i, total) {
  if (total <= 1) return 50;
  return Math.round((i / (total - 1)) * 100);
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function renderFrame(ctx, { title, stepIcon, stepLabel, bar, pct, extra = null }) {
  const text =
`${line()}
${title}
${line()}

${stepIcon} ${stepLabel}
${bar}   ${pct}%${extra ? '\n\n' + extra : ''}

${line()}`;
  return safeEditText(ctx, text, { parse_mode: 'Markdown', disable_web_page_preview: true });
}

// ═══ MAIN API: multi-step progress ═══
async function progress(ctx, { title, steps, frameDelayMs = 220, initialDelayMs = 90 }) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('AnimatedUIEngine.progress: steps[] required');
  }
  const total = steps.length;
  let idx = 0;

  // Initial frame
  await renderFrame(ctx, {
    title,
    stepIcon: steps[0].icon || '⏳',
    stepLabel: steps[0].label || 'Memulai...',
    bar: frameForStep(0, total),
    pct: pctForStep(0, total),
  });
  if (initialDelayMs) await delay(initialDelayMs);

  return {
    // Advance to next declared step and render.
    async next(customLabel) {
      idx = Math.min(idx + 1, total - 1);
      const s = steps[idx];
      await renderFrame(ctx, {
        title,
        stepIcon: s.icon || '⏳',
        stepLabel: customLabel || s.label || 'Memproses...',
        bar: frameForStep(idx, total),
        pct: pctForStep(idx, total),
      });
      if (frameDelayMs) await delay(frameDelayMs);
    },
    // Set explicit step index.
    async setStep(i, customLabel) {
      idx = Math.max(0, Math.min(i, total - 1));
      const s = steps[idx];
      await renderFrame(ctx, {
        title,
        stepIcon: s.icon || '⏳',
        stepLabel: customLabel || s.label || 'Memproses...',
        bar: frameForStep(idx, total),
        pct: pctForStep(idx, total),
      });
      if (frameDelayMs) await delay(frameDelayMs);
    },
    // Render bar filled + success message. Optionally keeps final buttons.
    async done(finalBody, extra = {}) {
      const text =
`${line()}
${title}
${line()}

✅ ${finalBody}

${line()}`;
      return safeEditText(ctx, text, { parse_mode: 'Markdown', disable_web_page_preview: true, ...extra });
    },
    // Render failure state.
    async fail(errBody, extra = {}) {
      const text =
`${line()}
${title}
${line()}

❌ ${errBody}

${line()}`;
      return safeEditText(ctx, text, { parse_mode: 'Markdown', disable_web_page_preview: true, ...extra });
    },
  };
}

// ═══ Quick single-frame loader (untuk aksi cepat) ═══
async function quickLoad(ctx, title, label = '⏳ Memuat...', pct = 40) {
  return renderFrame(ctx, {
    title,
    stepIcon: '',
    stepLabel: label,
    bar: progressBar(pct),
    pct,
  });
}

// ═══ Spinner (untuk operasi tanpa progress terukur) ═══
async function spinner(ctx, title, label, tickCount = 4, delayMs = 180) {
  for (let i = 0; i < tickCount; i++) {
    const s = SPINNERS[i % SPINNERS.length];
    await renderFrame(ctx, {
      title,
      stepIcon: s,
      stepLabel: label,
      bar: progressBar(((i + 1) / tickCount) * 100),
      pct: Math.round(((i + 1) / tickCount) * 100),
    });
    if (delayMs) await delay(delayMs);
  }
}

module.exports = { progress, quickLoad, spinner, progressBar, FRAMES };
