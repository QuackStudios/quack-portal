import { createClient } from '@supabase/supabase-js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Config } from './config.js';
import { HttpError, text, unauthenticated, uuid } from './core.js';

export type Identity = { id: string; email: string };
export type Session = { access_token: string; refresh_token: string; expires_in: number };
type RecoveryError = { status: number; kind: 'rate_limit' | 'project_email_cap' | 'recipient_cooldown' |
  'recipient_restricted' | 'mail_handoff_failed' | 'mail_unavailable' };
export class InvitationProvisioningError extends HttpError {
  constructor(public reason:'credentials_rejected'|'rate_limited'|'provider_unavailable',public providerStatus?:number) {
    super(reason==='rate_limited'?429:503,'invitation_account_setup_failed',reason==='rate_limited'
      ? 'Account setup is temporarily rate limited. Wait a few minutes and try again.'
      : 'Account setup is temporarily unavailable. Please try again or contact Quack Studios.');
  }
}
export interface IdentityProvider {
  user(token: string): Promise<Identity | null>;
  signIn(email: string, password: string): Promise<Session | null>;
  refresh(token: string): Promise<Session | null>;
  revoke(token: string): Promise<void>;
  recover(email: string): Promise<RecoveryError | void>;
  verify(token: string, type: 'recovery' | 'invite'): Promise<Session | null>;
  password(token: string, value: string): Promise<void>;
  createInvitedUser?(email: string, password: string): Promise<string>;
}

export function supabaseIdentity(env: Config): IdentityProvider {
  const client = (key=env.SUPABASE_ANON_KEY) => createClient(env.SUPABASE_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }) }
  });
  const unavailable = () => new HttpError(503, 'auth_unavailable', 'Sign-in service temporarily unavailable.');
  const check = (error: { status?: number } | null) => {
    if (error && (!error.status || error.status >= 500 || error.status === 429)) throw unavailable();
  };
  return {
    async createInvitedUser(email,password) {
      if (!env.SUPABASE_AUTH_ADMIN_KEY) throw new InvitationProvisioningError('credentials_rejected');
      const {data,error}=await client(env.SUPABASE_AUTH_ADMIN_KEY).auth.admin.createUser({email,password,email_confirm:true});
      if (error?.code==='email_exists'||error?.code==='user_already_exists') {
        throw new HttpError(409,'invite_sign_in','Sign in with the invited email to join this workspace.');
      }
      if (error?.code==='weak_password') {
        throw new HttpError(400,'password_rejected','Choose a stronger password or use a longer passphrase.');
      }
      if (error||!data.user||!uuid.safeParse(data.user.id).success) {
        const status=error?.status;
        throw new InvitationProvisioningError(status===401||status===403?'credentials_rejected':
          status===429?'rate_limited':'provider_unavailable',status);
      }
      return data.user.id;
    },
    async user(token) {
      const { data, error } = await client().auth.getUser(token);
      check(error);
      const user = data.user;
      return user?.email_confirmed_at && user.email && uuid.safeParse(user.id).success
        ? { id: user.id, email: user.email.toLowerCase() } : null;
    },
    async signIn(email, password) {
      const { data, error } = await client().auth.signInWithPassword({ email, password });
      check(error);
      return data.session;
    },
    async refresh(token) {
      const { data, error } = await client().auth.refreshSession({ refresh_token: token });
      check(error);
      return data.session;
    },
    async revoke(token) {
      const { error } = await client().auth.admin.signOut(token, 'local');
      check(error);
      if (error && error.status !== 401 && error.status !== 403 && error.status !== 404) throw unavailable();
    },
    async recover(email) {
      const { error } = await client().auth.resetPasswordForEmail(email, { redirectTo: env.PORTAL_ORIGIN + '/' });
      if (!error) return;
      const status=error.status??0;
      if (error.code==='over_request_rate_limit') return { status,kind:'rate_limit' };
      if (error.code==='over_email_send_rate_limit') return { status,
        kind:error.message.trim().toLowerCase()==='email rate limit exceeded'?'project_email_cap':'recipient_cooldown' };
      if (error.code==='email_address_not_authorized' || error.code==='email_address_invalid' || error.code==='user_not_found' || error.code==='user_banned') {
        return { status,kind:'recipient_restricted' };
      }
      // Auth can reach the SMTP handoff only for an existing recipient. Keep its response private.
      if (status===500) return { status,kind:'mail_handoff_failed' };
      return { status,kind:'mail_unavailable' };
    },
    async verify(token_hash, type) {
      const { data, error } = await client().auth.verifyOtp({ token_hash, type });
      check(error);
      return data.session;
    },
    async password(token, password) {
      let response;
      try {
        response=await fetch(env.SUPABASE_URL+'/auth/v1/user',{
          method:'PUT',signal:AbortSignal.timeout(8000),redirect:'manual',
          headers:{ apikey:env.SUPABASE_ANON_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json' },
          body:JSON.stringify({ password })
        });
      } catch { throw unavailable(); }
      if (response.status===401) throw unauthenticated();
      if (!response.ok) {
        check({status:response.status});
        const error=await response.json().catch(()=>null);
        if (error?.error_code==='weak_password'||error?.code==='weak_password') {
          throw new HttpError(400,'password_rejected','Choose a stronger password or use a longer passphrase.');
        }
        throw new HttpError(400, 'password_rejected', 'The password could not be updated.');
      }
    }
  };
}

