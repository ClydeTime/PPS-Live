// Minimal getDomain replacement for tough-cookie. The full tldts public
// suffix list added ~139 KB to the proxy script; each plugin already gets
// an isolated cookie jar, so a short list of common multi-label suffixes
// is enough to reject public-suffix cookies for realistic sources.
const MULTI=new Set(['com.cn','net.cn','org.cn','gov.cn','edu.cn','ac.cn','com.hk','org.hk','com.tw','org.tw','net.tw','com.au','net.au','org.au','co.uk','org.uk','me.uk','co.jp','ne.jp','or.jp','co.kr','or.kr','com.br','com.mx','com.sg','com.my','co.in','com.tr','co.nz','co.za','com.ar','com.co','com.pl','com.ru','com.ua','com.vn','com.ph','com.pk','com.bd','com.np','com.kh','com.mm','co.id','co.th','github.io','appspot.com','herokuapp.com','netlify.app','vercel.app','pages.dev','workers.dev','blogspot.com','wordpress.com']);
export function getDomain(host){
  if(!host)return null;
  host=String(host).toLowerCase().replace(/\.$/,'');
  const parts=host.split('.');
  if(parts.length<2||parts.some(p=>!p))return null;
  if(parts.every(p=>/^\d+$/.test(p)))return host;
  if(MULTI.has(parts.slice(-2).join('.')))return parts.length>2?parts.slice(-3).join('.'):null;
  return parts.slice(-2).join('.');
}
export default {getDomain};
