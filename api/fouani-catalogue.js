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
function parsePage(html,out) {
  for(const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)){
    try{fromJson(JSON.parse(m[1]),out)}catch{}
  }
  const links=[...html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  for(const m of links){
    const href=m[1],open=m[0].slice(0,m[0].indexOf('>'));
    if(/\/(?:shop|search|cart|checkout|account|login|register)(?:[/?#]|$)|dispatch=/i.test(href))continue;
    const name=plain(m[2])||plain(attr(open,'title'))||plain(attr(open,'aria-label'));
    if(!name||name.length<5||name.length>240)continue;
    const pos=m.index||0,start=Math.max(0,pos-4200),context=html.slice(start,Math.min(html.length,pos+5200)),center=pos-start;
    const image=nearestImage(context,center),price=nearestPrice(context,center);
    if(image&&price)addProduct(out,{name,image,price,url:href});
  }
  // Also inspect heading-based cards where title, image and price are siblings.
  for(const m of html.matchAll(/<h[2-5]\b[^>]*>([\s\S]*?)<\/h[2-5]>/gi)){
    const name=plain(m[1]);if(!name||name.length<5||name.length>240)continue;
    const pos=m.index||0,start=Math.max(0,pos-4500),context=html.slice(start,Math.min(html.length,pos+5500)),center=pos-start;
    const image=nearestImage(context,center),price=nearestPrice(context,center);
    const hrefMatch=context.match(/<a\b[^>]*href=["']([^"']+)["'][^>]*>/i);
    const href=hrefMatch?.[1]||'';
    if(image&&price&&href&&!/\/(?:shop|search|cart|checkout|account|login|register)(?:[/?#]|$)|dispatch=/i.test(href))addProduct(out,{name,image,price,url:href});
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
