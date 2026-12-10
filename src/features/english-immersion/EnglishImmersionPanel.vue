<!-- 学习中心中的完整英语沉浸模式设置、词汇统计和本地导出。 -->
<template>
  <section class="fr-immersion-panel">
    <h2>英语沉浸学习</h2>
    <p>开启后自动把中文网页的正文、菜单和按钮翻译成英文。单击非链接译文段落可切换原文；鼠标悬停在英文单词上即可查看中文释义，右键仍可打开完整词卡。</p>
    <fieldset :disabled="busy">
      <legend>沉浸设置</legend>
      <label><input type="checkbox" :checked="settings.enabled" @change="setEnabled(($event.target as HTMLInputElement).checked)"> 自动英语沉浸模式</label>
      <label><input type="checkbox" :checked="settings.hover" @change="save({englishImmersionHoverEnabled:($event.target as HTMLInputElement).checked})"> 鼠标悬停显示单词释义</label>
      <label>悬停延迟：{{settings.hoverDelay}} 毫秒 <input type="range" min="150" max="1200" step="50" :value="settings.hoverDelay" @change="save({englishImmersionHoverDelay:Number(($event.target as HTMLInputElement).value)})"></label>
      <label>英文化比例：{{ settings.ratio }}% <input type="range" min="0" max="100" step="5" :value="settings.ratio" @change="setRatio(Number(($event.target as HTMLInputElement).value))"></label>
      <label><input type="checkbox" :checked="settings.free" @change="save({englishImmersionUseFreeTranslation:($event.target as HTMLInputElement).checked})"> 使用 FluentRead 免费翻译组合（关闭则使用已有服务）</label>
      <label><input type="checkbox" :checked="settings.autoSave" @change="save({englishImmersionAutoSave:($event.target as HTMLInputElement).checked})"> 主动右键查询并获得释义后，将新单词自动收藏</label>
    </fieldset>
    <p class="fr-immersion-note">遇见 = 词首次进入前台可视区域。同一页面同一个词的第 1、2、3 次出现分别计数，刷新、重新翻译、跨日访问或多标签页不会重复累计。今日表示今天首次新增的遇见次数。右键查询与成功显示中文释义的悬停查询分别统计；同一位置短时间重复悬停不重复计数。词形合并采用保守规则；掌握状态来自原有生词本复习。统计不保存网页地址原文、标题或整页内容，不在无痕窗口记录。</p>
    <p v-if="saveError" role="alert">{{ saveError }}</p>
    <p v-else-if="saveMessage" role="status" class="fr-immersion-save-status">{{saveMessage}}</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <div v-if="summary" class="fr-immersion-totals">
      <div><strong>{{summary.encountered}}</strong>接触词汇</div><div><strong>{{summary.encounters}}</strong>累计遇见</div>
      <div><strong>{{summary.lookups}}</strong>右键查询</div><div><strong>{{summary.hoverLookups}}</strong>悬停查词</div><div><strong>{{summary.saved}}</strong>生词本词汇</div>
      <div><strong>{{summary.mastered}}</strong>已掌握</div>
    </div>
    <h3>最近七天</h3>
    <table v-if="summary"><thead><tr><th>日期</th><th>新增遇见</th><th>不同单词</th><th>右键</th><th>悬停</th></tr></thead>
      <tbody><tr v-for="day in summary.days" :key="day.day"><td>{{day.day}}</td><td>{{day.seen}}</td><td>{{day.unique}}</td><td>{{day.lookups}}</td><td>{{day.hoverLookups}}</td></tr></tbody></table>
    <h3>词汇记录</h3>
    <div class="fr-immersion-actions">
      <input v-model="search" placeholder="搜索单词或词形" aria-label="搜索单词" @input="scheduleRefresh">
      <select v-model="sort" aria-label="排序" @change="reloadFirst"><option value="seen">按遇见次数</option><option value="lookups">按右键次数</option><option value="hover">按悬停次数</option><option value="word">按字母</option></select>
      <select v-model="level" aria-label="词汇等级" @change="reloadFirst"><option value="">全部等级</option><option v-for="item in IMMERSION_LEVELS" :key="item">{{item}}</option></select>
      <button type="button" @click="refresh">刷新</button>
    </div>
    <table v-if="summary"><thead><tr><th>词汇</th><th>遇见</th><th>今日新增</th><th>右键</th><th>悬停</th><th>网页</th><th>等级</th><th>状态</th></tr></thead>
      <tbody><tr v-for="row in summary.words" :key="row.word"><td><strong>{{row.word}}</strong><small>{{row.forms.join(', ')}}</small></td>
        <td>{{row.seen}}</td><td>{{row.today}}</td><td>{{row.lookups}}</td><td>{{row.hoverLookups||0}}</td><td>{{row.pages}}</td><td>{{row.levels.join(', ')||'—'}}</td><td>{{statusLabel(row.status)}}</td></tr>
      <tr v-if="!summary.words.length"><td colspan="8">还没有匹配的记录</td></tr></tbody></table>
    <div v-if="summary" class="fr-immersion-actions">
      <button type="button" :disabled="offset===0" @click="offset=Math.max(0,offset-100);refresh()">上一页</button>
      <span>{{summary.total ? offset+1 : 0}}–{{Math.min(offset+100,summary.total)}} / {{summary.total}}</span>
      <button type="button" :disabled="offset+100>=summary.total" @click="offset+=100;refresh()">下一页</button>
    </div>
    <h3>本地数据管理</h3>
    <p class="fr-immersion-note">旧版本已累计的遇见次数原样保留；旧网页的已记录单词采用保守冻结，避免再次计数。如希望按新规则重新统计，可仅重置遇见统计，再刷新已打开的网页。悬停、右键查询、等级表及生词本不受影响。</p>
    <p>可导入有权使用的 CET-4、CET-6 或 CEFR 词汇表 CSV（每行 word,level）。未导入词库的词不猜测等级。</p>
    <div class="fr-immersion-actions">
      <label>导入等级表 <input type="file" accept=".csv,.txt" @change="importLevels"></label>
      <button type="button" @click="exportData">导出 JSON</button>
      <button type="button" @click="clearEncounters">仅重置遇见统计</button>
      <button type="button" @click="clearData">清空统计及等级表</button>
    </div>
  </section>
