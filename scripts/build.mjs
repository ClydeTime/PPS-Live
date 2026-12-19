import {build,transform} from 'esbuild';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {minify} from 'terser';
import {randomBytes} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('..',import.meta.url)));
const args=process.argv.slice(2),get=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const host=get('--host','pps.com'),base=get('--base-url',host==='pps.com'?'https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/dist':'');
// Allow underscores in the first label of the local proxy hostname only.
if(!/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host))throw Error('Invalid --host');
if(base && !/^https?:\/\//.test(base))throw Error('--base-url must be HTTP(S)');
const {version}=JSON.parse(await readFile('package.json','utf8'));
const config={host,version,build:randomBytes(6).toString('hex'),token:randomBytes(24).toString('hex')};
const assets={},minAssets={};
let dependencyNotices='';const bundledPackages=new Set();
const formatJS=async(code,module=true)=>(await minify(code,{module,compress:false,mangle:false,format:{beautify:true,indent_level:2,comments:'all'}})).code.replace(/[ \t]+$/gm,'')+'\n';
const shrinkJS=async(code,module=true)=>(await minify(code,{module,ecma:2020,compress:{passes:2},mangle:true,format:{comments:false,inline_script:true}})).code+'\n';
for(const [file,type] of [['index.html','text/html'],['style.css','text/css'],['theme.js','text/javascript'],['app.js','text/javascript'],['worker.js','text/javascript'],['demo.js','text/javascript']]){
  let body=(await readFile('src/'+file,'utf8')).replace(/\r\n/g,'\n');
  if(file==='worker.js'||file==='app.js'){
    const bundled=await build({entryPoints:['src/'+file],bundle:true,write:false,metafile:true,format:'esm',platform:'browser',target:'es2020',legalComments:'inline',alias:{tldts:resolve('src/shims/tldts.js')}});
    body=bundled.outputFiles[0].text;
    for(const path of Object.keys(bundled.metafile.inputs)){
      const root=path.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];if(root)bundledPackages.add(root);
    }
  }
  if(file==='app.js')body=body.replace('__HG_TOKEN__',JSON.stringify(config.token)).replace('__HG_BUILD__',JSON.stringify(config.build));
  if(file==='index.html')body=body.replaceAll('__HG_BUILD__',config.build);
  const js=file.endsWith('.js');
  assets['/'+file]={body:js?await formatJS(body):body,type:type+'; charset=utf-8'};
  minAssets['/'+file]={body:js?await shrinkJS(body):file==='style.css'?(await transform(body,{loader:'css',minify:true})).code:file==='index.html'?body.replace(/>\s+</g,'><').replace(/\n\s*/g,'\n').trim():body,type:type+'; charset=utf-8'};
}
assets['/icon.png']=minAssets['/icon.png']={body:(await readFile('src/icon.png')).toString('base64'),type:'image/png',encoding:'base64'};
const mediaBundle=await build({entryPoints:['src/media-bridge.js'],bundle:true,write:false,metafile:true,format:'iife',globalName:'HGMedia',platform:'browser',target:'es2020',legalComments:'inline'});
for(const path of Object.keys(mediaBundle.metafile.inputs)){const root=path.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];if(root)bundledPackages.add(root);}
const notices=[];
for(const path of [...bundledPackages].sort()){
  const pkg=JSON.parse(await readFile(path+'/package.json','utf8'));
  let license;for(const file of ['LICENSE','LICENSE.md','LICENSE.txt']){try{license=await readFile(path+'/'+file,'utf8');break;}catch(e){if(e.code!=='ENOENT')throw e;}}
  if(!license)throw Error('Missing bundled dependency license: '+pkg.name);
  notices.push(`${pkg.name} ${pkg.version}\n${license.trim().replace(/\r\n/g,'\n').replace(/[ \t]+$/gm,'')}`);
}
dependencyNotices=notices.join('\n\n-----\n\n')+'\n';
await writeFile('docs/THIRD-PARTY-NOTICES.txt',dependencyNotices);
// Template strings keep embedded source readable without eval or runtime decoding.
const literal=text=>'`'+text.replace(/\\/g,'\\\\').replace(/`/g,'\\`').replace(/\$\{/g,'\\${')+'`';
const assetSource='{\n'+Object.entries(assets).map(([path,{type,body,encoding}])=>'  '+JSON.stringify(path)+': {\n    type: '+JSON.stringify(type)+',\n'+(encoding?'    encoding: '+JSON.stringify(encoding)+',\n':'')+'    body: '+literal(body)+'\n  }').join(',\n')+'\n}';
const banner='/*! PPS Live — evolved from https://github.com/Minireel/HGhub; see README.md and docs/HGhub-LICENSE.txt. */\n'+'/*! Bundled dependency licenses:\n'+dependencyNotices.replace(/\*\//g,'* /')+'*/\n';
const configLine='const HG_CONFIG='+JSON.stringify(config)+';\n';
const alias='\nHG_ASSETS["/"] = HG_ASSETS["/index.html"];\n';
const bridge=mediaBundle.outputFiles[0].text+'\n'+await readFile('src/bridge.js','utf8');
const runtime=await readFile('src/proxy-runtime.js','utf8');
const minName=file=>file.replace(/\.js$/,'.min.js'),artifacts={};
await mkdir('dist',{recursive:true});
{
  const file='pps.js',adapter=runtime,module=false;
  const readable=banner+'// Generated by scripts/build.mjs; edit src/, not this file.\n'+configLine+'const HG_ASSETS='+assetSource+';'+alias+await formatJS(bridge+'\n'+adapter,module);
  const compact='/*! PPS Live — evolved from Minireel/HGhub; licenses in docs/THIRD-PARTY-NOTICES.txt */\n'+await shrinkJS(configLine+'const HG_ASSETS='+JSON.stringify(minAssets)+';'+alias+bridge+'\n'+adapter,module);
  await writeFile('dist/'+file,readable);
  await writeFile('dist/'+minName(file),compact);
  artifacts[file]={sourceBytes:Buffer.byteLength(readable),minFile:minName(file),minBytes:Buffer.byteLength(compact)};
}
{
  // Media-only script: playback chunk/key/playlist requests wake this
  // instead of parsing the full page bundle on every request.
  const file='pps-media.js',mediaHandler=await readFile('src/media-handler.js','utf8');
  const readable=banner+'// Generated by scripts/build.mjs; edit src/, not this file.\n'+configLine+await formatJS(mediaBundle.outputFiles[0].text+'\n'+mediaHandler+'\n'+runtime,false);
  const compact='/*! PPS Live media — evolved from Minireel/HGhub; licenses in docs/THIRD-PARTY-NOTICES.txt */\n'+await shrinkJS(configLine+mediaBundle.outputFiles[0].text+'\n'+mediaHandler+'\n'+runtime,false);
  await writeFile('dist/'+file,readable);
  await writeFile('dist/'+minName(file),compact);
  artifacts[file]={sourceBytes:Buffer.byteLength(readable),minFile:minName(file),minBytes:Buffer.byteLength(compact)};
}
const remote=file=>base?base.replace(/\/$/,'')+'/'+file:file;
const hostPattern='^https://'+host.replace(/\./g,'\\.')+'(?::443)?';
// Mutually exclusive patterns: media requests never match the main script
// and vice versa, so multi-script priority semantics cannot double-run.
const mediaPattern=hostPattern+'/media/';
const pattern=hostPattern+'/(?!media/)';
const name='PPS Live',desc=`访问 https://${host}，导入内容源，浏览、搜索与播放自己的片库。`;
const author='MartinsKing（@ClydeTime）',homepage='https://github.com/ClydeTime/PPS-Live';
const icon='https://raw.githubusercontent.com/ClydeTime/PPS-Live/main/src/icon.png';
const moduleInfo=`#!name=${name}\n#!desc=${desc}\n#!author=${author}\n#!homepage=${homepage}\n#!icon=${icon}\n#!category=MK`;
const q=JSON.stringify;
await writeFile('dist/PPS.sgmodule',`${moduleInfo}\n\n[Rule]\nDOMAIN,${host},DIRECT\n\n[Script]\npps = type=http-request, pattern=${pattern}, requires-body=true, binary-body-mode=true, max-size=8388608, timeout=25, script-path=${remote('pps.min.js')}\npps-media = type=http-request, pattern=${mediaPattern}, binary-body-mode=true, max-size=8388608, timeout=25, script-path=${remote('pps-media.min.js')}\n\n[MITM]\nhostname = %APPEND% ${host}\n`);
await writeFile('dist/PPS.plugin',`${moduleInfo.replace('#!category=MK','#!tag=MK')}\n\n[Rule]\nDOMAIN,${host},DIRECT\n\n[Script]\nhttp-request ${pattern} script-path=${remote('pps.min.js')}, requires-body=true, binary-body-mode=true, timeout=25, tag=PPS Live\nhttp-request ${mediaPattern} script-path=${remote('pps-media.min.js')}, binary-body-mode=true, timeout=25, tag=PPS Media\n\n[Mitm]\nhostname = ${host}\n`);
await writeFile('dist/PPS.shadowrocket.sgmodule',`${moduleInfo}\n\n[Rule]\nDOMAIN,${host},DIRECT\n\n[Script]\npps = type=http-request, pattern=${pattern}, requires-body=1, binary-body-mode=1, max-size=8388608, timeout=25, script-path=${remote('pps.min.js')}\npps-media = type=http-request, pattern=${mediaPattern}, binary-body-mode=1, max-size=8388608, timeout=25, script-path=${remote('pps-media.min.js')}\n\n[MITM]\nhostname = %APPEND% ${host}\n`);
await writeFile('dist/PPS.snippet',`# ${name}\n# ${desc}\n# Author: ${author}\n# Homepage: ${homepage}\n# Icon: ${icon}\n# Category: MK\n# Quantumult X rewrites cannot carry filter rules; also add dist/PPS.list as a filter resource.\nhostname = ${host}\n${pattern} url script-analyze-echo-response ${remote('pps.min.js')}\n${mediaPattern} url script-analyze-echo-response ${remote('pps-media.min.js')}\n`);
await writeFile('dist/PPS.list',`# ${name}\n# Quantumult X filter resource: add under 分流 → 添加远程资源.\nhost, ${host}, direct\n`);
await writeFile('dist/PPS.stoverride',`name: ${q(name)}\ndesc: ${q(desc)}\nicon: ${q(icon)}\nauthor: ${q(author)}\nhomepage: ${q(homepage)}\ncategory: MK\nversion: ${q(version)}\nopenUrl: ${q('https://'+host)}\nrules:\n  - DOMAIN,${host},DIRECT\nhttp:\n  force-http-engine:\n    - ${q(host+':443')}\n  mitm:\n    - ${q(host)}\n  script:\n    - name: pps-live\n      match: ${q(pattern)}\n      type: request\n      require-body: true\n      max-size: 8388608\n      timeout: 25\n    - name: pps-media\n      match: ${q(mediaPattern)}\n      type: request\n      max-size: 8388608\n      timeout: 25\nscript-providers:\n  pps-live:\n    url: ${q(remote('pps.min.js'))}\n    interval: 86400\n  pps-media:\n    url: ${q(remote('pps-media.min.js'))}\n    interval: 86400\n`);
await writeFile('dist/PPS.egern.yaml',`name: ${q(name)}\ndescription: ${q(desc)}\nicon: ${q(icon)}\nauthor: ${q(author)}\nhomepage: ${q(homepage)}\nopen_url: ${q("https://"+host)}\n# Category: MK\nrules:\n  - domain:\n      match: ${q(host)}\n      policy: DIRECT\nmitm:\n  hostnames:\n    - ${q(host)}\nscriptings:\n  - http_request:\n      name: pps-live\n      match: ${q(pattern)}\n      script_url: ${q(remote('pps.min.js'))}\n      body_required: true\n      max_size: 8388608\n      timeout: 25\n  - http_request:\n      name: pps-media\n      match: ${q(mediaPattern)}\n      script_url: ${q(remote('pps-media.min.js'))}\n      max_size: 8388608\n      timeout: 25\n`);
await writeFile('dist/build-info.json',JSON.stringify({version,build:config.build,host,remoteScripts:!!base,scriptBytes:artifacts['pps.js'].minBytes,artifacts},null,2));
console.log(`Built six proxy configurations in ${resolve('dist')} for https://${host}. ${base?'Remote script URLs configured.':'Local script references.'}`);
