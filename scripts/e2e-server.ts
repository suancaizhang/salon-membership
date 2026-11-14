import setupDatabase from '../tests/global-setup';
import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { Onboarding } from '@salon/business';
import { DevelopmentWechatLogin } from '../apps/api/src/wechat';
import { createServer } from 'vite';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { createApplication } from '../apps/api/src/app';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { ownerProxyPath } from '../apps/owner-web/vite.config';
import { seedOwnerReports } from '../tests/e2e/owner-fixtures';

const stopDatabase = await setupDatabase();
const shutdownToken = randomBytes(32).toString('hex');
await writeFile('.local/e2e-database.json', JSON.stringify({ directory: process.env.TEST_DATABASE_DIR, shutdownToken }));
await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'e2e@test.local', 'e2e-password-for-tests-only');
await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'support-e2e@test.local', 'support-e2e-password-only', 'support');
const connection = connectDatabase(process.env.TEST_DATABASE_URL!);
const encryptionKey = randomBytes(32).toString('hex');
const onboarding = new Onboarding({ db: connection.db, encryptionKey, wechat: new DevelopmentWechatLogin() });
const adminToken = (await onboarding.loginAdmin('e2e@test.local', 'e2e-password-for-tests-only')).token;
await seedOwnerReports(connection.db, onboarding, adminToken);
const demoStore = await onboarding.createStore(adminToken, { requestId: randomUUID(), name: '权限验收店', address: '西安市验收路18号', contactName: '测试店主', contactPhone: '13800000009' });
const owner = await onboarding.loginMerchant('access-e2e-owner');
await onboarding.acceptOwnerInvitation(owner.token, (await onboarding.createOwnerInvitation(adminToken, demoStore.id)).code);
const secondStore = await onboarding.createStore(adminToken, { requestId: randomUUID(), name: '切换验收店', address: '西安市验收路19号', contactName: '测试店主', contactPhone: '13800000009' });
await onboarding.acceptOwnerInvitation(owner.token, (await onboarding.createOwnerInvitation(adminToken, secondStore.id)).code);
const fixtures = new Pool({ connectionString: process.env.TEST_ADMIN_DATABASE_URL! });
await fixtures.query('INSERT INTO members(id,store_id,display_name) VALUES($1,$2,$3),($4,$2,$5)', [randomUUID(),demoStore.id,'授权范围内会员',randomUUID(),'范围外会员']);
await fixtures.end();
const api = await createApplication({simulationEnabled:true, db: connection.db, encryptionKey, mode: 'development', adminOrigin: 'http://127.0.0.1:5183', ownerOrigin: 'http://127.0.0.1:5184', loginRateLimit: 200 });
api.getHttpAdapter().post('/__test_shutdown', async (req, res) => {
  if (req.headers['x-test-shutdown'] !== shutdownToken) { res.status(404).end(); return; }
  await ownerWeb.close(); await web.close(); await connection.pool.end(); await stopDatabase();
  res.json({ ok: true });
});
await api.listen(3110, '127.0.0.1');
const web = await createServer({ configFile: 'apps/admin-web/vite.config.ts', server: { port: 5183, proxy: { '/api': 'http://127.0.0.1:3110' } },
  define: { API_BASE_URL: JSON.stringify('/api'), DEV_LOGIN: 'true' },
  resolve: { alias: { '@tarojs/components': resolve('tests/e2e/preview/taro-components.tsx'), '@tarojs/taro': resolve('tests/e2e/preview/taro.ts') } },
  plugins: [{ name: 'test-only-merchant-preview', configureServer(server) {
    for (const kind of ['merchant', 'customer']) server.middlewares.use('/'+kind+'-preview', async (_req,res) => {
      const source = '/@fs/' + resolve('tests/e2e/preview/'+kind+'.tsx').replaceAll('\\','/');
      const html = await server.transformIndexHtml('/merchant-preview', `<html><head><title>商家交互验收</title><style>body{margin:0;background:#f3f5ee;font-family:sans-serif}#root{width:750px;zoom:.52}button{cursor:pointer}input{box-sizing:border-box;width:100%}.page{box-sizing:border-box}.brand-name,.brand-caption,.title,.subtitle,.body-text,.note,.card-title,.eyebrow{display:block}</style></head><body><div id="root"></div><script type="module" src="${source}"></script></body></html>`);
      res.setHeader('Content-Type','text/html; charset=utf-8'); res.end(html);
    });
  } }],
});
await web.listen();
const ownerWeb = await createServer({ configFile: 'apps/owner-web/vite.config.ts', server: { port: 5184, proxy: { [ownerProxyPath]: 'http://127.0.0.1:3110' } } });
await ownerWeb.listen();
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await ownerWeb.close(); await web.close(); await api.close(); await connection.pool.end(); await stopDatabase();
  process.exit(0);
}
process.once('SIGINT', () => void stop()); process.once('SIGTERM', () => void stop());
