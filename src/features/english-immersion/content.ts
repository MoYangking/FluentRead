/** 统计仅进入前台视口的英文词；复用已登记的闭合译文根，绝不读取隐藏原文或输入框值。 */
import browser from 'webextension-polyfill';
import {config,subscribeConfig} from '@/src/services/config/store';
import {immersionHash} from '@/src/core/config/englishImmersion';
import {readVisibleTranslationRoot} from '@/src/features/full-page-translation/content/public';
import {toggleImmersionOriginal} from '@/src/features/full-page-translation/content/public';
import {mountImmersionHover} from './hover';
import {IMMERSION_MESSAGE,IMMERSION_BATCH_MAX,immersionTokens,immersionDay,type ImmersionOccurrence} from './model';
const EXCLUDED='script,style,noscript,template,textarea,input,select,option,pre,code,kbd,svg,math,[hidden],[inert],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"]),[data-fluent-read-ui],[id^="fluent-read-"]';
const INTERACTIVE='a,button,input,select,textarea,label,[role="button"],[role="link"],[contenteditable]:not([contenteditable="false"])';
function visible(rect:DOMRect|DOMRectReadOnly):boolean {
    return rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight;
}
function nodePath(node:Node):string {
    const parts:string[]=[];
    for(let current:Node|null=node;current&&parts.length<80;) {
        if(current instanceof ShadowRoot){parts.push('shadow');current=current.host;continue;}
        const parent:Node|null=current.parentNode;
        if(!parent)break;
        let index=0;
        for(let sibling=current.previousSibling;sibling;sibling=sibling.previousSibling)index++;
        parts.push(String(index));current=parent;
    }
    return parts.reverse().join('.');
}
function occurrenceKey(path:string,text:string,offset:number,surface:string):string {
    const value=path+'|'+text+'|'+offset+'|'+surface;
    return immersionHash(value)+immersionHash(value,0x9e3779b9);
}
/** 深度优先游标，不复制大 DOM。闭合译文槽只走真实可见的译文 shadow，不走 light DOM。 */
function* readingNodes(root:Node):Generator<Text|undefined> {
    const stack:Array<Node|null>=[root];
    while(stack.length) {
        const node=stack[stack.length-1];
        if(!node){stack.pop();continue;}
        stack[stack.length-1]=stack.length===1?null:node.nextSibling;
        yield undefined;
        if(node.nodeType===Node.TEXT_NODE){yield node as Text;continue;}
        if(!(node instanceof Element))continue;
        if(node.matches(EXCLUDED))continue;
        const style=getComputedStyle(node);
        if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')continue;
        const translationRoot=readVisibleTranslationRoot(node);
        if(translationRoot){stack.push(translationRoot.firstChild);continue;}
        if(node.hasAttribute('data-fr-translation-owned')) {
            const ownerRoot=node.getRootNode();
            if(!(ownerRoot instanceof ShadowRoot)||readVisibleTranslationRoot(ownerRoot.host)!==ownerRoot||!node.classList.contains('fluent-read-single-content'))continue;
        }
        const shadow=node.shadowRoot;
        if(shadow){stack.push(shadow.firstChild);continue;}
        if(node.firstChild)stack.push(node.firstChild);
    }
}
export function mountEnglishImmersion(signal:AbortSignal):void {
    if(import.meta.env.BROWSER==='userscript'||!/^https?:$/u.test(location.protocol)||signal.aborted)return;
    mountImmersionHover(signal);
    let active=false,observer:MutationObserver|undefined,timer:number|undefined,clickTimer:number|undefined;
    let scan:Generator<Text|undefined>|undefined,dirty=false,flushing=false,epoch=0,day=immersionDay();
    const seen=new Set<string>(),pending=new Map<string,ImmersionOccurrence>();
    const privateContext=browser.extension.inIncognitoContext===true;
    let currentPage=location.href.split('#')[0];
    const isActive=()=>active&&!signal.aborted&&config.englishImmersionEnabled&&config.on!==false;
    const clearScan=()=>{if(timer!==undefined)window.clearTimeout(timer);timer=undefined;scan?.return(undefined);scan=undefined;dirty=false;};
    const reset=()=>{epoch++;clearScan();seen.clear();pending.clear();day=immersionDay();};
    function schedule(delay=350) {
        if(privateContext||!isActive()||document.visibilityState==='hidden')return;
        const page=location.href.split('#')[0];
        if(page!==currentPage){currentPage=page;reset();}
        dirty=true;
        if(timer===undefined&&!scan)timer=window.setTimeout(run,delay);
    }
    async function flush() {
        if(flushing||!isActive()||!pending.size)return;
        flushing=true;
        const generation=epoch;
        try {
            while(isActive()&&generation===epoch&&pending.size) {
                const entries=[...pending.values()].slice(0,IMMERSION_BATCH_MAX);
                const response=await browser.runtime.sendMessage({type:IMMERSION_MESSAGE,action:'observe',entries}) as {success?:boolean};
                if(!response?.success)throw new Error('Immersion statistics rejected');
                if(generation!==epoch)return;
                for(const entry of entries){pending.delete(entry.key);seen.add(entry.key);}
            }
        } catch(error) {
            if(isActive()&&generation===epoch){console.warn('[FluentRead] 英语遇见统计暂未保存',error);schedule(2500);}
        } finally {flushing=false;}
    }
    function examine(node:Text) {
        if(!node.isConnected||!node.data||node.data.length>20_000||!/[A-Za-z]/u.test(node.data))return;
        const range=document.createRange();
        range.selectNodeContents(node);
        if(!Array.from(range.getClientRects()).some(visible))return;
        const tokens=immersionTokens(node.data);
        if(!tokens.length)return;
        const path=nodePath(node);
        for(const token of tokens) {
            const key=occurrenceKey(path,node.data,token.offset,token.surface);
            if(seen.has(key)||pending.has(key))continue;
            range.setStart(node,token.offset);range.setEnd(node,token.offset+token.length);
            if(Array.from(range.getClientRects()).some(visible))pending.set(key,{key,surface:token.surface});
            if(pending.size>=5_000)break;
        }
    }
    function run() {
        timer=undefined;
        if(!isActive()||document.visibilityState==='hidden'){clearScan();return;}
        if(day!==immersionDay())reset();
        if(!scan){if(!document.body)return;scan=readingNodes(document.body);dirty=false;}
        const start=performance.now();
        try {
            for(let i=0;i<700&&performance.now()-start<12;i++) {
                const next=scan.next();
                if(next.done){scan=undefined;void flush();if(dirty)schedule();return;}
                if(next.value)examine(next.value);
            }
            void flush();timer=window.setTimeout(run,16);
        } catch(error) {
            console.warn('[FluentRead] 英语遇见扫描失败',error);clearScan();void flush();
        }
    }
    function handleClick(event:MouseEvent) {
        if(!isActive()||!event.isTrusted||event.button!==0||event.ctrlKey||event.shiftKey||event.metaKey||event.altKey||event.defaultPrevented)return;
        const host=event.composedPath().find(item=>item instanceof Element&&readVisibleTranslationRoot(item)) as Element|undefined;
        if(!host||host.closest(INTERACTIVE)||event.detail!==1)return;
        if(clickTimer!==undefined)window.clearTimeout(clickTimer);
        clickTimer=window.setTimeout(()=>{
            clickTimer=undefined;
            if(!isActive()||!host.isConnected||window.getSelection()?.toString())return;
            const visibleRoot=readVisibleTranslationRoot(host);
            for(const root of visibleRoot?[visibleRoot]:[]) {
                const selection=(root as ShadowRoot&{getSelection?:()=>Selection|null}).getSelection?.();
                if(selection&&!selection.isCollapsed)return;
            }
            if(toggleImmersionOriginal(host))schedule();
        },350);
    }
    function cancelClick(){if(clickTimer!==undefined)window.clearTimeout(clickTimer);clickTimer=undefined;}
    const wake=()=>schedule();
    const route=()=>{reset();schedule();};
    const sync=()=>{
        const enabled=!signal.aborted&&config.englishImmersionEnabled&&config.on!==false;
        if(enabled===active)return;
        active=enabled;
        if(active&&!privateContext){observer=new MutationObserver(wake);observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','style','class','aria-hidden']});schedule();}
        else if(!active){observer?.disconnect();observer=undefined;cancelClick();reset();}
    };
    document.addEventListener('click',handleClick,{signal});
    document.addEventListener('dblclick',cancelClick,{signal});
    document.addEventListener('pointerdown',cancelClick,{signal});
    document.addEventListener('scroll',wake,{capture:true,passive:true,signal});
    window.addEventListener('resize',wake,{passive:true,signal});
    document.addEventListener('visibilitychange',wake,{signal});
    document.addEventListener('fluentread-route-change',route,{signal});
    const unsubscribe=subscribeConfig(sync);
    signal.addEventListener('abort',()=>{active=false;unsubscribe();observer?.disconnect();cancelClick();reset();},{once:true});
    sync();
}
