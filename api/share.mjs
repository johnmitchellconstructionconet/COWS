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
const sharePath = id => '/cattle/' + id;
const imagePath = (id, hash) => '/cattle-preview/' + id + '-' + hash + '.jpg';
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
  u.searchParams.set('select','id,title,status,head_count,breed,age_text,pregnancy_stage,location,price_text,description,category_label,listing_media(id,media_type,public_url,is_cover,sort_order)');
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
  return {title,name,description:clean(facts.join(' • ')+'. View photos and details.',260),url:ORIGIN+sharePath(l.id),image:photos.length?ORIGIN+imagePath(l.id,hash):DEFAULT_IMAGE,collage:photos.length>0,photos,hash,open:openPath(l.id),listing:l};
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

const listingPriceUnits={head:'per head',pound:'per pound',pair:'per pair',cwt:'per cwt',group:'total for group'};
function priceBody(value){return String(value??'').trimStart().replace(/^USD\s*(?=\$|\d|\.\d)/i,'').replace(/^(?:\$\s*)+/,'');}
function startsWithAmount(value){return /^(?:\d|\.\d)/.test(String(value??'').trimStart());}
function plainPriceAmount(value){return /^(?:(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d*)?|\.\d+)$/.test(String(value??'').trim());}
const priceUnitPatterns=[
 ['head',/(?:per\s+head|\/\s*head|each|\/\s*ea|per\s+animal)\s*$/i],
 ['pound',/(?:per\s+(?:pound|lb)s?\.?|\/\s*(?:pound|lb)s?\.?)\s*$/i],
 ['pair',/(?:per\s+pair|\/\s*pair)\s*$/i],
 ['cwt',/(?:per\s+(?:cwt|hundredweight|100\s*lbs?)|\/\s*(?:cwt|hundredweight|100\s*lbs?))\s*$/i],
 ['group',/(?:total\s+for\s+(?:the\s+)?group|group\s+total|total\s+for\s+(?:the\s+)?lot|lot\s+total|total|per\s+(?:group|lot)|\/\s*(?:group|lot))\s*$/i]
];
function parseListingPrice(value){
 const v=priceBody(value).trim();
 if(!v)return {unit:'head',amount:'',explicit:false};
 if(/^call(?:\s+for\s+price)?$/i.test(v))return {unit:'call',amount:'',explicit:true};
 for(const [unit,pattern] of priceUnitPatterns){const m=v.match(pattern);if(m){const amount=v.slice(0,m.index).trim();if(plainPriceAmount(amount))return {unit,amount,explicit:true};}}
 if(plainPriceAmount(v))return {unit:'head',amount:v,explicit:false};
 return {unit:'custom',amount:v,explicit:false};
}
function listingPriceValue(value,unit){
 if(unit===undefined){const parsed=parseListingPrice(value);return listingPriceValue(parsed.amount,parsed.unit);}
 if(unit==='call')return 'Call for price';
 const v=priceBody(value).trim();
 if(!v)return '';
 if(unit==='custom')return startsWithAmount(v)?'$'+v:v;
 if(!plainPriceAmount(v)||!Object.hasOwn(listingPriceUnits,unit))return '';
 return '$'+v+' '+listingPriceUnits[unit];
}
function displayListingPrice(value){return listingPriceValue(value)||'Call for price';}

