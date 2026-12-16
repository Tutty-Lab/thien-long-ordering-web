import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {createApiServer} from './http.js';
import {sql,endPool} from './db.js';
import {adminConfigured} from './security.js';

const production=process.argv.includes('--production')||process.env.NODE_ENV==='production';
const envPath=resolve(process.cwd(),production?'.env.production':'.env.development.local');
if(existsSync(envPath))process.loadEnvFile(envPath);
const origins=(process.env.FRONTEND_ORIGIN||(!production?'http://127.0.0.1:5174,http://localhost:5174':'')).split(',').map(x=>x.trim()).filter(Boolean);
if(production&&(!origins.length||!process.env.DATABASE_URL||!adminConfigured(process.env.ADMIN_PASSWORD||'',process.env.SESSION_SECRET||'')))throw Error('Production API environment is incomplete');
for(const origin of origins){const url=new URL(origin);if(url.origin!==origin||!['http:','https:'].includes(url.protocol))throw Error('Invalid FRONTEND_ORIGIN');}
const host=process.env.HOST||'127.0.0.1';
if(!production&&!['127.0.0.1','localhost','::1'].includes(host))throw Error('Development API must bind to loopback');
const port=Number(process.env.PORT||3001);
// Optional: serve the built SPA (Hostinger single-process deploy). STATIC_DIR points at thienlong_frontend/dist.
const staticDir=process.env.STATIC_DIR?resolve(process.cwd(),process.env.STATIC_DIR):undefined;
const server=createApiServer({production,origins,staticDir,ready:async()=>{await sql`SELECT 1`;}});
server.listen(port,host,()=>console.log(`Backend API: http://${host}:${port}${staticDir?` (serving SPA from ${staticDir})`:''}`));
let closing=false;
function stop(){if(closing)return;closing=true;const deadline=setTimeout(()=>process.exit(1),10000);deadline.unref();server.close(()=>{void endPool().then(()=>{clearTimeout(deadline);process.exit(0);}).catch(()=>process.exit(1));});server.closeIdleConnections();}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
