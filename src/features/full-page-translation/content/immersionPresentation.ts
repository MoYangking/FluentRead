/** 仅在真实已登记译文槽中显示原文；不改宿主 Text、链接、属性或全文会话状态。 */
import {getTranslationOwnersForIndexedNode,getTranslationState} from './state';
import {readVisibleTranslationRoot} from './visibleTranslation';
const SLOT='.fluent-read-single-slot[data-fr-translation-owned="true"]';
const SOURCE_CLASS='fr-immersion-original';
export function immersionRootsFromEvent(event?: Event|null): ShadowRoot[] {
    const roots: ShadowRoot[]=[];
    for(const item of event?.composedPath() || []) {
        if(!(item instanceof Element))continue;
        const root=readVisibleTranslationRoot(item);
        if(root&&/^en(?:-|$)/iu.test(item.getAttribute('lang')||'')&&!roots.includes(root))roots.push(root);
    }
    return roots;
}
export function isImmersionTranslationRange(range: Range): boolean {
    const root=range.startContainer.getRootNode();
    if(root!==range.endContainer.getRootNode()||!(root instanceof ShadowRoot)||readVisibleTranslationRoot(root.host)!==root
        ||!/^en(?:-|$)/iu.test(root.host.getAttribute('lang')||''))return false;
    const span=root.querySelector<HTMLElement>('.fluent-read-single-content');
    return Boolean(span&&!span.hidden&&span.contains(range.startContainer)&&span.contains(range.endContainer));
}
export function toggleImmersionOriginal(host: Element): boolean {
    if(!host.matches(SLOT)||!/^en(?:-|$)/iu.test(host.getAttribute('lang')||''))return false;
    const owners=getTranslationOwnersForIndexedNode(host);
    const owner=owners.find(node=>getTranslationState(node)?.singleTextSlotHosts?.some(slot=>slot.host===host));
    const state=owner&&getTranslationState(owner);
    if(!state||state.phase!=='translated'||!state.singleTextSlotHosts?.length)return false;
    const slots=state.singleTextSlotHosts.map(slot=>({slot,root:readVisibleTranslationRoot(slot.host)}));
    if(slots.some(({slot,root})=>!root||slot.source.parentNode!==slot.host||slot.source.data!==slot.sourceValue))return false;
    const clicked=readVisibleTranslationRoot(host)?.querySelector<HTMLElement>('.fluent-read-single-content');
    if(!clicked)return false;
    const showOriginal=!clicked.hidden;
    for(const {slot,root} of slots) {
        const translation=root!.querySelector<HTMLElement>('.fluent-read-single-content');
        if(!translation)continue;
        let original=root!.querySelector<HTMLElement>('.'+SOURCE_CLASS);
        if(!original){
            original=slot.host.ownerDocument.createElement('span');original.className=SOURCE_CLASS;
            original.lang='zh';original.dir='auto';original.textContent=slot.sourceValue;
            original.hidden=true;root!.append(original);
        }
        translation.hidden=showOriginal;original.hidden=!showOriginal;
    }
    return true;
}
