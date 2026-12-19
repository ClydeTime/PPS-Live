import resolveURI from '@jridgewell/resolve-uri';

const origin=url=>/^https?:\/\/[^/]+/i.exec(url)?.[0].toLowerCase();
const lower=headers=>Object.fromEntries(Object.entries(headers||{}).map(([k,v])=>[k.toLowerCase(),String(v)]));
const forbidden=/^(host|connection|content-length|accept-encoding|transfer-encoding|range|if-range|proxy-.*|x-hg-token)$/i;
export function mediaHeaders(defaults={},specific={}){
  const result={...lower(defaults),...lower(specific)};
  for(const k of Object.keys(result)){
    if(forbidden.test(k)||result[k]==='')delete result[k];
    else if(!/^[!#$%&'*+.^_`|~0-9a-z-]+$/i.test(k)||/[\r\n]/.test(result[k]))throw Error('媒体请求头无效');
  }return result;
}
const resourcePath=(id,type,url)=>'/media/'+id+'/'+type+'?url='+encodeURIComponent(url);
export function rewritePlaylist(text,base,id,checkURL){
  text=text.replace(/^\uFEFF/,'').trimStart();
  if(!text.startsWith('#EXTM3U'))throw Error('上游返回的不是 HLS 播放列表');
  if(text.length>2097152)throw Error('HLS 播放列表超过 2 MiB');
  if(/#EXT-X-DEFINE:/.test(text))throw Error('此 HLS 使用变量定义，当前播放器尚不支持');
  let child=false;
  const address=(uri,type)=>resourcePath(id,type,checkURL(resolveURI(uri,base)));
  return text.split(/\r?\n/).map(line=>{
    if(!line)return line;
    if(!line.startsWith('#')){const type=child||/\.m3u8(?:[?#]|$)/i.test(line)?'playlist':'segment';child=false;return address(line.trim(),type);}
    if(line.startsWith('#EXT-X-STREAM-INF:'))child=true;
    const tag=line.split(':')[0];
    const type=/^#EXT-X-(?:SESSION-KEY|KEY)$/.test(tag)?'key':/^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT)$/.test(tag)?'playlist':'segment';
    return line.replace(/URI="([^"]+)"/g,(_,uri)=>'URI="'+address(uri,type)+'"');
  }).join('\n');
}

export function boundedRange(value,limit=2097152){
  if(!value)return 'bytes=0-'+(limit-1);
  const match=/^bytes=(\d*)-(\d*)$/.exec(value);
  if(!match||(!match[1]&&!match[2]))throw Error('不支持此媒体 Range 请求');
  if(!match[1])return 'bytes=-'+Math.min(Number(match[2]),limit);
  const start=Number(match[1]),end=match[2]?Number(match[2]):start+limit-1;
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||end<start)throw Error('媒体 Range 范围无效');
  return 'bytes='+start+'-'+Math.min(end,start+limit-1);
}
export function createMediaBridge({store,send,reply,checkURL,byteView,nativeForward=true}){
  const read=()=>JSON.parse(store.read('hghub.playback')||'[]').filter(r=>r.expires>Date.now());
  const save=rows=>{if(!store.write(JSON.stringify(rows),'hghub.playback'))throw Error('无法保存播放会话');};
  async function probe(input){
    let url=checkURL(input.stream?.url),headers=mediaHeaders({},input.stream?.headers);
    if(url.startsWith('http:')){delete headers.cookie;delete headers.authorization;}
    // HEAD is advisory: some media CDNs reject HEAD but allow GET.
    for(let hop=0;hop<4;hop++){
      let response,timer;
      try{response=await Promise.race([send({url,method:'head',headers,timeoutMs:2500,binary:false}),new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('Probe timeout')),2700))]);}
      catch{return reply(200,{kind:'media'});}
      finally{clearTimeout(timer);}
      const h=lower(response.headers);
      if([301,302,303,307,308].includes(Number(response.status))&&h.location){
        const target=checkURL(resolveURI(h.location,url));
        if(origin(target)!==origin(url)){delete headers.cookie;delete headers.authorization;}
        url=target;continue;
      }
      if(Number(response.status)>=200&&Number(response.status)<300){
        if(/^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i.test(h['content-type']||''))return reply(200,{kind:'page',url});
        if(/mpegurl/i.test(h['content-type']||''))return reply(200,{kind:'media',format:'hls'});
      }
      return reply(200,{kind:'media'});
    }
    return reply(200,{kind:'media'});
  }
  function manage(input){
    if(!/^[a-f0-9]{32}$/.test(input.id||''))throw Error('播放会话 ID 无效');
    const rows=read(),existing=rows.find(r=>r.id===input.id);
    if(input.action==='status')return reply(200,{errorDetail:existing?.error||null});
    if(input.action==='release'){save(rows.filter(r=>r.id!==input.id));return reply(200,{released:true});}
    if(input.action!=='create'||!['hls','progressive'].includes(input.stream?.format))throw Error('播放格式无效');
    const url=checkURL(input.stream.url),headers=mediaHeaders({},input.stream.headers);
    if(JSON.stringify(headers).length>16384)throw Error('媒体请求头超过 16 KiB');
    const record={id:input.id,url,format:input.stream.format,headers,pluginId:String(input.pluginId||''),expires:Date.now()+21600000};
    save([...rows.filter(r=>r.id!==input.id).slice(-3),record]);
    return reply(200,{url:'/media/'+record.id+'/root',id:record.id});
  }
  async function serve(req){
    const match=/\/media\/([a-f0-9]{32})\/(root|playlist|key|segment)(?:\?url=([^#]+))?$/.exec(req.url);
    const record=match&&read().find(r=>r.id===match[1]);
    if(!record)return reply(404,{error:'播放会话已过期，请重新选择分集'});
    if(!['GET','HEAD'].includes(req.method))return reply(405,{error:'媒体仅接受 GET / HEAD'});
    let type=match[2]==='root'?(record.format==='hls'?'playlist':'segment'):match[2];
    let url=checkURL(match[2]==='root'?record.url:decodeURIComponent(match[3]||''));
    const client=lower(req.headers),headers={...record.headers};
    for(const name of ['user-agent','accept','accept-language'])if(!headers[name]&&client[name])headers[name]=client[name];
    if(origin(url)!==origin(record.url)||url.startsWith('http:')){delete headers.cookie;delete headers.authorization;}
    if(client.range&&type==='segment')headers.range=client.range;
    if(client['if-range']&&type==='segment')headers['if-range']=client['if-range'];
    try{
      // Native URL rewriting streams segments/MP4 and preserves Range,
      // HEAD, 206 and 416 without buffering media in JavaScript. Buffering
      // HLS segments through the script was tried for flaky gateways, but
      // Surge on iOS caps script-returned bodies around 1 MB and PPnix
      // segments reach 5.7 MB, so Safari received truncated data. Only
      // echo-only hosts (Quantumult X) buffer, with retries.
      // Ranged segment requests are buffered below instead: the page's
      // hls.js loader fetches segments in sub-1 MB range chunks through
      // the script, because a forwarded XHR would follow cross-origin
      // redirects to gateways without CORS headers and fail.
      if(nativeForward&&type==='segment'&&!client.range&&!headers.cookie&&!headers.authorization){
        // Segments stay same-origin through native forwarding: the page
        // plays HLS via hls.js/MSE, whose XHR would be CORS-blocked by a
        // cross-origin redirect to a gateway, and hls.js retries flaky
        // gateways itself (each retry re-enters here and may land on a
        // different gateway). Segment bodies never pass through the
        // script, so the ~1 MB script-body cap does not apply.
        return {forward:{url,headers:{...headers,Host:/^https?:\/\/([^/]+)/.exec(url)[1]}}};
      }
      // Echo-only hosts cannot change the destination URL. Bound progressive
      // ranges so the script never intentionally fetches a complete movie.
      const partial=type==='segment'&&record.format==='progressive'&&req.method!=='HEAD';
      if(partial)headers.range=boundedRange(client.range);
      let response;const deadline=Date.now()+(type==='segment'?22000:18000);
      const attempts=type==='segment'?3:2;
      for(let attempt=0;;attempt++){
        let attemptURL=url;const attemptHeaders={...headers};
        try{
          for(let hop=0;hop<6;hop++){
            const remaining=deadline-Date.now();if(remaining<1000)throw Error('媒体请求超时');let timer;
            try{response=await Promise.race([send({url:attemptURL,method:type==='segment'?req.method.toLowerCase():'get',headers:attemptHeaders,binary:type!=='playlist',timeoutMs:Math.min(12000,remaining)}),new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('媒体请求超时')),remaining))]);}finally{clearTimeout(timer);}
            response.headers=lower(response.headers);
            if(response.url&&response.url!==attemptURL)throw Error('代理自动跟随了媒体重定向，请更新脚本配置');
            if([301,302,303,307,308].includes(Number(response.status))&&response.headers.location){
              const target=checkURL(resolveURI(response.headers.location,attemptURL));
              if(origin(target)!==origin(attemptURL)){delete attemptHeaders.cookie;delete attemptHeaders.authorization;}
              attemptURL=target;if(hop===5)throw Error('媒体重定向超过 5 次');continue;
            }break;
          }
          const status=Number(response.status);
          if(status>=500&&attempt<attempts-1)continue;
          url=attemptURL;break;
        }catch(e){
          if(attempt>=attempts-1||Date.now()>deadline-1000)throw e;
        }
      }
      const status=Number(response.status);
      if(status===416)return {status,headers:{'Content-Range':response.headers['content-range']||'bytes */*'},body:''};
      if(status<200||status>=300)throw Error('媒体'+(type==='key'?'密钥':type==='playlist'?'播放列表':'分片')+'返回 HTTP '+status);
      if(partial&&(status!==206||!/^bytes \d+-\d+\/(?:\d+|\*)$/.test(response.headers['content-range']||'')))throw Error('此代理的媒体桥需要来源支持 HTTP Range；上游未返回有效的 206 响应');
      if(type==='playlist'){
        if(typeof response.body!=='string')throw Error('播放列表不是文本');
        const body=rewritePlaylist(response.body,url,record.id,checkURL);
        // VOD playlists are immutable within a session; live ones (no
        // ENDLIST) must never be cached or playback stalls on refresh.
        const cache=/#EXT-X-ENDLIST/.test(body)?'private, max-age=600':'no-store';
        return reply(200,req.method==='HEAD'?'':body,'application/vnd.apple.mpegurl',cache);
      }
      let bytes=byteView(response.body);
      if(bytes.length>8388608)throw Error('单个缓冲媒体资源超过 8 MiB');
      if(partial&&bytes.length>2097152)throw Error('上游忽略了媒体分段大小限制');
      if(type==='key'){
        // AES-128 keys are 16 bytes. PPnix returns a 32-character hex-looking
        // text whose first 16 characters (ASCII bytes) are the key — verified
        // by decrypting a segment: hex-decoding the text yields garbage.
        // A 32-byte body can never be a valid AES-128 key as-is, so truncate
        // it instead of depending on the plugin id or exact key URL.
        if(bytes.length===32)bytes=bytes.slice(0,16);
        if(bytes.length!==16)throw Error('媒体密钥长度异常：'+bytes.length+' 字节');
      }
      // Some gateways ignore Range and return the whole segment (PPnix
      // IPFS: 2.9 MB for a 448 KB chunk request). Slice the requested
      // range here so the script response stays under the ~1 MB cap.
      let outStatus=status,contentRange=response.headers['content-range'];
      const rangeMatch=type==='segment'&&status===200&&/^bytes=(\d+)-(\d*)$/.exec(client.range||'');
      if(rangeMatch){
        const start=Number(rangeMatch[1]),end=rangeMatch[2]?Math.min(Number(rangeMatch[2]),bytes.length-1):bytes.length-1;
        if(start>=bytes.length)return {status:416,headers:{'Content-Range':'bytes */'+bytes.length},body:''};
        contentRange='bytes '+start+'-'+end+'/'+bytes.length;
        bytes=bytes.slice(start,end+1);outStatus=206;
      }
      const upstreamType=response.headers['content-type']||'application/octet-stream';
      // Keys are stable for the session; segment chunks are immutable
      // bytes, so seek-back and hls.js retries hit the browser cache
      // instead of waking the proxy script again.
      const cache=type==='key'?'private, max-age=3600':type==='segment'?'private, max-age=600':'no-store';
      const out=reply(outStatus,'',type==='segment'&&record.format==='hls'&&/octet-stream/i.test(upstreamType)?'video/mp2t':upstreamType,cache);
      if(contentRange)out.headers['content-range']=contentRange;
      if(response.headers['accept-ranges'])out.headers['accept-ranges']=response.headers['accept-ranges'];
      if(req.method==='HEAD'&&/^\d+$/.test(response.headers['content-length']||''))out.headers['content-length']=response.headers['content-length'];
      out.body=req.method==='HEAD'?'':bytes;return out;
    }catch(e){
      const rows=read(),current=rows.find(r=>r.id===record.id);
      if(current){current.error={stage:type,message:e.message};save(rows);}
      return reply(502,{error:e.message});
    }
  }
  return {manage,serve,probe};
}
