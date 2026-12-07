/** 英语沉浸模式的纯候选和词形语义。 */
import {describe,expect,it} from 'vitest';
import {normalizeImmersionRatio,shouldImmerseText} from '@/src/core/config/englishImmersion';
import {immersionLemma,immersionTokens,recentImmersionDays,normalizeImmersionLevel,emptyImmersionWord,appendImmersionForm} from '@/src/features/english-immersion/model';
describe('English immersion',()=>{
    it('only translates Chinese-containing segments and uses stable ratios',()=>{
        expect(shouldImmerseText('中文菜单')).toBe(true);
        expect(shouldImmerseText('English')).toBe(false);
        expect(shouldImmerseText('日本語かな')).toBe(false);
        expect(shouldImmerseText('中文',0)).toBe(false);
        expect(shouldImmerseText('中文',50)).toBe(shouldImmerseText('中文',50));
        expect(normalizeImmersionRatio(undefined)).toBe(100);
        expect(normalizeImmersionRatio(200)).toBe(100);
        expect(normalizeImmersionRatio(-1)).toBe(0);
        expect(normalizeImmersionRatio(25.6)).toBe(26);
    });
    it('merges common forms but preserves meaningful words',()=>{
        expect(['RUN','running','ran','runs'].map(immersionLemma)).toEqual(['run','run','run','run']);
        expect(immersionLemma('studies')).toBe('study');
        expect(immersionLemma('glass')).toBe('glass');
        expect(immersionLemma('news')).toBe('news');
        expect(immersionLemma('123')).toBeNull();
        expect(immersionTokens('Read books, and run.').map(x=>x.surface)).toEqual(['read','books','and','run']);
        expect(immersionTokens('abc123')).toEqual([]);
    });
    it('does not infer vocabulary levels or mastery',()=>{
        expect(normalizeImmersionLevel('cet4')).toBe('CET-4');
        expect(normalizeImmersionLevel('B2')).toBe('B2');
        expect(normalizeImmersionLevel('unknown')).toBeUndefined();
        expect(emptyImmersionWord('run').lookups).toBe(0);
        expect(appendImmersionForm(['run'],'run')).toEqual(['run']);
        expect(recentImmersionDays(3,new Date(2026,11,7,12))).toEqual(['2026-12-05','2026-12-06','2026-12-07']);
    });
});
