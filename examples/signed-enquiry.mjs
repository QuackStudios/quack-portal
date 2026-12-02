import { createHmac } from 'node:crypto';

export async function sendEnquiry({ origin, websiteId, signingKey }, body) {
  // Reuse this serialized payload and its submissionId on every retry.
  // The caller supplies a fresh timestamp and signature through each invocation.
  const raw=typeof body==='string'?body:JSON.stringify(body);
  const timestamp=String(Math.floor(Date.now()/1000));
  const signature=createHmac('sha256',Buffer.from(signingKey,'hex'))
    .update(timestamp+'.'+websiteId+'.').update(raw).digest('hex');
  const result=await fetch(new URL('/api/forms/'+encodeURIComponent(websiteId)+'/submissions',origin),{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10_000),
    headers:{'Content-Type':'application/json','X-Quack-Timestamp':timestamp,'X-Quack-Signature':signature},
    body:raw
  });
  if (!result.ok) {
    const error=new Error('Portal delivery returned HTTP '+result.status);
    error.retryable=result.status>=500||result.status===429;
    throw error;
  }
  return result.json();
}
