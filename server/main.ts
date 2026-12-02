import { Pool } from 'pg';
import { createApp } from './app.js';
import { config } from './config.js';

let app: Awaited<ReturnType<typeof createApp>> | undefined;
try {
  const env=config();
  const pool=new Pool({ connectionString:env.DATABASE_URL,connectionTimeoutMillis:5000,
    statement_timeout:10000,idle_in_transaction_session_timeout:25000,max:10 });
  pool.on('error',error => console.error(JSON.stringify({ event:'idle_database_error',code:error.name })));
  app=await createApp(env,pool);
  await app.listen({ port:env.PORT,host:env.HOST });
  for (const signal of ['SIGINT','SIGTERM'] as const) process.once(signal,() => {
    void app?.close().catch(()=>{ process.exitCode=1; });
  });
} catch (error) {
  if (app) await app.close();
  console.error(error instanceof Error && /^(Check environment|HTTPS|PORTAL_ORIGIN)/.test(error.message)
    ? error.message : 'Quack Portal could not start.');
  process.exitCode=1;
}
