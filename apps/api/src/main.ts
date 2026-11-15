import {loadAlipay} from './alipay-config';
import { config } from 'dotenv';
import { connectDatabase } from '@salon/db';
import { createApplication } from './app';
import {loadWechatPay} from './wechat-pay-config';
config({ quiet: true });

const env = process.env;
if (env.NODE_ENV === 'production') throw new Error('当前版本尚未完成正式上线准入、运营MFA与真机验收，不允许作为生产系统启动。');
if (!env.DATABASE_URL || !env.DATA_ENCRYPTION_KEY) throw new Error('请先执行 pnpm setup:local 或配置 DATABASE_URL 和 DATA_ENCRYPTION_KEY');
if (env.WECHAT_LOGIN_MODE !== 'wechat' && env.WECHAT_LOGIN_MODE !== 'development') throw new Error('请显式设置 WECHAT_LOGIN_MODE 为 wechat 或 development');
const mode = env.WECHAT_LOGIN_MODE;
if(env.WECHAT_PAY_CONFIG_FILE&&mode!=='wechat')throw new Error('真实微信支付须先启用独立顾客微信登录，不能使用开发身份收款。');
const wechatPay=env.WECHAT_PAY_CONFIG_FILE?await loadWechatPay(env.WECHAT_PAY_CONFIG_FILE,env.WECHAT_CUSTOMER_APP_ID):undefined;
const host = env.HOST || '127.0.0.1';
if (mode === 'development' && host !== '127.0.0.1' && host !== 'localhost') throw new Error('模拟身份登录只允许监听本机地址');
const connection = connectDatabase(env.DATABASE_URL);
const role = await connection.pool.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user');
if (role.rows[0].rolsuper || role.rows[0].rolbypassrls) throw new Error('API必须使用不绕过RLS的专用运行账号，禁止使用数据库管理员连接');
const app = await createApplication({ db: connection.db, encryptionKey: env.DATA_ENCRYPTION_KEY, mode,
  wechatPay,alipay:env.ALIPAY_CONFIG_FILE?await loadAlipay(env.ALIPAY_CONFIG_FILE):undefined,
  simulationEnabled:env.PAYMENT_MODE==='simulation',
  ownerOrigin: env.OWNER_ORIGIN || 'http://127.0.0.1:5174',
  adminOrigin: env.ADMIN_ORIGIN || 'http://127.0.0.1:5173', wechatAppId: env.WECHAT_MERCHANT_APP_ID, wechatSecret: env.WECHAT_MERCHANT_APP_SECRET,
  customerAppId: env.WECHAT_CUSTOMER_APP_ID, customerSecret: env.WECHAT_CUSTOMER_APP_SECRET,
});
await app.listen(Number(env.PORT || 3100), host);
console.log(`T24 API：http://${host}:${env.PORT || 3100}/api/docs；登录模式：${mode}`);
let closing = false;
const stop = async () => { if (closing) return; closing = true; await app.close(); await connection.pool.end(); process.exit(0); };
process.once('SIGINT', () => void stop()); process.once('SIGTERM', () => void stop());

