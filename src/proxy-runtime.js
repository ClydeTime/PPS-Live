/* Request-script adapters for Surge, Loon, Shadowrocket, Stash and Quantumult X. */
function callbackTransport(isLoon) {
  return ({url,method,headers,body,timeoutMs,binary}) => new Promise((resolve,reject)=>{
    $httpClient[method]({url,headers,body,timeout:isLoon?timeoutMs:timeoutMs/1000,
      'auto-redirect':false,'auto-cookie':false,'binary-mode':binary},(error,res,data)=>{
      if (error || !res) return reject(Error(String(error || 'No upstream response')));
      resolve({status:res.status || res.statusCode,headers:res.headers,body:data,url:res.url});
    });
  });
}

function runHG(app) {
  const qx=app==='Quantumult X';
  const store=qx?{read:key=>$prefs.valueForKey(key),write:(value,key)=>{
    $prefs.setValueForKey(value,key);
    return $prefs.valueForKey(key)===value;
  }}:$persistentStore;
  const send=qx?async ({url,method,headers,body,binary})=>{
    const res=await $task.fetch({url,method:method.toUpperCase(),headers,body,opts:{redirection:false,'auto-cookie':false}});
    return {status:res.statusCode,headers:res.headers,body:binary?res.bodyBytes:res.body,url:res.url};
  }:callbackTransport(app==='Loon');
  return handleHG($request,{app,store,send}).then(response=>{
    if(response.forward)return $done(response.forward);
    if (qx) {
      const reason={200:'OK',206:'Partial Content',304:'Not Modified',416:'Range Not Satisfiable',502:'Bad Gateway',400:'Bad Request',403:'Forbidden',404:'Not Found',405:'Method Not Allowed',413:'Content Too Large'}[response.status];
      if(typeof response.body!=='string'){response.bodyBytes=response.body.buffer.slice(response.body.byteOffset,response.body.byteOffset+response.body.byteLength);delete response.body;}
      return $done({...response,status:`HTTP/1.1 ${response.status} ${reason}`});
    }
    if(response.body instanceof Uint8Array)response.body=new Uint8Array(response.body);
    return $done({response});
  });
}

function detectHost() {
  if (typeof Egern !== 'undefined') return 'Egern';
  if (typeof $task !== 'undefined' && typeof $prefs !== 'undefined') return 'Quantumult X';
  if (typeof $loon !== 'undefined') return 'Loon';
  if (typeof $rocket !== 'undefined') return 'Shadowrocket';
  if (typeof $environment !== 'undefined' && $environment['stash-version']) return 'Stash';
  return 'Surge';
}
runHG(detectHost());
