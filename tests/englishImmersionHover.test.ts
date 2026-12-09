import {describe,it,expect} from 'vitest';
import {hoverTokensAtOffset,chineseHoverDefinition} from '@/src/features/english-immersion/hoverWord';
import type {WordCardData} from '@/src/features/selection-translation/services/wordCardMerge';
describe('English immersion hover helpers',()=>{
    it('resolves a word without guessing across whitespace or digits',()=>{
        expect(hoverTokensAtOffset('Read books, and run.',7).map(t=>t.surface)).toEqual(['books']);
        expect(hoverTokensAtOffset('read   books',5)).toEqual([]);
        expect(hoverTokensAtOffset('abc123',1)).toEqual([]);
        expect(hoverTokensAtOffset("don't stop",3).map(t=>t.surface)).toEqual(["don't"]);
        expect(hoverTokensAtOffset('中文Development进展',6).map(t=>t.surface)).toEqual(['development']);
        expect(hoverTokensAtOffset('well‑being',6).map(t=>t.surface)).toEqual(['well-being']);
        const prefix='Earlier text '.repeat(3000);
        expect(hoverTokensAtOffset(prefix+'Knowledge',prefix.length+4)).toEqual([{surface:'knowledge',offset:prefix.length,length:9}]);
        expect(hoverTokensAtOffset('café',1)).toEqual([]);
    });
    it('prefers real Chinese definitions and deduplicates meanings',()=>{
        const card:WordCardData={word:'run',normalizedWord:'run',phonetics:[{text:'/rʌn/'}],sources:[],
            meanings:[{partOfSpeech:'verb',definitions:[{definition:'move quickly',translatedDefinition:'跑；奔跑'},{definition:'跑；奔跑'},{definition:'operate',translatedDefinition:'运行'},{definition:'English only'}]}]};
        expect(chineseHoverDefinition(card)).toEqual({phonetic:'/rʌn/',meanings:[{partOfSpeech:'verb',text:'跑；奔跑'},{partOfSpeech:'verb',text:'运行'}]});
        expect(chineseHoverDefinition(null).meanings).toEqual([]);
    });
});
