/** Read-only, bounded hit testing on the actual visible word. No per-word DOM wrappers. */
import {getTranslatableControlValueAttribute} from '@/src/core/translation/public';
import {readVisibleTranslationRoot,isImmersionTranslationRange} from '@/src/features/full-page-translation/content/public';
import {hoverTokensAtOffset,type HoverToken} from './hoverWord';
import {immersionTokens} from './model';

export type Point={x:number;y:number};
export type Hit={node:Text|HTMLInputElement;token:HoverToken;rect:DOMRect};
type CaretDocument=Document&{caretPositionFromPoint?:(x:number,y:number,options?:{shadowRoots:ShadowRoot[]})=>{offsetNode:Node;offset:number}|null;caretRangeFromPoint?:(x:number,y:number)=>Range|null};
const BLOCKED='textarea,select,option,script,style,pre,code,kbd,samp,math,canvas,video,audio,iframe,object,embed,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[hidden],[inert],[data-fluent-read-ui],[id^="fluent-read-"],.fluent-read-loading,.fluent-read-retry-wrapper';
const MAX_TREE_NODES=160,MAX_GEOMETRY_PROBES=64;
export function contains(rect:DOMRectReadOnly,point:Point):boolean{
    return rect.width>0&&rect.height>0&&point.x>=rect.left&&point.x<rect.right&&point.y>=rect.top&&point.y<rect.bottom;
}
function parent(element:Element):Element|null{
    const root=element.getRootNode();
    return element.assignedSlot||element.parentElement||(root instanceof ShadowRoot?root.host:null);
}
function isButtonInput(element:Element):element is HTMLInputElement{
    return element instanceof HTMLInputElement&&getTranslatableControlValueAttribute(element)==='value';
}
function safeElement(element:Element|null):boolean{
    for(let current=element,depth=0;current;current=parent(current),depth++){
        if(depth>=128||current.matches(BLOCKED)||(current instanceof HTMLElement&&current.isContentEditable))return false;
        // Input values in text/password/search/email etc must never become lookup text.
        if(current instanceof HTMLInputElement&&!isButtonInput(current))return false;
        if(current.namespaceURI==='http://www.w3.org/2000/svg'&&!['svg','g','text','tspan','textPath','a'].includes(current.localName))return false;
        const style=getComputedStyle(current);
        if(style.display==='none'||style.visibility==='hidden'||style.visibility==='collapse'||style.opacity==='0')return false;
    }
    return true;
}
function allowedText(node:Text,range:Range):boolean{
    if(!node.isConnected||!safeElement(node.parentElement))return false;
    const root=node.getRootNode();
    const owned=root instanceof ShadowRoot&&readVisibleTranslationRoot(root.host)===root;
    if(owned&&!isImmersionTranslationRange(range))return false;
    // A registered translation's light-DOM source is deliberately not the visible text.
    if(!owned&&node.parentElement?.closest('.fluent-read-single-slot'))return false;
    const bilingual=node.parentElement?.closest('.fluent-read-bilingual-content');
    return !bilingual||/^en(?:-|$)/iu.test(bilingual.getAttribute('lang')||'');
}
function wordHit(node:Text,token:HoverToken,point:Point,range:Range):Hit|null{
    if(token.offset<0||token.offset+token.length>node.length)return null;
    range.setStart(node,token.offset);range.setEnd(node,token.offset+token.length);
    if(!allowedText(node,range))return null;
    const rect=Array.from(range.getClientRects()).find(item=>contains(item,point));
    return rect?{node,token,rect}:null;
}
function fromText(node:Node|null,offset:number,point:Point):Hit|null{
    if(node?.nodeType!==Node.TEXT_NODE)return null;
    const text=node as Text,range=document.createRange();
    for(const token of hoverTokensAtOffset(text.data,offset)){
        const hit=wordHit(text,token,point,range);if(hit)return hit;
    }
    return null;
}
interface Budget {nodes:number;probes:number}
function rangeContains(range:Range,node:Text,start:number,end:number,point:Point,budget:Budget):boolean{
    if(budget.probes--<=0||start>=end)return false;
    range.setStart(node,start);range.setEnd(node,end);
    return Array.from(range.getClientRects()).some(rect=>contains(rect,point));
}
/** Bisect a Text by real glyph rectangles instead of measuring every word or truncating long paragraphs. */
function fromGeometry(node:Text,point:Point,budget:Budget):Hit|null{
    if(!node.length||!node.isConnected||!safeElement(node.parentElement))return null;
    const range=document.createRange();range.selectNodeContents(node);
    if(!allowedText(node,range)||!rangeContains(range,node,0,node.length,point,budget))return null;
    const queue:Array<[number,number]>=[[0,node.length]];
    while(queue.length&&budget.probes>0){
        const [start,end]=queue.pop()!;
        if(end-start<=1){
            for(const token of hoverTokensAtOffset(node.data,start)){
                const hit=wordHit(node,token,point,range);if(hit)return hit;
            }
            continue;
        }
        const mid=start+Math.floor((end-start)/2);
        // Overlapping range boxes are possible with ligatures/bidi. Verify each leaf.
        if(rangeContains(range,node,mid,end,point,budget))queue.push([mid,end]);
        if(rangeContains(range,node,start,mid,point,budget))queue.push([start,mid]);
    }
    return null;
}
/** Walk only the hit subtree; prune unrelated boxes and traverse open or registered closed roots/slots. */
function subtreeHit(root:Node,point:Point,budget:Budget):Hit|null{
    const stack:Node[]=[root];
    while(stack.length&&budget.nodes-->0&&budget.probes>0){
        const node=stack.pop()!;
        if(node.nodeType===Node.TEXT_NODE){
            const hit=fromGeometry(node as Text,point,budget);if(hit)return hit;
            continue;
        }
        if(node instanceof Element){
            if(!safeElement(node))continue;
            if(isButtonInput(node)){
                const hit=buttonHit(node,point);if(hit)return hit;
                continue;
            }
            const style=getComputedStyle(node);
            if(style.display!=='contents'&&node.localName!=='slot'&&!Array.from(node.getClientRects()).some(rect=>contains(rect,point)))continue;
            const translated=readVisibleTranslationRoot(node);
            if(translated){
                const content=translated.querySelector<HTMLElement>('.fluent-read-single-content');
                if(content&&!content.hidden)stack.push(content);
                continue;
            }
            if(node instanceof HTMLSlotElement){
                const assigned=node.assignedNodes({flatten:true});
                if(assigned.length){for(let i=assigned.length-1;i>=0;i--)stack.push(assigned[i]);continue;}
            }
            if(node.shadowRoot){stack.push(node.shadowRoot);continue;}
        }else if(!(node instanceof ShadowRoot))continue;
        // A single huge sibling list must not allocate an unbounded work queue.
        const children:Node[]=[];
        for(let child=node.firstChild;child&&children.length<budget.nodes;child=child.nextSibling)children.push(child);
        for(let i=children.length-1;i>=0;i--)stack.push(children[i]);
    }
    return null;
}
let measureContext:CanvasRenderingContext2D|null|undefined;
function buttonHit(node:HTMLInputElement,point:Point):Hit|null{
    if(!isButtonInput(node)||!safeElement(node))return null;
    const label=node.getAttribute('value')||'';
    // Only explicit, public button labels approved by the translation core. A changed
    // runtime value cannot be inferred from the attribute; skip it rather than read it.
    if(!label||label.length>512||node.value!==label)return null;
    const tokens=immersionTokens(label);if(!tokens.length)return null;
    const style=getComputedStyle(node),box=node.getBoundingClientRect();
    if(style.writingMode!=='horizontal-tb'||style.direction==='rtl'||!contains(box,point))return null;
    measureContext??=document.createElement('canvas').getContext('2d');
    const ctx=measureContext;if(!ctx)return null;
    ctx.font=[style.fontStyle,style.fontWeight,style.fontSize,style.fontFamily].join(' ');
    const spacing=Number.parseFloat(style.letterSpacing)||0;
    const display=style.textTransform==='uppercase'?label.toUpperCase():style.textTransform==='lowercase'?label.toLowerCase():label;
    if(display.length!==label.length)return null;
    const measure=(text:string)=>ctx.measureText(text).width+Math.max(0,text.length-1)*spacing;
    const scaleX=box.width/(node.offsetWidth||box.width),scaleY=box.height/(node.offsetHeight||box.height);
    const leftInset=(Number.parseFloat(style.paddingLeft)+Number.parseFloat(style.borderLeftWidth))*scaleX;
    const rightInset=(Number.parseFloat(style.paddingRight)+Number.parseFloat(style.borderRightWidth))*scaleX;
    const available=box.width-leftInset-rightInset,width=measure(display)*scaleX;
    if(width>available+1||available<=0)return null;
    const align=style.textAlign;
    const left=box.left+leftInset+(align==='left'||align==='start'?0:align==='right'||align==='end'?available-width:(available-width)/2);
    const height=Math.min(box.height,(Number.parseFloat(style.lineHeight)||Number.parseFloat(style.fontSize)*1.2)*scaleY);
    for(const token of tokens){
        const prefix=display.slice(0,token.offset);
        const x=left+(measure(prefix)+(prefix?spacing:0))*scaleX;
        const w=measure(display.slice(token.offset,token.offset+token.length))*scaleX;
        const rect=new DOMRect(x,box.top+(box.height-height)/2,w,height);
        if(contains(rect,point))return {node,token,rect};
    }
    return null;
}
function visibleSurface(point:Point):Element|null{
    let element=document.elementFromPoint(point.x,point.y);
    for(let i=0;element?.shadowRoot&&i<24;i++){
        const root=element.shadowRoot;
        const inner=root.elementFromPoint?.(point.x,point.y);
        if(!inner||inner===element)break;
        element=inner;
    }
    return element;
}
function belongsToSurface(node:Node,surface:Element):boolean{
    for(let element=node instanceof Element?node:node.parentElement,depth=0;element&&depth<128;element=parent(element),depth++)
        if(element===surface)return true;
    return false;
}
export function hitAt(point:Point,path:EventTarget[]=[]):Hit|null{
    const surface=visibleSurface(point);
    if(!surface||!safeElement(surface))return null;
    const roots:ShadowRoot[]=[];
    let translated:ShadowRoot|undefined;
    for(let element:Element|null=surface,depth=0;element&&depth<128;element=parent(element),depth++){
        const own=readVisibleTranslationRoot(element);
        if(own){translated=own;break;}
        const root=element.getRootNode();
        if(root instanceof ShadowRoot&&!roots.includes(root))roots.push(root);
        if(element.shadowRoot&&!roots.includes(element.shadowRoot))roots.push(element.shadowRoot);
    }
    const budget={nodes:MAX_TREE_NODES,probes:MAX_GEOMETRY_PROBES};
    if(translated){
        const content=translated.querySelector<HTMLElement>('.fluent-read-single-content');
        return content&&!content.hidden?subtreeHit(content,point,budget):null;
    }
    if(isButtonInput(surface))return buttonHit(surface,point);
    const doc=document as CaretDocument;
    try{
        const caret=doc.caretPositionFromPoint?.(point.x,point.y,{shadowRoots:roots});
        if(caret&&belongsToSurface(caret.offsetNode,surface)){
            const hit=fromText(caret.offsetNode,caret.offset,point);if(hit)return hit;
        }
    }catch{/* Older browsers may not accept shadowRoots. */}
    try{
        const range=doc.caretRangeFromPoint?.(point.x,point.y);
        if(range&&belongsToSurface(range.startContainer,surface)){
            const hit=fromText(range.startContainer,range.startOffset,point);if(hit)return hit;
        }
    }catch{/* Geometry is the portable fallback. */}
    // Retargeted slotted children and pointer-events:none labels are still rendered
    // inside the actual hit surface. Never scan all of body as a fallback.
    if(surface===document.body||surface===document.documentElement)return null;
    for(const item of path){
        if(item instanceof Element&&item!==surface&&item.isConnected&&belongsToSurface(item,surface)
            &&Array.from(item.getClientRects()).some(rect=>contains(rect,point))){
            const hit=subtreeHit(item,point,budget);if(hit)return hit;
        }
    }
    return subtreeHit(surface,point,budget);
}
export function sameHit(a:Hit|null,b:Hit|null):boolean{
    return Boolean(a&&b&&a.node===b.node&&a.token.offset===b.token.offset&&a.token.surface===b.token.surface&&a.token.length===b.token.length);
}
export function selectionAt(point:Point,path:EventTarget[]):boolean{
    const selections=new Set<Selection|null|undefined>([window.getSelection()]);
    for(const item of path){
        if(!(item instanceof Element))continue;
        const root=readVisibleTranslationRoot(item)||item.shadowRoot;
        selections.add((root as (ShadowRoot&{getSelection?:()=>Selection|null})|null|undefined)?.getSelection?.());
    }
    for(const selection of selections){
        if(!selection||selection.isCollapsed)continue;
        for(let i=0;i<selection.rangeCount;i++){
            try{if(Array.from(selection.getRangeAt(i).getClientRects()).some(rect=>contains(rect,point)))return true;}
            catch{/* A stale selection is not an active drag. */}
        }
    }
    return false;
}
