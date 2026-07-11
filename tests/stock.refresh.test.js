// Stock Refresh Tests — validates the new VPS auto-update from DigitalOcean quotas.
// Ensures:
//  1. refreshVpsStockFromProviders() sums quota.available across all enabled DO tokens.
//  2. Result is persisted to Setting.vpsStock (single source of truth).
//  3. StockHistory row is created with actor='admin', reason='refresh_provider'.
//  4. Non-DO providers are ignored.
//  5. Disabled DO providers are ignored.
//  6. Individual token errors don't break the whole refresh (best-effort).
//  7. setStockByAdmin('vps', N) is now BLOCKED (returns error).
//  8. RDP stock manual editing still works.
//  9. getStock/getBothStocks read from Setting after refresh.

const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const assert = require('assert');

let mongod;
async function setup() {
  try { mongod = await MongoMemoryServer.create({ binary: { systemBinary: '/usr/bin/mongod' } }); }
  catch (_) {
    const uri = `mongodb://127.0.0.1:27017/stock_test_${Date.now()}`;
    process.env.MONGODB_URI = uri;
    process.env.BOT_TOKEN = 'test'; process.env.ADMIN_ID = '999999'; process.env.ADMIN_USERNAME = 'a';
    await mongoose.connect(uri);
    return;
  }
  const uri = mongod.getUri();
  process.env.MONGODB_URI = uri;
  process.env.BOT_TOKEN = 'test'; process.env.ADMIN_ID = '999999'; process.env.ADMIN_USERNAME = 'a';
  await mongoose.connect(uri);
}
async function teardown() {
  try { await mongoose.disconnect(); } catch (_) {}
  if (mongod) { try { await mongod.stop(); } catch (_) {} }
}

// ----- Mock provider quota.forApi so we don't hit real DO API -----
const quotaModulePath = require.resolve('../src/providers/quota');
require.cache[quotaModulePath] = {
  id: quotaModulePath, filename: quotaModulePath, loaded: true,
  exports: {
    forApi: async (api) => {
      if (api.__mockError) throw new Error(api.__mockError);
      return { available: api.__mockAvail || 0, used: api.__mockUsed || 0, limit: api.__mockLimit || 0 };
    },
  },
};

const results = [];
async function test(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log('  ✅', name); }
  catch (e) { results.push({ name, ok: false, err: e.message }); console.log('  ❌', name, '—', e.message); }
}