export function sessions(env: Config, provider: IdentityProvider,
  reportRecovery: (request: FastifyRequest, error: RecoveryError) => void = () => {}) {
  const prefix = env.secure ? '__Host-' : '';
  const access = prefix + 'quack_access';
  const refresh = prefix + 'quack_refresh';
  const recovery = prefix + 'quack_recovery';
  const cookie = { httpOnly: true, secure: env.secure, sameSite: 'strict' as const, path: '/' };
  const recoveryKey=createHmac('sha256',Buffer.from(env.INGESTION_MASTER_KEY,'hex'))
    .update('quack-auth-recovery-cookie-v1').digest();
  const signature=(payload:string)=>createHmac('sha256',recoveryKey).update(payload).digest();
  const clearRecovery = (reply: FastifyReply) => reply.clearCookie(recovery,cookie);
  const clear = (reply: FastifyReply) => reply.clearCookie(access, cookie).clearCookie(refresh, cookie);
  const set = (reply: FastifyReply, session: Session) => {
    reply.setCookie(access, session.access_token, { ...cookie, maxAge: session.expires_in });
    reply.setCookie(refresh, session.refresh_token, { ...cookie, maxAge: 7 * 24 * 3600 });
  };
  const token = (request: FastifyRequest) => request.cookies[access];
  const recoveryToken=(request:FastifyRequest)=>{
    const signed=request.cookies[recovery];
    if (!signed) return;
    const boundary=signed.lastIndexOf('.');
    if (boundary<0) return;
    const payload=signed.slice(0,boundary);
    const encoded=signed.slice(boundary+1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) return;
    if (!timingSafeEqual(signature(payload),Buffer.from(encoded,'base64url'))) return;
    const [deadline,value]=payload.split(':');
    if (value&&Number(deadline)>Date.now()) return value;
  };
  const expired=()=>new HttpError(401,'recovery_expired','This password link has expired or already been used. Request a new link.');
  async function requireRecovery(request:FastifyRequest,reply:FastifyReply) {
    const value=recoveryToken(request);
    if (value && await provider.user(value)) return value;
    clearRecovery(reply);
    throw expired();
  }
  return {
    async activateInvite(email:string,password:string) {
      if (!provider.createInvitedUser) throw new HttpError(503,'auth_unavailable','Account setup is temporarily unavailable.');
      const id=await provider.createInvitedUser(email,password);
      const session=await provider.signIn(email,password);
      const user=session&&await provider.user(session.access_token);
      if (!session||!user||user.id!==id||user.email!==email) {
        throw new HttpError(409,'invite_sign_in','Sign in with the invited email and the password you just set to join this workspace.');
      }
      return {session,user};
    },
    issueInviteSession(reply:FastifyReply,session:Session) {
      clearRecovery(reply);
      set(reply,session);
    },
    async require(request: FastifyRequest) {
      const value = token(request);
      const user = value && await provider.user(value);
      if (!user) throw unauthenticated();
      return user;
    },
    routes(app: FastifyInstance) {
      const limited = { config: { rateLimit: { max: 8, timeWindow: '1 minute' } } };
      const email = z.email().max(254);
      const newPassword=z.strictObject({password:z.string().min(12).max(128)});
      app.post('/api/auth/sign-in', limited, async (request, reply) => {
        const body = z.strictObject({ email, password: z.string().min(1).max(256) }).parse(request.body);
        const session = await provider.signIn(body.email, body.password);
        if (!session || !await provider.user(session.access_token)) throw unauthenticated();
        if (request.cookies[recovery]) clearRecovery(reply);
        set(reply, session);
        return reply.code(204).send();
      });
      app.post('/api/auth/refresh', limited, async (request, reply) => {
        const value = request.cookies[refresh];
        const session = value && await provider.refresh(value);
        if (!session) { clear(reply); throw unauthenticated(); }
        set(reply, session);
        return reply.code(204).send();
      });
      app.post('/api/auth/sign-out', async (request, reply) => {
        clear(reply);
        if (request.cookies[recovery]) clearRecovery(reply);
        let value = token(request);
        if (!value && request.cookies[refresh]) value=(await provider.refresh(request.cookies[refresh]))?.access_token;
        value??=recoveryToken(request);
        if (value) await provider.revoke(value);
        return reply.code(204).send();
      });
      app.post('/api/auth/recover', limited, async (request, reply) => {
        const address=z.strictObject({email}).parse(request.body).email;
        const minimum=env.NODE_ENV==='test'?Promise.resolve():new Promise(resolve=>setTimeout(resolve,650));
        const [failure]=await Promise.all([provider.recover(address),minimum]);
        if (failure) {
          reportRecovery(request,failure);
          if (failure.kind==='rate_limit') throw new HttpError(429,'recovery_rate_limited','Password emails are temporarily rate limited. Wait a few minutes before trying again.');
          if (failure.kind==='mail_unavailable') throw new HttpError(503,'recovery_unavailable','The password email service is temporarily unavailable. Try again later or contact Quack Studios.');
        }
        return reply.code(204).send();
      });
      app.post('/api/auth/verify', limited, async (request, reply) => {
        const body = z.strictObject({ token: text(512), type: z.enum(['recovery','invite']) }).parse(request.body);
        const session = await provider.verify(body.token, body.type);
        if (!session || !await provider.user(session.access_token)) {
          clearRecovery(reply);
          throw expired();
        }
        const maxAge=Math.min(10*60,session.expires_in);
        if (!Number.isFinite(maxAge)||maxAge<=0) throw expired();
        clear(reply);
        const payload=(Date.now()+maxAge*1000)+':'+session.access_token;
        reply.setCookie(recovery,payload+'.'+signature(payload).toString('base64url'),{...cookie,maxAge});
        return reply.code(204).send();
      });
      app.get('/api/auth/recovery-session',limited,async (request,reply)=>{
        await requireRecovery(request,reply);
        return reply.code(204).send();
      });
      app.put('/api/auth/recovery-password',limited,async (request,reply)=>{
        const value=await requireRecovery(request,reply);
        const {password}=newPassword.parse(request.body);
        await provider.password(value,password);
        clearRecovery(reply);
        try { await provider.revoke(value); }
        catch { request.log.warn({requestId:request.id},'Could not revoke the completed recovery session'); }
        return reply.code(204).send();
      });
      app.put('/api/auth/password', limited, async (request, reply) => {
        await this.require(request);
        const body = newPassword.parse(request.body);
        await provider.password(token(request)!, body.password);
        return reply.code(204).send();
      });
    }
  };
}
export type Sessions = ReturnType<typeof sessions>;
