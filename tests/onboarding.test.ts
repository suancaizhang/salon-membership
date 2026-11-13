import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { Onboarding } from '@salon/business';
import { connectDatabase } from '@salon/db';
import { provisionAdmin } from '../packages/business/src/provision-admin';
import { migrate } from '../packages/db/src/migrate';

const storeInput = () => ({ requestId: randomUUID(), name: '青禾理发 · 测试店', address: '西安市雁塔区测试街18号', contactName: '店主', contactPhone: '13800000003' });

let connection: ReturnType<typeof connectDatabase>;
let onboarding: Onboarding;
let adminToken: string;
beforeAll(async () => {
  connection = connectDatabase(process.env.TEST_DATABASE_URL!);
  onboarding = new Onboarding({ db: connection.db, encryptionKey: randomBytes(32).toString('hex'),
    wechat: { exchange: async code => ({ provider: 'development', appId: 'test-merchant', subjectId: code }) },
  });
  await provisionAdmin(process.env.TEST_ADMIN_DATABASE_URL!, 'admin@test.local', 'test-password-not-for-deployment');
  adminToken = (await onboarding.loginAdmin('admin@test.local', 'test-password-not-for-deployment')).token;
});
afterAll(async () => { await connection?.pool.end(); });

describe('T01 平台开通门店', () => {
  it('平台创建的门店处于配置中，不提前启用营业或试用', async () => {
    const store = await onboarding.createStore(adminToken, {
      requestId: randomUUID(), name: '青禾理发 · 西安店', address: '西安市雁塔区测试路18号',
      contactName: '王店主', contactPhone: '13800000001',
    });
    expect(store).toMatchObject({ name: '青禾理发 · 西安店', status: 'configuration', ownerAssigned: false });
    expect(await onboarding.listStores(adminToken, 'platform')).toContainEqual(store);
  });
  it('未授权的店主登录后没有门店，接受平台邀请后只看到自己的门店', async () => {
    const store = await onboarding.createStore(adminToken, {
      requestId: randomUUID(), name: '青禾理发 · 长安店', address: '西安市长安区测试街8号',
      contactName: '李店主', contactPhone: '13800000002',
    });
    const merchant = await onboarding.loginMerchant('owner-changan');
    expect(await onboarding.listStores(merchant.token, 'merchant')).toEqual([]);
    const invitation = await onboarding.createOwnerInvitation(adminToken, store.id);
    await onboarding.acceptOwnerInvitation(merchant.token, invitation.code);
    expect(await onboarding.listStores(merchant.token, 'merchant')).toEqual([{ ...store, ownerAssigned: true }]);
  });
  it('退出后旧会话不能继续读取门店', async () => {
    const merchant = await onboarding.loginMerchant('owner-logout');
    const created = await onboarding.createStore(adminToken, storeInput());
    const invite = await onboarding.createOwnerInvitation(adminToken, created.id);
    const store = await onboarding.acceptOwnerInvitation(merchant.token, invite.code);
    expect(await onboarding.getStore(merchant.token, 'merchant', store.id)).toEqual(store);
    await onboarding.logout(merchant.token, 'merchant');
    await expect(onboarding.getStore(merchant.token, 'merchant', store.id)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
  it('重复创建返回同一门店，不接受同一请求编号改变资料', async () => {
    const input = storeInput();
    const results = await Promise.all([onboarding.createStore(adminToken, input), onboarding.createStore(adminToken, input)]);
    expect(results[0]).toEqual(results[1]);
    await expect(onboarding.createStore(adminToken, { ...input, name: '被替换的门店' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it('商家会话不能调用平台开通动作，也不能越权读取别人的门店', async () => {
    const outsider = await onboarding.loginMerchant('outsider');
    const store = await onboarding.createStore(adminToken, storeInput());
    await expect(onboarding.createStore(outsider.token, storeInput())).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(onboarding.getStore(outsider.token, 'merchant', store.id)).rejects.toMatchObject({ code: 'STORE_NOT_FOUND' });
    expect(await onboarding.listStores(outsider.token, 'merchant')).toEqual([]);
  });
  it('两个账号同时领取同一个邀请码，只有一个成为店主；原领取者可安全重试', async () => {
    const store = await onboarding.createStore(adminToken, storeInput());
    const invitation = await onboarding.createOwnerInvitation(adminToken, store.id);
    const a = await onboarding.loginMerchant('racing-owner-a');
    const b = await onboarding.loginMerchant('racing-owner-b');
    const results = await Promise.allSettled([onboarding.acceptOwnerInvitation(a.token, invitation.code), onboarding.acceptOwnerInvitation(b.token, invitation.code)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const winner = results[0].status === 'fulfilled' ? a : b;
    expect(await onboarding.acceptOwnerInvitation(winner.token, invitation.code)).toMatchObject({ id: store.id, ownerAssigned: true });
    await expect(onboarding.createOwnerInvitation(adminToken, store.id)).rejects.toMatchObject({ code: 'OWNER_ALREADY_ASSIGNED' });
  });
  it('重新生成授权后旧码失效，过期未领码不能绑定账号', async () => {
    const store = await onboarding.createStore(adminToken, storeInput());
    const old = await onboarding.createOwnerInvitation(adminToken, store.id);
    const current = await onboarding.createOwnerInvitation(adminToken, store.id);
    const merchant = await onboarding.loginMerchant('expired-owner');
    await expect(onboarding.acceptOwnerInvitation(merchant.token, old.code)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' });
    const later = new Onboarding({ db: connection.db, encryptionKey: randomBytes(32).toString('hex'),
      now: () => new Date(Date.now() + 25 * 60 * 60 * 1000),
      wechat: { exchange: async code => ({ provider: 'development', appId: 'test-merchant', subjectId: code }) },
    });
    const fresh = await later.loginMerchant('expired-owner');
    await expect(later.acceptOwnerInvitation(fresh.token, current.code)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' });
    expect(await later.listStores(fresh.token, 'merchant')).toEqual([]);
  });
  it('同一微信身份并发登录复用原用户与门店授权', async () => {
    const [a, b] = await Promise.all([onboarding.loginMerchant('same-owner'), onboarding.loginMerchant('same-owner')]);
    const store = await onboarding.createStore(adminToken, storeInput());
    const invitation = await onboarding.createOwnerInvitation(adminToken, store.id);
    await onboarding.acceptOwnerInvitation(a.token, invitation.code);
    expect(await onboarding.listStores(b.token, 'merchant')).toEqual([{ ...store, ownerAssigned: true }]);
  });
  it('迁移重放不改变已有门店，数据库运行账号不绕过RLS且不继承上次平台上下文', async () => {
    const store = await onboarding.createStore(adminToken, storeInput());
    await migrate(process.env.TEST_ADMIN_DATABASE_URL!);
    expect(await onboarding.getStore(adminToken, 'platform', store.id)).toEqual(store);
    const role = await connection.pool.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user');
    expect(role.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
    expect((await connection.pool.query('SELECT id FROM stores')).rows).toEqual([]);
  });
});
