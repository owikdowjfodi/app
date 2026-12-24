const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
function app(seed={}){
  const memory=new Map(Object.entries(seed).map(([k,v])=>[k,JSON.stringify(v)]));
  const scheduled=[];
  const ctx={console:{log(){},warn(){}},document:{getElementById(){return null},querySelector(){return null},querySelectorAll(){return []},addEventListener(){}},navigator:{},location:{protocol:'file:',hash:''},addEventListener(){},setTimeout(fn,ms){scheduled.push(ms);return scheduled.length},clearTimeout(){},setInterval(){},clearInterval(){},URL,Blob,AbortController,Date,Math,Promise,Map,Set,localStorage:{getItem(k){return memory.get(k)??null},setItem(k,v){memory.set(k,v)}}};
  ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const inline=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]).find(s=>s.includes('function lsGet('));
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../vocabulary.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../practice.js'),'utf8'),ctx);
  vm.runInContext(inline,ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../enhancements.js'),'utf8'),ctx);
  return {ctx,memory,scheduled};
}
test('真實主程式與新增模組相容；舊文件在無 IndexedDB 時仍可保存超過四份',async()=>{
  const {ctx}=app({reader_docs:[{id:'old',name:'old.txt',text:'Legacy English text.',at:1}]});
  await ctx.WEUpgrade.documentReady;
  for(let i=0;i<5;i++) await ctx.readerOpenText('new.txt','Version '+i+' of an English document.');
  await ctx.WEUpgrade.flushDocuments();
  assert.equal(ctx.WEUpgrade.getDocuments().length,6);
  assert.ok(ctx.WEUpgrade.getDocuments().some(d=>d.id==='old'));
});
test('真實備份程式可選文件、排除金鑰，且從同步套用文件不會循環排程同步',async()=>{
  const {ctx,memory,scheduled}=app({reader_docs:[{id:'old',name:'old',text:'Original.',at:1}],gsync_settings:{email:'test@example.invalid',auto:true},we_upgrade_prefs_v1:{includeDocuments:true},ai_settings:{apiKey:'TEST_ONLY_NOT_A_REAL_KEY'}});
  await ctx.WEUpgrade.documentReady;
  const snapshot=ctx.gsSnapshot();
  assert.equal(snapshot.data.reader_docs.length,1);assert.ok(!('ai_settings' in snapshot.data));
  const before=scheduled.filter(x=>x===6000).length;
  ctx.gsApply({reader_docs:[{id:'new',name:'remote',text:'Remote.',at:2}]});
  await ctx.WEUpgrade.flushDocuments();
  assert.equal(ctx.WEUpgrade.getDocuments().length,2);
  assert.equal(scheduled.filter(x=>x===6000).length,before);
  memory.set('we_upgrade_prefs_v1',JSON.stringify({includeDocuments:false}));
  assert.ok(!('reader_docs' in ctx.gsSnapshot().data));
});
test('長文前段預覽不會裁掉完整整理後文字或抽取原文',async()=>{
  const {ctx}=app();await ctx.WEUpgrade.documentReady;
  ctx.weConfirm=async()=>false;
  const raw='123\n\n'+'English document. '.repeat(5000)+'END_OF_DOCUMENT';
  await ctx.readerOpenText('long.txt',raw);
  const stored=ctx.WEUpgrade.getDocuments()[0];
  assert.ok(stored.text.length>80000);assert.equal(stored.rawText,raw);assert.ok(stored.text.endsWith('END_OF_DOCUMENT'));
  assert.equal(vm.runInContext('readerState.text.length',ctx),80000);
});
test('Google 雲端下載失敗時停止同步，不上傳、不誤報成功',async()=>{
 const {ctx}=app({gsync_settings:{email:'test@example.invalid',clientId:'123-test.apps.googleusercontent.com'}});await ctx.WEUpgrade.documentReady;
 let writes=0;ctx.gsFindRemoteFile=async()=>({id:'remote'});ctx.gsDownloadRemote=async()=>{throw new Error('offline')};ctx.gsUploadRemote=async()=>{writes++;return 'remote'};
 const r=await ctx.gsyncSync({silent:true});assert.equal(r.ok,false);assert.equal(writes,0);assert.equal(ctx.gsGet().lastSyncAt,undefined);assert.match(ctx.gsGet().lastError,/offline/);
});
test('Google 備份需讀回相同內容才記錄成功；讀回不符保留失敗狀態',async()=>{
 const {ctx}=app({reader_docs:[{id:'test',name:'test.txt',text:'Test only.',at:1}],we_upgrade_prefs_v1:{includeDocuments:true},gsync_settings:{email:'test@example.invalid',clientId:'123-test.apps.googleusercontent.com'}});await ctx.WEUpgrade.documentReady;
 ctx.gsFindRemoteFile=async()=>null;let uploaded;ctx.gsUploadRemote=async p=>{uploaded=JSON.parse(JSON.stringify(p));return 'new'};ctx.gsDownloadRemote=async()=>uploaded;
 assert.equal((await ctx.gsyncSync({silent:true})).ok,true);assert.ok(ctx.gsGet().lastSyncAt);
 ctx.gsDownloadRemote=async()=>({...uploaded,data:{}});assert.equal((await ctx.gsyncSync({silent:true})).ok,false);assert.match(ctx.gsGet().lastError,/未能確認/);
});
test('Google 已存在但無效的雲端備份不會被本機資料覆寫',async()=>{
 const {ctx}=app({gsync_settings:{email:'test@example.invalid',clientId:'123-test.apps.googleusercontent.com'}});await ctx.WEUpgrade.documentReady;let writes=0;ctx.gsFindRemoteFile=async()=>({id:'remote'});ctx.gsDownloadRemote=async()=>({data:{}});ctx.gsUploadRemote=async()=>{writes++};
 assert.equal((await ctx.gsyncSync({silent:true})).ok,false);assert.equal(writes,0);assert.match(ctx.gsGet().lastError,/格式/);
});
function approvedAI(ctx,patch={}){
 const s={...ctx.aiDefaults(),provider:'custom',base:'https://qa-api.example.invalid/v1',model:'qa-model',apiKey:'QA_ONLY_NOT_A_REAL_KEY',...patch};s.allowedModels=[s.model];s.approvedConfig=ctx.aiApprovalId(s);ctx.aiSaveSettings(s);return s;
}
test('AI 預設與舊金鑰設定均不發送請求；缺金鑰不自動使用任何供應商',async()=>{
 for(const settings of [null,{provider:'pollinations',apiKey:''},{provider:'openai',apiKey:'QA_ONLY',model:'old-model'}]){
  const {ctx}=app(settings?{ai_settings:settings}:{});let calls=0;ctx.fetch=async()=>{calls++;throw new Error('must not request')};assert.equal(ctx.aiIsReady(),false);assert.equal(ctx.aiKeyless(),null);await assert.rejects(ctx.aiChat([{role:'user',content:'hello'}]));assert.equal(calls,0);
 }
});
test('AI 只呼叫本人核准的網址及單一模型，回覆 tokens 不超過使用者上限',async()=>{
 const {ctx}=app();const s=approvedAI(ctx,{maxTokens:100});let call;ctx.fetch=async(url,options)=>{call={url,options};return {ok:true,json:async()=>({choices:[{message:{content:'OK'}}]})}};
 assert.equal(ctx.aiIsReady(),true);assert.equal(await ctx.aiChat([{role:'user',content:'hello'}],{maxTokens:2000}),'OK');assert.equal(call.url,s.base+'/chat/completions');const body=JSON.parse(call.options.body);assert.equal(body.model,s.model);assert.equal(body.max_tokens,100);assert.equal(call.options.headers.Authorization,'Bearer '+s.apiKey);assert.equal(call.options.redirect,'error');
 assert.ok(!('ai_settings' in ctx.gsSnapshot().data));
});
test('更改金鑰、模型、網址、供應商或用量後，原核准失效且不發送請求',async()=>{
 const {ctx}=app();const s=approvedAI(ctx);let calls=0;ctx.fetch=async()=>{calls++};
 for(const patch of [{apiKey:'DIFFERENT_QA_KEY'},{model:'other-model'},{base:'https://other.example.invalid/v1'},{provider:'openai'},{maxTokens:400},{temperature:0.3},{allowedModels:['other-model']},{approvedConfig:''}]){ctx.aiSaveSettings({...s,...patch});assert.equal(ctx.aiIsReady(),false);await assert.rejects(ctx.aiChat([{role:'user',content:'hello'}]));}
 assert.equal(calls,0);
});
test('不接受 HTTP、含帳密或查詢參數的端點，以及偽裝供應商的網址',()=>{
 const {ctx}=app();for(const patch of [{base:'http://qa-api.example.invalid/v1'},{base:'https://name:pass@qa-api.example.invalid/v1'},{base:'https://qa-api.example.invalid/v1?key=QA'},{base:'https://qa-api.example.invalid/v1#x'},{provider:'openai',base:'https://other.example.invalid/v1'},{model:'bad model'},{provider:'pollinations'},{maxTokens:Infinity}]){approvedAI(ctx,patch);assert.equal(ctx.aiIsReady(),false);}
});
test('已核准請求失敗只呼叫一次，不重試、不切換其他模型或服務',async()=>{
 const {ctx}=app();approvedAI(ctx);let calls=0;ctx.fetch=async()=>{calls++;return {ok:false,status:401,json:async()=>({error:{message:'test rejection'}})}};await assert.rejects(ctx.aiChat([{role:'user',content:'hello'}]),/401/);assert.equal(calls,1);
});
test('Gemini 及 Claude 同樣必須核准並使用本人金鑰；停用後一律封鎖',async()=>{
 for(const provider of ['gemini','anthropic']){const {ctx}=app();const base=ctx.aiProvider(provider).base;approvedAI(ctx,{provider,base});let calls=0;ctx.fetch=async(url,options)=>{calls++;assert.equal(options.redirect,'error');if(provider==='gemini'){assert.match(url,/generateContent\?key=/);return {ok:true,json:async()=>({candidates:[{content:{parts:[{text:'OK'}]}}]})}}assert.equal(options.headers['x-api-key'],'QA_ONLY_NOT_A_REAL_KEY');return {ok:true,json:async()=>({content:[{text:'OK'}]})}};assert.equal(await ctx.aiChat([{role:'user',content:'hello'}]),'OK');const s=ctx.aiGetSettings();s.approvedConfig='';ctx.aiSaveSettings(s);await assert.rejects(ctx.aiChat([{role:'user',content:'hello'}]));assert.equal(calls,1);}
});
test('三級每日訓練實際抽題、跨級進度接續且保留舊輪次',async()=>{
 const {ctx}=app();await ctx.WEUpgrade.documentReady;const old=vm.runInContext('new Set(WORD_POOL.concat(IELTS_WORDS))',ctx),all=vm.runInContext('QUIZ_WORDS',ctx);const hard=ctx.quizWordPool('hard');assert.equal(hard.length,259);assert.ok(hard.filter(w=>!old.has(w)).length>=250);
 vm.runInContext("state.daily=newDailyRecord()",ctx);ctx.ensureMeanings=async()=>{throw new Error('curated easy/hard should not need network')};
 const easy=await ctx.buildDailyQuiz(null,[],'easy');assert.equal(easy.questions.length,5);assert.equal(easy.difficulty,'easy');assert.ok(easy.questions.every(q=>ctx.quizWordPool('easy').includes(q.word)));
 ctx.testSession=easy;vm.runInContext('state.daily.sessions.push(testSession)',ctx);ctx.lsSet('we_quiz_level_v27','easy');assert.equal(ctx.currentSession().id,easy.id);const first=easy.questions.map(q=>q.word),second=await ctx.buildDailyQuiz(null,first,'easy');assert.ok(second.questions.every(q=>!first.includes(q.word)));
 ctx.lsSet('we_quiz_level_v27','hard');assert.equal(ctx.currentSession(),null);const difficult=await ctx.buildDailyQuiz(null,first,'hard');assert.ok(difficult.questions.every(q=>hard.includes(q.word)));assert.equal(difficult.questions.length,5);assert.ok(all.length>old.size);
 const legacy={id:99,questions:[{word:'oldword'}],answers:[],completed:false};ctx.legacySession=legacy;vm.runInContext('state.daily.sessions.push(legacySession)',ctx);ctx.lsSet('we_quiz_level_v27','legacy');assert.equal(ctx.currentSession().id,99);ctx.lsSet('we_quiz_level_v27','easy');assert.equal(ctx.currentSession().id,easy.id);
});
test('詞典真呼叫解析跨詞性所有義項，舊三義快取自動失效，沒有 AI 請求',async()=>{
 const {ctx}=app({gdict_cache:{charge:{ts:Date.now(),defs:[{en:'old truncated entry'}]}}});await ctx.WEUpgrade.documentReady;assert.equal(ctx.gdictGet('charge'),null);ctx.fetchJson=async url=>{if(url.includes('dictionaryapi'))return [{meanings:[{partOfSpeech:'noun',definitions:[{definition:'A fee.'},{definition:'An accusation.'}]},{partOfSpeech:'verb',definitions:[{definition:'To ask someone for payment.'},{definition:'To move forward rapidly.'}]}]}];return {sentences:[{trans:'費用'}],dict:[]}};ctx.aiChat=async()=>{throw new Error('must not use AI')};const info=await ctx.gWordInfo('charge');assert.equal(info.defs.length,4);assert.equal(info.dictionaryLoaded,true);assert.equal(ctx.gdictGet('charge').schemaVersion,2);assert.match(ctx.gdDefsHtml(info),/An accusation/);assert.match(ctx.gdDefsHtml(info),/verb/);
});

