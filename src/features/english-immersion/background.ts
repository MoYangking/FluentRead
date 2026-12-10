/** 所有统计写入和查询经既有后台消息路由；只有设置页可以枚举、导出或清除。 */
import browser from 'webextension-polyfill';
import {config, configReady} from '@/src/services/config/store';
import {isExtensionDisabledOnSite} from '@/src/core/site-rules/domain';
import type {BackgroundMessageHandler} from '@/src/services/messaging/backgroundRouter';
import {IMMERSION_BATCH_MAX, IMMERSION_MESSAGE, type ImmersionOccurrence} from './model';
import {ImmersionRepository, type SavedWord} from './repository';
import {isPageWordOrdinal,immersionPageIdentity} from './pageOccurrences';
interface SenderContext {sender?: {id?:string;url?:string;tab?:{id?:number;incognito?:boolean}}}
interface Message {type:string;action?:unknown;word?:unknown;entries?:unknown;options?:unknown;levels?:unknown;pageIdentity?:unknown}
export function createEnglishImmersionHandler<T extends SenderContext>(dependencies:{
    trustedSettings: (sender:T['sender'])=>boolean;
    saved:()=>Promise<readonly SavedWord[]>;
    repository?:ImmersionRepository;
}): BackgroundMessageHandler<T,Message> {
    let repository: ImmersionRepository | undefined = dependencies.repository;
    const db=()=>repository ??= new ImmersionRepository();
    return {
        type:IMMERSION_MESSAGE,
        async handle(message,context) {
            await configReady;
            const sender=context.sender;
            if (!sender || sender.id!==browser.runtime.id || sender.tab?.incognito===true || browser.extension.inIncognitoContext===true)
                return {success:false,error:'无痕窗口或非可信来源不可使用学习统计'};
            if (dependencies.trustedSettings(sender)) {
                if(message.action==='summary') {
                    const value=message.options && typeof message.options==='object' ? message.options as Record<string,unknown> : {};
                    const options={search:typeof value.search==='string'?value.search.slice(0,100):'',
                        sort:typeof value.sort==='string'?value.sort:'',
                        level:typeof value.level==='string'?value.level:'',
                        offset:typeof value.offset==='number'&&Number.isFinite(value.offset)?value.offset:0,
                        limit:typeof value.limit==='number'&&Number.isFinite(value.limit)?value.limit:100};
                    return {success:true,data:await db().summary(await dependencies.saved(),options)};
                }
                if(message.action==='export') return {success:true,data:await db().exportData()};
                if(message.action==='clear') {await db().clear();return {success:true};}
                if(message.action==='clearEncounters') {await db().clearEncounters();return {success:true};}
                if(message.action==='importLevels') {
                    if(!Array.isArray(message.levels)||message.levels.length>100_000) throw new Error('词汇等级表过大');
                    const rows=message.levels.filter((row):row is {word:string;level:string}=>Boolean(row&&typeof row==='object'&&typeof row.word==='string'&&typeof row.level==='string'));
                    return {success:true,data:await db().importLevels(rows)};
                }
                throw new Error('不支持的设置页学习操作');
            }
            if(!config.on||!config.englishImmersionEnabled||!sender?.url||!/^https?:\/\//iu.test(sender.url)||typeof sender.tab?.id!=='number'
                ||isExtensionDisabledOnSite(sender.url,config.disabledExtensionDomains)) return {success:false,error:'学习模式未启用'};
            if(message.action==='observe') {
                if(!Array.isArray(message.entries)||message.entries.length>IMMERSION_BATCH_MAX) throw new Error('遇见统计批次无效');
                // Reject a batch from a previous SPA route or an old key-based content script.
                if(message.pageIdentity!==immersionPageIdentity(sender.url))return {success:false,error:'页面已切换或统计协议已更新，请刷新页面'};
                const entries=message.entries.filter((row):row is ImmersionOccurrence=>Boolean(row&&typeof row==='object'&&isPageWordOrdinal(row.ordinal)&&typeof row.surface==='string'&&row.surface.length<=64));
                const page=await db().pageKey(sender.url);
                await db().record(page,entries);
                return {success:true};
            }
            if(typeof message.word!=='string'||message.word.length>64) throw new Error('无效英文单词');
            if(message.action==='lookup') return {success:true,data:await db().lookup(message.word)};
            if(message.action==='hoverLookup'&&config.englishImmersionHoverEnabled) return {success:true,data:await db().lookup(message.word,Date.now(),'hover')};
            if(message.action==='word') return {success:true,data:await db().readWord(message.word)};
            throw new Error('不支持的学习操作');
        },
    };
}
