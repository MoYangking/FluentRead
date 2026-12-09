#!/usr/bin/env node
'use strict';
// Production unpacked extension, temporary Chromium profile, actual settings controls
// and trusted pointer input. Translation and dictionary transport are deterministic fixtures.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {chromium}=require(path.join(process.env.FLUENTREAD_PLAYWRIGHT_ROOT,'playwright'));
const {readConfig}=require('../run-full-page-translation-test.cjs');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'fr-immersion-'));
const extensionDir=path.resolve('.output/chrome-mv3');
const server=http.createServer((_req,res)=>{
    res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
    res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>Immersion fixture</title><style>body{font:24px/1.5 Arial,sans-serif;padding:60px}p{margin:30px 0}</style></head><body><main><p id="translated">科技发展持续进步</p><p id="native">Architecture</p><input id="editable" value="Privateword"></main></body></html>');
});
async function main(){
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    let context;
    try{
        context=await chromium.launchPersistentContext(profile,{channel:'chromium',headless:true,viewport:{width:1280,height:900},
            args:['--no-sandbox','--disable-extensions-except='+extensionDir,'--load-extension='+extensionDir]});
        const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:30000});
        const id=new URL(worker.url()).host;
        await readConfig(context,60000,{on:true,englishImmersionEnabled:false,englishImmersionHoverEnabled:true,
            englishImmersionUseFreeTranslation:false,service:'microsoft',selectionDictionarySource:'free-dictionary',autoTranslate:false,
            disableFloatingBall:true,enableAIContext:false,englishImmersionRatio:100,englishImmersionHoverDelay:300});
        await worker.evaluate(()=>{
            const fetchNative=globalThis.fetch.bind(globalThis);
            globalThis.__frImmersionFixture={translated:0,lookups:[]};
            globalThis.fetch=async(input,init)=>{
                const url=new URL(typeof input==='string'||input instanceof URL?String(input):input.url,location.href);
                if(url.hostname==='edge.microsoft.com'&&url.pathname==='/translate/translatetext'){
                    const raw=typeof init?.body==='string'?init.body:input instanceof Request?await input.clone().text():'[]';
                    const payload=JSON.parse(raw);
                    globalThis.__frImmersionFixture.translated++;
                    // Keep any structural delimiters from the native plain/rich translation protocol.
                    return new Response(JSON.stringify(payload.map(item=>{
                        const source=typeof item==='string'?item:String(item.Text||item.text||'');
                        return {translations:[{text:source.replace(/\p{Script=Han}+/gu,'Development')}]};
                    })),{status:200,headers:{'content-type':'application/json'}});
                }
                if(url.hostname==='api.dictionaryapi.dev'){
                    const word=decodeURIComponent(url.pathname.split('/').pop());
                    globalThis.__frImmersionFixture.lookups.push(word);
                    return new Response(JSON.stringify([{word,phonetic:'/fixture/',meanings:[{partOfSpeech:'noun',definitions:[{definition:'测试中文释义'}]}]}]),{status:200,headers:{'content-type':'application/json'}});
                }
                if(/^https?:$/u.test(url.protocol)&&!['127.0.0.1','localhost'].includes(url.hostname))return new Response('',{status:503});
                return fetchNative(input,init);
            };
        });
        const options=await context.newPage();
        await options.goto('chrome-extension://'+id+'/options.html?learningTab=immersion#settings-vocabulary',{waitUntil:'domcontentloaded'});
        const toggle=options.getByLabel('自动英语沉浸模式',{exact:true});
        await toggle.waitFor({timeout:45000});
        await toggle.check();
        await options.getByText('设置已保存',{exact:true}).waitFor({timeout:30000});
        assert.equal(await toggle.isChecked(),true);
        await options.reload({waitUntil:'domcontentloaded'});
        await toggle.waitFor({timeout:45000});
        await options.waitForFunction(()=>document.querySelector('.fr-immersion-panel input[type=checkbox]')?.checked===true,{},{timeout:30000});
        const config=await options.evaluate(async()=>{
            const reply=await chrome.runtime.sendMessage({type:'configStorageRead',key:'local:config'});
            if(!reply?.success)throw new Error(reply?.error||'config read failed');
            return typeof reply.value==='string'?JSON.parse(reply.value):reply.value;
        });
        assert.equal(config.englishImmersionEnabled,true);
        assert.equal(config.englishImmersionHoverEnabled,true);
        console.log('PASS: actual options UI saved through background and survived reload');
        const page=await context.newPage();
        const errors=[];
        page.on('pageerror',error=>errors.push(String(error)));
        await page.goto('http://127.0.0.1:'+server.address().port+'/',{waitUntil:'domcontentloaded'});
        await page.bringToFront();
        const translated=page.locator('#translated .fluent-read-single-slot[lang=en]');
        await translated.waitFor({timeout:60000});
        assert.match(await translated.getAttribute('aria-label'),/Development/i);
        // DOM protocol pierces CLOSED roots for assertions only; user interaction is real pointer input.
        const cdp=await context.newCDPSession(page);
        async function readClosedTooltip(){
            const {root}=await cdp.send('DOM.getDocument',{depth:-1,pierce:true});
            function find(node){
                const attrs=node.attributes||[];
                for(let i=0;i<attrs.length;i+=2)if(attrs[i]==='id'&&attrs[i+1]==='fluent-read-immersion-hover')return node;
                for(const child of [...(node.children||[]),...(node.shadowRoots||[])]){const match=find(child);if(match)return match;}
            }
            function collect(node){return (node.nodeType===3?node.nodeValue:'')+(node.children||[]).map(collect).join('')+(node.shadowRoots||[]).map(collect).join('');}
            const host=find(root);
            return host?collect(host):'';
        }
        async function hover(locator,word){
            await page.mouse.move(1,1);
            const box=await locator.boundingBox();assert.ok(box&&box.width&&box.height);
            await page.mouse.move(box.x+Math.min(12,box.width/2),box.y+box.height/2,{steps:4});
            const deadline=Date.now()+20000;let last='';
            while(Date.now()<deadline){
                const visible=await page.locator('#fluent-read-immersion-hover').isVisible();
                if(visible){last=await readClosedTooltip();if(last.toLowerCase().includes(word)&&last.includes('测试中文释义'))break;}
                await new Promise(resolve=>setTimeout(resolve,100));
            }
            assert.ok(last.toLowerCase().includes(word)&&last.includes('测试中文释义'),word+' tooltip: '+last.slice(-250));
            await page.mouse.move(1,1);
            await page.waitForFunction(()=>{const el=document.querySelector('#fluent-read-immersion-hover');return !el||getComputedStyle(el).display==='none';});
            console.log('PASS: '+word+' real hover shows Chinese, then hides');
        }
        await hover(translated,'development');
        await hover(page.locator('#native'),'architecture');
        const fixture=await worker.evaluate(()=>globalThis.__frImmersionFixture);
        assert.ok(fixture.translated>0,'real translation request');
        assert.ok(fixture.lookups.includes('development')&&fixture.lookups.includes('architecture'),JSON.stringify(fixture));
        assert.deepEqual(errors,[]);
        console.log('PASS: translated closed-shadow text, native English text, real dictionary message route and no page errors');
        await cdp.detach();
    }finally{
        await context?.close();
        await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
        fs.rmSync(profile,{recursive:true,force:true});
    }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