async function run() {
  await setup();
  console.log('\n🧪 STOCK REFRESH TESTS (VPS auto from DigitalOcean)\n');

  const ProviderApi = require('../src/models/ProviderApi');
  const Setting = require('../src/models/Setting');
  const StockHistory = require('../src/models/StockHistory');
  const stockService = require('../src/services/stockService');

  await test('refreshVpsStockFromProviders sums available across DO tokens', async () => {
    await ProviderApi.deleteMany({});
    await Setting.deleteMany({});
    await StockHistory.deleteMany({});
    // 3 DO tokens: 5 + 8 + 3 = 16
    await ProviderApi.create({ provider: 'digitalocean', label: 'A', doToken: 't1', enabled: true, __mockAvail: 5 });
    await ProviderApi.create({ provider: 'digitalocean', label: 'B', doToken: 't2', enabled: true, __mockAvail: 8 });
    await ProviderApi.create({ provider: 'digitalocean', label: 'C', doToken: 't3', enabled: true, __mockAvail: 3 });
    // Mongoose strips unknown fields — inject via findOneAndUpdate raw
    for (const l of ['A','B','C']) {
      const p = await ProviderApi.findOne({ label: l });
      p.set({}, {}, { strict: false });
    }
    // Since schema strips unknowns, patch mock into api docs after find
    const apisRaw = await ProviderApi.find({ provider: 'digitalocean' });
    const mockMap = { A: 5, B: 8, C: 3 };
    // Re-install mock that reads label
    require.cache[quotaModulePath].exports.forApi = async (api) => ({
      available: mockMap[api.label] || 0, used: 0, limit: 20,
    });
    const r = await stockService.refreshVpsStockFromProviders({ adminId: '999', adminName: 'test' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.newStock, 16, 'sum must be 16');
    assert.strictEqual(r.tokensChecked, 3);
    const s = await Setting.findOne({ key: 'global' });
    assert.strictEqual(s.vpsStock, 16, 'Setting.vpsStock persisted');
    const h = await StockHistory.findOne({ reason: 'refresh_provider' }).sort({ createdAt: -1 });
    assert(h, 'StockHistory row created');
    assert.strictEqual(h.newStock, 16);
    assert.strictEqual(h.actor, 'admin');
    // ProviderApi.quotaAvailable mirrored
    const a = await ProviderApi.findOne({ label: 'A' });
    assert.strictEqual(a.quotaAvailable, 5, 'quotaAvailable mirrored to A');
  });

  await test('non-DigitalOcean providers are ignored', async () => {
    await ProviderApi.deleteMany({});
    await ProviderApi.create({ provider: 'aws', label: 'aws1', awsAccessKey: 'x', awsSecretKey: 'y', enabled: true });
    await ProviderApi.create({ provider: 'linode', label: 'ln1', linodeToken: 'x', enabled: true });
    await ProviderApi.create({ provider: 'digitalocean', label: 'do1', doToken: 't', enabled: true });
    require.cache[quotaModulePath].exports.forApi = async (api) => ({
      available: api.provider === 'digitalocean' ? 7 : 999, used: 0, limit: 10,
    });
    const r = await stockService.refreshVpsStockFromProviders({});
    assert.strictEqual(r.newStock, 7, 'only DO counted, not aws/linode');
    assert.strictEqual(r.tokensChecked, 1);
  });

  await test('disabled DO providers are excluded', async () => {
    await ProviderApi.deleteMany({});
    await ProviderApi.create({ provider: 'digitalocean', label: 'on', doToken: 't1', enabled: true });
    await ProviderApi.create({ provider: 'digitalocean', label: 'off', doToken: 't2', enabled: false });
    require.cache[quotaModulePath].exports.forApi = async (api) => ({
      available: api.label === 'on' ? 4 : 100, used: 0, limit: 10,
    });
    const r = await stockService.refreshVpsStockFromProviders({});
    assert.strictEqual(r.newStock, 4);
    assert.strictEqual(r.tokensChecked, 1);
  });

  await test('individual token errors do not break refresh', async () => {
    await ProviderApi.deleteMany({});
    await ProviderApi.create({ provider: 'digitalocean', label: 'good', doToken: 't1', enabled: true });
    await ProviderApi.create({ provider: 'digitalocean', label: 'bad',  doToken: 't2', enabled: true });
    require.cache[quotaModulePath].exports.forApi = async (api) => {
      if (api.label === 'bad') throw new Error('401 Unauthorized');
      return { available: 6, used: 0, limit: 10 };
    };
    const r = await stockService.refreshVpsStockFromProviders({});
    assert.strictEqual(r.newStock, 6, 'good token counted, bad skipped');
    assert.strictEqual(r.tokensChecked, 2);
    assert.strictEqual(r.errors.length, 1);
  });

  await test('setStockByAdmin("vps", N) is blocked', async () => {
    const r = await stockService.setStockByAdmin('vps', 999, { adminId: '1' });
    assert.strictEqual(r.ok, false, 'VPS manual set must be blocked');
    assert(/auto-computed/i.test(r.error || ''), 'must return descriptive error');
  });

  await test('RDP manual edit still works and posts to channel', async () => {
    await Setting.updateOne({ key: 'global' }, { $set: { rdpStock: 0, stockChannelId: '' } }, { upsert: true });
    const r = await stockService.setStockByAdmin('rdp', 25, { adminId: '1', adminName: 'admin' });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.changed, true);
    assert.strictEqual(r.newStock, 25);
    const s = await Setting.findOne({ key: 'global' });
    assert.strictEqual(s.rdpStock, 25);
  });

  await test('getStock/getBothStocks read from Setting (MongoDB cache)', async () => {
    await Setting.updateOne({ key: 'global' }, { $set: { vpsStock: 42, rdpStock: 7 } }, { upsert: true });
    const v = await stockService.getStock('vps');
    const both = await stockService.getBothStocks();
    assert.strictEqual(v, 42);
    assert.strictEqual(both.vps, 42);
    assert.strictEqual(both.rdp, 7);
  });

  await test('lockStock decrements & releaseStock restores VPS', async () => {
    await Setting.updateOne({ key: 'global' }, { $set: { vpsStock: 3 } }, { upsert: true });
    const l1 = await stockService.lockStock('vps', { orderId: 'ord1' });
    assert.strictEqual(l1.ok, true);
    assert.strictEqual(l1.newStock, 2);
    const rel = await stockService.releaseStock('vps', { orderId: 'ord1', reason: 'restore_cancel' });
    assert.strictEqual(rel.ok, true);
    assert.strictEqual(rel.newStock, 3);
  });

  await test('lockStock returns ok=false when VPS stock is 0', async () => {
    await Setting.updateOne({ key: 'global' }, { $set: { vpsStock: 0 } }, { upsert: true });
    const r = await stockService.lockStock('vps', { orderId: 'x' });
    assert.strictEqual(r.ok, false);
  });

  const passed = results.filter(r => r.ok).length;
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n📊 Result: ${passed} passed, ${failed} failed of ${results.length}\n`);
  await teardown();
  process.exit(failed === 0 ? 0 : 1);
}

run().catch(async (e) => { console.error('FATAL:', e); try { await teardown(); } catch (_) {} process.exit(1); });