// Drive the real application mode handlers with mocked platform mic events. No physical
// microphone, AI, dictionary or network requests are needed for these regressions.
function speakingApp(){
 const {ctx}=app(),nodes=new Map(),timers=new Map(),recognizers=[],judges=[],records=[],toasts=[];
 let next=0,captureRequests=0,recorders=0,networkRequests=0,localBusy=false,opened=0;
 function element(){return{isConnected:true,dataset:{},classList:{add(){},remove(){}},value:'',textContent:'',innerHTML:'',children:[],addEventListener(k,fn){this['on'+k]=fn},appendChild(n){this.children.push(n)},append(n){this.children.push(n)},scrollIntoView(){}}}
 function node(sel){if(!nodes.has(sel))nodes.set(sel,element());return nodes.get(sel)}
 ctx.document.querySelector=node;ctx.document.getElementById=id=>node('#'+id);ctx.document.createElement=element;
 ctx.setTimeout=(fn,ms)=>{const id=++next;timers.set(id,{fn,ms,interval:false});return id};ctx.clearTimeout=id=>timers.delete(id);
 ctx.setInterval=(fn,ms)=>{const id=++next;timers.set(id,{fn,ms,interval:true});return id};ctx.clearInterval=id=>timers.delete(id);
 function flush(ms){for(const[id,t]of [...timers])if(t.ms===ms&&timers.has(id)){if(!t.interval)timers.delete(id);t.fn();}}
 function feed(text,final=true){const result=[{transcript:text}];result.isFinal=final;recognizers.at(-1).onresult({results:[result]});}
 ctx.navigator.userAgent='Mozilla/5.0 (Linux; Android 17) AppleWebKit/537.36 Chrome/146.0.0.0 Mobile Safari/537.36';
 ctx.navigator.mediaDevices={getUserMedia(){captureRequests++;throw Error('unexpected second microphone')}};
 ctx.MediaRecorder=class{constructor(){recorders++;throw Error('unexpected audio recorder')}};
 ctx.SpeechRecognition=class{
  constructor(){recognizers.push(this)}
  start(...args){this.args=args;this.onstart?.()}
  stop(){this.onend?.()} abort(){this.onend?.()}
 };
 ctx.fetch=async()=>{networkRequests++;throw Error('unexpected network')};ctx.aiIsReady=()=>false;
 ctx.aiChat=async()=>{networkRequests++;throw Error('unexpected AI')};
 ctx.showToast=(...args)=>toasts.push(args);
 ctx.WEUpgrade.isLocalAudioBusy=()=>localBusy;ctx.WEUpgrade.openLocalAudioTools=()=>opened++;
 ctx.spStage=html=>{ctx.spClearTimers();for(const el of nodes.values())el.isConnected=false;nodes.clear();for(const m of html.matchAll(/id="([^"]+)"/g))node('#'+m[1]);};
 ctx.spScoreAnswer=(set,transcript,seconds)=>judges.push({set,transcript,seconds});
 ctx.spSaveRecord=r=>records.push(r);ctx.spRenderHistory=()=>{};
 ctx.spGetDailyWord=async()=>({date:'2026-12-24',word:'genuine',zh:'真實的',example:'It was a genuine effort.',from:'seed'});
 vm.runInContext("state.activeTab='speak'",ctx);
 return{ctx,node,feed,flush,recognizers,judges,records,toasts,counts:()=>({captureRequests,recorders,networkRequests}),setBusy:b=>localBusy=b,opened:()=>opened};
}
test('Android：實際角色扮演、Part 1/2/3、完整模擬考及自由口說共用同一原生辨識設定，沒有第二次麥克風請求',async()=>{
 const modes=[['roleplay','#sp-rp-rec'],['mock1','#sp-mock-rec'],['mock2','#sp-mock-rec'],['mock3','#sp-mock-rec'],['full','#sp-mock-rec'],['free','#sp-fr-rec']];
 for(const[mode,selector]of modes){
  const s=speakingApp();await s.ctx.spStartMode(mode);
  const btn=s.node(selector);btn.onclick();const r=s.recognizers[0];
  assert.ok(r,mode);assert.equal(r.lang,'en-US',mode);assert.equal(r.continuous,true,mode);assert.equal(r.interimResults,true,mode);assert.equal(r.maxAlternatives,1,mode);assert.equal(r.args.length,0,mode);
  s.feed('First sentence.');r.onend();s.flush(250);assert.equal(s.recognizers.length,2,mode);s.feed('Second sentence.');
  assert.equal(s.judges.length,0,mode);assert.equal(s.records.length,0,mode);btn.onclick();
  if(mode==='roleplay')assert.ok(s.node('#sp-rp-chat').children.some(n=>n.textContent==='First sentence. Second sentence.'));
  else if(mode==='free')assert.equal(s.records[0].transcript,'First sentence. Second sentence.');
  else {assert.equal(s.judges.length,1,mode);assert.equal(s.judges[0].transcript,'First sentence. Second sentence.');}
  assert.deepEqual(s.counts(),{captureRequests:0,recorders:0,networkRequests:0},mode);
 }
});
test('跟讀、發音三組、AI 每日字朗讀同樣使用原生辨識，維持文字評分',async()=>{
 for(const[mode,selector]of [['shadow','#sp-sh-rec'],['drill','#sp-dr-pair-rec'],['drill','#sp-dr-tw-rec'],['drill','#sp-dr-words-rec'],['aiword','#sp-aw-rec']]){
  const s=speakingApp();await s.ctx.spStartMode(mode);const b=s.node(selector);assert.equal(typeof b.onclick,'function',mode+' '+selector);b.onclick();assert.equal(s.recognizers[0].args.length,0);s.feed('Genuine effort.');b.onclick();assert.equal(s.records[0].transcript,'Genuine effort.');assert.deepEqual(s.counts(),{captureRequests:0,recorders:0,networkRequests:0});
 }
});
test('Part 1 空辨識不評分，重新開始成功後才提交一次；連續失敗不會自動提交',async()=>{
 const s=speakingApp();await s.ctx.spStartMode('mock1');const b=s.node('#sp-mock-rec');b.onclick();for(let i=0;i<4;i++){const r=s.recognizers.at(-1);r.onerror({error:'no-speech'});r.onend();s.flush(250);}
 assert.equal(s.judges.length,0);assert.equal(s.recognizers.length,4);
 b.onclick();assert.equal(s.judges.length,0);b.onclick();await Promise.resolve();await Promise.resolve();s.feed('This is my answer.');const r=s.recognizers.at(-1);b.onclick();r.onend();assert.equal(s.judges.length,1);assert.equal(s.judges[0].transcript,'This is my answer.');
});
test('Part 2 保留既定 120 秒時間限制；達限才評分一次，沒有額外錄音請求',async()=>{
 const s=speakingApp();await s.ctx.spStartMode('mock2');s.node('#sp-mock-rec').onclick();s.feed('A long answer.');for(let i=0;i<119;i++)s.flush(1000);assert.equal(s.judges.length,0);s.flush(1000);assert.equal(s.judges.length,1);assert.equal(s.judges[0].seconds,120);assert.equal(s.judges[0].transcript,'A long answer.');s.flush(1000);assert.equal(s.judges.length,1);assert.deepEqual(s.counts(),{captureRequests:0,recorders:0,networkRequests:0});
});
test('本機聲音錄製正在進行時，所有辨識入口皆不搶麥克風；停止後真實再次點擊可開始',async()=>{
 const s=speakingApp();await s.ctx.spStartMode('mock3');const b=s.node('#sp-mock-rec');s.setBusy(true);b.onclick();assert.equal(s.recognizers.length,0);assert.equal(s.judges.length,0);assert.equal(s.opened(),1);assert.match(s.node('#sp-mock-live').textContent,/先停止/);s.setBusy(false);b.onclick();assert.equal(s.recognizers.length,1);s.feed('My answer.');b.onclick();assert.equal(s.judges.length,1);
});
test('舊模式即使誤傳 captureAudio 也不能建立第二麥克風，桌面與手機一致',()=>{
 const s=speakingApp();s.ctx.navigator.userAgent='Mozilla/5.0 Windows NT 10.0 Chrome/146.0.0.0';const session=s.ctx.startRecognition({captureAudio:true,continuous:false,lang:'fr-FR'});assert.equal(s.recognizers.length,1);assert.equal(s.recognizers[0].args.length,0);assert.equal(s.recognizers[0].continuous,true);assert.equal(s.recognizers[0].lang,'en-US');session.stop();assert.deepEqual(s.counts(),{captureRequests:0,recorders:0,networkRequests:0});
});
