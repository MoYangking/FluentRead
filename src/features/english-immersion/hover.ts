/** Pointer-to-word lookup without wrapping text, replacing nodes, or changing native selection. */
import browser from 'webextension-polyfill';
import {config,subscribeConfig} from '@/src/services/config/store';
import {translateText} from '@/src/services/translation/client';
import type {WordCardData} from '@/src/features/selection-translation/services/wordCardMerge';
import {IMMERSION_MESSAGE,immersionLemma,type ImmersionWordView} from './model';
import {chineseHoverDefinition,type HoverDefinition} from './hoverWord';
import {hitAt,sameHit,selectionAt,type Hit,type Point} from './hoverHit';

const CACHE_LIMIT=300, CACHE_TTL=30*60_000, MISS_TTL=5000, REVISIT_DELAY=3000;
type CacheEntry={until:number;value:HoverDefinition};
async function loadDefinition(word:string,signal:AbortSignal):Promise<HoverDefinition>{
    const query=async(term:string,translateFields:boolean)=>{
        const reply=await browser.runtime.sendMessage({type:'selectionWordLookup',word:term,targetLanguage:'zh-Hans',translateFields}) as {success?:boolean;data?:WordCardData|null}|undefined;
        return reply?.success?reply.data:null;
    };
    let card=await query(word,false).catch(()=>null);
    let result=chineseHoverDefinition(card);
    if(signal.aborted||result.meanings.length)return result;
    // Try the base form only if the dictionary did not contain the surface form.
    const lemma=immersionLemma(word);
    if(!card&&lemma&&lemma!==word){
        card=await query(lemma,false).catch(()=>null);
        result=chineseHoverDefinition(card);
    }
    if(signal.aborted||result.meanings.length)return result;
    if(card){
        const enhanced=await query(card.normalizedWord||word,true).catch(()=>null);
        const merged=chineseHoverDefinition(enhanced);
        result={phonetic:merged.phonetic||result.phonetic,meanings:merged.meanings};
    }
    if(signal.aborted||result.meanings.length)return result;
    // Only the English word is sent, never the page title or surrounding text.
    const translated=await translateText(word,'',{sourceLanguage:'en',targetLanguage:'zh-Hans',
        serviceOverride:config.englishImmersionUseFreeTranslation?'freeTranslation':config.selectionTranslationService||config.service,
        pageContext:'',enableAIContext:false,glossaryIds:[],skipLanguageDetection:true,useCache:true,timeout:3500,maxRetries:0,signal}).catch(()=>'');
    if(/\p{Script=Han}/u.test(translated))result.meanings=[{partOfSpeech:'',text:translated.trim().slice(0,220)}];
    return result;
}
export function mountImmersionHover(signal:AbortSignal):void{
    if(signal.aborted)return;
    let candidate:Hit|null=null,point:Point={x:0,y:0},path:EventTarget[]=[];
    let pointerKnown=false,refreshTimer:number|undefined;
    let timer:number|undefined,frame:number|undefined,request:AbortController|undefined,revision=0;
    let host:HTMLElement|undefined,panel:HTMLDivElement|undefined;
    const cache=new Map<string,CacheEntry>();
    // Per occurrence cooldown: moving away and immediately back will not inflate the counts.
    const lastCounted=new WeakMap<Node,Map<string,number>>();
    const enabled=()=>!signal.aborted&&config.on!==false&&config.englishImmersionEnabled&&config.englishImmersionHoverEnabled&&document.visibilityState!=='hidden';
    function hide(){
        revision++;candidate=null;request?.abort();request=undefined;
        if(timer!==undefined)window.clearTimeout(timer);timer=undefined;
        if(frame!==undefined)window.cancelAnimationFrame(frame);frame=undefined;
        if(refreshTimer!==undefined)window.clearTimeout(refreshTimer);refreshTimer=undefined;
        if(host){host.hidden=true;host.style.setProperty('display','none','important');}
    }
    function ensurePanel():HTMLDivElement{
        if(host?.isConnected&&panel)return panel;
        host=document.createElement('div');host.id='fluent-read-immersion-hover';
        host.setAttribute('data-fluent-read-ui','true');host.setAttribute('aria-hidden','true');
        host.style.cssText='all:initial!important;position:fixed!important;z-index:2147483647!important;pointer-events:none!important;inset:auto;max-width:calc(100vw - 16px)!important;';
        const shadow=host.attachShadow({mode:'closed'});
        const style=document.createElement('style');
        style.textContent=':host([hidden]){display:none!important}.card{box-sizing:border-box;width:max-content;max-width:min(330px,calc(100vw - 16px));padding:10px 13px;color:#1f2937;background:#fff;border:1px solid #d1d5db;border-radius:9px;box-shadow:0 5px 22px #0003;font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}.dark{color:#f3f4f6;background:#20252e;border-color:#4b5563}.word{font-weight:700;font-size:16px}.ipa,.meta,.pos{opacity:.72;font-size:12px}.meaning{margin-top:3px}.meta{margin-top:7px;border-top:1px solid #8885;padding-top:5px}';
        panel=document.createElement('div');panel.className='card';panel.setAttribute('role','tooltip');
        shadow.append(style,panel);host.hidden=true;host.style.setProperty('display','none','important');
        document.documentElement.append(host);return panel;
    }
    function render(hit:Hit,definition?:HoverDefinition,stats?:ImmersionWordView){
        const el=ensurePanel(),dark=config.theme==='dark'||(config.theme==='auto'&&window.matchMedia('(prefers-color-scheme: dark)').matches);
        el.className=dark?'card dark':'card';el.replaceChildren();
        const line=(className:string,text:string)=>{const child=document.createElement('div');child.className=className;child.textContent=text;el.append(child);};
        line('word',hit.token.surface);
        if(definition?.phonetic)line('ipa',definition.phonetic);
        if(!definition)line('meaning','查询中…');
        else if(!definition.meanings.length)line('meaning','暂无中文释义，可选中单词右键查询。');
        else for(const meaning of definition.meanings)line('meaning',(meaning.partOfSpeech?meaning.partOfSpeech+'  ':'')+meaning.text);
        if(stats)line('meta','遇见 '+stats.seen+' 次 · 悬停 '+(stats.hoverLookups||0)+' 次 · 右键 '+stats.lookups+' 次');
        host!.hidden=false;host!.style.setProperty('display','block','important');
        place(hit);
    }
    function place(hit:Hit){
        if(!host||host.hidden||!panel)return;
        const rect=panel.getBoundingClientRect(),left=Math.max(8,Math.min(hit.rect.left,window.innerWidth-rect.width-8));
        const below=hit.rect.bottom+8,top=below+rect.height<=window.innerHeight-8?below:Math.max(8,hit.rect.top-rect.height-8);
        host!.style.setProperty('left',left+'px','important');host!.style.setProperty('top',top+'px','important');
    }
    async function show(hit:Hit,owner:number){
        const current=()=>{
            if(!enabled()||!pointerKnown||owner!==revision||!sameHit(candidate,hit)||selectionAt(point,path))return false;
            const live=hitAt(point,path);
            if(!sameHit(live,hit))return false;
            hit.rect=live!.rect;return true;
        };
        if(!current()){if(owner===revision)hide();return;}
        const key=[hit.token.surface,config.englishImmersionUseFreeTranslation,config.selectionTranslationService||config.service,config.selectionDictionarySource,config.selectionDictionaryRecipe].join('|');
        const cached=cache.get(key);let definition=cached&&cached.until>Date.now()?cached.value:undefined;
        const controller=new AbortController();request=controller;
        if(!definition){
            render(hit);
            definition=await loadDefinition(hit.token.surface,controller.signal).catch(()=>({phonetic:'',meanings:[]}));
            if(controller.signal.aborted||!current()){if(owner===revision)hide();return;}
            cache.delete(key);cache.set(key,{value:definition,until:Date.now()+(definition.meanings.length?CACHE_TTL:MISS_TTL)});
            if(cache.size>CACHE_LIMIT){const first=cache.keys().next();if(!first.done)cache.delete(first.value);}
        }
        if(!current()){if(owner===revision)hide();return;}
        render(hit,definition);
        if(!definition.meanings.length||browser.extension.inIncognitoContext)return;
        const occurrence=hit.token.offset+'|'+hit.token.surface,now=Date.now();
        const nodeCounts=lastCounted.get(hit.node)||new Map<string,number>();
        const count=now-(nodeCounts.get(occurrence)||0)>=REVISIT_DELAY;
        if(count){nodeCounts.set(occurrence,now);lastCounted.set(hit.node,nodeCounts);}
        try{
            const reply=await browser.runtime.sendMessage({type:IMMERSION_MESSAGE,action:count?'hoverLookup':'word',word:hit.token.surface}) as {success?:boolean;data?:ImmersionWordView}|undefined;
            if(reply?.success&&reply.data&&current())render(hit,definition,reply.data);
        }catch{/* Statistics must not block the dictionary. */}
    }
    function update(){
        frame=undefined;
        if(!enabled()||!pointerKnown||selectionAt(point,path)){hide();return;}
        const hit=hitAt(point,path);
        if(sameHit(candidate,hit)){candidate!.rect=hit!.rect;place(candidate!);return;}
        hide();
        if(!hit)return;
        candidate=hit;const owner=revision;
        timer=window.setTimeout(()=>{timer=undefined;void show(hit,owner);},config.englishImmersionHoverDelay);
    }
    function move(event:PointerEvent){
        if(!enabled()||!event.isTrusted||event.pointerType!=='mouse'||event.buttons!==0){resetPointer();return;}
        pointerKnown=true;
        point={x:event.clientX,y:event.clientY};path=event.composedPath();
        // Do not do layout reads on every raw pointer event.
        if(frame===undefined)frame=window.requestAnimationFrame(update);
    }
    function resetPointer(){pointerKnown=false;path=[];hide();}
    function refresh(){
        if(!pointerKnown||!enabled()||refreshTimer!==undefined)return;
        refreshTimer=window.setTimeout(()=>{refreshTimer=undefined;if(frame===undefined)frame=window.requestAnimationFrame(update);},100);
    }
    function reposition(){hide();refresh();}
    // Recheck after SPA remounts, asynchronous translations and scroll. A stationary mouse
    // should not require an extra wiggle. Ignore our own tooltip's DOM/style updates.
    const observer=new MutationObserver(records=>{
        if(!pointerKnown||!enabled())return;
        const surface=document.elementFromPoint(point.x,point.y);
        if(records.some(record=>{
            if(record.target===host||host?.contains(record.target))return false;
            if(record.type==='childList'&&[...record.addedNodes,...record.removedNodes].every(node=>node===host))return false;
            const target=record.target instanceof Element?record.target:record.target.parentElement;
            return Boolean(target&&surface&&(target.contains(surface)||surface.contains(target)))||Boolean(candidate&&!candidate.node.isConnected);
        }))refresh();
    });
    observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','value','lang','aria-hidden']});
    // Capture survives site-level stopPropagation and delegated pointer handlers.
    document.addEventListener('pointermove',move,{capture:true,passive:true,signal});
    document.addEventListener('pointerover',move,{capture:true,passive:true,signal});
    document.addEventListener('pointerdown',resetPointer,{capture:true,signal});
    document.addEventListener('contextmenu',resetPointer,{capture:true,signal});
    document.addEventListener('pointerout',event=>{if(!event.relatedTarget)resetPointer();},{capture:true,signal});
    document.addEventListener('selectionchange',()=>{if(selectionAt(point,path))hide();else refresh();},{signal});
    document.addEventListener('scroll',reposition,{capture:true,passive:true,signal});
    window.addEventListener('resize',reposition,{passive:true,signal});
    window.addEventListener('blur',resetPointer,{signal});
    document.addEventListener('visibilitychange',resetPointer,{signal});
    document.addEventListener('fluentread-route-change',reposition,{signal});
    document.addEventListener('fluentread-translation-started',refresh,{signal});
    let settingsKey=JSON.stringify([config.englishImmersionEnabled,config.englishImmersionHoverEnabled,config.englishImmersionHoverDelay,config.englishImmersionUseFreeTranslation,config.service,config.selectionTranslationService,config.selectionDictionarySource,config.selectionDictionaryRecipe]);
    const unsubscribe=subscribeConfig(()=>{
        const next=JSON.stringify([config.englishImmersionEnabled,config.englishImmersionHoverEnabled,config.englishImmersionHoverDelay,config.englishImmersionUseFreeTranslation,config.service,config.selectionTranslationService,config.selectionDictionarySource,config.selectionDictionaryRecipe]);
        if(!enabled()||settingsKey!==next){settingsKey=next;hide();cache.clear();refresh();}
    });
    signal.addEventListener('abort',()=>{resetPointer();observer.disconnect();unsubscribe();cache.clear();host?.remove();},{once:true});
}
