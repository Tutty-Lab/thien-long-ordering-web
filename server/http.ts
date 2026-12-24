import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {join, normalize, extname, sep} from 'node:path';
import {createHandler} from '../api/index.js';
import {errorBody} from './errors.js';
import {logRequest} from './logger.js';

const MIME:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2','.webmanifest':'application/manifest+json','.txt':'text/plain; charset=utf-8'};

// Serve the built SPA from staticDir with history fallback to index.html. Returns true when handled.
async function serveStatic(dir:string,pathname:string,res:ServerResponse):Promise<boolean>{
 const rel=normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/,'');
 if(rel.split(/[/\\]/).includes('..'))return false;
 const hasExt=!!extname(rel);
 const page=join(dir,rel,'index.html');
 const fallback=/^\/blog\/[a-z0-9-]+\/?$/.test(pathname)?'blog-shell.html':'index.html';
 const target=hasExt?join(dir,rel):page.startsWith(dir+sep)&&await stat(page).then(x=>x.isFile()).catch(()=>false)?page:join(dir,fallback);
 if(hasExt&&(target+sep).indexOf(dir+sep)!==0)return false;
 try{
  const info=await stat(target);if(!info.isFile())throw new Error('nf');
  res.writeHead(200,{'Content-Type':MIME[extname(target).toLowerCase()]||'application/octet-stream','Cache-Control':hasExt&&!target.endsWith('index.html')?'public, max-age=31536000, immutable':'no-cache'});
  await new Promise<void>((ok,err)=>{const s=createReadStream(target);s.on('error',err);s.on('end',()=>ok());s.pipe(res);});
  return true;
 }catch{
  if(hasExt)return false; // missing asset
  try{const s=createReadStream(join(dir,'index.html'));res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache'});s.pipe(res);return true;}catch{return false;}
 }
}

export type HttpOptions={production:boolean;origins:string[];staticDir?:string;ready?:()=>Promise<void>};
export function createApiServer(options:HttpOptions){
 const handler=createHandler({allowedOrigins:options.origins});
 return createServer(async(req:IncomingMessage,res:ServerResponse)=>{
  const startedAt=Date.now();
  const origin=req.headers.origin;
  if(origin&&!options.origins.includes(origin)){res.writeHead(403);res.end('Origin rejected');return;}
  if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Access-Control-Allow-Credentials','true');res.setHeader('Vary','Origin');}
  if(req.method==='OPTIONS'){res.setHeader('Access-Control-Allow-Methods','GET, POST, PUT, PATCH, DELETE, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type');res.writeHead(204);res.end();return;}
  const url=new URL(req.url||'/','http://api.local');
  if(url.pathname==='/health'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'ok',service:'thienlong-api'}));return;}
  if(url.pathname==='/health/ready'){try{await options.ready?.();res.writeHead(200,{'Content-Type':'application/json'});res.end('{"status":"ready"}');}catch{res.writeHead(503,{'Content-Type':'application/json'});res.end('{"status":"unavailable"}');}return;}
  if(url.pathname!=='/api/index'){
   if(options.staticDir&&(req.method==='GET'||req.method==='HEAD')&&await serveStatic(options.staticDir,url.pathname,res))return;
   res.writeHead(404,{'Content-Type':'application/json'});res.end(JSON.stringify(errorBody('/request/not-found','Not found')));return;
  }
  const response=Object.assign(res,{status(code:number){res.statusCode=code;return response;},json(value:unknown){res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));return response;}});
  try{
   let size=0;const chunks:Buffer[]=[];
   for await(const chunk of req){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>(['admin-menu','admin-media','admin-posts','admin-page'].includes(url.searchParams.get('action')||'')?262144:65536)){response.status(413).json(errorBody('/request/payload-too-large','Request too large'));return;}chunks.push(bytes);}
   let body:Record<string,unknown>={};const raw=Buffer.concat(chunks).toString();
   if(raw){try{body=JSON.parse(raw);}catch{response.status(400).json(errorBody('/request/invalid-json','Invalid JSON'));return;}}
   const cookies=Object.fromEntries((req.headers.cookie||'').split(';').filter(Boolean).map(x=>{const at=x.indexOf('=');return [x.slice(0,at).trim(),x.slice(at+1)];}));
   if(!options.production){
    const setHeader=response.setHeader.bind(response);
    response.setHeader=((name:string,value:unknown)=>setHeader(name,name.toLowerCase()==='set-cookie'&&typeof value==='string'?value.replace(/; Secure/g,''):value as string)) as typeof response.setHeader;
   }
   const peer=req.socket.remoteAddress||'unknown';
   if(!['127.0.0.1','::1','::ffff:127.0.0.1'].includes(peer)||!req.headers['x-real-ip'])req.headers['x-real-ip']=peer;
   await handler(Object.assign(req,{query:Object.fromEntries(url.searchParams),cookies,body}),response);
   logRequest({requestId:String(response.getHeader('X-Request-ID')||''),method:req.method||'',action:url.searchParams.get('action')||'',status:res.statusCode,durationMs:Date.now()-startedAt,ip:String(req.headers['x-real-ip']||'')});
  }catch{if(!res.headersSent)response.status(500).json(errorBody('/service/error','Server error'));else res.end();}
 });
}
