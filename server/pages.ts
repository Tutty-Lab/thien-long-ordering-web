import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {sql,transaction} from './db.js';
import {ApiError,found,type Route} from './feature-types.js';
import {linkMedia} from './media.js';
import {blockInput,pageInput,slugs,type Block} from './pages-contract.js';

async function blocks(id:string):Promise<Block[]>{
 return sql`SELECT id,type,sort,data,visible FROM page_blocks WHERE page_id=${id} ORDER BY sort,id`;
}
const images=(list:Block[])=>list.flatMap(x=>x.data.images);
export const pages:Route=async({query:q,method,body},res)=>{
 if(q.action==='admin-pages'&&method==='GET'&&!q.slug){
  const rows=await sql`SELECT slug,title,status,updated_at FROM pages`;
  return res.json(slugs.options.map(slug=>rows.find((p:{slug:string})=>p.slug===slug)??{slug,status:'draft',title:{}}));
 }
 const slug=slugs.parse(q.slug);
 if(q.action==='page'){
  if(method!=='GET')return;
  const [page]=await sql`SELECT published FROM pages WHERE slug=${slug}`;
  return res.json(page?.published??null);
 }
 if(q.action==='admin-pages'){
  if(method!=='GET')return;
  const [row]=await sql`SELECT id,slug,title,status,seo_title,seo_description FROM pages WHERE slug=${slug}`;
  return res.json(row?{...row,blocks:await blocks(row.id)}:{slug,title:{},seo_title:{},seo_description:{},status:'draft',blocks:[]});
 }
 if(q.action==='admin-page' ? method!=='PUT': !['POST','PATCH','DELETE'].includes(method||''))return;
 const result=await transaction(async()=>{
  let [page]=await sql`SELECT * FROM pages WHERE slug=${slug} FOR UPDATE`;
  if(!page){
   page={id:randomUUID(),title:{},seo_title:{},seo_description:{},slug};
   await sql`INSERT INTO pages(id,slug,title) VALUES(${page.id},${slug},'{}')`;
  }
  const meta=pageInput.parse(q.action==='admin-page'?body:{...page,status:'draft',seo_title:page.seo_title??{},seo_description:page.seo_description??{}});
  let list=meta.blocks??await blocks(page.id);
  if(q.action==='admin-page-blocks'){
   if(method==='POST')list.push(blockInput.parse({id:randomUUID(),sort:list.length,visible:true,...body}));
   else {
    const id=z.uuid().parse(q.id??body.id),item=found(list.find(x=>x.id===id));
    if(method==='DELETE')list=list.filter(b=>b.id!==id);
    else Object.assign(item,blockInput.parse({...item,...body,id}));
   }
  }
  if(list.length>80||new Set(list.map(b=>b.id)).size!==list.length)throw new ApiError(400,'Danh sách khối không hợp lệ');
  list.sort((a,b)=>a.sort-b.sort);
  await sql`DELETE FROM page_blocks WHERE page_id=${page.id}`;
  for(const b of list)await sql`INSERT INTO page_blocks(id,page_id,type,sort,data,visible) VALUES(${b.id},${page.id},${b.type},${b.sort},${JSON.stringify(b.data)},${b.visible})`;
  await linkMedia('page-draft',slug,images(list));
  const output={...meta,slug,blocks:list};
  if(meta.status==='published'){
   const visible=list.filter(b=>b.visible);
   await linkMedia('page',slug,images(visible));
   await sql`UPDATE pages SET published=${JSON.stringify({...output,blocks:visible})} WHERE id=${page.id}`;
  }
  await sql`UPDATE pages SET title=${JSON.stringify(meta.title)},seo_title=${JSON.stringify(meta.seo_title)},seo_description=${JSON.stringify(meta.seo_description)},status=${meta.status},updated_at=CURRENT_TIMESTAMP WHERE id=${page.id}`;
  return output;
 });
 return res.json(result);
};
