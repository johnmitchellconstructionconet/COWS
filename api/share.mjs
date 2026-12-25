import sharp from 'sharp';
import { createHash } from 'node:crypto';

// Same public, row-level-security-scoped key used by the website. No privileged credentials.
const DB = "https://hgywgkqybsidhmnmhsnv.supabase.co";
const KEY = "sb_publishable_XQB8Dgo_UzJyT4frL6Ge8w_f1A-8BeP";
const ORIGIN = 'https://www.jmitchellcattleco.com';
const SITE = 'JMitchell Cattle Co.';
const DEFAULT_IMAGE = ORIGIN + '/jm-cattle-icon-v4-512.png?social=1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WIDTH = 1200, HEIGHT = 630, GAP = 6, BACKGROUND = '#45413c';
const MAX_PHOTO_BYTES = 12 * 1024 * 1024;
const TITLE_LIMIT = 150;
const clean = (s, max=300) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0,max);
const escape = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const sharePath = id => '/cattle-share/' + id;
const imagePath = id => '/cattle-share-image/' + id + '.jpg';
const openPath = id => '/#cattle/' + encodeURIComponent(id);

export function eligiblePhotos(listing) {
  // Fetch ONLY our own public listing bucket. Reject arbitrary URL and redirect targets.
  const seen = new Set();
  return (listing.listing_media || []).filter(m => {
    if (m.media_type !== 'image' || !m.public_url || seen.has(m.public_url)) return false;
    try {
      const u = new URL(m.public_url);
      if (u.origin !== DB || !u.pathname.startsWith('/storage/v1/object/public/listing-media/' + listing.id + '/') || u.username || u.password) return false;
      seen.add(m.public_url); return true;
    } catch { return false; }
  }).sort((a,b) => Number(!!b.is_cover)-Number(!!a.is_cover) || (Number(a.sort_order)||0)-(Number(b.sort_order)||0) || String(a.id).localeCompare(String(b.id))).slice(0,4);
}

async function findListing(id, fetcher=fetch) {
  const u = new URL(DB + '/rest/v1/cattle_listings');
  u.searchParams.set('select','id,title,status,head_count,breed,age_text,pregnancy_stage,location,price_text,listing_media(id,media_type,public_url,is_cover,sort_order)');
  u.searchParams.set('id','eq.' + id);
  u.searchParams.set('status','in.(available,sold)');
  u.searchParams.set('limit','1');
  const r = await fetcher(u,{headers:{apikey:KEY,Accept:'application/json'},signal:AbortSignal.timeout(6500)});
  if(!r.ok) throw new Error('Listing lookup failed');
  const rows=await r.json();
  const l=Array.isArray(rows)&&rows[0];
  return l && l.id===id && ['available','sold'].includes(l.status) ? l : null;
}

export function previewData(l) {
  const photos=eligiblePhotos(l);
  const hash=createHash('sha256').update(JSON.stringify(photos.map(p=>[p.id,p.public_url,p.is_cover,p.sort_order]))).digest('hex').slice(0,14);
  const name=clean(l.title,TITLE_LIMIT)||'Cattle listing';
  const title=(l.status==='sold'?'SOLD · ':'')+name+' | '+SITE;
  const facts=[l.status==='sold'?'Sold':Number.isInteger(l.head_count)?l.head_count+' head available':'Available cattle', clean(l.breed,70),clean(l.age_text,70),clean(l.pregnancy_stage,70),clean(l.location,70)].filter(Boolean);
  return {title,description:clean(facts.join(' • ')+'. View photos and details.',260),url:ORIGIN+sharePath(l.id),image:photos.length?ORIGIN+imagePath(l.id)+'?v='+hash:DEFAULT_IMAGE,collage:photos.length>0,photos,open:openPath(l.id)};
}

export function layout(n) {
  const left=717,right=WIDTH-left-GAP,halfW=(WIDTH-GAP)/2,halfH=(HEIGHT-GAP)/2;
  if(n<=1)return [{left:0,top:0,width:WIDTH,height:HEIGHT}];
  if(n===2)return [{left:0,top:0,width:halfW,height:HEIGHT},{left:halfW+GAP,top:0,width:halfW,height:HEIGHT}];
  if(n===3)return [{left:0,top:0,width:left,height:HEIGHT},{left:left+GAP,top:0,width:right,height:halfH},{left:left+GAP,top:halfH+GAP,width:right,height:halfH}];
  return Array.from({length:4},(_,i)=>({left:(i%2)*(halfW+GAP),top:Math.floor(i/2)*(halfH+GAP),width:halfW,height:halfH}));
}
async function photoBytes(url,fetcher=fetch) {
  const r=await fetcher(url,{signal:AbortSignal.timeout(7000),redirect:'error'});
  if(!r.ok||!/^image\//i.test(r.headers.get('content-type')||'')||Number(r.headers.get('content-length')||0)>MAX_PHOTO_BYTES||!r.body)throw new Error('Photo unavailable');
  const reader=r.body.getReader(),parts=[];let size=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>MAX_PHOTO_BYTES){await reader.cancel();throw new Error('Photo too large');}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}
  return Buffer.concat(parts);
}
export async function renderCollage(photos,fetcher=fetch) {
  // Reject broken inputs; reflow remaining valid photos, never show blank tiles.
  const prepared=(await Promise.all(photos.map(async m=>{
    try{const data=await photoBytes(m.public_url,fetcher);return await sharp(data,{limitInputPixels:26000000}).rotate().resize({width:1600,height:1200,fit:'inside',withoutEnlargement:true}).jpeg({quality:88}).toBuffer();}
    catch{return null;}
  }))).filter(Boolean);
  if(!prepared.length)return null;
  const tiles=layout(prepared.length);
  const composite=await Promise.all(prepared.map(async(data,i)=>({input:await sharp(data).resize(tiles[i].width,tiles[i].height,{fit:'cover',position:'centre'}).jpeg({quality:88}).toBuffer(),left:tiles[i].left,top:tiles[i].top})));
  return sharp({create:{width:WIDTH,height:HEIGHT,channels:3,background:BACKGROUND}}).composite(composite).jpeg({quality:87,mozjpeg:true}).toBuffer();
}

