import {z} from 'zod';
import type {VercelRequest,VercelResponse} from '../api/index.js';
import {media} from './media.js';
export type Route=(req:VercelRequest,res:VercelResponse)=>Promise<unknown>;
export class ApiError extends Error{
 constructor(public status:number,message:string){ super(message) }
}
export function found<T>(value:T):NonNullable<T>{
 if(value==null)throw new ApiError(404,'Không tìm thấy dữ liệu');
 return value;
}
const actions:Record<string,Route>={
 'admin-media':media,media,
};
export async function feature(req:VercelRequest,res:VercelResponse){
 const action=String(req.query.action);
 if(!Object.hasOwn(actions,action))return false;
 try{
  const result=await actions[action](req,res);
  if(result===undefined&&!res.writableEnded)res.status(405).json({error:'Method not allowed'});
 }catch(error){
  if(error instanceof z.ZodError)res.status(400).json({error:'Dữ liệu không hợp lệ',field:error.issues[0]?.path.join('.')});
  else if(error instanceof ApiError)res.status(error.status).json({error:error.message});
  else if(['23505','ER_DUP_ENTRY'].includes((error as {code:string}).code))res.status(409).json({error:'Dữ liệu đã tồn tại'});
  else throw error;
 }
 return true;
}
