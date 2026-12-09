/** Pointer-to-word lookup without wrapping text, replacing nodes, or changing native selection. */
import browser from 'webextension-polyfill';
import {config,subscribeConfig} from '@/src/services/config/store';
import {translateText} from '@/src/services/translation/client';
import {readVisibleTranslationRoot,isImmersionTranslationRange} from '@/src/features/full-page-translation/content/public';
import type {WordCardData} from '@/src/features/selection-translation/services/wordCardMerge';
import {IMMERSION_MESSAGE,immersionLemma,immersionTokens,type ImmersionWordView} from './model';
import {chineseHoverDefinition,hoverTokensAtOffset,type HoverDefinition,type HoverToken} from './hoverWord';

const BLOCKED='input,textarea,select,option,script,style,pre,code,kbd,samp,svg,math,canvas,video,audio,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[hidden],[inert],[aria-hidden="true"],[data-fluent-read-ui],[id^="fluent-read-"],.fluent-read-loading,.fluent-read-retry-wrapper';
const CACHE_LIMIT=300, CACHE_TTL=30*60_000, MISS_TTL=30_000, REVISIT_DELAY=3000;
type Point={x:number;y:number};
type Hit={node:Text;token:HoverToken;rect:DOMRect};
type CaretDocument=Document&{caretPositionFromPoint?:(x:number,y:number,options?:{shadowRoots:ShadowRoot[]})=>{offsetNode:Node;offset:number}|null;caretRangeFromPoint?:(x:number,y:number)=>Range|null};
function contains(rect:DOMRectReadOnly,point:Point):boolean{
    return rect.width>0&&rect.height>0&&point.x>=rect.left&&point.x<rect.right&&point.y>=rect.top&&point.y<rect.bottom;
}
function safeElement(element:Element|null):boolean{
    for(let current=element;current;){
        if(current.matches(BLOCKED)||(current instanceof HTMLElement&&current.isContentEditable))return false;
        const style=getComputedStyle(current);
        if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;
        const root=current.getRootNode();
        current=current.parentElement||(root instanceof ShadowRoot?root.host:null);
    }
    return true;
}
function wordHit(node:Text,token:HoverToken,point:Point):Hit|null{
    if(!node.isConnected||node.data.length>30_000||!safeElement(node.parentElement))return null;
    const range=document.createRange();
    range.setStart(node,token.offset);range.setEnd(node,token.offset+token.length);
    const root=node.getRootNode();
    const owned=root instanceof ShadowRoot&&readVisibleTranslationRoot(root.host)===root;
    // Selection guards intentionally reject translated and no-translate artifacts; those
    // rules are not appropriate for read-only single-word hit testing. Never read a slot's
    // light-DOM original or the temporary restored-original span.
    if(owned&&!isImmersionTranslationRange(range))return null;
    if(!owned&&node.parentElement?.closest('.fluent-read-single-slot'))return null;
    const bilingual=node.parentElement?.closest('.fluent-read-bilingual-content');
    if(bilingual&&!/^en(?:-|$)/iu.test(bilingual.getAttribute('lang')||''))return null;
    const rect=Array.from(range.getClientRects()).find(item=>contains(item,point));
    return rect?{node,token,rect}:null;
}
function fromText(node:Node|null,offset:number,point:Point):Hit|null{
    if(node?.nodeType!==Node.TEXT_NODE)return null;
    const text=node as Text;
    if(text.data.length>30_000)return null;
    for(const token of hoverTokensAtOffset(text.data,offset)){
        const hit=wordHit(text,token,point);if(hit)return hit;
    }
    return null;
}
function fromTranslatedRoot(root:ShadowRoot,point:Point):Hit|null{
    const content=root.querySelector<HTMLElement>('.fluent-read-single-content');
    if(!content||content.hidden||!safeElement(content))return null;
    // Chromium can retarget a caret to the closed shadow host. Use bounded exact range
    // geometry inside this one registered visible slot in that case.
    const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);
    let total=0;
    for(let node=walker.nextNode() as Text|null;node&&total<30_000;node=walker.nextNode() as Text|null){
        total+=node.length;
        if(node.length>30_000)continue;
        const range=document.createRange();range.selectNodeContents(node);
        if(!Array.from(range.getClientRects()).some(rect=>contains(rect,point)))continue;
        for(const token of immersionTokens(node.data)){
            const hit=wordHit(node,token,point);if(hit)return hit;
        }
    }
    return null;
}
function hitAt(point:Point,path:EventTarget[]):Hit|null{
    // Re-read the current hit surface; closed roots retarget pointer events to their host,
    // and a framework may have replaced a node since the last event. Never trust a stale path.
    const surface=document.elementFromPoint(point.x,point.y);
    if(!surface||!safeElement(surface))return null;
    const elements:Element[]=[];
    for(let element:Element|null=surface;element;){
        elements.push(element);
        const root=element.getRootNode();
        element=element.parentElement||(root instanceof ShadowRoot?root.host:null);
    }
    const eventElements=path.filter((item):item is Element=>item instanceof Element&&item.isConnected&&Array.from(item.getClientRects()).some(rect=>contains(rect,point)));
    const candidates=[...new Set([...eventElements,...elements])];
    const translated=candidates.map(readVisibleTranslationRoot).find(root=>Boolean(root));
    const roots=[...new Set([...candidates.map(element=>element.shadowRoot).filter((root):root is ShadowRoot=>Boolean(root)),...(translated?[translated]:[])])];
    // Registered single-mode translations are authoritative: do not let Chromium return
    // an original light-DOM caret through the closed shadow boundary.
    if(translated)return fromTranslatedRoot(translated,point);
    const doc=document as CaretDocument;
    try{
        const caret=doc.caretPositionFromPoint?.(point.x,point.y,{shadowRoots:roots});
        if(caret&&(!translated||caret.offsetNode.getRootNode()===translated)){
            const hit=fromText(caret.offsetNode,caret.offset,point);if(hit)return hit;
        }
    }catch{/* Older browsers may not accept shadowRoots. */}
    try{
        const range=doc.caretRangeFromPoint?.(point.x,point.y);
        const hit=range&&fromText(range.startContainer,range.startOffset,point);
        if(hit)return hit;
    }catch{/* No caret API. */}
    return null;
}
function sameHit(a:Hit|null,b:Hit|null):boolean{
    return Boolean(a&&b&&a.node===b.node&&a.token.offset===b.token.offset&&a.token.surface===b.token.surface&&a.token.length===b.token.length);
}
function liveHit(hit:Hit,point:Point,path:EventTarget[]):boolean{
    return sameHit(hit,hitAt(point,path));
}
function selectionActive(path:EventTarget[]):boolean{
    if(window.getSelection()?.toString())return true;
    for(const item of path){
        if(!(item instanceof Element))continue;
        const root=readVisibleTranslationRoot(item)||item.shadowRoot;
        const selection=(root as (ShadowRoot&{getSelection?:()=>Selection|null})|null|undefined)?.getSelection?.();
        if(selection&&!selection.isCollapsed)return true;
    }
    return false;
}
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
    let timer:number|undefined,frame:number|undefined,request:AbortController|undefined,revision=0;
    let host:HTMLElement|undefined,panel:HTMLDivElement|undefined;
    const cache=new Map<string,CacheEntry>();
    // Per occurrence cooldown: moving away and immediately back will not inflate the counts.
    const lastCounted=new WeakMap<Text,Map<string,number>>();
    const enabled=()=>!signal.aborted&&config.on!==false&&config.englishImmersionEnabled&&config.englishImmersionHoverEnabled&&document.visibilityState!=='hidden';
    function hide(){
        revision++;candidate=null;request?.abort();request=undefined;
        if(timer!==undefined)window.clearTimeout(timer);timer=undefined;
        if(frame!==undefined)window.cancelAnimationFrame(frame);frame=undefined;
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
        (document.body||document.documentElement).append(host);return panel;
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
        const rect=el.getBoundingClientRect(),left=Math.max(8,Math.min(hit.rect.left,window.innerWidth-rect.width-8));
        const below=hit.rect.bottom+8,top=below+rect.height<=window.innerHeight-8?below:Math.max(8,hit.rect.top-rect.height-8);
        host!.style.setProperty('left',left+'px','important');host!.style.setProperty('top',top+'px','important');
    }
    async function show(hit:Hit,owner:number){
        const current=()=>enabled()&&owner===revision&&sameHit(candidate,hit)&&liveHit(hit,point,path)&&!selectionActive(path);
        if(!current()){if(owner===revision)hide();return;}
        const key=[hit.token.surface,config.englishImmersionUseFreeTranslation,config.selectionTranslationService||config.service].join('|');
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
        if(!enabled()||selectionActive(path)){hide();return;}
        const hit=hitAt(point,path);
        if(sameHit(candidate,hit))return;
        hide();
        if(!hit)return;
        candidate=hit;const owner=revision;
        timer=window.setTimeout(()=>{timer=undefined;void show(hit,owner);},config.englishImmersionHoverDelay);
    }
    function move(event:PointerEvent){
        if(!enabled()||!event.isTrusted||event.pointerType!=='mouse'||event.buttons!==0){hide();return;}
        point={x:event.clientX,y:event.clientY};path=event.composedPath();
        // Do not do layout reads on every raw pointer event.
        if(frame===undefined)frame=window.requestAnimationFrame(update);
    }
    // Capture survives site-level stopPropagation and delegated pointer handlers.
    document.addEventListener('pointermove',move,{capture:true,passive:true,signal});
    document.addEventListener('pointerdown',hide,{capture:true,signal});
    document.addEventListener('contextmenu',hide,{capture:true,signal});
    document.addEventListener('pointerout',event=>{if(!event.relatedTarget)hide();},{capture:true,signal});
    document.addEventListener('selectionchange',()=>{if(selectionActive(path))hide();},{signal});
    document.addEventListener('scroll',hide,{capture:true,passive:true,signal});
    window.addEventListener('resize',hide,{passive:true,signal});
    window.addEventListener('blur',hide,{signal});
    document.addEventListener('visibilitychange',hide,{signal});
    document.addEventListener('fluentread-route-change',hide,{signal});
    let settingsKey=JSON.stringify([config.englishImmersionEnabled,config.englishImmersionHoverEnabled,config.englishImmersionHoverDelay,config.englishImmersionUseFreeTranslation,config.service,config.selectionTranslationService]);
    const unsubscribe=subscribeConfig(()=>{
        const next=JSON.stringify([config.englishImmersionEnabled,config.englishImmersionHoverEnabled,config.englishImmersionHoverDelay,config.englishImmersionUseFreeTranslation,config.service,config.selectionTranslationService]);
        if(!enabled()||settingsKey!==next){settingsKey=next;hide();cache.clear();}
    });
    signal.addEventListener('abort',()=>{hide();unsubscribe();cache.clear();host?.remove();},{once:true});
}
