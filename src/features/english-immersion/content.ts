/** 统计仅进入前台视口的英文词；复用已登记的闭合译文根，绝不读取隐藏原文或输入框值。 */
import browser from 'webextension-polyfill';
import {config,subscribeConfig} from '@/src/services/config/store';
import {PageWordOrdinals,occurrenceId,immersionPageIdentity} from './pageOccurrences';
import {readVisibleTranslationRoot} from '@/src/features/full-page-translation/content/public';
import {toggleImmersionOriginal} from '@/src/features/full-page-translation/content/public';
import {mountImmersionHover} from './hover';
import {IMMERSION_MESSAGE,IMMERSION_BATCH_MAX,immersionTokens,immersionDay,type ImmersionOccurrence} from './model';
const EXCLUDED='script,style,noscript,template,textarea,input,select,option,pre,code,kbd,svg,math,[hidden],[inert],[aria-hidden="true"],[contenteditable]:not([contenteditable="false"]),[data-fluent-read-ui],[id^="fluent-read-"]';
const INTERACTIVE='a,button,input,select,textarea,label,[role="button"],[role="link"],[contenteditable]:not([contenteditable="false"])';
function visible(rect:DOMRect|DOMRectReadOnly):boolean {
    return rect.width>0&&rect.height>0&&rect.right>0&&rect.bottom>0&&rect.left<window.innerWidth&&rect.top<window.innerHeight;
}
/** 深度优先游标，不复制大 DOM。闭合译文槽只走真实可见的译文 shadow，不走 light DOM。 */

