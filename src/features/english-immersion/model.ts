/** 纯词汇统计模型：保留遇见与主动查词的独立含义，不以查词频率猜测掌握程度。 */
import {normalizeEnglishWord} from '@/src/features/selection-translation/services/wordNormalization';
export const IMMERSION_MESSAGE = 'fluentReadEnglishImmersion';
export const IMMERSION_BATCH_MAX = 250;
export const IMMERSION_LEVELS = ['CET-4', 'CET-6', 'A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
export type ImmersionLevel = typeof IMMERSION_LEVELS[number];
export interface ImmersionWord {
    word: string;
    seen: number;
    lookups: number;
    hoverLookups?: number;
    pages: number;
    lastSeen: number;
    lastLookup: number;
    forms: string[];
}
export interface ImmersionWordView extends ImmersionWord {
    today: number;
    levels: ImmersionLevel[];
    status?: string;
}
export interface ImmersionOccurrence { ordinal: number; surface: string }
export interface ImmersionDay {day: string; seen: number; lookups: number; hoverLookups: number; unique: number}
export interface ImmersionSummary {
    words: ImmersionWordView[];
    total: number;
    encountered: number;
    queried: number;
    encounters: number;
    lookups: number;
    hoverLookups: number;
    saved: number;
    mastered: number;
    days: ImmersionDay[];
}
export interface ImmersionReply<T> {success: boolean; data?: T; error?: string}
const irregular: Readonly<Record<string, string>> = Object.freeze({
    am:'be', is:'be', are:'be', was:'be', were:'be', been:'be', being:'be',
    has:'have', had:'have', having:'have', does:'do', did:'do', done:'do', doing:'do',
    goes:'go', went:'go', gone:'go', going:'go', runs:'run', ran:'run', running:'run',
    ate:'eat', eaten:'eat', eating:'eat', eats:'eat', drank:'drink', drunk:'drink', drinks:'drink', drinking:'drink',
    took:'take', taken:'take', taking:'take', takes:'take', gave:'give', given:'give', giving:'give', gives:'give',
    made:'make', making:'make', makes:'make', got:'get', gotten:'get', getting:'get', gets:'get',
    came:'come', coming:'come', comes:'come', saw:'see', seen:'see', seeing:'see', sees:'see',
    knew:'know', known:'know', knows:'know', knowing:'know', thought:'think', thinks:'think', thinking:'think',
    bought:'buy', buys:'buy', buying:'buy', brought:'bring', brings:'bring', bringing:'bring',
    wrote:'write', written:'write', writing:'write', writes:'write', spoke:'speak', spoken:'speak', speaks:'speak',
    said:'say', says:'say', saying:'say', told:'tell', tells:'tell', telling:'tell', found:'find', finds:'find',
    children:'child', men:'man', women:'woman', mice:'mouse', teeth:'tooth', feet:'foot',
    people:'person', geese:'goose', leaves:'leaf', knives:'knife', lives:'life',
    studies:'study', studied:'study', studying:'study', teaches:'teach', taught:'teach', teaching:'teach',
    learns:'learn', learned:'learn', learnt:'learn', learning:'learn', better:'good', best:'good',
    worse:'bad', worst:'bad', used:'use', uses:'use', using:'use', works:'work', worked:'work', working:'work',
    changes:'change', changed:'change', changing:'change', plays:'play', played:'play', playing:'play',
    watches:'watch', watched:'watch', watching:'watch', reads:'read', reading:'read', books:'book',
});
/** 保守处理明确的不规则词形与常见复数。歧义词保留表面词形，避免把 glass/news 等截错。 */
export function immersionLemma(input: string): string | null {
    const normalized = normalizeEnglishWord(input);
    if (!normalized) return null;
    const word = normalized.replace(/'s$/u, '');
    if (Object.hasOwn(irregular, word)) return irregular[word];
    if (/^[a-z]{3,}ies$/u.test(word)) return word.slice(0, -3) + 'y';
    if (/^[a-z]{2,}(?:ches|shes|xes|zzes)$/u.test(word)) return word.slice(0, -2);
    if (/^[a-z]{4,}s$/u.test(word) && !/(?:ss|us|is|ous|ics|ness|news|series|species|means|always|perhaps)$/u.test(word))
        return word.slice(0, -1);
    return word;
}
export function immersionTokens(text: string): Array<{surface: string; offset: number; length: number}> {
    const tokens: Array<{surface: string; offset: number; length: number}> = [];
    for (const match of text.matchAll(/[A-Za-z]+(?:[-‐‑'‘’ʼ][A-Za-z]+)*/gu)) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        // 中英紧邻时汉字本身就是词边界；仍禁止从数字、标识符或带重音的拉丁单词截取半词。
        if (/[\p{Script=Latin}\p{M}\p{N}_]/u.test(text[start - 1] || '') || /[\p{Script=Latin}\p{M}\p{N}_]/u.test(text[end] || '')) continue;
        const surface = normalizeEnglishWord(match[0]);
        if (surface && immersionLemma(surface)) tokens.push({surface, offset: start, length: match[0].length});
    }
    return tokens;
}
export function immersionDay(now = new Date()): string {
    return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}
export function recentImmersionDays(count: number, now = new Date()): string[] {
    return Array.from({length: count}, (_, i) => {
        const day = new Date(now); day.setDate(day.getDate() - count + i + 1); return immersionDay(day);
    });
}
export function normalizeImmersionLevel(value: unknown): ImmersionLevel | undefined {
    if (typeof value !== 'string') return undefined;
    const level = value.trim().toUpperCase().replace(/^CET([46])$/u, 'CET-$1');
    return IMMERSION_LEVELS.find(item => item === level);
}
export function emptyImmersionWord(word: string): ImmersionWord {
    return {word, seen: 0, lookups: 0, hoverLookups:0, pages: 0, lastSeen: 0, lastLookup: 0, forms: []};
}
export function appendImmersionForm(forms: string[], surface: string): string[] {
    return [...new Set([...forms, surface])].slice(-16);
}
