/** Stable page-local word ordinals, compact persistent interval ledger. */
import {immersionLemma,type ImmersionOccurrence} from './model';
export type OccurrenceRange=[first:number,last:number];
export const MAX_PAGE_WORD_ORDINAL=1_000_000;
/** Keep the previous salted URL identity so a migration cannot create a new page for old records.
 * Ignore ordinary anchors, tracking/search parameters; recognize hash-routed SPA documents.
 */
export function immersionPageIdentity(address:string):string {
    const url=new URL(address);
    const route=url.hash.startsWith('#/')||url.hash.startsWith('#!/')?url.hash.split('?')[0]:'';
    return url.origin+url.pathname+route;
}
export function isPageWordOrdinal(value:unknown):value is number{
    return typeof value==='number'&&Number.isSafeInteger(value)&&value>=1&&value<=MAX_PAGE_WORD_ORDINAL;
}
export function occurrenceId(word:string,ordinal:number):string{return word+'|'+ordinal;}
/** Ordinals are assigned from all eligible document text in reading order, not from
 * viewport order or ephemeral DOM paths. Scrolling may expose a previously unseen
 * ordinal, but reopening or rebuilding a page cannot add another copy of ordinal 1.
 */
export class PageWordOrdinals{
    private readonly totals=new Map<string,number>();
    next(surface:string):{word:string;entry:ImmersionOccurrence}|null{
        const word=immersionLemma(surface);
        if(!word)return null;
        const ordinal=(this.totals.get(word)||0)+1;
        if(!isPageWordOrdinal(ordinal))return null;
        this.totals.set(word,ordinal);
        return {word,entry:{surface,ordinal}};
    }
}
/** Inputs have at most one batch worth of distinct ordinals. Preserve holes (e.g.
 * visible occurrences 1 and 3, with 2 still offscreen). Compact adjacent ranges
 * so persistent dedup storage grows with real content, not with visits or dates.
 */
export function mergePageOccurrences(ranges:readonly OccurrenceRange[],ordinals:readonly number[]):{
    ranges:OccurrenceRange[];fresh:number[];
}{
    const sorted=[...new Set(ordinals.filter(isPageWordOrdinal))].sort((a,b)=>a-b);
    const fresh:number[]=[];let cursor=0;
    for(const ordinal of sorted){
        while(cursor<ranges.length&&ranges[cursor][1]<ordinal)cursor++;
        if(cursor===ranges.length||ranges[cursor][0]>ordinal)fresh.push(ordinal);
    }
    if(!fresh.length)return {ranges:ranges.map(range=>[...range]),fresh};
    const combined:OccurrenceRange[]=[];
    let ri=0,fi=0;
    while(ri<ranges.length||fi<fresh.length){
        const takeRange=ri<ranges.length&&(fi===fresh.length||ranges[ri][0]<=fresh[fi]);
        const next:OccurrenceRange=takeRange?[...ranges[ri++]]:[fresh[fi],fresh[fi++]];
        const last=combined.at(-1);
        if(last&&next[0]<=last[1]+1)last[1]=Math.max(last[1],next[1]);
        else combined.push(next);
    }
    return {ranges:combined,fresh};
}
