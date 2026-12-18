/* PPS Live: shared request handler. Generated assets are prepended. */
async function handleHG(req, {app, store, send}) {
  // With binary-body-mode the proxy hands the request body over as bytes;
  // that mode is what lets binary responses (media keys, segments, icon)
  // reach the browser unmangled, so accept both shapes here.
  if (req.body != null && typeof req.body !== 'string') req = {...req, body: decodeUTF8(byteView(req.body))};
  // binary-body-mode may deliver headers as [{field,value}] instead of an object.
  const rawHeaders = Array.isArray(req.headers)
    ? Object.fromEntries(req.headers.map(h => [h.field,h.value]))
    : (req.headers || {});
  const headers = Object.fromEntries(Object.entries(rawHeaders).map(([k,v]) => [k.toLowerCase(),v]));
  req = {...req, headers};
  function reply(status, body, type = 'application/json; charset=utf-8', cache = 'no-store') {
    return {status,headers:{'Content-Type':type,'Cache-Control':cache,'X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; script-src 'self' blob: https://cdn.jsdelivr.net https://unpkg.com; worker-src 'self' blob:; style-src 'self'; connect-src 'self' https:; img-src 'self' https: data: blob:; media-src 'self' https: blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
      'Referrer-Policy':'no-referrer'},body:typeof body === 'string' ? body : JSON.stringify(body)};
  }
  try {
    // Do not depend on URL/TextEncoder: proxy JavaScriptCore hosts do not guarantee them.
    const match = /^https:\/\/([^/?#]+)(\/[^?#]*)?(?:[?#].*)?$/i.exec(req.url);
    if (!match || match[1].toLowerCase().replace(/:443$/,'') !== HG_CONFIG.host) return reply(404,{error:'Unknown host'});
    const path = match[2] || '/';
    const mediaBridge=HGMedia.createMediaBridge({store,send,reply,checkURL:checkMediaURL,byteView,nativeForward:app!=='Quantumult X'});
    if(path.startsWith('/media/'))return await mediaBridge.serve(req);
    if (req.method === 'GET' && Object.prototype.hasOwnProperty.call(HG_ASSETS,path)) {
      // The entry page always revalidates so a script update is picked up at once.
      // Versioned assets are immutable: the browser serves them without waking the
      // proxy script at all, which is where nearly all repeat-load cost used to go.
      const asset=HG_ASSETS[path],entry=path==='/'||path==='/index.html';
      const versioned=new RegExp('[?&]v='+HG_CONFIG.build+'(?:&|$)').test(req.url);
      const cache=entry?'no-store':versioned?'public, max-age=31536000, immutable':'no-cache';
      const etag='"'+HG_CONFIG.build+path+'"';
      if(!entry&&headers['if-none-match']===etag)return reply(304,'',asset.type,cache);
      const response=reply(200,asset.body,asset.type,cache);
      if(!entry)response.headers.ETag=etag;
      if(asset.encoding==='base64')response.body=decodeAsset(asset.body);
      return response;
    }
    if (!path.startsWith('/api/')) return reply(404,{error:'Not found'});
    if (headers['x-hg-token'] !== HG_CONFIG.token) return reply(403,{error:'Invalid bridge token'});
    if (headers.origin && headers.origin !== 'https://' + HG_CONFIG.host) return reply(403,{error:'Origin denied'});
    if (path === '/api/subscriptions') return subscriptionStore(req,store,reply);
    if (path === '/api/status' && req.method === 'GET') return reply(200,{app,version:HG_CONFIG.version,build:HG_CONFIG.build});
    if (req.method !== 'POST') return reply(405,{error:'POST required'});
    if (typeof req.body !== 'string' || req.body.length > 1048576) return reply(413,{error:'Request exceeds 1 MiB'});
    const input = JSON.parse(req.body);
    if(path==='/api/playback')return input.action==='probe'?await mediaBridge.probe(input):mediaBridge.manage(input);
    if (path !== '/api/fetch') return reply(404,{error:'Unknown API'});
    function checkMediaURL(url){
      if(typeof url!=='string')throw Error('媒体地址无效');
      if(/^http:\/\//i.test(url)){
        checkURL(url.replace(/^http:/i,'https:'));
        return url.replace(/^http:/i,'http:');
      }
      return checkURL(url);
    }
    function checkURL(url) {
      if (typeof url !== 'string' || url.length > 8192 || /[\s\\]/.test(url)) throw Error('Invalid URL');
      const m = /^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(?:[/?#]|$)/i.exec(url);
      if (!m||m[2]&&(Number(m[2])<1||Number(m[2])>65535)) throw Error('请求地址必须是无账号信息的 HTTPS 公网域名和有效端口');
      const host=m[1].toLowerCase();
      if(!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)||/^[\d.]+$/.test(host)||/^(?:0x[\da-f]+|\d+)$/i.test(host.split('.').at(-1))||/(?:^|\.)(localhost|local|test|internal|lan|home|invalid)$/.test(host)||host===HG_CONFIG.host)throw Error('不支持 IP 字面量、内网名称或本地入口：'+host);
      return url;
    }
    const url = checkURL(input.url);
    const method = (input.method || 'GET').toLowerCase();
    if (!['get','head','post','put','patch','delete'].includes(method)) throw Error('Unsupported method');
    if (input.body != null && typeof input.body !== 'string') throw Error('Only text request bodies supported');
    if (['get','head'].includes(method) && input.body != null) throw Error('GET/HEAD cannot have a body');
    const outgoing = {};
    for (const [k,v] of Object.entries(input.headers || {})) {
      if (!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(k) || typeof v !== 'string' || /[\r\n]/.test(v)) throw Error('Invalid header');
      if (!/^(host|connection|content-length|accept-encoding|transfer-encoding|proxy-.*|x-hg-token)$/i.test(k)) outgoing[k] = v;
    }
    const timeoutMs = Math.min(15000,Math.max(1000,Number(input.timeoutMs) || 15000));
    const maxBytes = Math.min(2097152,Math.max(1,Number(input.maxBytes) || 2097152));
    let timer;
    try {
      const result = await Promise.race([
        new Promise((_,reject) => { timer = setTimeout(() => reject(Error('Upstream timeout')),timeoutMs + 500); }),
        send({url,method,headers:outgoing,body:input.body == null ? undefined : input.body,timeoutMs,binary:input.binary===true})
      ]);
      if (result.url && result.url !== url) throw Error('Upstream followed an unexpected redirect');
      let body,encoding;
      if(input.binary===true){
        const bytes=byteView(result.body);
        if(bytes.length>maxBytes)throw Error('Upstream response too large');
        body=encodeBytes(bytes);encoding='base64';
      }else{
        if(result.body!=null&&typeof result.body!=='string')throw Error('上游返回二进制数据，请使用 bytes 响应类型');
        body=result.body??'';
        if (encodeURIComponent(body).replace(/%[A-F\d]{2}/gi,'x').length > maxBytes) throw Error('Upstream response too large');
      }
      const cookieValues=result.setCookies??Object.entries(result.headers||{}).filter(([k])=>k.toLowerCase()==='set-cookie').flatMap(([,v])=>Array.isArray(v)?v:[v]);
      const setCookies=input.credentials==='omit'?[]:cookieValues.flatMap(v=>String(v).split(/,(?=\s*[!#$%&'*+.^_`|~\w-]+=)/)).map(v=>v.trim());
      const clean = Object.fromEntries(Object.entries(result.headers || {})
        .filter(([key])=>key.toLowerCase() !== 'set-cookie').map(([key,value])=>[key.toLowerCase(),String(value)]));
      return reply(200,{status:Number(result.status),headers:clean,data:body,...(encoding?{encoding}:{}),url,fromCache:false,setCookies});
    } finally { clearTimeout(timer); }
  } catch (e) { return reply(400,{error:e.message || String(e)}); }
}

function decodeAsset(text){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',bytes=new Uint8Array(text.length/4*3-(text.endsWith('==')?2:text.endsWith('=')?1:0));
  let offset=0;
  for(let i=0;i<text.length;i+=4){
    const n=(alphabet.indexOf(text[i])<<18)|(alphabet.indexOf(text[i+1])<<12)|((alphabet.indexOf(text[i+2])&63)<<6)|(alphabet.indexOf(text[i+3])&63);
    if(offset<bytes.length)bytes[offset++]=n>>>16;
    if(offset<bytes.length)bytes[offset++]=(n>>>8)&255;
    if(offset<bytes.length)bytes[offset++]=n&255;
  }
  return bytes;
}

function decodeUTF8(bytes){
  let result='';
  for(let i=0;i<bytes.length;){
    const b=bytes[i];
    if(b<128){result+=String.fromCharCode(b);i++;continue;}
    const extra=b>=240?3:b>=224?2:b>=192?1:0;
    if(!extra||i+extra>=bytes.length){result+='�';i++;continue;}
    let code=b&(extra===3?7:extra===2?15:31),valid=true;
    for(let j=1;j<=extra;j++){const c=bytes[i+j];if((c&192)!==128){valid=false;break;}code=(code<<6)|(c&63);}
    if(!valid){result+='�';i++;continue;}
    i+=extra+1;
    if(code>65535){code-=65536;result+=String.fromCharCode(55296+(code>>10),56320+(code&1023));}
    else result+=String.fromCharCode(code);
  }
  return result;
}
function byteView(value){
  if(value==null)return new Uint8Array(0);
  if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  if(Object.prototype.toString.call(value)==='[object ArrayBuffer]')return new Uint8Array(value);
  throw Error('代理未返回二进制响应；请更新代理软件与脚本');
}
function encodeBytes(bytes){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';let result='';
  for(let i=0;i<bytes.length;i+=3){const n=(bytes[i]<<16)|((bytes[i+1]||0)<<8)|(bytes[i+2]||0);result+=alphabet[n>>>18]+alphabet[(n>>>12)&63]+(i+1<bytes.length?alphabet[(n>>>6)&63]:'=')+(i+2<bytes.length?alphabet[n&63]:'=');}
  return result;
}

function subscriptionStore(req,store,reply) {
  const key='hghub.sub', maxRecords=100;
  const records=JSON.parse(store.read(key)??'[]');
  function subscriptionURL(url) {
    if (typeof url!=='string' || url.length>8192 || /[\s\\\u0000-\u001f\u007f]/.test(url) ||
        !/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:[/?#]|$)/i.test(url)) throw Error('订阅地址必须是无账号信息的 HTTPS URL');
    return url;
  }
  function record(value) {
    const url=subscriptionURL(value?.url);
    if (typeof value.name!=='string' || !Number.isSafeInteger(value.lastChecked) || value.lastChecked<0 ||
        value.lastChecked>8640000000000000) throw Error('订阅记录格式不正确');
    return {url,name:value.name.trim().slice(0,256)||'插件订阅',lastChecked:value.lastChecked};
  }
  if (!Array.isArray(records)) throw Error('代理内的订阅数据格式不正确');
  if (req.method==='GET') return reply(200,{subscriptions:records});
  if (req.method!=='POST') return reply(405,{error:'GET or POST required'});
  if (typeof req.body!=='string' || req.body.length>1048576) return reply(413,{error:'Request exceeds 1 MiB'});
  const input=JSON.parse(req.body);
  const next=new Map(records.map(s=>[s.url,s]));
  switch (input?.action) {
    case 'save': {
      const sub=record(input.subscription);
      next.set(sub.url,sub);
      break;
    }
    case 'remove':
      next.delete(subscriptionURL(input.url));
      break;
    default: throw Error('未知订阅操作');
  }
  const subscriptions=[...next.values()], saved=JSON.stringify(subscriptions);
  if (subscriptions.length>maxRecords || encodeURIComponent(saved).replace(/%[A-F\d]{2}/gi,'x').length>65536)
    throw Error('订阅存储已满（最多 100 条或 64 KiB）');
  if (!store.write(saved,key)) throw Error('无法写入代理软件的订阅存储');
  return reply(200,{subscriptions});
}