export function page(data,previewOrigin=ORIGIN) {
  const open=escape(data.open), img=escape(data.image), title=escape(data.title), desc=escape(data.description), canonical=escape(data.url);
  const imageDimensions=data.collage?'<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:type" content="image/jpeg">':'';
  // Do not issue an HTTP redirect: Facebook needs this actual HTML to read the OG tags.
  // A normal browser immediately opens the existing public listing. A non-JS client has a usable link.
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><meta name="description" content="'+desc+'"><link rel="canonical" href="'+canonical+'"><meta property="og:type" content="website"><meta property="og:site_name" content="'+SITE+'"><meta property="og:title" content="'+title+'"><meta property="og:description" content="'+desc+'"><meta property="og:url" content="'+canonical+'"><meta property="og:image" content="'+img+'"><meta property="og:image:secure_url" content="'+img+'">'+imageDimensions+'<meta property="og:image:alt" content="'+title+'"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="'+title+'"><meta name="twitter:description" content="'+desc+'"><meta name="twitter:image" content="'+img+'"><style>html{background:#45413c;color:#f5f0e7;font:16px system-ui}main{max-width:620px;margin:8vh auto;padding:24px;text-align:center}img{width:100%;height:auto;max-height:40vh;object-fit:contain}a{display:inline-block;background:#f5f0e7;color:#45413c;padding:13px 20px;border-radius:4px;font-weight:700;text-decoration:none}h1{font-family:Georgia,serif}</style></head><body><main><h1>'+title+'</h1><p>'+desc+'</p><a href="'+open+'">View cattle listing</a></main><script>location.replace('+JSON.stringify(data.open)+')</script></body></html>';
}

const fallbackPage = id => page({title:SITE+' | Available cattle',description:'Browse current cattle and contact JMitchell Cattle Co.',url:ORIGIN+sharePath(id),image:DEFAULT_IMAGE,collage:false,open:openPath(id)});

export default async function handler(req,res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  if(!['GET','HEAD'].includes(req.method)){res.setHeader('Allow','GET, HEAD');return res.status(405).end();}
  const u=new URL(req.url,'https://www.jmitchellcattleco.com');
  const q=req.query||{};
  const raw=q.id||q.cattle||u.searchParams.get('id')||u.searchParams.get('cattle')||u.pathname.match(/\/cattle-share(?:-image)?\/([0-9a-f-]{36})(?:\.jpg)?$/i)?.[1];
  const id=typeof raw==='string'?raw.toLowerCase():'';
  const isImage=q.image==='1'||u.searchParams.get('image')==='1'||u.pathname.endsWith('.jpg');
  if(!UUID.test(id)){res.setHeader('Cache-Control','no-store');return res.status(400).send('Invalid listing link');}
  try{
    const listing=await findListing(id);
    if(!listing){
      res.setHeader('Cache-Control','no-store');
      if(isImage)return res.status(404).end();
      res.setHeader('Content-Type','text/html; charset=utf-8');
      return res.status(200).send(fallbackPage(id));
    }
    const data=previewData(listing);
    if(isImage){
      const jpg=await renderCollage(data.photos);
      if(!jpg){res.setHeader('Cache-Control','no-store');return res.redirect(302,DEFAULT_IMAGE);}
      res.setHeader('Content-Type','image/jpeg');
      res.setHeader('Cache-Control','public, max-age=60, s-maxage=120');
      res.setHeader('Content-Length',jpg.byteLength);
      return res.status(200).end(req.method==='HEAD'?undefined:jpg);
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.setHeader('Cache-Control','public, max-age=0, s-maxage=30');
    return res.status(200).send(page(data));
  }catch(e){
    console.error('Cattle sharing:',e.message);
    res.setHeader('Cache-Control','no-store');
    if(isImage)return res.redirect(302,DEFAULT_IMAGE);
    res.setHeader('Content-Type','text/html; charset=utf-8');
    return res.status(200).send(fallbackPage(id));
  }
}