export function page(data) {
  // Render a genuine, useful listing for every visitor, including crawlers.
  // No redirects, JavaScript, login or dependence on the client app for metadata.
  const open=escape(data.open), img=escape(data.image), title=escape(data.title), desc=escape(data.description), canonical=escape(data.url);
  const l=data.listing;
  const name=escape(data.name || data.title);
  const imageDimensions=data.collage?'<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:type" content="image/jpeg">':'<meta property="og:image:width" content="512"><meta property="og:image:height" content="512"><meta property="og:image:type" content="image/png">';
  const facts=l?[['Availability',l.status==='sold'?'Sold':(Number.isInteger(l.head_count)?l.head_count+' head available':'Contact us')],['Breed',l.breed],['Age',l.age_text],['Pregnancy',l.pregnancy_stage],['Location',l.location]]:[];
  const price=l&&l.status!=='sold'?displayListingPrice(l.price_text):'';
  const details=facts.filter(([,v])=>v).map(([k,v])=>'<div><dt>'+escape(k)+'</dt><dd>'+escape(v)+'</dd></div>').join('');
  const summary=l&&l.description?'<section class="description"><h2>About this group</h2><p>'+escape(String(l.description).slice(0,6000))+'</p></section>':'';
  const photo = data.collage?'<a class="photo" href="'+open+'" aria-label="View all photos"><img src="'+escape(new URL(data.image).pathname)+'" alt="'+name+' cattle photos" width="1200" height="630"></a>':'';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#45413c"><title>'+title+'</title><meta name="description" content="'+desc+'"><link rel="canonical" href="'+canonical+'"><meta property="og:type" content="website"><meta property="og:site_name" content="'+SITE+'"><meta property="og:locale" content="en_US"><meta property="og:title" content="'+title+'"><meta property="og:description" content="'+desc+'"><meta property="og:url" content="'+canonical+'"><meta property="og:image" content="'+img+'"><meta property="og:image:secure_url" content="'+img+'">'+imageDimensions+'<meta property="og:image:alt" content="'+name+'"><meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="'+title+'"><meta name="twitter:description" content="'+desc+'"><meta name="twitter:image" content="'+img+'"><style>*{box-sizing:border-box}html{background:#f1eee6;color:#34312d;font:16px/1.55 system-ui,-apple-system,BlinkMacSystemFont,sans-serif}body{margin:0}header{background:#45413c;padding:14px max(20px,calc((100% - 1120px)/2));display:flex;align-items:center;justify-content:space-between;gap:14px}header img{width:130px;height:54px;object-fit:contain}header a{color:#fff;text-decoration:none;font-size:.9rem;font-weight:650;white-space:nowrap}main{max-width:1120px;margin:auto;padding:28px 22px 50px}a{color:inherit}.back{font-weight:650;font-size:.85rem;text-decoration:none}.hero{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,.85fr);align-items:start;gap:32px;margin-top:20px}.photo{display:block;overflow:hidden;background:#ded9cd;border-radius:8px}.photo img{width:100%;height:auto;display:block}.copy{padding:3px 0}.kicker{font-size:.76rem;text-transform:uppercase;letter-spacing:.16em;color:#7b6d56;font-weight:750}h1,h2{font-family:Georgia,serif;font-weight:500;line-height:1.1}h1{font-size:clamp(2rem,5vw,3.4rem);margin:.35em 0}.price{font-size:1.35rem;font-weight:700;margin:0 0 14px}dl{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));border-top:1px solid #d8d0c3;margin:18px 0}dl div{padding:10px 0;border-bottom:1px solid #d8d0c3}dt{font-size:.68rem;letter-spacing:.07em;text-transform:uppercase;color:#7b6d56;font-weight:700}dd{margin:2px 0;font-weight:600}.buttons{display:flex;flex-wrap:wrap;gap:8px}.btn{display:inline-flex;align-items:center;justify-content:center;background:#45413c;color:white;border:1px solid #45413c;padding:12px 19px;text-decoration:none;border-radius:4px;font-weight:700;min-height:48px}.btn.secondary{background:transparent;color:#45413c}.description{max-width:760px;border-top:1px solid #d8d0c3;margin-top:32px;padding-top:20px}.description p{white-space:pre-wrap;overflow-wrap:anywhere}.description h2{font-size:1.7rem}@media(max-width:720px){main{padding:20px 16px 32px}.hero{display:flex;flex-direction:column;gap:18px}.hero>*{width:100%}.copy{padding-top:0}.buttons .btn:first-child{flex:1}.description{margin-top:24px}header img{width:105px;height:44px}}</style></head><body><header><a href="/" aria-label="JMitchell Cattle Co. home"><img src="/jm-brand-wordmark.webp" alt="JMitchell Cattle Co."></a><a href="/#cattle">Available cattle</a></header><main><a class="back" href="/#cattle">← All cattle</a><div class="hero">'+photo+'<div class="copy"><div class="kicker">'+escape(l?.category_label||SITE)+'</div><h1>'+name+'</h1>'+(price?'<p class="price">'+escape(price)+'</p>':'')+(details?'<dl>'+details+'</dl>':'<p>'+desc+'</p>')+'<div class="buttons"><a class="btn" href="'+open+'">'+(data.collage?'View all photos &amp; details':'View cattle listing')+'</a><a class="btn secondary" href="tel:+14178183223">Call</a></div></div></div>'+summary+'</main></body></html>';
}

const fallbackPage = id => page({title:SITE+' | Available cattle',description:'Browse current cattle and contact JMitchell Cattle Co.',url:ORIGIN+sharePath(id),image:DEFAULT_IMAGE,collage:false,open:openPath(id)});

export default async function handler(req,res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  if(!['GET','HEAD'].includes(req.method)){res.setHeader('Allow','GET, HEAD');return res.status(405).end();}
  const u=new URL(req.url,'https://www.jmitchellcattleco.com');
  const q=req.query||{};
  const raw=q.id||q.cattle||u.searchParams.get('id')||u.searchParams.get('cattle')||u.pathname.match(/\/(?:cattle|cattle-share|cattle-share-image|cattle-preview)\/([0-9a-f-]{36})(?:-[0-9a-f]{14})?(?:\.jpg)?$/i)?.[1];
  const id=typeof raw==='string'?raw.toLowerCase():'';
  const isImage=q.image==='1'||u.searchParams.get('image')==='1'||u.pathname.endsWith('.jpg');
  const requestedHash=q.v||u.searchParams.get('v')||u.pathname.match(/-([0-9a-f]{14})\.jpg$/i)?.[1];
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
      res.setHeader('Cache-Control',requestedHash===data.hash?'public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400':'public, max-age=60, s-maxage=120');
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
