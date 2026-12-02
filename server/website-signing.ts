import { audit,missing,scope,transaction,type Database } from './core.js';
import { siteSecret } from './enquiries.js';

// Trusted server and operator entry point. The browser API exposes only test receipts.
export async function websiteSigningKey(pool:Database,master:string,org:string,id:string,rotate=false) {
  return transaction(pool,async db=>{
    await scope(db,'org_id',org);
    const sql=rotate?'update quack.websites set secret_version=gen_random_uuid(),last_test_at=null where org_id=$1 and id=$2 and enabled returning secret_version':
      'select secret_version from quack.websites where org_id=$1 and id=$2 and enabled';
    const site=(await db.query(sql,[org,id])).rows[0];
    if (!site) throw missing();
    if (rotate) await audit(db,org,null,'Website signing key rotated by operator',id);
    return siteSecret(master,id,site.secret_version);
  });
}
