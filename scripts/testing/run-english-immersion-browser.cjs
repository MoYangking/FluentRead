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
    res.end("<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>Immersion fixture</title><style>body{font:24px/1.5 Arial,sans-serif;padding:32px}p{margin:12px 0}button,input{font:24px Arial,sans-serif}section{margin:18px 0}#long{white-space:nowrap;overflow:hidden;width:550px}#nocaret{user-select:none}#passthrough span{pointer-events:none}#dynamic{display:inline-block}</style></head><body><main><p id=\"translated\">科技发展持续进步</p><p id=\"native\">Architecture</p><p id=\"dedup\">反复坚持练习</p><nav><button id=\"menu\" style=\"user-select:none\">系统设置</button> <a id=\"link\" href=\"#fixture\" style=\"user-select:none\">服务管理</a> <input id=\"value-button\" type=\"button\" value=\"提交申请\"></nav><p id=\"nocaret\" translate=\"no\">Navigation</p><p id=\"passthrough\" translate=\"no\"><span>Accessibility</span></p><p id=\"aria-visible\" aria-hidden=\"true\" translate=\"no\">Visibility</p><p id=\"mixed\" translate=\"no\">中文Development进展</p><p id=\"fallback\" translate=\"no\">Resilience</p><div id=\"shadow-host\" translate=\"no\"></div><div id=\"slotted-host\" translate=\"no\"><span id=\"slotted\">Collaboration</span></div><p id=\"long\" translate=\"no\"></p><p id=\"dynamic\" translate=\"no\">Innovation</p><p id=\"selection-source\" translate=\"no\">Reference selection</p><input id=\"editable\" value=\"Privateword\"><input id=\"password\" type=\"password\" value=\"Secretword\"></main><script>document.querySelector(\"#shadow-host\").attachShadow({mode:\"open\"}).innerHTML=\"<span id=shadow-word style=user-select:none>Interface</span>\";document.querySelector(\"#slotted-host\").attachShadow({mode:\"open\"}).innerHTML=\"<slot></slot>\";document.querySelector(\"#long\").textContent=\"Knowledge \"+\"remaining text \".repeat(3000);document.querySelector(\"#nocaret\").addEventListener(\"pointermove\",e=>e.stopPropagation());</script></body></html>");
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
                        const mapping={'科技发展持续进步':'Development','反复坚持练习':'Perseverance perseverance perseverance','系统设置':'Configuration','服务管理':'Management','提交申请':'Submit application'};
                        let translated=source;
                        for(const [original,value] of Object.entries(mapping))translated=translated.replaceAll(original,value);
                        translated=translated.replace(/\p{Script=Han}+/gu,'Development');
                        if(/^(resilience|fixture English gloss)$/iu.test(source.trim()))translated='测试中文释义';
                        return {translations:[{text:translated}]};
                    })),{status:200,headers:{'content-type':'application/json'}});
                }
                if(url.hostname==='api.dictionaryapi.dev'){
                    const word=decodeURIComponent(url.pathname.split('/').pop());
                    globalThis.__frImmersionFixture.lookups.push(word);
                    return new Response(JSON.stringify([{word,phonetic:'/fixture/',meanings:[{partOfSpeech:'noun',definitions:[{definition:word==='resilience'?'fixture English gloss':'测试中文释义'}]}]}]),{status:200,headers:{'content-type':'application/json'}});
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
        async function expectTooltip(word){
            const deadline=Date.now()+20000;let last='';
            while(Date.now()<deadline){
                const visible=await page.locator('#fluent-read-immersion-hover').isVisible();
                if(visible){last=await readClosedTooltip();if(last.toLowerCase().includes(word)&&last.includes('测试中文释义'))break;}
                await new Promise(resolve=>setTimeout(resolve,100));
            }
            assert.ok(last.toLowerCase().includes(word)&&last.includes('测试中文释义'),word+' tooltip: '+last.slice(-250));
        }
        async function hover(locator,word,position){
            await page.mouse.move(1,1);
            await locator.scrollIntoViewIfNeeded();
            const box=await locator.boundingBox();assert.ok(box&&box.width&&box.height);
            const point=position?await position(locator,box):{x:box.x+Math.min(12,box.width/2),y:box.y+box.height/2};
            await page.mouse.move(point.x,point.y,{steps:4});
            await expectTooltip(word);
            await page.mouse.move(1,1);
            await page.waitForFunction(()=>{const el=document.querySelector('#fluent-read-immersion-hover');return !el||getComputedStyle(el).display==='none';});
            console.log('PASS: '+word+' real hover shows Chinese, then hides');
        }
        await hover(translated,'development');
        await hover(page.locator('#native'),'architecture');
        await page.waitForFunction(()=>document.querySelector('#menu')?.textContent?.includes('Configuration'),{},{timeout:60000});
        await hover(page.locator('#menu'),'configuration',async(locator)=>locator.evaluate(el=>{const r=document.createRange();r.selectNodeContents(el);const b=r.getBoundingClientRect();return{x:b.left+10,y:b.top+b.height/2};}));
        await page.waitForFunction(()=>document.querySelector('#link')?.textContent?.includes('Management'),{},{timeout:60000});
        await hover(page.locator('#link'),'management');
        await page.waitForFunction(()=>document.querySelector('#value-button')?.value==='Submit application',{},{timeout:60000});
        await hover(page.locator('#value-button'),'submit',async(locator)=>locator.evaluate(el=>{const b=el.getBoundingClientRect();const ctx=document.createElement('canvas').getContext('2d');ctx.font=getComputedStyle(el).font;return{x:b.left+(b.width-ctx.measureText(el.value).width)/2+10,y:b.top+b.height/2};}));
        await hover(page.locator('#value-button'),'application',async(locator)=>locator.evaluate(el=>{const b=el.getBoundingClientRect();const ctx=document.createElement('canvas').getContext('2d');ctx.font=getComputedStyle(el).font;return{x:b.left+(b.width-ctx.measureText(el.value).width)/2+ctx.measureText('Submit ').width+10,y:b.top+b.height/2};}));
        await hover(page.locator('#nocaret'),'navigation');
        await hover(page.locator('#passthrough'),'accessibility');
        await hover(page.locator('#aria-visible'),'visibility');
        await hover(page.locator('#mixed'),'development',async(locator)=>locator.evaluate(el=>{const r=document.createRange();r.setStart(el.firstChild,2);r.setEnd(el.firstChild,13);const b=r.getBoundingClientRect();return{x:b.left+8,y:b.top+b.height/2};}));
        await hover(page.locator('#fallback'),'resilience');
        await hover(page.locator('#shadow-word'),'interface');
        await hover(page.locator('#slotted'),'collaboration');
        await hover(page.locator('#long'),'knowledge');
        await page.evaluate(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('#selection-source'));const sel=window.getSelection();sel.removeAllRanges();sel.addRange(r);});
        await hover(page.locator('#native'),'architecture');
        await page.evaluate(()=>window.getSelection().removeAllRanges());
        const dynamic=page.locator('#dynamic');
        await dynamic.scrollIntoViewIfNeeded();
        const db=await dynamic.boundingBox();
        await page.mouse.move(db.x+10,db.y+db.height/2,{steps:4});
        await expectTooltip('innovation');
        await dynamic.evaluate(el=>{el.textContent='Discovery';});
        await expectTooltip('discovery');
        await page.mouse.move(1,1);
        console.log('PASS: stationary pointer follows dynamic word replacement');
        for(const id of ['editable','password']){
            const input=page.locator('#'+id);
            await input.scrollIntoViewIfNeeded();
            const rect=await input.boundingBox();
            await page.mouse.move(rect.x+18,rect.y+rect.height/2,{steps:3});
            await page.waitForTimeout(550);
            assert.equal(await page.locator('#fluent-read-immersion-hover').isVisible(),false,id+' must not reveal user data');
        }
        const fixture=await worker.evaluate(()=>globalThis.__frImmersionFixture);
        assert.ok(fixture.translated>0,'real translation request');
        assert.ok(fixture.lookups.includes('development')&&fixture.lookups.includes('architecture')&&fixture.lookups.includes('application')&&fixture.lookups.includes('discovery'),JSON.stringify(fixture));
        assert.ok(!fixture.lookups.includes('privateword')&&!fixture.lookups.includes('secretword'),JSON.stringify(fixture));
        assert.deepEqual(errors,[]);
        console.log('PASS: translated closed-shadow text, native English text, real dictionary message route and no page errors');
        await cdp.detach();

        // Read real persisted counts through the trusted options-page background API.
        async function readSeen(word){
            return options.evaluate(async term=>{
                const reply=await chrome.runtime.sendMessage({type:'fluentReadEnglishImmersion',action:'summary',options:{search:term,limit:10}});
                if(!reply?.success)throw new Error(reply?.error||'statistics read failed');
                return reply.data.words.find(row=>row.word===term)?.seen||0;
            },word);
        }
        async function awaitSeen(word,count){
            const deadline=Date.now()+20000;let seen=0;
            while(Date.now()<deadline){seen=await readSeen(word);if(seen===count)return;await new Promise(r=>setTimeout(r,150));}
            assert.equal(seen,count,word+' occurrence count');
        }
        async function openDedupPage(url){
            await page.goto(url,{waitUntil:'domcontentloaded'});
            await page.bringToFront();
            const slot=page.locator('#dedup .fluent-read-single-slot[lang=en]');
            await slot.waitFor({timeout:60000});
            await slot.scrollIntoViewIfNeeded();
            assert.match(await slot.getAttribute('aria-label'),/Perseverance perseverance perseverance/i);
            return slot;
        }
        const url='http://127.0.0.1:'+server.address().port+'/';
        const slot=await openDedupPage(url);
        await awaitSeen('perseverance',3);
        await slot.click();
        await page.waitForTimeout(650);
        await slot.click();
        await page.waitForTimeout(750);
        assert.equal(await readSeen('perseverance'),3);
        // Opening the same URL anew and remounting its translated DOM must be idempotent.
        await openDedupPage(url+'?utm_source=repeat#anchor');
        await page.evaluate(()=>{const p=document.createElement('p');p.id='dedup-probe';p.setAttribute('translate','no');p.textContent='Recountprobe';document.querySelector('#dedup').after(p);});
        await page.locator('#dedup-probe').scrollIntoViewIfNeeded();
        await awaitSeen('recountprobe',1);
        assert.equal(await readSeen('perseverance'),3);
        await page.evaluate(()=>{const p=document.createElement('p');p.setAttribute('translate','no');p.id='extra';p.textContent='Perseverance';document.querySelector('#dedup').after(p);});
        await page.locator('#extra').scrollIntoViewIfNeeded();
        await awaitSeen('perseverance',4);
        await openDedupPage(url+'second');
        await awaitSeen('perseverance',7);
        await openDedupPage(url+'second');
        await page.waitForTimeout(1000);
        assert.equal(await readSeen('perseverance'),7);
        console.log('PASS: three occurrences once per page, restore/retranslate, repeated visits, new occurrence and another page');

    }finally{
        await context?.close();
        await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
        fs.rmSync(profile,{recursive:true,force:true});
    }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
