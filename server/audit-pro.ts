import { z } from 'zod';
import { HttpError, missing, text, type Transaction } from './core.js';

const optional = (max:number) => z.string().trim().max(max).optional();
const enquiry = z.strictObject({
  revision:z.number().int().positive(), name:text(120), email:z.email().max(254).transform(value => value.toLowerCase()),
  phone:optional(50), objectives:text(1400), focusAreas:optional(600), message:optional(2000),
  source:z.enum(['backlinks','roadmap']), consent:z.literal(true)
});
const proUpdate=z.strictObject({
  status:z.enum(['new','contacted','in_discussion','accepted','completed','closed']), notes:z.string().trim().max(3500),
  updatedAt:z.iso.datetime({offset:true})
});
export const proRateLimit={config:{rateLimit:{max:12,timeWindow:'1 minute'}}};
export async function submitPro(db:Transaction,mode:string,key:string,workspace:string|null,proof:string|null,body:unknown) {
  const form=enquiry.parse(body);
  const {rows:[row]}=await db.query('select quack.request_pro_audit($1,$2,$3,$4,$5) as received',[mode,key,workspace,proof,form]);
  if (!row?.received) throw missing();
  return {received:true};
}

export async function updatePro(db:Transaction,id:string,body:unknown) {
  const {status,notes,updatedAt}=proUpdate.parse(body);
  const {rows:[row]}=await db.query(`update quack.website_audit_pro_requests
    set status=$2,notes=$3,updated_at=clock_timestamp() where id=$1 and date_trunc('milliseconds',updated_at)=$4::timestamptz
    returning status,notes,updated_at`,[id,status,notes,updatedAt]);
  if (!row) throw new HttpError(409,'pro_request_conflict','This enquiry has changed. Reload the Audit Desk before editing.');
  return row;
}
