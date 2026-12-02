// Reads public product listings from Fouani's live catalogue.
// The admin browser is responsible for writing approved records to Firestore.
const BASES = [
  'https://fouanistore.com/nigeria-en/search',
  'https://fouanistore.com/nigeria-en/shop'
];
function decodeHtml(value='') {
  return String(value).replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&')
    .replace(/&quot;/gi,'"').replace(/&#39;|&apos;/gi,"'")
    .replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
    .replace(/&#(\d+);/g,(_,n)=>String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi,(_,n)=>String.fromCodePoint(parseInt(n,16)));
}
function plain(html='') {
  return decodeHtml(String(html).replace(/<script[\s\S]*?<\/script>/gi,' ')
    .replace(/<style[\s\S]*?<\/style>/gi,' ').replace(/<[^>]+>/g,' ')
    .replace(/\s+/g,' ')).trim();
}
function absolute(url) {
  if(!url||/^(data:|javascript:|#)/i.test(url))return '';
  try{return new URL(decodeHtml(String(url).trim()),'https://fouanistore.com/nigeria-en/shop').href}catch{return ''}
}
function priceNumber(value) {
  const n=Number(String(value||'').replace(/[^\d.]/g,''));
  return Number.isFinite(n)&&n>0?n:0;
}
function addProduct(out,p) {
  const name=plain(p.name||p.title||'');
  const image=absolute(Array.isArray(p.image)?(typeof p.image[0]==='string'?p.image[0]:p.image[0]?.url):(typeof p.image==='object'?p.image?.url:p.image));
  const price=priceNumber(p.price||p.offers?.price||p.offers?.lowPrice||p.amount);
  const url=absolute(p.url||p.productUrl||p.offers?.url);
  if(!name||name.length<4||!url)return;
  if(/add to cart|view details|sold out|quick view/i.test(name))return;
  const key=url.split('?')[0].toLowerCase();
  if(out.some(x=>x.sourceUrl.split('?')[0].toLowerCase()===key||x.name.toLowerCase()===name.toLowerCase()))return;
  out.push({name,image,price,sourceUrl:url,sourceStore:'Fouani',description:plain(p.description||p.descriptionHtml||''),details:plain(p.details||''),spec:plain(p.spec||p.sku||'')});
}
function fromJson(value,out) {
  if(!value)return;
  if(Array.isArray(value)){for(const x of value)fromJson(x,out);return}
  if(typeof value!=='object')return;
  const types=Array.isArray(value['@type'])?value['@type']:[value['@type']];
  if(types.some(t=>String(t).toLowerCase()==='product')){
    const offers=Array.isArray(value.offers)?value.offers[0]:(value.offers||{});
    addProduct(out,{name:value.name,image:value.image,price:offers.price||offers.lowPrice,url:value.url||offers.url});
  }
  for(const child of Object.values(value))if(child&&typeof child==='object')fromJson(child,out);
}
function attr(tag,name) {
  const re=new RegExp("(?:^|\\s)"+name+"\\s*=\\s*([\"'])(.*?)\\1","i");
  return tag.match(re)?.[2]||'';
}
function nearestImage(context,center=Math.floor(context.length/2)) {
  const matches=[...context.matchAll(/<img\b[^>]*>/gi)];
  const usable=matches.map(m=>({at:m.index,tag:m[0],url:attr(m[0],'data-src')||attr(m[0],'data-lazy-src')||attr(m[0],'data-original')||attr(m[0],'src')||attr(m[0],'srcset').split(',')[0].trim().split(/\s+/)[0]})).filter(x=>x.url&&!/placeholder|blank\./i.test(x.url));
  return usable.sort((a,b)=>Math.abs(a.at-center)-Math.abs(b.at-center))[0]?.url||'';
}
function nearestPrice(context,center=Math.floor(context.length/2)) {
  const found=[];
  for(const re of [/(?:ty-price-num|ty-price|price-num|product-price)[^>]*>([\s\S]{1,140}?)<\//gi,/(?:NGN|₦|&#8358;|&#x20a6;)\s*[\d,]+(?:\.\d{1,2})?/gi,/(?:data-price|data-ca-price)\s*=\s*["']([\d,.]+)["']/gi]){
    for(const m of context.matchAll(re)){const p=priceNumber(plain(m[1]||m[0]));if(p)found.push({at:m.index,price:p})}
  }
  found.sort((a,b)=>Math.abs(a.at-center)-Math.abs(b.at-center));
  return found[0]?.price||0;
}
function isProductLink(raw) {
  if(!raw)return false;
  const href=decodeHtml(String(raw).trim());
  if(/^(?:#|javascript:|mailto:|tel:)/i.test(href))return false;
  const url=absolute(href);
  if(!url||!/(?:fouanistore\.com|salvaworld\.com)/i.test(url))return false;
  try {
    const parsed=new URL(url);
    const dispatch=(parsed.searchParams.get('dispatch')||'').toLowerCase();
    if(dispatch==='products.view')return true;
    const path=parsed.pathname.toLowerCase();
    // Fouani's current storefront uses /nigeria-en/product/{numeric-id}?uuid=... detail URLs.
    if(/^\/nigeria-en\/product\/\d+(?:\/|$)/i.test(path))return true;
    if(!path.startsWith('/nigeria-en/'))return false;
    return !/^\/nigeria-en\/(?:shop|search|cart|checkout|index\.php|login|register|profiles|orders|pages)(?:\/|$)/i.test(path);
  } catch { return false; }
}
function productCardData(context) {
  const html=String(context||'');
  const anchors=[...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  let url='';
  let name='';
  // CS-Cart often emits product detail links as a relative index.php?dispatch=products.view URL.
  for(const m of anchors){
    const attrs=m[1]||'',href=attr(attrs,'href');
    if(!isProductLink(href))continue;
    const candidate=absolute(href);
    const label=plain(m[2])||plain(attr(attrs,'title'))||plain(attr(attrs,'aria-label'));
    if(label.length>=4&&label.length<=240&&!/^(add to cart|view details|quick view|sold out)$/i.test(label)){
      url=candidate;name=label;break;
    }
    if(!url)url=candidate;
  }
  if(!url){
    for(const m of html.matchAll(/(?:data-ca-target-url|data-product-url|href)\s*=\s*["']([^"']+)["']/gi)){
      if(isProductLink(m[1])){url=absolute(m[1]);break;}
    }
  }
  // Read product-title elements, including the CS-Cart and common theme variants.
  const titlePatterns=[
    /<(?:a|h[1-6]|div|span)\b[^>]*class=["'][^"']*(?:ty-grid-list__item-name|ty-product-title|ty-product-block-title|product-title|product-name|product-card__title|item-title)[^"']*["'][^>]*>([\s\S]{1,700}?)<\/(?:a|h[1-6]|div|span)>/gi,
    /<(?:h[1-6])\b[^>]*>([\s\S]{1,500}?)<\/h[1-6]>/gi
  ];
  if(!name){
    for(const re of titlePatterns){
      const candidates=[...html.matchAll(re)].map(m=>plain(m[1])).filter(v=>v.length>=4&&v.length<=240&&!/^(add to cart|view details|quick view|sold out|promotion)$/i.test(v));
      if(candidates.length){name=candidates[0];break;}
    }
  }
  const images=[...html.matchAll(/<img\b([^>]*)>/gi)].map(m=>{
    const a=m[1]||'';
    return {
      alt:plain(attr(a,'alt')||attr(a,'title')),
      url:attr(a,'data-src')||attr(a,'data-lazy-src')||attr(a,'data-original')||attr(a,'data-image')||
        attr(a,'data-srcset').split(',')[0].trim().split(/\s+/)[0]||
        attr(a,'srcset').split(',')[0].trim().split(/\s+/)[0]||attr(a,'src')
    };
  }).filter(x=>x.url&&!/^data:|placeholder|blank\.|logo|icon|spinner/i.test(x.url));
  if(!name)name=images.map(x=>x.alt).find(v=>v&&v.length>=4&&v.length<=240)||'';
  if(!url){
    const m=html.match(/(?:data-ca-target-url|data-product-url)\s*=\s*["']([^"']+)["']/i);
    if(m&&isProductLink(m[1]))url=absolute(m[1]);
  }
  const decoded=decodeHtml(html);
  const priceMatches=[];
  for(const re of [
    /(?:NGN|₦)\s*([\d][\d,]*(?:\.\d{1,2})?)/gi,
    /data-(?:price|ca-price)\s*=\s*["']([\d,.]+)["']/gi,
    /(?:ty-price-num|ty-price|price-num|product-price)[^>]*>[\s\S]{0,180}?([\d][\d,]*(?:\.\d{1,2})?)/gi
  ]){
    for(const m of decoded.matchAll(re)){const n=priceNumber(m[1]);if(n)priceMatches.push({at:m.index||0,price:n});}
  }
  const nameAt=name?decoded.toLowerCase().indexOf(name.toLowerCase()):-1;
  priceMatches.sort((a,b)=>Math.abs(a.at-(nameAt<0?0:nameAt))-Math.abs(b.at-(nameAt<0?0:nameAt)));
  const price=priceMatches[0]?.price||0;
  let image=images.find(x=>name&&x.alt.toLowerCase()===name.toLowerCase())?.url||images[0]?.url||'';
  if(!image){
    const bg=html.match(/(?:data-background|background-image)\s*[:=]\s*["']?url\(([^)]+)\)/i);
    if(bg)image=bg[1].replace(/["']/g,'').trim();
  }
  return {name,image:absolute(image),price,url};
}
function parsePage(html,out) {
  const before=out.length;
  const seenContexts=new Set();
  // First inspect likely product cards; keep a bounded slice for each card.
  const cardRe=/<(?:div|li|article)\b[^>]*class=["'][^"']*(?:ty-column|ty-grid-list__item|ty-product|ut2-gl__item|product-card|product-item|grid-item)[^"']*["'][^>]*>/gi;
  const starts=[...html.matchAll(cardRe)];
  for(let i=0;i<starts.length;i++){
    const pos=starts[i].index||0;
    const next=i+1<starts.length?(starts[i+1].index||html.length):html.length;
    const segment=html.slice(pos,Math.min(next,pos+12000));
    const p=productCardData(segment);
    if(p.name&&p.url)addProduct(out,p);
  }
  // Fallback over actual product-detail links, not every navigation link.
  for(const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)){
    const attrs=m[1]||'',href=attr(attrs,'href');
    if(!isProductLink(href))continue;
    const pos=m.index||0;
    const start=Math.max(0,pos-2600),end=Math.min(html.length,pos+3600);
    const context=html.slice(start,end);
    const signature=href+'|'+Math.floor(pos/1200);
    if(seenContexts.has(signature))continue;
    seenContexts.add(signature);
    const p=productCardData(context);
    if(!p.url)p.url=absolute(href);
    const own=plain(m[2])||plain(attr(attrs,'title'))||plain(attr(attrs,'aria-label'));
    if((!p.name||p.name.length<4)&&own.length>=4&&own.length<=240)p.name=own;
    if(p.name&&p.url)addProduct(out,p);
  }
  // Also accept embedded schema.org product records.
  for(const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    try{fromJson(JSON.parse(m[1]),out)}catch{}
  }
  return out.length-before;
}
async function enrichProduct(item) {
  if(item.image&&item.price)return item;
  try {
    const response=await fetch(item.sourceUrl,{headers:{'User-Agent':'Mozilla/5.0 (compatible; IzzyPowerCatalogueImporter/1.0)','Accept':'text/html,application/xhtml+xml'}});
    if(!response.ok)return item;
    const html=await response.text();
    const meta={};
    for(const m of html.matchAll(/<meta\\b[^>]*>/gi)){
      const tag=m[0],key=(attr(tag,'property')||attr(tag,'name')||attr(tag,'itemprop')).toLowerCase(),value=attr(tag,'content');
      if(key&&value)meta[key]=decodeHtml(value);
    }
    const structured=[];
    for(const m of html.matchAll(/<script[^>]*type=[\"']application\\/ld\\+json[\"'][^>]*>([\\s\\S]*?)<\\/script>/gi)){
      try{fromJson(JSON.parse(m[1]),structured)}catch{}
    }
    const product=structured.find(p=>p.name&&p.sourceUrl===item.sourceUrl)||structured.find(p=>p.name);
    if(!item.name)item.name=plain(meta['og:title']||html.match(/<h1[^>]*>([\\s\\S]*?)<\\/h1>/i)?.[1]||html.match(/<title[^>]*>([\\s\\S]*?)<\\/title>/i)?.[1]||'');
    if(!item.image)item.image=absolute(meta['og:image']||meta['twitter:image']||product?.image||nearestImage(html));
    if(!item.price){
      const raw=meta['product:price:amount']||meta['og:price:amount']||meta['price']||meta['itemprop=price']||product?.price;
      item.price=priceNumber(raw);
      if(!item.price){
        const match=decodeHtml(html).match(/(?:NGN|₦)\\s*([\\d][\\d,]*(?:\\.\\d{1,2})?)/i);
        if(match)item.price=priceNumber(match[1]);
      }
    }
    item.description=plain(meta['og:description']||meta['description']||product?.description||item.description||'');
    item.details=item.description||item.details||'';
    item.spec=item.spec||plain(meta['product:retailer_item_id']||'');
  } catch(error) { console.warn('Fouani detail enrichment failed:',item.sourceUrl,error); }
  return item;
}
function parseApiProducts(payload,out) {
  const source=payload?.products||payload?.data?.products||payload?.data||[];
  const list=Array.isArray(source)?source:Object.values(source||{});
  for(const p of list){
    if(!p||typeof p!=='object')continue;
    const name=plain(p.product||p.name||p.title||'');
    const price=priceNumber(p.price||p.base_price||p.list_price);
    const pairs=p.image_pairs||p.images||{};
    const pairList=Array.isArray(pairs)?pairs:Object.values(pairs||{});
    const first=pairList[0]||p.main_pair||p.main_image||{};
    const imageObj=typeof first==='string'?{url:first}:(first.detailed||first.icon||first);
    const image=absolute(imageObj.http_image_path||imageObj.image_path||imageObj.url||p.image||p.image_url);
    const slug=p.seo_name||p.slug||'';
    const url=absolute(slug?('/nigeria-en/'+slug):('/nigeria-en/index.php?dispatch=products.view&product_id='+(p.product_id||p.id||'')));
    if(name&&price&&image&&url)addProduct(out,{name,price,image,url});
  }
}
module.exports=async function handler(req,res) {
  res.setHeader('Cache-Control','s-maxage=300, stale-while-revalidate=900');
  res.setHeader('Content-Type','application/json; charset=utf-8');
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  const requested=Math.max(1,Math.min(240,Number(req.query?.limit)||220));
  const items=[];let pagesScanned=0;const errors=[];let htmlBytes=0,productLinksSeen=0,detailLinksSeen=0,cardContainersSeen=0;
  try{
    // Use Fouani's public HTML catalogue directly. Its legacy /api/products
    // endpoint returns 404, so avoid wasting the import request on that dead route.
    // Search/shop HTML fallback. The product page may render data client-side,
    // so a failure here is reported honestly rather than importing incomplete rows.
    // Search contains the full Fouani catalogue; shop pagination is the fallback.
    // Try search pagination first, then shop pagination as a fallback.
    for(const base of BASES){
      let emptyPages=0;
      for(let page=1;page<=20&&items.length<requested;page++){
        const url=base+'?page='+page;
        const response=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0 (compatible; IzzyPowerCatalogueImporter/1.0)','Accept':'text/html,application/xhtml+xml'}});
        if(!response.ok){errors.push('HTTP '+response.status+' at '+url);break}
        const html=await response.text(),before=items.length;htmlBytes+=html.length;productLinksSeen+=([...html.matchAll(/<a\b[^>]*href=/gi)]).length;
        parsePage(html,items);pagesScanned++;
        if(items.length===before)emptyPages++;else emptyPages=0;
        if(emptyPages>=2)break;
      }
      if(items.length>=requested)break;
    }
    // Listing cards can omit price/image fields in their initial HTML. Resolve those
    // missing fields from the official product detail page before returning import rows.
    for(let i=0;i<items.length;i+=10){
      const batch=items.slice(i,i+10);
      await Promise.all(batch.map(enrichProduct));
    }
    const complete=items.filter(item=>item.name&&item.sourceUrl&&item.image&&item.price>0);
    items.splice(0,items.length,...complete);
    if(!items.length){
      const sample=await fetch(BASES[0],{headers:{'User-Agent':'Mozilla/5.0 (compatible; IzzyPowerCatalogueImporter/1.0)','Accept':'text/html,application/xhtml+xml'}}).then(r=>r.text()).catch(()=> '');
      const title=sample.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g,' ').trim()||'not available';
      const priceTokens=(sample.match(/(?:NGN|₦|&#8358;|&#x20a6;)[^<]{0,40}/gi)||[]).slice(0,5);
      throw new Error(`Fouani catalogue could not be imported. No products were saved. Product detail links found: ${detailLinksSeen}; product card containers found: ${cardContainersSeen}. Product API check: ${errors.join(' | ')||'No usable structured products returned'}. HTML fallback: ${pagesScanned} pages scanned, ${htmlBytes} HTML characters, ${productLinksSeen} links inspected; response title: ${title}; currency samples: ${priceTokens.join(' | ')||'none'}. This is a source-catalogue access/extraction issue, not a Firebase write failure.`);
    }
    return res.status(200).json({source:'Fouani Nigeria official catalogue',count:Math.min(items.length,requested),pagesScanned,items:items.slice(0,requested)});
  }catch(error){
    console.error('Fouani catalogue import:',error);
    return res.status(502).json({error:error.message||'Could not retrieve Fouani catalogue.',pagesScanned,diagnostics:errors.slice(0,5)});
  }
};
