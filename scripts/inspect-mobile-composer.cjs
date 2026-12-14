'use strict';
// Runs the actual mobile production bundle at phone width in isolated Electron.
// The injected test seam exists only in a temporary build, never in the APK.
const assert = require('node:assert/strict'), fs = require('node:fs'), os = require('node:os'), path = require('node:path'), http = require('node:http');
const { app, BrowserWindow } = require('electron');
const root = path.resolve(__dirname, '..'), temp = fs.mkdtempSync(path.join(os.tmpdir(),'imagine-mobile-ui-'));
app.setPath('userData',path.join(temp,'profile'));
const delay = ms=>new Promise(r=>setTimeout(r,ms));
let window,server; const checks=[];
app.whenReady().then(async()=>{
  const { build } = await import('vite');
  await build({configFile:path.join(root,'mobile/vite.config.mjs'),logLevel:'error',build:{outDir:path.join(temp,'www')},plugins:[{
    name:'test-mobile-seam',transform(source,id){if(id===path.join(root,'src/mobile/app.js'))return source+`\nwindow.T={repo,agent,actions,navigate,render,updateConversation,onAgent,providerForm,appearance,md,loadProviders,refreshUsage,get route(){return route},get book(){return book}};`;}
  }]});
  server=http.createServer((req,res)=>{
    const file=path.join(temp,'www',new URL(req.url,'http://localhost').pathname==='/'?'index.html':new URL(req.url,'http://localhost').pathname);
    const types={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
    if(!file.startsWith(path.join(temp,'www')+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',types[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);
  });await new Promise(r=>server.listen(0,'127.0.0.1',r));
  window=new BrowserWindow({show:false,width:390,height:844,webPreferences:{sandbox:true,contextIsolation:true,backgroundThrottling:false}});
  const errors=[];window.webContents.on('console-message',e=>{if(e.level==='error'){errors.push(e.message);console.error(e.message);}});
  const js=code=>window.webContents.executeJavaScript(code.includes("await ") ? `(async()=>{${code}})().catch(e=>{console.error(e.stack);throw e})` : code).catch(e=>{throw new Error(e.message+' in '+code.slice(0,160));});
  const until=async condition=>{for(let i=0;i<150;i++){if(await js(condition))return;await delay(20);}throw new Error('Timed out: '+condition);};
  const out=path.resolve(root,process.env.IMAGINE_MOBILE_UI_OUT || 'spec/validation/android-composer-alignment');fs.mkdirSync(out,{recursive:true});
  const screenshot=async name=>{await delay(240);fs.writeFileSync(path.join(out,name),(await window.webContents.capturePage()).toPNG());};
  await window.loadURL(`http://127.0.0.1:${server.address().port}/`);await until('!!window.T && !!document.querySelector("[data-action=new-book]")');
  await js(`window.id=await T.repo.create({title:'输入区布局检查'});window.session=(await T.repo.get('novels',id)).activeSessionId;await T.repo.set('providers','p',{id:'p',name:'DeepSeek V4.1 Flash',model:'test',baseUrl:'https://example.com',protocol:'openai',maxTokens:1024,contextTokens:512000});await T.loadProviders();T.appearance.update({theme:'light'});await T.navigate({page:'work',bookId:id,sessionId:session,tab:'chat'});document.querySelector('#prompt').value='让陌生人的身份再晚一点揭晓';document.querySelector('#prompt').dispatchEvent(new Event('input'));await T.refreshUsage();`);
  const measurements=[];
  for (const width of [390,320]) {
    window.setSize(width,844);await delay(100);
    measurements.push(await js(`(()=>{const info=s=>{const n=document.querySelector(s),r=n.getBoundingClientRect(),c=getComputedStyle(n);return {selector:s,top:r.top,bottom:r.bottom,height:r.height,padding:c.padding,lineHeight:c.lineHeight,alignItems:c.alignItems}};const label=(document.querySelector('#model-label .compose-choice-label') || document.querySelector('#model-label > span')),range=document.createRange();range.selectNodeContents(label);const text=range.getBoundingClientRect(),box=document.querySelector('.composer-box').getBoundingClientRect();return {width:innerWidth,elements:['.compose','.composer-box','#prompt','.compose-tools','#model-label','#context-usage','#send'].map(info),modelText:{top:text.top,bottom:text.bottom},modelToBorder:box.bottom-text.bottom}})()`));
    await screenshot('composer-'+width+'.png');
    const clip=await js(`(()=>{const r=document.querySelector('.compose').getBoundingClientRect();const y=Math.floor(r.top)-8;return {x:0,y,width:innerWidth,height:innerHeight-y}})()`);
    fs.writeFileSync(path.join(out,'composer-detail-'+width+'.png'),(await window.webContents.capturePage(clip)).toPNG());
  }
  fs.writeFileSync(path.join(out,'measurements.json'),JSON.stringify(measurements,null,2)+'\n');
  console.log(JSON.stringify(measurements,null,2));
}).catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{window?.destroy();server?.close();app.exit(process.exitCode||0);});
