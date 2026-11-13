import { readFile, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
config({ path: resolve(root, '.env'), quiet: true });
const kind = process.argv[2];
if (!['merchant', 'customer'].includes(kind)) throw new Error('Expected merchant or customer');
const merchantId = process.env.WECHAT_MERCHANT_APP_ID;
const customerId = process.env.WECHAT_CUSTOMER_APP_ID || process.env.TARO_CUSTOMER_APP_ID;
if (process.env.WECHAT_CUSTOMER_APP_ID && process.env.TARO_CUSTOMER_APP_ID && process.env.WECHAT_CUSTOMER_APP_ID !== process.env.TARO_CUSTOMER_APP_ID) throw new Error('顾客端构建AppID必须与服务端登录AppID一致');
if (merchantId && customerId && merchantId === customerId) throw new Error('顾客与商家小程序必须使用不同AppID');
const appId = kind === 'merchant' ? merchantId : customerId;
const directory = resolve(root, `apps/${kind}-mini`);
const filename = resolve(directory, 'project.config.json');
const project = JSON.parse(await readFile(filename, 'utf8'));
project.appid = appId || 'touristappid';
await writeFile(filename, JSON.stringify(project, null, 2) + '\n');
// Only project-local developer settings. Never disables production domain checks.
if (process.env.TARO_APP_DEV_LOGIN === 'true') {
  await writeFile(resolve(directory, 'project.private.config.json'), JSON.stringify({ setting: { urlCheck: false }, description: '本地验收配置，仅用于127.0.0.1开发接口' }, null, 2) + '\n');
} else {
  await writeFile(resolve(directory, 'project.private.config.json'), JSON.stringify({ setting: { urlCheck: true } }, null, 2) + '\n');
}
