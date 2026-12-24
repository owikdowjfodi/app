/* v2.7.1: pure dictionary / curriculum helpers and an explicit-end speech session. */
(function(root){
'use strict';
function key(s){return String(s||'').trim().toLowerCase();}
function dictionaryDefinitions(entries){const out=[],seen=new Set();for(const entry of Array.isArray(entries)?entries:[]){for(const m of entry.meanings||[]){for(const d of m.definitions||[]){const en=String(d.definition||'').trim(),pos=String(m.partOfSpeech||'other').trim(),id=key(pos)+'|'+key(en);if(!en||seen.has(id))continue;seen.add(id);out.push({pos,en,example:String(d.example||'').trim(),source:'Free Dictionary API / Wiktionary'});}}}return out;}
function groupDefinitions(defs){const groups=new Map();for(const d of defs||[]){if(!d?.en)continue;const pos=d.pos||'other';if(!groups.has(pos))groups.set(pos,[]);groups.get(pos).push(d);}return [...groups].map(([pos,defs])=>({pos,defs}));}
function spellingDefinition(word,defs){const w=key(word).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),leaks=new RegExp('\\b'+w+'(?:s|es|ed|ing)?\\b','i');return (defs||[]).map(d=>typeof d==='string'?d:d?.en||'').filter(en=>en&&/[a-z]/i.test(en)&&!/[\u3400-\u9fff]/.test(en)&&!leaks.test(en)).slice(0,2).join(' / ');}
function tierPool(all,rows,level){const groups={easy:new Set(),medium:new Set(),hard:new Set()};for(const r of rows||[])if(groups[r.level])groups[r.level].add(key(r.word));const unique=[...new Set((all||[]).map(key).filter(Boolean))];if(level==='legacy')return unique;return unique.filter(w=>level==='easy'?groups.easy.has(w):level==='hard'?groups.hard.has(w):!groups.easy.has(w)&&!groups.hard.has(w));}
function createSpeechSession(o,env){
 const Ctor=env.Recognition;if(!Ctor){o.onError?.('unsupported','');return null;}
 const set=env.setTimeout||setTimeout,clear=env.clearTimeout||clearTimeout;
 let recognizer=null,generation=0,closed=false,requested=false,suspended=false,retries=0,restartTimer=null,endTimer=null,startTimer=null,committed='',segmentFinal='',segmentInterim='',audio=null,audioAttempted=false,audioFallback=false,track=null,state='starting',launchId=0;
 let release=Promise.resolve();
 function join(a,b){return [a,b].filter(Boolean).join(' ').trim();}
 const text=()=>join(committed,join(segmentFinal,segmentInterim));
 function commit(){committed=text();segmentFinal='';segmentInterim='';}
 function status(s){state=s;o.onState?.(s,text());}
 function clearStart(){if(startTimer!==null)clear(startTimer);startTimer=null;}
 function timers(){if(restartTimer!==null)clear(restartTimer);if(endTimer!==null)clear(endTimer);restartTimer=endTimer=null;clearStart();}
 function detach(abort){const old=recognizer;recognizer=null;generation++;if(abort)try{old?.abort();}catch{}}
 function stopAudio(){const old=audio;audio=null;track=null;if(old){try{release=Promise.resolve(old.stop?.()).catch(()=>{});}catch{}}return release;}
 function complete(reason){if(closed)return;closed=true;timers();commit();detach(true);stopAudio();status('closed');o.onEnd?.(committed,{reason});}
 function fail(code){if(closed)return;closed=true;timers();commit();detach(true);stopAudio();status('closed');o.onError?.(code,committed);}
 function interrupt(reason){if(closed||requested||suspended)return;suspended=true;launchId++;timers();commit();detach(true);audio?.pause?.();status('paused');o.onInterrupted?.(committed,reason);}
 function beginAudio(){if(closed||requested||audioAttempted||!o.captureAudio||!env.captureAudio)return null;audioAttempted=true;try{audio=env.captureAudio();}catch{o.onAudioUnavailable?.();}return audio;}
 function retryWithoutAudio(reason){if(audioFallback||!audio||closed||requested)return false;audioFallback=true;timers();commit();detach(true);status('reconnecting');o.onAudioConflict?.(reason);stopAudio().then(()=>{if(!closed&&!suspended&&!requested)start();});return true;}
 function restart(){commit();detach(false);if(retries++<3){status('reconnecting');restartTimer=set(()=>{restartTimer=null;start();},250);}else if(!retryWithoutAudio('repeated-end'))interrupt('repeated-end');}
 function start(){if(closed||suspended||requested)return;let r;try{r=new Ctor();}catch{fail('init-failed');return;}
  const id=++generation;recognizer=r;r.lang=o.lang||'en-US';r.continuous=!!o.continuous;r.interimResults=true;r.maxAlternatives=1;
  const valid=()=>!closed&&!suspended&&id===generation;
  r.onstart=()=>{if(!valid()||requested)return;clearStart();status('listening');if(!env.shareAudioTrack)beginAudio();};
  r.onresult=ev=>{if(!valid())return;clearStart();if(!requested&&state!=='listening')status('listening');let fin='',interim='';for(const result of Array.from(ev.results||[])){const t=String(result?.[0]?.transcript||'').trim();if(result.isFinal)fin=join(fin,t);else interim=join(interim,t);}if(fin&&fin!==segmentFinal)retries=0;segmentFinal=fin;segmentInterim=interim;o.onInterim?.(text());};
  r.onerror=ev=>{if(!valid())return;const code=ev?.error||'error';if(requested){complete('manual');return;}if(code==='no-speech'&&o.continuous){clearStart();if(env.watchStart)startTimer=set(()=>{if(valid()&&!requested){detach(true);restart();}},1500);return;}if((code==='audio-capture'||code==='aborted')&&retryWithoutAudio(code))return;if(code==='network'){interrupt(code);return;}fail(code);};
  r.onend=()=>{if(!valid())return;clearStart();if(requested){complete('manual');return;}if(!o.continuous){complete('service-end');return;}restart();};
  try{if(track&&track.readyState!=='ended')r.start(track);else r.start();if(env.watchStart&&valid()&&!requested&&state!=='listening')startTimer=set(()=>{if(valid()&&!requested)interrupt('start-timeout');},12000);}
  catch{if(!retryWithoutAudio('start-failed'))interrupt('start-failed');}
 }
 const api={stop(){if(closed||requested)return;requested=true;suspended=false;timers();status('stopping');if(recognizer){try{recognizer.stop();}catch{complete('manual');}if(!closed)endTimer=set(()=>complete('manual'),1800);}else complete('manual');},abort(){if(closed)return;closed=true;timers();commit();detach(true);stopAudio();status('closed');o.onCancelled?.(committed);},resume(){if(closed||requested||!suspended)return false;suspended=false;retries=0;status('starting');audio?.resume?.();if(env.shareAudioTrack&&audio?.ready&&!track){const id=++launchId;Promise.resolve(audio.ready).then(t=>{if(!closed&&!suspended&&!requested&&id===launchId){track=t||null;start();}});}else start();return true;},interrupt,getText:text,isClosed:()=>closed,getState:()=>state,whenReleased:()=>release};
 status('starting');
 function launch(){if(closed||suspended||requested)return;if(env.shareAudioTrack&&o.captureAudio){const a=beginAudio();if(a?.ready){const id=++launchId;Promise.resolve(a.ready).then(t=>{if(closed||suspended||requested||id!==launchId)return;track=t||null;start();},()=>{if(id===launchId)start();});}else start();}else{start();if(!env.deferAudio&&!closed&&!suspended)beginAudio();}}
 if(env.beforeStart)Promise.resolve(env.beforeStart).then(launch,launch);else launch();
 return api;
}
// Local audio is never uploaded here. Stop waits for final dataavailable before releasing the tracks.
function captureLocalAudio(env,onBlob,onError,onState){
 const set=env.setTimeout||setTimeout,clear=env.clearTimeout||clearTimeout,now=env.now||Date.now;
 let stream=null,recorder=null,stopped=false,finished=false,paused=false,started=0,activeSince=null,elapsed=0,stopTimer=null,resolveReady,resolveDone,readySettled=false,recError=false;
 const chunks=[],ready=new Promise(r=>resolveReady=r),done=new Promise(r=>resolveDone=r);
 function settleReady(track){if(!readySettled){readySettled=true;resolveReady(track||null);}}
 function release(s){for(const t of s?.getTracks?.()||[])try{t.stop();}catch{}}
 function measure(){if(activeSince!==null){elapsed+=Math.max(0,now()-activeSince);activeSince=null;}}
 function finish(error){if(finished)return;finished=true;stopped=true;measure();if(stopTimer!==null)clear(stopTimer);settleReady(null);release(stream);stream=null;
  let saved=false;if(chunks.length){const type=recorder?.mimeType||chunks.find(c=>c.type)?.type||'application/octet-stream';const blob=new Blob(chunks,{type});if(blob.size){saved=true;try{onBlob?.({blob,type,at:now(),duration:elapsed/1000});}catch{}}}
  try{if(error)onError?.(error);else if(started&&!saved)onError?.('未收到有效聲音，請確認麥克風後重試；上一段錄音仍保留。');onState?.(saved?'saved':error||started?'error':'cancelled');}finally{resolveDone(saved);}
 }
 function stop(){if(stopped)return done;stopped=true;measure();if(!recorder){finish();return done;}onState?.('stopping');stopTimer=set(()=>finish('錄音收尾逾時；已收到的聲音會保留。'),2500);try{if(recorder.state!=='inactive')recorder.stop();}catch{finish('聲音錄製中斷；已收到的聲音會保留。');}return done;}
 const api={ready,done,stop,pause(){paused=true;measure();try{if(recorder?.state==='recording')recorder.pause();}catch{}},resume(){paused=false;try{if(recorder?.state==='paused'){recorder.resume();activeSince=now();}else if(recorder?.state==='recording'&&activeSince===null)activeSince=now();}catch{onError?.('聲音錄製未能繼續；請先保留錄音再重試。');}},getState:()=>finished?'closed':stopped?'stopping':recorder?'recording':'permission'};
 if(!env.mediaDevices?.getUserMedia||!env.MediaRecorder){finish('此瀏覽器不支援本機聲音錄製；文字辨識仍可使用。');return api;}
 onState?.('permission');
 function permissionError(err){if(!stopped)finish('無法錄音：'+(err?.name==='NotAllowedError'?'麥克風未獲允許。':err?.name==='NotReadableError'?'麥克風正被其他程式使用。':err?.name||'請確認麥克風。')+' 不會自動提交回答。');}
 let request;try{request=env.mediaDevices.getUserMedia({audio:true});}catch(err){permissionError(err);return api;}
 Promise.resolve(request).then(s=>{if(stopped){release(s);return;}stream=s;
  const types=[undefined,'audio/webm;codecs=opus','audio/mp4','audio/ogg;codecs=opus','audio/webm'].filter(t=>!t||!env.MediaRecorder.isTypeSupported||env.MediaRecorder.isTypeSupported(t));
  for(const type of types){let r;try{r=type?new env.MediaRecorder(s,{mimeType:type}):new env.MediaRecorder(s);recorder=r;r.ondataavailable=e=>{if(!finished&&recorder===r&&e.data?.size)chunks.push(e.data);};r.onstop=()=>{if(recorder===r&&!finished)finish(recError?'聲音錄製中斷；已收到的聲音會保留。':undefined);};r.onerror=()=>{if(recorder!==r||finished)return;recError=true;stop();};try{r.start(1000);}catch{if(r.state!=='inactive')throw Error('recorder start');r.start();}started=now()||1;activeSince=now();if(paused)api.pause();settleReady(s.getAudioTracks?.()[0]||s.getTracks?.().find(t=>t.kind==='audio'));onState?.('recording');return;}catch{if(r){r.ondataavailable=r.onstop=r.onerror=null;try{if(r.state!=='inactive')r.stop();}catch{}}recorder=null;}}
  finish('此裝置未能啟動相容的錄音格式；請重試或使用其他瀏覽器。');
 },permissionError);
 return api;
}
const api={dictionaryDefinitions,groupDefinitions,spellingDefinition,tierPool,createSpeechSession,captureLocalAudio};root.WEPractice=api;if(typeof module!=='undefined')module.exports=api;
})(typeof window==='undefined'?globalThis:window);
