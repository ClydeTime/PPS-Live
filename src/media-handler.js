/* PPS Live media-only request handler. Generated config is prepended.
   This script serves /media/* only, so playback chunk requests wake a
   ~20 KB script instead of the full page bundle. The main script keeps
   its own /media/ route as a fallback if a proxy misroutes. */
function byteView(value){
  if(value==null)return new Uint8Array(0);
  if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
  if(Object.prototype.toString.call(value)==='[object ArrayBuffer]')return new Uint8Array(value);
  throw Error('代理未返回二进制响应；请更新代理软件与脚本');
}
function checkMediaURL(url){
  if(typeof url!=='string')throw Error('媒体地址无效');
  if(/^http:\/\//i.test(url)){checkURL(url.replace(/^http:/i,'https:'));return url;}
  return checkURL(url);
}
function checkURL(url){
  if(typeof url!=='string'||url.length>8192||/[\s\\]/.test(url))throw Error('Invalid URL');
  const m=/^https:\/\/([a-z0-9.-]+)(?::([0-9]{1,5}))?(?:[/?#]|$)/i.exec(url);
  if(!m||m[2]&&(Number(m[2])<1||Number(m[2])>65535))throw Error('请求地址必须是无账号信息的 HTTPS 公网域名和有效端口');
  const host=m[1].toLowerCase();
  if(!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(host)||/^[\d.]+$/.test(host)||/^(?:0x[\da-f]+|\d+)$/i.test(host.split('.').at(-1))||/(?:^|\.)(localhost|local|test|internal|lan|home|invalid)$/.test(host)||host===HG_CONFIG.host)throw Error('不支持 IP 字面量、内网名称或本地入口：'+host);
  return url;
}
async function handleHG(req,{app,store,send}){
  const rawHeaders=Array.isArray(req.headers)?Object.fromEntries(req.headers.map(h=>[h.field,h.value])):(req.headers||{});
  const headers=Object.fromEntries(Object.entries(rawHeaders).map(([k,v])=>[k.toLowerCase(),v]));
  req={...req,headers};
  function reply(status,body,type='application/json; charset=utf-8',cache='no-store'){
    return {status,headers:{'Content-Type':type,'Cache-Control':cache,'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'},body:typeof body==='string'?body:JSON.stringify(body)};
  }
  const match=/^https:\/\/([^/?#]+)(\/[^?#]*)?(?:[?#].*)?$/i.exec(req.url);
  if(!match||match[1].toLowerCase().replace(/:443$/,'')!==HG_CONFIG.host)return reply(404,{error:'Unknown host'});
  if(!(match[2]||'').startsWith('/media/'))return reply(404,{error:'Not found'});
  const mediaBridge=HGMedia.createMediaBridge({store,send,reply,checkURL:checkMediaURL,byteView,nativeForward:app!=='Quantumult X'});
  return await mediaBridge.serve(req);
}
