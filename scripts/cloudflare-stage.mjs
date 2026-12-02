import { deployWorker } from './cloudflare-deploy.mjs';

await deployWorker('staging',process.argv.slice(2));
