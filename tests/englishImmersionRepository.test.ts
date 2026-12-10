import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {PageWordOrdinals,immersionPageIdentity,mergePageOccurrences} from '@/src/features/english-immersion/pageOccurrences';
import {emptyImmersionWord,immersionDay} from '@/src/features/english-immersion/model';
import {afterEach,describe,expect,it} from 'vitest';
import {ImmersionDatabase,ImmersionRepository} from '@/src/features/english-immersion/repository';
const db=new ImmersionDatabase('EnglishImmersionRepositoryTest');
const repo=new ImmersionRepository(db);
afterEach(async()=>{await repo.clear();});
describe('English immersion persistent counts',()=>{
  it('deduplicates repeat scans and groups word forms while counting unique pages',async()=>{
    const a={ordinal:1,surface:'running'};
    const b={ordinal:2,surface:'ran'};
    await repo.record('page-one',[a,b,a]);
    await repo.record('page-one',[a,b]);
    await repo.record('page-two',[a]);
    await repo.lookup('runs');
    await repo.lookup('running',Date.now(),'hover');
    const word=await repo.readWord('run');
    expect(word).toMatchObject({word:'run',seen:3,lookups:1,hoverLookups:1,pages:2,today:3});
    expect(word?.forms).toEqual(expect.arrayContaining(['running','ran','runs']));
    expect((await repo.summary([])).encounters).toBe(3);
    expect((await repo.summary([])).hoverLookups).toBe(1);
    expect((await repo.summary([])).days.at(-1)?.hoverLookups).toBe(1);
  });
  it('keeps lifetime dedup across dates, imports only valid levels and reads real vocabulary status',async()=>{
    const a={ordinal:1,surface:'books'};
    const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);
    await repo.record('page-one',[a],yesterday.getTime());
    await repo.record('page-one',[a]);
    expect(await repo.importLevels([{word:'book',level:'A1'},{word:'book',level:'CET4'},{word:'123',level:'B1'},{word:'book',level:'invented'}])).toBe(1);
    const s=await repo.summary([{term:'book',sourceLanguage:'en',status:'mastered'}],{level:'A1'});
    expect(s.words[0]).toMatchObject({word:'book',seen:1,pages:1,today:0,status:'mastered'});
    expect(s.words[0].levels).toEqual(['A1','CET-4']);
    expect(s.mastered).toBe(1);
    expect((await repo.exportData()).words).toHaveLength(1);
  });
});

describe('Permanent page occurrence ledger',()=>{
  it('assigns page-local ordinals independently for each lemma and preserves holes',()=>{
    const order=new PageWordOrdinals();
    expect(['run','book','running','ran'].map(value=>order.next(value)?.entry.ordinal)).toEqual([1,1,2,3]);
    expect(mergePageOccurrences([[1,1],[3,5]],[1,2,3,7,7,6,0,NaN])).toEqual({ranges:[[1,7]],fresh:[2,6,7]});
    expect(mergePageOccurrences([[1,7]],[2,4,7])).toEqual({ranges:[[1,7]],fresh:[]});
  });
  it('normalizes anchors and query changes while preserving SPA hash routes',()=>{
    expect(immersionPageIdentity('https://example.org/page?utm_source=one#top')).toBe(immersionPageIdentity('https://example.org/page?utm_source=two#bottom'));
    expect(immersionPageIdentity('https://example.org/#/articles/1?tracking=abc')).not.toBe(immersionPageIdentity('https://example.org/#/articles/2'));
  });
  it('counts three positions once across retranslation, multiple tabs, days and database reopen',async()=>{
    const name='ImmersionPersistentReopen-'+crypto.randomUUID();
    let first=new ImmersionDatabase(name);
    const repository=new ImmersionRepository(first);
    const words=[1,2,3].map(ordinal=>({ordinal,surface:'development'}));
    const past=new Date();past.setDate(past.getDate()-8);
    const page=await repository.pageKey('https://example.org/one');
    // See first and third, then the previously offscreen second.
    await repository.record(page,[words[0],words[2]],past.getTime());
    await repository.record(page,[words[1]],past.getTime());
    await Promise.all([repository.record(page,words),repository.record(page,words.map(entry=>({...entry,surface:'Development'})))]);
    expect(await repository.readWord('development')).toMatchObject({seen:3,pages:1,today:0});
    first.close();
    first=new ImmersionDatabase(name);
    const reopened=new ImmersionRepository(first);
    try{
      expect(await reopened.pageKey('https://example.org/one?utm_medium=repeat#top')).toBe(page);
      await reopened.record(page,words);
      expect(await reopened.readWord('development')).toMatchObject({seen:3,pages:1,today:0});
      const other=await reopened.pageKey('https://example.org/two');
      await reopened.record(other,words.slice(0,2));
      await reopened.record(other,words.slice(0,2));
      expect(await reopened.readWord('development')).toMatchObject({seen:5,pages:2,today:2});
      await reopened.record(page,[{ordinal:4,surface:'development'}]);
      expect(await reopened.readWord('development')).toMatchObject({seen:6,pages:2,today:3});
    }finally{await first.delete();}
  });
  it('preserves v1 totals without guessing old page multiplicity and resets only encounters on request',async()=>{
    const name='ImmersionLegacy-'+crypto.randomUUID(),legacy=new Dexie(name);
    legacy.version(1).stores({words:'&word,seen,lookups,lastSeen,lastLookup',daily:'&id,day,word',seen:'&id,day',pages:'&id',levels:'&word',meta:'&id'});
    const day=immersionDay();
    await legacy.table('words').put({...emptyImmersionWord('book'),seen:9,pages:1,lookups:3,hoverLookups:2,forms:['book','books']});
    await legacy.table('pages').put({id:'book|old-page'});
    await legacy.table('daily').put({id:day+'|book',day,word:'book',seen:9,lookups:3,hoverLookups:2});
    await legacy.table('levels').put({word:'book',levels:['A1']});
    await legacy.table('seen').put({id:day+'|old-page|obsolete',day});
    legacy.close();
    const upgraded=new ImmersionDatabase(name),repository=new ImmersionRepository(upgraded);
    try{
      await repository.record('old-page',[{ordinal:1,surface:'book'},{ordinal:2,surface:'books'}]);
      expect(await repository.readWord('book')).toMatchObject({seen:9,pages:1,lookups:3,hoverLookups:2,levels:['A1']});
      await repository.record('new-page',[{ordinal:1,surface:'book'}]);
      expect(await repository.readWord('book')).toMatchObject({seen:10,pages:2});
      await repository.clearEncounters();
      expect(await repository.readWord('book')).toMatchObject({seen:0,pages:0,today:0,lookups:3,hoverLookups:2,levels:['A1']});
      await repository.record('old-page',[{ordinal:1,surface:'book'},{ordinal:2,surface:'books'}]);
      expect(await repository.readWord('book')).toMatchObject({seen:2,pages:1,today:2,lookups:3,hoverLookups:2});
    }finally{await upgraded.delete();}
  });
});
