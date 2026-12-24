import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
export function equal(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y)}
export const SESSION_SECONDS=8*3600;
/** The owner's phone rings for new orders only while it is signed in, so it may stay signed in for a month. */
export const REMEMBER_SECONDS=30*24*3600;
export function session(secret:string,now=Date.now(),seconds=SESSION_SECONDS){const value=Buffer.from(JSON.stringify({exp:now+seconds*1000,nonce:randomBytes(16).toString('hex')})).toString('base64url');return value+'.'+createHmac('sha256',secret).update(value).digest('base64url')}
export function valid(token:string,secret:string,now=Date.now()){try{const parts=token.split('.');if(parts.length!==2)return false;const [value,sig]=parts;return equal(sig,createHmac('sha256',secret).update(value).digest('base64url'))&&JSON.parse(Buffer.from(value,'base64url').toString()).exp>now}catch{return false}}

export function adminConfigured(password:string,secret:string){return password.length>=6&&secret.length>=32}
/** A signed-session cookie; an empty value clears it. */
export function sessionCookie(name:string,value:string,seconds=SESSION_SECONDS){return `${name}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${value?seconds:0}`}
