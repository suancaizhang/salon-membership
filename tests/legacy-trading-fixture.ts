// Earlier slices predate explicit software activation. Keep their fixtures explicit
// without weakening production defaults or fabricating software fee payments.
import {Pool} from 'pg';
import {randomUUID} from 'node:crypto';
import {Onboarding} from '@salon/business';
export async function activateLegacyTradingFixture(storeId:string){
 const pool=new Pool({connectionString:process.env.TEST_ADMIN_DATABASE_URL});
 try{await pool.query(`INSERT INTO subscription_periods(id,store_id,sequence,kind,start_day,end_day,amount_fen,evidence,created_by)
 SELECT $1,$2,1,'trial',(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date,(clock_timestamp() AT TIME ZONE 'Asia/Shanghai')::date+30,0,'仅旧切片隔离测试样本：显式启用30天试用',user_id FROM platform_accounts WHERE role='admin' ORDER BY user_id LIMIT 1 ON CONFLICT DO NOTHING`,[randomUUID(),storeId]);}finally{await pool.end();}
}
export function installLegacyTradingFixtures(skip:()=>boolean=()=>false){
 const original=Onboarding.prototype.createStore;
 Onboarding.prototype.createStore=async function(...args:Parameters<Onboarding['createStore']>){const store=await original.apply(this,args);if(!skip()&&!/^T2[456]/.test(store.name))await activateLegacyTradingFixture(store.id);return store;};
}
