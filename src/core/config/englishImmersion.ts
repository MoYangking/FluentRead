/** 英语沉浸模式的独立配置与全文调用标识；不改变普通翻译设置。 */
export const ENGLISH_IMMERSION_PROFILE = '__fluentread_english_immersion__';
export const ENGLISH_IMMERSION_DEFAULT_RATIO = 100;
export function normalizeImmersionRatio(value: unknown): number {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.min(100, Math.max(0, Math.round(value))) : ENGLISH_IMMERSION_DEFAULT_RATIO;
}
/** 稳定散列仅用于本机候选比例和文档内去重，不作密码学用途。 */
export function immersionHash(text: string, seed = 2166136261): string {
    let hash = seed >>> 0;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
}
export function shouldImmerseText(text: string, ratio = 100): boolean {
    if (!/\p{Script=Han}/u.test(text) || /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text)) return false;
    const normalized = normalizeImmersionRatio(ratio);
    return normalized === 100 || (normalized > 0 && Number.parseInt(immersionHash(text.trim()), 16) % 100 < normalized);
}
