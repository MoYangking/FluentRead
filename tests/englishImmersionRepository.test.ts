import 'fake-indexeddb/auto';
import {afterEach,describe,expect,it} from 'vitest';
import {ImmersionDatabase,ImmersionRepository} from '@/src/features/english-immersion/repository';
const db=new ImmersionDatabase('EnglishImmersionRepositoryTest');
const repo=new ImmersionRepository(db);
afterEach(async()=>{await repo.clear();});
describe('English immersion persistent counts',()=>{
  it('deduplicates repeat scans and groups word forms while counting unique pages',async()=>{
    const a={key:'0000000000000001',surface:'running'};
    const b={key:'0000000000000002',surface:'ran'};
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
  it('keeps independent dates, imports only valid levels and reads real vocabulary status',async()=>{
    const a={key:'0000000000000003',surface:'books'};
    const yesterday=new Date();yesterday.setDate(yesterday.getDate()-1);
    await repo.record('page-one',[a],yesterday.getTime());
    await repo.record('page-one',[a]);
    expect(await repo.importLevels([{word:'book',level:'A1'},{word:'book',level:'CET4'},{word:'123',level:'B1'},{word:'book',level:'invented'}])).toBe(1);
    const s=await repo.summary([{term:'book',sourceLanguage:'en',status:'mastered'}],{level:'A1'});
    expect(s.words[0]).toMatchObject({word:'book',seen:2,pages:1,today:1,status:'mastered'});
    expect(s.words[0].levels).toEqual(['A1','CET-4']);
    expect(s.mastered).toBe(1);
    expect((await repo.exportData()).words).toHaveLength(1);
  });
});