</template>
<script setup lang="ts">
import {onBeforeUnmount,onMounted,ref} from 'vue';
import browser from 'webextension-polyfill';
import {config,configReady,subscribeConfig,requestConfigPatch} from '@/src/services/config/store';
import {sendRuntimeMessage} from '@/src/platform/browser/runtimeMessages';
import type {Config} from '@/src/core/config/model';
import {IMMERSION_MESSAGE,IMMERSION_LEVELS,type ImmersionReply,type ImmersionSummary} from './model';
const props=defineProps<{isVisible?:()=>boolean}>();
const readSettings=()=>({enabled:config.englishImmersionEnabled,ratio:config.englishImmersionRatio,hover:config.englishImmersionHoverEnabled,hoverDelay:config.englishImmersionHoverDelay,free:config.englishImmersionUseFreeTranslation,autoSave:config.englishImmersionAutoSave});
const settings=ref(readSettings()),busy=ref(false),error=ref(''),saveError=ref(''),saveMessage=ref(''),summary=ref<ImmersionSummary|null>(null);
const search=ref(''),sort=ref('seen'),level=ref(''),offset=ref(0);
let active=true,revision=0,timer:number|undefined,poll:number|undefined;
const unsubscribe=subscribeConfig(()=>{settings.value=readSettings();});
async function send<T>(action:string,fields:Record<string,unknown>={}):Promise<T> {
    const result=await browser.runtime.sendMessage({type:IMMERSION_MESSAGE,action,...fields}) as ImmersionReply<T>;
    if(!result?.success)throw new Error(result?.error||'学习统计请求失败');
    return result.data as T;
}
async function save(patch:Partial<Config>){
    if(busy.value)return;busy.value=true;saveError.value='';saveMessage.value='';
    try{
        await configReady;
        // Options pages are configuration clients, never storage write owners. Keep the
        // existing background CAS/revision protocol, including for in-page settings.
        await requestConfigPatch(patch,sendRuntimeMessage);
        saveMessage.value='设置已保存';
    }
    catch(cause){saveError.value=String(cause);}
    finally{settings.value=readSettings();busy.value=false;}
}
function setEnabled(enabled:boolean) {
    // 明示开启所需既有功能，避免建立第二套右键、词书或翻译配置。
    void save(enabled?{englishImmersionEnabled:true,on:true,contextMenuEnabled:true,
        contextMenuEntries:{...config.contextMenuEntries,translateSelection:true},
        disableSelectionTranslator:false,selectionTranslatorMode:'bilingual',vocabularyBookEnabled:true,
        vocabularyReencounterEnabled:true}: {englishImmersionEnabled:false});
}
function setRatio(ratio:number){void save({englishImmersionRatio:ratio});}
async function refresh(){
    if(!active||props.isVisible?.()===false)return;
    const owner=++revision;
    try{
        const value=await send<ImmersionSummary>('summary',{options:{search:search.value,sort:sort.value,level:level.value,offset:offset.value,limit:100}});
        if(active&&owner===revision){summary.value=value;error.value='';}
    }catch(cause){if(active&&owner===revision)error.value=String(cause);}
}
function reloadFirst(){offset.value=0;void refresh();}
function scheduleRefresh(){if(timer!==undefined)window.clearTimeout(timer);timer=window.setTimeout(reloadFirst,250);}
function statusLabel(status?:string){return ({new:'生词',learning:'学习中',familiar:'熟悉',mastered:'已掌握'} as Record<string,string>)[status||'']||'未收藏';}
async function importLevels(event:Event){
    const input=event.target as HTMLInputElement,file=input.files?.[0];if(!file)return;
    try{
        if(file.size>8_000_000)throw new Error('词表不得超过 8 MB');
        const rows=(await file.text()).split(/\r?\n/u).map(line=>line.trim().split(/[,;\t]/u)).filter(row=>row.length>=2)
            .map(([word,level])=>({word:word.replace(/^"|"$/gu,''),level:level.replace(/^"|"$/gu,'')}));
        if(rows.length>100_000)throw new Error('最多导入 100000 行');
        await send('importLevels',{levels:rows});reloadFirst();
    }catch(cause){error.value=String(cause);}finally{input.value='';}
}
async function exportData(){
    try{
        const data=await send<unknown>('export');
        const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
        const link=document.createElement('a');link.href=url;link.download='fluentread-english-immersion.json';link.click();
        window.setTimeout(()=>URL.revokeObjectURL(url),1000);
    }catch(cause){error.value=String(cause);}
}
async function clearEncounters(){
    if(!window.confirm('仅清空遇见次数、每日新增遇见及页面去重记录？原有悬停、右键查询、词汇等级和生词本均保留。操作后请刷新已打开的网页。'))return;
    try{await send('clearEncounters');reloadFirst();}catch(cause){error.value=String(cause);}
}
async function clearData(){
    if(!window.confirm('清空全部英语遇见、查询统计及导入的等级表？原有生词本和复习记录不受影响。'))return;
    try{await send('clear');reloadFirst();}catch(cause){error.value=String(cause);}
}
onMounted(()=>{void configReady.then(()=>{if(active){settings.value=readSettings();void refresh();}});poll=window.setInterval(()=>{void refresh();},15000);});
onBeforeUnmount(()=>{active=false;revision++;unsubscribe();if(timer!==undefined)window.clearTimeout(timer);if(poll!==undefined)window.clearInterval(poll);});
</script>
<style scoped>
.fr-immersion-panel{display:grid;gap:14px;padding:16px;overflow:auto}
.fr-immersion-panel h2,.fr-immersion-panel h3,.fr-immersion-panel p{margin:0}
.fr-immersion-panel fieldset{display:grid;gap:10px;border:1px solid currentColor;border-radius:8px;padding:12px}
.fr-immersion-panel label{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.fr-immersion-note{font-size:12px;opacity:.85}
.fr-immersion-totals{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:8px}
.fr-immersion-totals div{display:grid;gap:4px;padding:12px;border:1px solid color-mix(in srgb,currentColor 20%,transparent);border-radius:8px}
.fr-immersion-totals strong{font-size:24px;font-variant-numeric:tabular-nums}
.fr-immersion-panel table{border-collapse:collapse;width:100%;font-size:13px}
.fr-immersion-panel th,.fr-immersion-panel td{text-align:left;padding:8px;border-bottom:1px solid color-mix(in srgb,currentColor 20%,transparent)}
.fr-immersion-panel small{display:block;opacity:.7}
.fr-immersion-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.fr-immersion-actions input,.fr-immersion-actions select,.fr-immersion-actions button{padding:6px 9px;border:1px solid color-mix(in srgb,currentColor 35%,transparent);border-radius:6px;background:transparent;color:inherit}
</style>
