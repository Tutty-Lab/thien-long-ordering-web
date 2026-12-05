import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {createHandler} from '../api/index.js';

export type HttpOptions={production:boolean;origins:string[];ready?:()=>Promise<void>};
export function createApiServer(options:HttpOptions){
 const handler=createHandler({minimumPasswordLength:options.production?12:6,allowedOrigins:options.origins});
 return createServer(async(req:IncomingMessage,res:ServerResponse)=>{
  const origin=req.headers.origin;
  if(origin&&!options.origins.includes(origin)){res.writeHead(403);res.end('Origin rejected');return;}
  if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Access-Control-Allow-Credentials','true');res.setHeader('Vary','Origin');}
  if(req.method==='OPTIONS'){res.setHeader('Access-Control-Allow-Methods','GET, POST, PUT, PATCH, DELETE, OPTIONS');res.setHeader('Access-Control-Allow-Headers','Content-Type');res.writeHead(204);res.end();return;}
  const url=new URL(req.url||'/','http://api.local');
  if(url.pathname==='/health'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'ok',service:'thienlong-api'}));return;}
  if(url.pathname==='/health/ready'){try{await options.ready?.();res.writeHead(200,{'Content-Type':'application/json'});res.end('{"status":"ready"}');}catch{res.writeHead(503,{'Content-Type':'application/json'});res.end('{"status":"unavailable"}');}return;}
  if(url.pathname!=='/api/index'){res.writeHead(404,{'Content-Type':'application/json'});res.end('{"error":"Not found"}');return;}
  const response=Object.assign(res,{status(code:number){res.statusCode=code;return response;},json(value:unknown){res.setHeader('Content-Type','application/json; charset=utf-8');res.end(JSON.stringify(value));return response;}});
  try{
   let size=0;const chunks:Buffer[]=[];
   for await(const chunk of req){const bytes=Buffer.from(chunk);size+=bytes.length;if(size>(url.searchParams.get('action')==='admin-menu'?262144:65536)){response.status(413).json({error:'Request too large'});return;}chunks.push(bytes);}
   let body:Record<string,unknown>={};const raw=Buffer.concat(chunks).toString();
   if(raw){try{body=JSON.parse(raw);}catch{response.status(400).json({error:'Invalid JSON'});return;}}
   const cookies=Object.fromEntries((req.headers.cookie||'').split(';').filter(Boolean).map(x=>{const at=x.indexOf('=');return [x.slice(0,at).trim(),x.slice(at+1)];}));
   if(!options.production){
    const setHeader=response.setHeader.bind(response);
    response.setHeader=((name:string,value:unknown)=>setHeader(name,name.toLowerCase()==='set-cookie'&&typeof value==='string'?value.replace(/; Secure/g,''):value as string)) as typeof response.setHeader;
   }
   await handler(Object.assign(req,{query:Object.fromEntries(url.searchParams),cookies,body}),response);
  }catch{if(!res.headersSent)response.status(500).json({error:'Server error'});else res.end();}
 });
}
