import { config } from 'dotenv';
import { migrate } from '../packages/db/src/migrate';
config({ quiet: true });
if (!process.env.MIGRATION_DATABASE_URL) throw new Error('缺少 MIGRATION_DATABASE_URL');
await migrate(process.env.MIGRATION_DATABASE_URL);
console.log('数据库迁移完成。');

