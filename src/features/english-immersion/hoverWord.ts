/** Pure helpers for hit testing and the compact hover card. */
import {immersionTokens} from './model';
import type {WordCardData} from '@/src/features/selection-translation/services/wordCardMerge';
export type HoverToken = ReturnType<typeof immersionTokens>[number];
export interface HoverMeaning {partOfSpeech:string; text:string}
export interface HoverDefinition {phonetic:string; meanings:HoverMeaning[]}
export function hoverTokensAtOffset(text:string,offset:number):HoverToken[]{
    // A caret is between characters, so both adjacent candidates are possible.
    // The DOM caller must confirm that the pointer actually intersects their glyph box.
    if(!Number.isInteger(offset)||offset<0||offset>text.length)return [];
    // The dictionary accepts at most 64 characters. A bounded window keeps caret
    // lookup independent of article length; truncated edge tokens cannot reach offset.
    const start=Math.max(0,offset-66),end=Math.min(text.length,offset+66);
    return immersionTokens(text.slice(start,end)).map(token=>({...token,offset:token.offset+start}))
        .filter(token=>offset>=token.offset&&offset<=token.offset+token.length);
}
export function chineseHoverDefinition(card:WordCardData|null|undefined):HoverDefinition {
    const meanings:HoverMeaning[]=[];
    const seen=new Set<string>();
    for(const meaning of card?.meanings||[]){
        for(const definition of meaning.definitions){
            const translated=(definition.translatedDefinition||'').trim();
            const original=(definition.definition||'').trim();
            const text=(/\p{Script=Han}/u.test(translated)?translated:/\p{Script=Han}/u.test(original)?original:'').slice(0,220);
            if(!text||seen.has(text))continue;
            seen.add(text);meanings.push({partOfSpeech:meaning.partOfSpeech,text});
            if(meanings.length>=4)break;
        }
        if(meanings.length>=4)break;
    }
    return {phonetic:card?.phonetics.find(item=>item.text)?.text?.slice(0,100)||'',meanings};
}
