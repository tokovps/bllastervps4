const { tryLock } = require('../utils/locks');

// Throttle callback queries to prevent double-click spam.
function antiSpamCallback() {
  return async (ctx, next) => {
    if (ctx.callbackQuery) {
      const key = `cb:${ctx.from.id}:${ctx.callbackQuery.data}`;
      if (!tryLock(key)) {
        // Silent throttle — no popup. Just answer callback to stop button spinner.
        try { await ctx.answerCbQuery(); } catch (_) {}
        return;
      }
    }
    return next();
  };
}

module.exports = { antiSpamCallback };
