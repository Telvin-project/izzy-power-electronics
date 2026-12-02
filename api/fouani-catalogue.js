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
  try{return new URL(url,'https://fouanistore.com').href}catch{return ''}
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
  if(!name||name.length<4||!image||!price||!url)return;
  if(/add to cart|view details|sold out|quick view/i.test(name))return;
  const key=url.split('?')[0].toLowerCase();
  if(out.some(x=>x.sourceUrl.split('?')[0].toLowerCase()===key||x.name.toLowerCase()===name.toLowerCase()))return;
  out.push({name,image,price,sourceUrl:url,sourceStore:'Fouani'});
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
function productCardData(context) {
  const anchors = [...context.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  let url = '';
  let name = '';
  for (const m of anchors) {
    const attrs = m[1] || '';
    const href = attr(attrs,'href');
    if (!href || /\/(?:shop|search|cart|checkout|account|login|register)(?:[/?#]|$)|dispatch=(?:products|categories)\./i.test(href)) continue;
    const candidate = absolute(href);
    if (!candidate || !/fouanistore\.com\/nigeria-en\//i.test(candidate)) continue;
    const label = plain(m[2]) || plain(attr(attrs,'title')) || plain(attr(attrs,'aria-label'));
    const imageAlt = [...(m[2]||'').matchAll(/<img\b([^>]*)>/gi)].map(x=>plain(attr(x[1],'alt'))).find(Boolean);
    const possible = label || plain(attr(attrs,'title')) || plain(attr(attrs,'aria-label')) || imageAlt || '';
    if (possible.length >= 4 && possible.length <= 240) {
      url = candidate;
      name = possible;
      break;
    }
  }
  if (!name) {
    const image = context.match(/<img\b([^>]*)>/i);
    name = image ? plain(attr(image[1],'alt') || attr(image[1],'title')) : '';
  }
  if (!url) {
    const match = context.match(/(?:href|data-ca-target-url)\s*=\s*["']([^"']*(?:\/nigeria-en\/)[^"']+)["']/i);
    if (match && !/\/(?:shop|search|cart|checkout|account|login|register)(?:[/?#]|$)/i.test(match[1])) url = absolute(match[1]);
  }
  const decoded = decodeHtml(context);
  const text = plain(decoded);
  let price = 0;
  const priceMatches = [];
  for (const re of [
    /(?:NGN|₦)\s*([\d][\d,]*(?:\.\d{1,2})?)/gi,
    /(?:ty-price-num|ty-price|price-num|product-price)[^>]*>\s*([\d][\d,]*(?:\.\d{1,2})?)/gi,
    /data-(?:price|ca-price)\s*=\s*["']([\d,.]+)["']/gi
  ]) {
    for (const m of decoded.matchAll(re)) {
      const n = priceNumber(m[1]);
      if (n) priceMatches.push({at:m.index||0,price:n});
    }
  }
  if (priceMatches.length) {
    const titleAt = name ? decoded.toLowerCase().indexOf(name.toLowerCase()) : -1;
    priceMatches.sort((a,b)=>Math.abs(a.at-(titleAt<0?0:titleAt))-Math.abs(b.at-(titleAt<0?0:titleAt)));
    price = priceMatches[0].price;
  } else {
    const m = text.match(/(?:NGN|₦)\s*([\d][\d,]*(?:\.\d{1,2})?)/i);
    price = m ? priceNumber(m[1]) : 0;
  }
  let image = '';
  const imageTags = [...context.matchAll(/<img\b([^>]*)>/gi)];
  const imageCandidates = imageTags.map(m => {
    const a=m[1]||'';
    return attr(a,'data-src') || attr(a,'data-lazy-src') || attr(a,'data-original') ||
      attr(a,'data-image') || attr(a,'src') || attr(a,'srcset').split(',')[0].trim().split(/\s+/)[0] ||
      attr(a,'alt');
  }).filter(Boolean);
  image = absolute(imageCandidates.find(u=>!/^data:|placeholder|blank\./i.test(u))||'');
  if (!image) {
    const bg = context.match(/(?:data-background|background-image)\s*[:=]\s*["']?url\(([^)]+)\)/i);
    if (bg) image = absolute(bg[1].replace(/["']/g,'').trim());
  }
  return {name,image,price,url};
}
function parsePage(html,out) {
  const before = out.length;
  // Parse product-card containers first. Fouani uses a CS-Cart storefront, whose
  // product cards may render the title in an image alt attribute rather than link text.
  const cardRe = /<(?:div|li|article)\b[^>]*class=["'][^"']*(?:ty-column|ty-grid-list__item|ty-product|ut2-gl__item|product-card|product-item|grid-item)[^"']*["'][^>]*>/gi;
  const starts = [...html.matchAll(cardRe)];
  for (let i=0;i<starts.length;i++) {
    const pos=starts[i].index||0;
    const next=i+1<starts.length?(starts[i+1].index||html.length):html.length;
    const segment=html.slice(pos,Math.min(next,pos+16000));
    const p=productCardData(segment);
    if(p.name&&p.image&&p.price&&p.url)addProduct(out,p);
  }
  // Fallback: inspect individual product links with a much tighter neighbourhood
  // so the image/price from an adjacent card cannot be assigned to the wrong item.
  if(out.length===before) {
    for(const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
      const attrs=m[1]||'',href=attr(attrs,'href');
      if(!href||/\/(?:shop|search|cart|checkout|account|login|register)(?:[/?#]|$)|dispatch=(?:products|categories)\./i.test(href))continue;
      const pos=m.index||0,start=Math.max(0,pos-1800),end=Math.min(html.length,pos+2600);
      const context=html.slice(start,end);
      const p=productCardData(context);
      const ownText=plain(m[2])||plain(attr(attrs,'title'))||plain(attr(attrs,'aria-label'));
      if(ownText.length>=4&&ownText.length<=240)p.name=ownText;
      p.url=absolute(href);
      if(p.name&&p.image&&p.price&&p.url)addProduct(out,p);
    }
  }
  // Structured product metadata is often present even when the visible card is sparse.
  for(const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { fromJson(JSON.parse(m[1]),out); } catch {}
  }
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
  const items=[];let pagesScanned=0;const errors=[];let htmlBytes=0,productLinksSeen=0;
  try{
    // First try the standard CS-Cart storefront products API. If it is public,
    // it returns structured prices and image paths and is much safer than HTML scraping.
    const apiUrl='https://fouanistore.com/api/products?items_per_page='+requested+'&page=1&status=A';
    try{
      const apiResponse=await fetch(apiUrl,{headers:{'User-Agent':'Mozilla/5.0 (compatible; IzzyPowerCatalogueImporter/1.0)','Accept':'application/json'}});
      const apiText=await apiResponse.text();
      if(apiResponse.ok){
        let apiPayload;try{apiPayload=JSON.parse(apiText)}catch{errors.push('Fouani product API returned HTTP 200 but not JSON')}
        if(apiPayload){
          parseApiProducts(apiPayload,items);
          if(items.length){
            return res.status(200).json({source:'Fouani product API',count:Math.min(items.length,requested),pagesScanned:1,items:items.slice(0,requested)});
          }
        }
      } else {
        errors.push('Fouani product API returned HTTP '+apiResponse.status);
      }
    }catch(apiError){errors.push('Fouani product API request failed: '+String(apiError?.message||apiError))}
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
    if(!items.length){
      const sample=await fetch(BASES[0],{headers:{'User-Agent':'Mozilla/5.0 (compatible; IzzyPowerCatalogueImporter/1.0)','Accept':'text/html,application/xhtml+xml'}}).then(r=>r.text()).catch(()=> '');
      const title=sample.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/<[^>]+>/g,' ').trim()||'not available';
      const priceTokens=(sample.match(/(?:NGN|₦|&#8358;|&#x20a6;)[^<]{0,40}/gi)||[]).slice(0,5);
      throw new Error(`Fouani catalogue could not be imported. No products were saved. Product API check: ${errors.join(' | ')||'No usable structured products returned'}. HTML fallback: ${pagesScanned} pages scanned, ${htmlBytes} HTML characters, ${productLinksSeen} links inspected; response title: ${title}; currency samples: ${priceTokens.join(' | ')||'none'}. This is a source-catalogue access/extraction issue, not a Firebase write failure.`);
    }
    return res.status(200).json({source:'Fouani Nigeria official catalogue',count:Math.min(items.length,requested),pagesScanned,items:items.slice(0,requested)});
  }catch(error){
    console.error('Fouani catalogue import:',error);
    return res.status(502).json({error:error.message||'Could not retrieve Fouani catalogue.',pagesScanned,diagnostics:errors.slice(0,5)});
  }
};
