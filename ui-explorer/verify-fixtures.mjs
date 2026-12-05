import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const origin=`http://127.0.0.1:${process.env.UI_EXPLORER_PORT||5194}`;
const cli=process.env.AGENT_BROWSER_CLI||path.join(os.homedir(),'AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe');
const interactionsOnly=process.argv.includes('--interactions');
const output=fileURLToPath(new URL('../.local/ui-explorer/evidence/'+(interactionsOnly?'interactions.json':'fixtures.json'),import.meta.url));
const results=[];
function call(...args){let stdout;try{stdout=execFileSync(cli,['--session','xprout-fixtures-verify','--json',...args],{encoding:'utf8',windowsHide:true,timeout:25000,maxBuffer:2000000});}catch(e){if(!e.stdout?.trim())throw e;stdout=e.stdout;}const r=JSON.parse(stdout);if(!r.success)throw Error(r.error);return r.data;}
const ready=`(async()=>{const end=Date.now()+18000;do{if(window.__UI_EXPLORER_ERROR__)throw Error(window.__UI_EXPLORER_ERROR__);if(window.__UI_EXPLORER_READY__&&document.fonts.status==='loaded')return {text:document.body.innerText.length,overflow:document.documentElement.scrollWidth>innerWidth};await new Promise(r=>setTimeout(r,100))}while(Date.now()<end);throw Error('Fixture readiness timeout')})()`;
try{
 const catalog=await(await fetch(origin+'/__ui-explorer/catalog')).json();
 const items=[...catalog.screens,...catalog.components].filter(x=>x.fixture);
 for(const [width,height] of interactionsOnly?[]:[[1440,900],[768,1024],[390,844]]){
  call('set','viewport',String(width),String(height));
  for(const item of items){
   call('open',origin+'/ui-explorer/preview.html?'+(item.kind==='screen'?'scenario='+encodeURIComponent(item.id):'name='+encodeURIComponent(item.name)));
   const state=call('eval',ready).result;assert(state.text>0);
   if(item.id==='menu-list'){
    const menu=call('eval',"({text:document.body.innerText,actions:[...document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.textContent).filter(t=>/add.*(?:order|cart)|view.*order|checkout|your order/i.test(t))})").result;
    assert.match(menu.text,/Harbor/);assert.deepEqual(menu.actions,[],'Read-only menu must not expose order controls');
   }
   results.push({item:item.id,width,...state});
  }
  console.log(`PASS ${items.length} actual fixtures at ${width}px`);
 }
 call('open',origin+'/ui-explorer/preview.html?scenario=admin-orders');call('eval',ready);
 const isolation=call('eval',`(async()=>({statuses:await Promise.all(['POST','PUT','PATCH','DELETE'].map(method=>fetch('/api/orders',{method}).then(r=>r.status))),external:await fetch('https://example.invalid/api/orders').then(r=>r.status),camera:typeof navigator.mediaDevices?.getUserMedia,nfc:typeof window.NDEFReader}))()`).result;
 assert.deepEqual(isolation.statuses,[403,403,403,403]);assert.equal(isolation.external,403);
 console.log('PASS blocked live mutations/external requests');
 call('open',origin+'/ui-explorer/preview.html?name=QuickAddButton');call('eval',ready);
 call('find','role','button','click','--name','Add House tiramisu');
 assert.match(call('eval',"document.querySelector('button[aria-label=\"Add House tiramisu\"]').innerText").result,/1/);
 call('eval',"localStorage.setItem('explorer-isolation-check','fictional')");
 call('open',origin+'/ui-explorer/preview.html?name=QuickAddButton');call('eval',ready);
 assert.equal(call('eval',"localStorage.getItem('explorer-isolation-check')").result,null);
 console.log('PASS real quick-add interaction and fresh per-preview storage');
 call('open',origin+'/ui-explorer/#tokens');
 call('eval',`(async()=>{for(let i=0;i<100;i++){if(document.querySelectorAll('.ux-token').length===${catalog.tokens.length})return true;await new Promise(r=>setTimeout(r,100))}throw Error('Token list not ready')})()`);
 assert.equal(call('eval',"document.querySelectorAll('.ux-token input[type=color]').length").result,catalog.tokens.length);
 console.log(`PASS ${catalog.tokens.length} platform tokens expose native pickers`);
}finally{fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,JSON.stringify({results},null,2)+'\n');try{call('close')}catch{}}
