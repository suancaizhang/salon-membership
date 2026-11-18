import {sql} from 'drizzle-orm';
import type {Database} from '@salon/db';
import type {Request,Response,NextFunction} from 'express';

// Check every request: an already-running API must also seal immediately on restore.
// Callbacks receive 503 so providers can retry; recovery uses the isolated CLI.
export function recoveryGate(db:Database){return async(req:Request,res:Response,next:NextFunction)=>{
 if(['/api/health','/api/meta','/api/docs','/api/docs-json'].includes(req.path)||req.path.startsWith('/api/docs/'))return next();
 try{const q=await db.execute<{sealed:boolean}>(sql`SELECT salon_recovery_quarantined() AS sealed`);
  if(q.rows[0]?.sealed===false)return next();
 }catch{/* A missing migration or unavailable database must fail closed. */}
 res.status(503).set('Cache-Control','no-store').set('Retry-After','60').json({code:'RECOVERY_QUARANTINED',message:'恢复环境核账中，业务暂未开放，请联系支持人员。'});
};}
