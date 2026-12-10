/** 本地独立统计索引；词义、复习状态、收藏仍由既有 VocabularyBookRepository 持有。 */
import Dexie, {type Table} from 'dexie';
import {
    appendImmersionForm, emptyImmersionWord, immersionDay, immersionLemma, normalizeImmersionLevel,
    recentImmersionDays, IMMERSION_BATCH_MAX,
    type ImmersionWord, type ImmersionWordView, type ImmersionOccurrence, type ImmersionLevel, type ImmersionSummary,
} from './model';
interface Daily {id: string; day: string; word: string; seen: number; lookups: number; hoverLookups?:number}
import {immersionPageIdentity,isPageWordOrdinal,mergePageOccurrences,type OccurrenceRange} from './pageOccurrences';
/** Missing ranges denotes a pre-v2 page whose original occurrence count is unknowable. */
interface Page {id: string; ranges?:OccurrenceRange[]}
interface Level {word: string; levels: ImmersionLevel[]}
interface Meta {id: string; value: string}
export class ImmersionDatabase extends Dexie {
    words!: Table<ImmersionWord, string>;
    daily!: Table<Daily, string>;
    pages!: Table<Page, string>;
    levels!: Table<Level, string>;
    meta!: Table<Meta, string>;
    constructor(name = 'FluentReadEnglishImmersion') {
        super(name);
        this.version(1).stores({words: '&word,seen,lookups,lastSeen,lastLookup', daily: '&id,day,word',
            seen: '&id,day', pages: '&id', levels: '&word', meta: '&id'});
        // Only the obsolete three-day dedup table is dropped. Existing totals, lookup
        // history, vocabulary levels and the per-word page ledger are retained.
        this.version(2).stores({seen:null});
    }
}
export interface SavedWord {term: string; sourceLanguage: string; status?: string}
export class ImmersionRepository {
    constructor(readonly db = new ImmersionDatabase()) {}
    /** 页面地址只用于带本机随机盐的 SHA-256；不保存原始地址、标题、整句或查询参数。 */
    async pageKey(address: string): Promise<string> {
        const identity=immersionPageIdentity(address);
        const salt = await this.db.transaction('rw', this.db.meta, async () => {
            const previous = await this.db.meta.get('salt');
            if (previous) return previous.value;
            const value = crypto.randomUUID();
            await this.db.meta.put({id:'salt', value}); return value;
        });
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + '|' + identity));
        return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
    }

    async record(page: string, input: readonly ImmersionOccurrence[], now = Date.now()): Promise<void> {
        const day=immersionDay(new Date(now));
        const groups=new Map<string,Map<number,string>>();
        for(const entry of input.slice(0,IMMERSION_BATCH_MAX)){
            const word=immersionLemma(entry.surface);
            if(!word||!isPageWordOrdinal(entry.ordinal))continue;
            const ordinals=groups.get(word)||new Map<number,string>();
            ordinals.set(entry.ordinal,entry.surface.toLowerCase());groups.set(word,ordinals);
        }
        if(!groups.size)return;
        await this.db.transaction('rw',[this.db.words,this.db.daily,this.db.pages],async()=>{
            const words=[...groups.keys()];
            const pageIds=words.map(word=>word+'|'+page);
            const pages=await this.db.pages.bulkGet(pageIds);
            const updates:Array<{word:string;page:Page;forms:string[];newPage:boolean}>=[];
            for(const [index,word] of words.entries()){
                const previous=pages[index];
                // Legacy rows have no trustworthy ordinal history. Conservatively
                // freeze those page+word counts; do not guess or double-count them.
                // The optional encounter-only reset allows a clean recount.
                if(previous&&previous.ranges===undefined)continue;
                const ordinals=groups.get(word)!;
                const merged=mergePageOccurrences(previous?.ranges||[],[...ordinals.keys()]);
                if(!merged.fresh.length)continue;
                updates.push({word,page:{id:pageIds[index],ranges:merged.ranges},
                    forms:merged.fresh.map(ordinal=>ordinals.get(ordinal)!),newPage:!previous});
            }
            if(!updates.length)return;
            const prior=await this.db.words.bulkGet(updates.map(row=>row.word));
            const dailyIds=updates.map(row=>day+'|'+row.word);
            const daily=await this.db.daily.bulkGet(dailyIds);
            await this.db.words.bulkPut(updates.map(({word,forms,newPage},index)=>{
                const row=prior[index]||emptyImmersionWord(word);
                return {...row,seen:row.seen+forms.length,lastSeen:Math.max(row.lastSeen,now),
                    pages:row.pages+(newPage?1:0),forms:forms.reduce(appendImmersionForm,row.forms)};
            }));
            await this.db.daily.bulkPut(updates.map(({word,forms},index)=>({id:dailyIds[index],day,word,
                seen:(daily[index]?.seen||0)+forms.length,lookups:daily[index]?.lookups||0,hoverLookups:daily[index]?.hoverLookups||0})));
            await this.db.pages.bulkPut(updates.map(row=>row.page));
        });
    }
    /** Reset only passive encounter counts. Manual/hover lookups, dictionary levels,
     * the salted page identity and the original vocabulary book are not cleared. */
    async clearEncounters():Promise<void>{
        await this.db.transaction('rw',[this.db.words,this.db.daily,this.db.pages],async()=>{
            const words=await this.db.words.toArray(),daily=await this.db.daily.toArray();
            await this.db.words.bulkDelete(words.filter(row=>!row.lookups&&!row.hoverLookups).map(row=>row.word));
            await this.db.words.bulkPut(words.filter(row=>row.lookups||row.hoverLookups)
                .map(row=>({...row,seen:0,pages:0,lastSeen:0})));
            await this.db.daily.bulkDelete(daily.filter(row=>!row.lookups&&!row.hoverLookups).map(row=>row.id));
            await this.db.daily.bulkPut(daily.filter(row=>row.lookups||row.hoverLookups).map(row=>({...row,seen:0})));
            await this.db.pages.clear();
        });
    }
    async lookup(surface: string, now = Date.now(), kind:'manual'|'hover'='manual'): Promise<ImmersionWordView> {
        const word = immersionLemma(surface);
        if (!word) throw new Error('无效英文单词');
        const day = immersionDay(new Date(now)), id = day + '|' + word;
        return this.db.transaction('rw',[this.db.words,this.db.daily,this.db.levels],async () => {
            const previous = await this.db.words.get(word) || emptyImmersionWord(word);
            const row = {...previous, lookups:previous.lookups+(kind==='manual'?1:0),hoverLookups:(previous.hoverLookups||0)+(kind==='hover'?1:0),lastLookup:now,forms:appendImmersionForm(previous.forms,surface.toLowerCase())};
            const daily = await this.db.daily.get(id) || {id,day,word,seen:0,lookups:0};
            await this.db.words.put(row); await this.db.daily.put({...daily,lookups:daily.lookups+(kind==='manual'?1:0),hoverLookups:(daily.hoverLookups||0)+(kind==='hover'?1:0)});
            return {...row,today:daily.seen,levels:(await this.db.levels.get(word))?.levels || []};
        });
    }
    async readWord(surface: string): Promise<ImmersionWordView | null> {
        const word = immersionLemma(surface);
        if (!word) return null;
        const row = await this.db.words.get(word) || emptyImmersionWord(word);
        const day = immersionDay();
        return {...row,today:(await this.db.daily.get(day+'|'+word))?.seen || 0,levels:(await this.db.levels.get(word))?.levels || []};
    }
    async importLevels(rows: readonly {word:string;level:string}[]): Promise<number> {
        const entries = new Map<string, Set<ImmersionLevel>>();
        for (const row of rows.slice(0,100_000)) {
            const word = immersionLemma(row.word), level = normalizeImmersionLevel(row.level);
            if (!word || !level) continue;
            const set = entries.get(word) || new Set<ImmersionLevel>(); set.add(level); entries.set(word,set);
        }
        await this.db.transaction('rw',this.db.levels,async () => {
            const words = [...entries.keys()], current = await this.db.levels.bulkGet(words);
            await this.db.levels.bulkPut(words.map((word,i)=>({word,levels:[...new Set([...(current[i]?.levels || []),...entries.get(word)!])]})));
        });
        return entries.size;
    }
    async summary(saved: readonly SavedWord[], options: {search?:string;sort?:string;level?:string;offset?:number;limit?:number} = {}): Promise<ImmersionSummary> {
        const day = immersionDay(), dates = recentImmersionDays(7);
        const [words,daily,levels] = await Promise.all([this.db.words.toArray(),this.db.daily.where('day').anyOf(dates).toArray(),this.db.levels.toArray()]);
        const today = new Map(daily.filter(row=>row.day===day).map(row=>[row.word,row.seen]));
        const levelMap = new Map(levels.map(row=>[row.word,row.levels]));
        const savedMap = new Map<string,string>();
        for (const entry of saved) {
            if (!/^en(?:-|$)/iu.test(entry.sourceLanguage)) continue;
            const key = immersionLemma(entry.term);
            if (key && (savedMap.get(key) !== 'mastered' || entry.status === 'mastered')) savedMap.set(key,entry.status || 'new');
        }
        const search = (options.search || '').toLowerCase().trim(), level = normalizeImmersionLevel(options.level);
        const filtered = words.filter(row => (!search || row.word.includes(search) || row.forms.some(form=>form.includes(search)))
            && (!level || levelMap.get(row.word)?.includes(level)));
        filtered.sort((a,b)=>options.sort==='word'?a.word.localeCompare(b.word):
            options.sort==='hover'?(b.hoverLookups||0)-(a.hoverLookups||0)||a.word.localeCompare(b.word):options.sort==='lookups'?b.lookups-a.lookups||a.word.localeCompare(b.word):b.seen-a.seen||a.word.localeCompare(b.word));
        const offset = Math.max(0,Math.floor(options.offset || 0)), limit=Math.min(200,Math.max(1,Math.floor(options.limit || 100)));
        return {
            words:filtered.slice(offset,offset+limit).map(row=>({...row,today:today.get(row.word)||0,levels:levelMap.get(row.word)||[],status:savedMap.get(row.word)})),
            total:filtered.length, encountered:words.filter(row=>row.seen>0).length, queried:words.filter(row=>row.lookups>0).length,
            encounters:words.reduce((n,row)=>n+row.seen,0),lookups:words.reduce((n,row)=>n+row.lookups,0),hoverLookups:words.reduce((n,row)=>n+(row.hoverLookups||0),0),
            saved:savedMap.size,mastered:[...savedMap.values()].filter(status=>status==='mastered').length,
            days:dates.map(date=>{const rows=daily.filter(row=>row.day===date);return {day:date,seen:rows.reduce((n,row)=>n+row.seen,0),
                lookups:rows.reduce((n,row)=>n+row.lookups,0),hoverLookups:rows.reduce((n,row)=>n+(row.hoverLookups||0),0),unique:rows.filter(row=>row.seen>0).length};}),
        };
    }
    async exportData() {
        const [words,daily,levels]=await Promise.all([this.db.words.toArray(),this.db.daily.toArray(),this.db.levels.toArray()]);
        return {format:'fluentread-english-immersion',version:1,exportedAt:new Date().toISOString(),words,daily,levels};
    }
    async clear(): Promise<void> {
        await this.db.transaction('rw',[this.db.words,this.db.daily,this.db.pages,this.db.levels,this.db.meta],async()=>{
            await Promise.all([this.db.words.clear(),this.db.daily.clear(),this.db.pages.clear(),this.db.levels.clear(),this.db.meta.clear()]);
        });
    }
}