function* readingNodes(root:Node):Generator<Text|undefined> {
    // A translated slot always reserves its English ordinals even when temporarily
    // showing the original. Geometry, not the traversal, decides which words are seen.
    const stack:Iterator<Node>[]=[[root][Symbol.iterator]()];
    const visited=new WeakSet<Node>();
    while(stack.length){
        const next=stack[stack.length-1].next();
        if(next.done){stack.pop();continue;}
        const node=next.value;
        yield undefined;
        if(visited.has(node))continue;visited.add(node);
        if(node.nodeType===Node.TEXT_NODE){yield node as Text;continue;}
        if(!(node instanceof Element)||!node.isConnected)continue;
        const translatedRoot=node.getRootNode();
        const reserved=node.classList.contains('fluent-read-single-content')&&translatedRoot instanceof ShadowRoot&&readVisibleTranslationRoot(translatedRoot.host)===translatedRoot;
        if(!reserved&&node.matches(EXCLUDED))continue;
        const style=getComputedStyle(node);
        if(!reserved&&(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0'))continue;
        const translationRoot=readVisibleTranslationRoot(node);
        if(translationRoot){
            const content=translationRoot.querySelector('.fluent-read-single-content');
            if(content)stack.push([content][Symbol.iterator]());
            continue;
        }
        if(!reserved&&node.hasAttribute('data-fr-translation-owned')){
            if(!node.classList.contains('fluent-read-bilingual-content'))continue;
        }
        if(node instanceof HTMLSlotElement){
            const assigned=node.assignedNodes({flatten:true});
            if(assigned.length){stack.push(assigned[Symbol.iterator]());continue;}
        }
        const children=node.shadowRoot?.childNodes||node.childNodes;
        if(children.length)stack.push(children[Symbol.iterator]());
    }
}
export function mountEnglishImmersion(signal:AbortSignal):void {
    if(import.meta.env.BROWSER==='userscript'||!/^https?:$/u.test(location.protocol)||signal.aborted)return;
    mountImmersionHover(signal);
    let active=false,observer:MutationObserver|undefined,timer:number|undefined,clickTimer:number|undefined;
    let scan:Generator<Text|undefined>|undefined,dirty=false,flushing=false,epoch=0,day=immersionDay();
    let scanOrdinals=new PageWordOrdinals(),scanEntries=new Map<string,ImmersionOccurrence>();
    let treeRevision=0,scanRevision=0;
    const seen=new Set<string>(),pending=new Map<string,ImmersionOccurrence>();
    const privateContext=browser.extension.inIncognitoContext===true;
    let currentPage=immersionPageIdentity(location.href);
    const isActive=()=>active&&!signal.aborted&&config.englishImmersionEnabled&&config.on!==false;
    const clearScan=()=>{if(timer!==undefined)window.clearTimeout(timer);timer=undefined;scan?.return(undefined);scan=undefined;scanEntries.clear();dirty=false;};
    const reset=()=>{epoch++;clearScan();seen.clear();pending.clear();day=immersionDay();};
    function schedule(delay=350) {
        if(privateContext||!isActive()||document.visibilityState==='hidden')return;
        const page=immersionPageIdentity(location.href);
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
                const batch=[...pending.entries()].slice(0,IMMERSION_BATCH_MAX),entries=batch.map(([,entry])=>entry);
                const response=await browser.runtime.sendMessage({type:IMMERSION_MESSAGE,action:'observe',pageIdentity:currentPage,entries}) as {success?:boolean};
                if(!response?.success)throw new Error('Immersion statistics rejected');
                if(generation!==epoch)return;
                for(const [key,entry] of batch){if(pending.get(key)===entry)pending.delete(key);seen.add(key);}
            }
        } catch(error) {
            if(isActive()&&generation===epoch){console.warn('[FluentRead] 英语遇见统计暂未保存',error);schedule(2500);}
        } finally {flushing=false;if(generation!==epoch&&pending.size)void flush();}
    }

    function examine(node:Text){
        if(!node.isConnected||!node.data||node.data.length>200_000||!/[A-Za-z]/u.test(node.data))return;
        const tokens=immersionTokens(node.data);if(!tokens.length)return;
        const range=document.createRange();range.selectNodeContents(node);
        const inView=Array.from(range.getClientRects()).some(visible);
        for(const token of tokens){
            const occurrence=scanOrdinals.next(token.surface);if(!occurrence)continue;
            if(!inView)continue;
            const {word,entry}=occurrence,key=occurrenceId(word,entry.ordinal);
            if(seen.has(key)||pending.has(key)||scanEntries.has(key))continue;
            range.setStart(node,token.offset);range.setEnd(node,token.offset+token.length);
            if(Array.from(range.getClientRects()).some(visible))scanEntries.set(key,entry);
        }
    }
    function run(){
        timer=undefined;
        if(!isActive()||document.visibilityState==='hidden'){clearScan();return;}
        const page=immersionPageIdentity(location.href);
        if(page!==currentPage){currentPage=page;reset();}
        if(day!==immersionDay())reset();
        if(scan&&scanRevision!==treeRevision){scan.return(undefined);scan=undefined;scanEntries.clear();}
        if(!scan){
            if(!document.body)return;
            scan=readingNodes(document.body);scanOrdinals=new PageWordOrdinals();scanEntries=new Map();
            scanRevision=treeRevision;dirty=false;
        }
        const start=performance.now();
        try{
            for(let i=0;i<700&&performance.now()-start<12;i++){
                const next=scan.next();
                if(next.done){
                    scan=undefined;
                    // Never publish ordinals assembled across structural revisions.
                    if(scanRevision===treeRevision){
                        for(const [key,entry] of scanEntries)if(!seen.has(key)&&!pending.has(key))pending.set(key,entry);
                    }else dirty=true;
                    scanEntries.clear();void flush();if(dirty)schedule();return;
                }
                if(next.value)examine(next.value);
            }
            timer=window.setTimeout(run,16);
        }catch(error){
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
    const route=()=>{currentPage=immersionPageIdentity(location.href);reset();schedule();};
    function ownUi(node:Node):boolean{
        const element=node instanceof Element?node:node.parentElement;
        return Boolean(element?.closest('[data-fluent-read-ui],[id^="fluent-read-"]'));
    }
    const changed=(records:MutationRecord[])=>{
        const relevant=records.some(record=>{
            if(ownUi(record.target))return false;
            if(record.type==='childList'){
                const nodes=[...record.addedNodes,...record.removedNodes];
                return nodes.some(node=>!ownUi(node));
            }
            return true;
        });
        if(relevant){treeRevision++;schedule();}
    };
    const sync=()=>{
        const enabled=!signal.aborted&&config.englishImmersionEnabled&&config.on!==false;
        if(enabled===active)return;
        active=enabled;
        if(active&&!privateContext){observer=new MutationObserver(changed);observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['hidden','style','class','aria-hidden']});schedule();}
        else if(!active){observer?.disconnect();observer=undefined;cancelClick();reset();}
    };
    document.addEventListener('click',handleClick,{signal});
    document.addEventListener('dblclick',cancelClick,{signal});
    document.addEventListener('pointerdown',cancelClick,{signal});
    document.addEventListener('scroll',wake,{capture:true,passive:true,signal});
    window.addEventListener('resize',wake,{passive:true,signal});
    document.addEventListener('visibilitychange',wake,{signal});
    document.addEventListener('fluentread-route-change',route,{signal});
    document.addEventListener('fluentread-translation-started',wake,{signal});
    const unsubscribe=subscribeConfig(sync);
    signal.addEventListener('abort',()=>{active=false;unsubscribe();observer?.disconnect();cancelClick();reset();},{once:true});
    sync();
}
