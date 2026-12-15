import { createClient } from '@supabase/supabase-js';
import './style.css';

const $ = (s, root=document) => root.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = supabaseUrl && supabaseKey ? createClient(supabaseUrl, supabaseKey) : null;
const DB = 'storyon-cache', STORE = 'stories';
const COVER_BUCKET = 'story-covers', MAX_COVER_SIZE = 3 * 1024 * 1024;
let user = null, stories = [], activeFilter = '전체', query = '', currentStory = null;
let anonymousBusy = false, authError = '';
let storyChannel = null, renderAfterModalClose = false;
const realtimeStories = new Map(), coverObjectUrls = new Map();
const prefs = Object.assign({readingWidth: true, serif: false, autoCache: true, reduceMotion: false, experimental: false}, JSON.parse(localStorage.getItem('storyon-prefs') || '{}'));
const localStories = JSON.parse(localStorage.getItem('storyon-stories') || '[]');

function dbOpen(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB,1);req.onupgradeneeded=()=>req.result.createObjectStore(STORE,{keyPath:'id'});req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)})}
async function storyWithCover(story) {
 if (!story?.cover_path || story.cover_blob instanceof Blob || !supabase) return story;
 try { const {data,error}=await supabase.storage.from(COVER_BUCKET).download(story.cover_path); if(!error&&data)return {...story,cover_blob:data}; } catch {}
 return story;
}
async function cacheStory(story) {
 let persisted=story;
 try { persisted=await storyWithCover(story); const db=await dbOpen(); await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).put({...persisted,cached_at:new Date().toISOString()});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error)}); db.close(); } catch {}
 return persisted;
}
async function cachedStories() {
 try { const db=await dbOpen(); return await new Promise((resolve,reject)=>{const req=db.transaction(STORE).objectStore(STORE).getAll();req.onsuccess=()=>{const rows=req.result;db.close();resolve(rows)};req.onerror=()=>{db.close();reject(req.error)}}); } catch { return []; }
}
function coverSrc(story) {
 if (story?.cover_blob instanceof Blob) { if(!coverObjectUrls.has(story.id)) coverObjectUrls.set(story.id,URL.createObjectURL(story.cover_blob)); return coverObjectUrls.get(story.id); }
 if (story?.cover_path && supabase) return supabase.storage.from(COVER_BUCKET).getPublicUrl(story.cover_path).data.publicUrl;
 return '';
}
function revokeCoverObjectUrls() { for(const url of coverObjectUrls.values())URL.revokeObjectURL(url);coverObjectUrls.clear(); }
function closeOverlay() { const overlay=$('#overlay');if(!overlay)return;overlay.innerHTML='';if(renderAfterModalClose){renderAfterModalClose=false;render();} }
function stopWatchingStories() { if(storyChannel&&supabase)supabase.removeChannel(storyChannel);storyChannel=null;realtimeStories.clear();revokeCoverObjectUrls(); }
function watchStories() {
 if(!supabase||!user||storyChannel)return;
 storyChannel=supabase.channel('storyon-public-stories').on('postgres_changes',{event:'*',schema:'public',table:'stories'},async payload=>{
  if(payload.eventType==='DELETE'||!payload.new?.id)return;
  if(new Date(payload.new.expires_at)<=new Date())return;
  const story=prefs.autoCache?await cacheStory(payload.new):payload.new;
  realtimeStories.set(story.id,story);stories=[story,...stories.filter(item=>item.id!==story.id)];
  if($('#overlay')?.innerHTML){renderAfterModalClose=true;toast('새 이야기를 기기에 저장했어요.');}else render();
 }).subscribe();
}
async function loadStories() {
 const cached=await cachedStories();
 if(!supabase) {
  const combined=new Map();
  for(const story of localStories)combined.set(story.id,{...story,local_only:true});
  for(const story of cached)combined.set(story.id,{...story,local_only:true});
  stories=[...combined.values()];return;
 }
 try {
  const {data,error}=await supabase.from('stories').select('*').order('created_at',{ascending:false});if(error)throw error;
  const live=data||[];const hydrated=prefs.autoCache?await Promise.all(live.map(cacheStory)):live;const ids=new Set(hydrated.map(story=>story.id));
  const recent=[...realtimeStories.values()].filter(story=>!ids.has(story.id));const liveIds=new Set([...ids,...recent.map(story=>story.id)]);
  stories=[...hydrated,...recent,...cached.filter(story=>!liveIds.has(story.id)).map(story=>({...story,local_only:true}))];
 } catch { stories=cached.map(story=>({...story,local_only:true}));toast('연결이 끊겨 기기에 저장된 작품을 보여드려요.'); }
}

function storyCard(s,i) {
 const cover=coverSrc(s);const glyphs=['☼','◒','⌁','✳','❋'];const coverMarkup=cover?'<img class="card-cover-image" loading="lazy" src="'+esc(cover)+'" alt="'+esc(s.title)+' 표지">':'<i>'+glyphs[i%glyphs.length]+'</i>';
 const category=s.local_only?'기기에 저장됨':esc(s.genre||'기타');const count=prefs.experimental?(s.content.length.toLocaleString()+'자 · '):'';const date=new Date(s.created_at||Date.now()).toLocaleDateString('ko-KR',{month:'short',day:'numeric'});
 return '<article class="story-card" data-story="'+esc(s.id)+'"><div class="card-cover cover-'+(i%5)+(cover?' has-image':'')+'"><span>'+category+'</span>'+coverMarkup+'</div><div class="card-body"><h3>'+esc(s.title)+'</h3><p>'+esc((s.content||'').slice(0,94))+((s.content||'').length>94?'…':'')+'</p><div class="card-meta"><span>'+esc(s.author_name||'익명 작가')+'</span><span>'+count+date+'</span></div></div></article>';
}
function render() {
 document.body.classList.toggle('reading-wide',prefs.readingWidth);document.body.classList.toggle('serif',prefs.serif);document.body.classList.toggle('reduce-motion',prefs.reduceMotion);
 if(!user){renderAuth();return;}
 const tags=['전체','로맨스','판타지','미스터리','일상','기타'];
 const visible=stories.filter(s=>(activeFilter==='전체'||(s.genre||'기타')===activeFilter)&&(!query||((s.title||'')+' '+(s.content||'')+' '+(s.author_name||'')).toLowerCase().includes(query.toLowerCase())));
 const filterButtons=tags.map(t=>'<button class="filter '+(activeFilter===t?'selected':'')+'" data-filter="'+t+'">'+t+'</button>').join('');
 const cards=visible.map(storyCard).join('');
 const empty='<div class="empty"><span>✳</span><h3>'+(query?'검색 결과가 없어요':'아직 첫 이야기가 없어요')+'</h3><p>'+(query?'다른 단어로 찾아보세요.':'첫 번째 이야기를 이곳에 남겨주세요.')+'</p>'+(!query?'<button class="button outline" data-action="write">작품 쓰기</button>':'')+'</div>';
 $('#app').innerHTML=
 '<header class="topbar"><a class="brand" href="#" data-action="home"><span class="brand-mark">s.</span><span>storyon</span></a><nav class="nav"><a class="nav-link active" href="#stories">둘러보기</a><button class="nav-link" data-action="write">작품 쓰기</button></nav><div class="top-actions"><button class="icon-btn" aria-label="설정" data-action="settings">☷</button><button class="avatar" title="계정" data-action="account">'+esc((user.email||'익')[0].toUpperCase())+'</button></div></header>'+
 '<main><section class="hero"><div class="hero-copy"><span class="eyebrow">YOUR STORY, YOUR PLACE</span><h1>마음에 남은 이야기를<br><em>여기에 놓아두세요.</em></h1><p>누군가의 하루에 조용히 닿을, 당신만의 문장을 기다립니다.</p><button class="button primary" data-action="write">첫 문장 시작하기 <span>↗</span></button></div><div class="hero-art"><div class="sun"></div><div class="book book-back"></div><div class="book book-front"><span>오늘의 문장</span><b>이야기는<br>어디에나<br>살아 있어요.</b><small>STORYON · 2026</small></div><div class="art-leaf">✳</div></div></section>'+
 '<section class="shelf" id="stories"><div class="section-head"><div><span class="eyebrow">THE STORY SHELF</span><h2>오늘, 읽을 이야기</h2></div><label class="search"><span>⌕</span><input id="search" placeholder="제목이나 문장으로 찾기" value="'+esc(query)+'"></label></div><div class="filters">'+filterButtons+'<span class="shelf-count">'+visible.length+'편</span></div><div class="story-grid">'+(visible.length?cards:empty)+'</div></section>'+
 '<section class="note"><span>✦</span><p>좋은 이야기는 천천히 읽어도 괜찮아요.</p><small>당신의 속도로, 당신의 방식으로.</small></section></main>'+
 '<footer><a class="brand footer-brand" href="#" data-action="home"><span class="brand-mark">s.</span><span>storyon</span></a><div class="footer-copy">이야기가 머무는 곳. <span>© Winternet</span></div><div class="footer-links"><button data-action="privacy">개인정보처리방침</button><button data-action="patch">패치노트</button><button data-action="about">개발사 소개</button></div></footer><div id="overlay"></div>';
 bind();
}
function renderAuth(message=authError){ $('#app').innerHTML=`<main class="auth-page"><div class="auth-brand"><a class="brand" href="#"><span class="brand-mark">s.</span><span>storyon</span></a></div><div class="auth-layout"><div class="auth-visual"><div class="auth-orbit">✳</div><span class="eyebrow">A QUIET PLACE FOR STORIES</span><h1>당신의 이야기가<br><em>머물 자리를</em><br>만들어보세요.</h1><p>오늘 쓴 한 문장이 누군가에게 오래 남을지도 모르니까요.</p><div class="auth-quote">“모든 이야기는, 읽어주는 사람을 만나면서 시작된다.”<small>— Storyon</small></div></div><section class="auth-card"><span class="eyebrow">WELCOME TO STORYON</span><h2>이야기의 첫 장을 열어요</h2><p>이메일이나 비밀번호 없이 바로 시작할 수 있어요.</p><button type="button" class="button primary full" data-action="anonymous-login" ${!supabase||anonymousBusy?'disabled':''}>${anonymousBusy?'시작하는 중…':'익명으로 바로 시작하기'} <span>→</span></button>${message?`<p class="auth-message" role="alert">${esc(message)}</p>`:''}<p class="auth-notice">익명 계정은 이 브라우저에 저장됩니다. 브라우저 데이터를 지우거나 다른 기기를 사용하면 계정을 복구할 수 없어요.</p><div class="auth-legal">계속하면 <button data-action="privacy">개인정보처리방침</button>에 동의한 것으로 봅니다.</div><div class="demo-hint">${supabase?'이메일 인증 없이 이용':'Supabase 연결이 필요합니다'}</div></section></div><div class="auth-bottom">© 2026 Winternet <span>작은 이야기를 위한 작은 공간</span></div><div id="overlay"></div></main>`;bind(); }

async function startAnonymousLogin(){
 if(!supabase){authError='서버 연결을 확인할 수 없습니다.';renderAuth();return;}
 if(anonymousBusy)return;
 anonymousBusy=true;authError='';renderAuth();
 try{
  const {data,error}=await supabase.auth.signInAnonymously();
  if(error)throw error;
  user=data.user;watchStories();await loadStories();render();
 }catch(error){
  authError=String(error?.message||'').toLowerCase().includes('anonymous')
   ?'Supabase Auth에서 익명 로그인을 켠 뒤 다시 시도해주세요.'
   :'익명 계정을 만들지 못했어요. 연결을 확인하고 다시 시도해주세요.';
 }finally{
  anonymousBusy=false;
  if(!user)renderAuth(authError);
 }
}

function bind() {
 $('#search')?.addEventListener('input',e=>{query=e.target.value;const pos=e.target.selectionStart;render();$('#search')?.focus();$('#search')?.setSelectionRange(pos,pos);});
 document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{activeFilter=b.dataset.filter;render();});
 document.querySelectorAll('[data-action]').forEach(b=>b.onclick=()=>action(b.dataset.action));
 document.querySelectorAll('[data-story]').forEach(b=>b.onclick=()=>openStory(b.dataset.story));
 $('#overlay')?.addEventListener('click',e=>{if(e.target.id==='overlay')closeOverlay();});
}
function action(a){if(a==='anonymous-login')startAnonymousLogin();else if(a==='write')openEditor();else if(a==='settings')openSettings();else if(a==='account')openAccount();else if(a==='home'){query='';activeFilter='전체';render()}else if(a==='privacy')openPrivacy();else if(a==='patch')openInfo('패치노트','2026.12 · Storyon 업데이트\n이메일 인증 없는 익명 시작, 작품 게시와 읽기, .txt 불러오기, JPG/PNG 표지 업로드(3MB 이하), 자동 기기 저장과 만료 정리를 적용했습니다.');else if(a==='about')openInfo('개발사 소개','Winternet은 이야기를 쓰고 나누는 경험을 만드는 작은 개발사입니다. Storyon은 누구나 자기만의 이야기를 편하게 남길 수 있는 공간으로 만들고 있습니다.')}
function openPrivacy(){const title='개인정보 처리방침';const intro='Storyon은 개인정보 보호법, 같은 법 시행령 및 개인정보 보호 관계 법령에 따라 개인정보를 처리합니다.';const sections=[['개인정보 처리자 및 법적 기준','개인정보 처리자는 Storyon 운영사 Winternet입니다. 개인정보는 개인정보 보호법과 같은 법 시행령 등 대한민국 개인정보 보호 관계 법령에 따라 처리합니다.'],['처리 항목과 목적','로그인에는 Supabase가 생성한 익명 계정 식별정보를 사용합니다. 이메일 주소와 비밀번호는 로그인에 사용하지 않습니다. 작품 게시와 열람에는 제목, 본문, 장르, 선택한 필명, 이용자가 올린 표지 이미지를 사용합니다. 서비스 설정과 읽은 작품의 기기 내 복사본은 브라우저에 저장될 수 있습니다.'],['보유 기간','계정 정보는 계정이 유지되는 동안 처리하며, 계정 삭제 요청이 처리되면 삭제합니다. 게시 작품과 표지 이미지는 게시 시점부터 30일간 서버에 보관한 뒤 삭제 대상이 됩니다. 법령에 따라 별도 보관해야 하는 정보는 해당 법령의 기간 동안 분리 보관합니다. 기기에 저장한 브라우저 캐시와 내려받은 .txt 파일은 서버의 삭제와 별개로 이용자가 관리합니다.'],['처리 위탁 및 제3자 제공','인증과 데이터베이스 운영은 Supabase를 이용하며 Storyon 프로젝트는 서울 리전에 있습니다. 서비스 운영에 필요한 범위를 넘어 개인정보를 판매하거나 제3자에게 제공하지 않습니다. 익명 계정에는 이메일 주소가 없어 삭제 예정 안내 메일을 받을 수 없습니다. 계정에 이메일을 별도로 등록하는 기능은 현재 제공하지 않습니다.'],['정보주체의 권리','이용자는 개인정보 보호법에 따라 자신의 개인정보 열람, 정정, 삭제, 처리 정지 등을 요청할 수 있습니다. 계정 설정에서 계정을 삭제할 수 있으며, 그 밖의 개인정보 요청은 Winternet 개인정보 보호 담당 채널로 접수할 수 있습니다.'],['파기 및 안전조치','보유 기간이 끝나거나 처리 목적이 달성된 정보는 지체 없이 파기합니다. 전송 구간 보호, 데이터베이스 접근 정책, 계정 접근 통제 등 개인정보를 안전하게 관리하기 위한 기술적·관리적 조치를 적용합니다.'],['브라우저 저장','둘러본 작품과 표지 이미지는 자동 기기 저장 설정이 켜져 있으면 IndexedDB에 저장되고, 설정은 브라우저 저장소에 기록됩니다. 이용자는 브라우저 설정에서 캐시를 지우거나 작품을 .txt 파일로 내려받아 관리할 수 있습니다. 다른 기기에 저장된 복사본이나 내려받은 파일은 서버에서 회수할 수 없습니다.'],['아동의 개인정보','만 14세 미만 아동의 개인정보를 동의에 근거해 처리하는 경우 개인정보 보호법에 따라 법정대리인의 동의를 받고 확인해야 합니다.']];const notice='이 안내는 현재 Storyon MVP의 처리 흐름과 대한민국 개인정보 보호 법령의 일반 기준을 반영했습니다. 개인정보 보호 담당자의 성명 또는 담당 부서 연락처와 권리 요청 접수 채널은 Winternet의 공식 운영 정보로 지정해 공개해야 합니다.';showModal(`<div class="modal-head"><span class="eyebrow">WINTERNET · STORYON</span><button class="close" data-close>×</button></div><h2>${title}</h2><p class="modal-sub">${intro}</p><div class="policy-sections">${sections.map(([h,b])=>`<section><h3>${h}</h3><p>${b}</p></section>`).join('')}</div><p class="policy-notice">${notice}</p><button class="button outline" data-close>닫기</button>`)}function openInfo(title,text){showModal(`<div class="modal-head"><span class="eyebrow">WINTERNET · STORYON</span><button class="close" data-close>×</button></div><h2>${title}</h2><p class="info-copy">${esc(text)}</p><button class="button outline" data-close>닫기</button>`)}
function openSettings(){showModal(`<div class="modal-head"><span class="eyebrow">YOUR SPACE</span><button class="close" data-close>×</button></div><h2>설정</h2><p class="modal-sub">편한 방식으로 읽고 쓸 수 있게 조절해보세요.</p><div class="setting-list">${setting('readingWidth','넓은 읽기 영역','본문 영역을 조금 더 넓게 사용합니다.')}${setting('serif','명조 글꼴','읽을 때 세리프 글꼴을 사용합니다.')}${setting('autoCache','자동 기기 저장','둘러본 작품을 이 브라우저에 보관합니다.')}${setting('reduceMotion','움직임 줄이기','화면 전환 효과를 줄입니다.')}${setting('experimental','\uC2E4\uD5D8\uC801 \uAE30\uB2A5','\uC791\uD488 \uCE74\uB4DC\uC640 \uC77D\uAE30 \uCC3D\uC5D0 \uAE00\uC790 \uC218\uB97C \uD45C\uC2DC\uD569\uB2C8\uB2E4.')}</div><section class="local-data-tools"><div><b>로컬 데이터</b><p>이 브라우저에 저장된 작품 복사본을 삭제하고 읽기 설정을 기본값으로 초기화합니다. 로그인과 서버 게시물, 내려받은 파일은 유지됩니다.</p></div><button class="button danger" type="button" data-clear-local-data>삭제</button></section><div class="modal-foot"><button class="text-button" data-action="signout">로그아웃</button><button class="button outline" data-close>완료</button></div>`);document.querySelectorAll('[data-pref]').forEach(el=>el.onchange=()=>{prefs[el.dataset.pref]=el.checked;localStorage.setItem('storyon-prefs',JSON.stringify(prefs));render();openSettings()});$('[data-action="signout"]')?.addEventListener('click',confirmSignout);$('[data-clear-local-data]')?.addEventListener('click',confirmClearLocalData)}
async function clearLocalStoryData(){
 const db=await dbOpen();
 try{await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');tx.objectStore(STORE).clear();tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)});}
 finally{db.close();}
}
function confirmClearLocalData(){
 showModal(`<div class="modal-head"><span class="eyebrow">THIS BROWSER</span><button class="close" data-close>×</button></div><h2>로컬 데이터를 삭제할까요?</h2><p class="info-copy">이 브라우저에 저장한 작품과 표지 복사본을 지우고 읽기 설정을 기본값으로 초기화합니다. 로그인과 서버 게시물은 유지되고, 다운로드한 파일은 직접 삭제해야 합니다. 자동 기기 저장은 꺼집니다.</p><div class="modal-foot"><button class="button outline" data-close>취소</button><button class="button danger" data-confirm-clear-local>로컬 데이터 삭제</button></div>`);
 $('[data-confirm-clear-local]')?.addEventListener('click',async()=>{
  const button=$('[data-confirm-clear-local]');button.disabled=true;
  try{
   await clearLocalStoryData();
   localStorage.removeItem('storyon-stories');
   Object.assign(prefs,{readingWidth:true,serif:false,autoCache:false,reduceMotion:false,experimental:false});
   localStorage.setItem('storyon-prefs',JSON.stringify(prefs));
   localStories.length=0;
   stories=stories.filter(story=>!story.local_only).map(({cover_blob,...story})=>story);
   realtimeStories.clear();revokeCoverObjectUrls();
   $('#overlay').innerHTML='';render();toast('로컬 작품과 설정을 삭제했어요. 자동 기기 저장은 꺼져 있어요.');
  }catch{button.disabled=false;toast('로컬 데이터를 삭제하지 못했어요. 다시 시도해주세요.');}
 });
}
function openAccount(){const mine=stories.filter(s=>s.author_id===user.id);showModal(`<div class="modal-head"><span class="eyebrow">YOUR ACCOUNT</span><button class="close" data-close>×</button></div><h2>계정</h2><p class="modal-sub">${esc(user.email||'익명 계정')}</p><p class="account-notice">익명 계정은 이 브라우저에 저장됩니다. 로그아웃하거나 브라우저 데이터를 지우면 되돌아올 수 없어요.</p><div class="account-stories"><b>내가 쓴 이야기 <span>${mine.length}</span></b>${mine.length?mine.map(s=>`<div class="account-story"><span>${esc(s.title)}</span><small>${s.local_only?'기기에 저장됨':`${Math.max(0,Math.ceil((new Date(s.expires_at)-Date.now())/864e5))}일 후 공개 종료`}</small></div>`).join(''):'<p class="account-empty">아직 게시한 이야기가 없어요.</p>'}</div><div class="modal-foot account-foot"><button class="text-button" data-signout>\uB85C\uADF8\uC544\uC6C3</button><div><button class="button danger" data-delete-account>\uACC4\uC815 \uC0AD\uC81C</button> <button class="button outline" data-account-settings>\uC124\uC815</button></div></div>`);$('[data-account-settings]')?.addEventListener('click',openSettings);$('[data-signout]')?.addEventListener('click',confirmSignout);$('[data-delete-account]')?.addEventListener('click',confirmDeleteAccount)}function confirmSignout(){showModal(`<div class="modal-head"><span class="eyebrow">ANONYMOUS ACCOUNT</span><button class="close" data-close>×</button></div><h2>익명 계정에서 나갈까요?</h2><p class="info-copy">로그아웃하면 이 익명 계정으로 다시 들어올 방법이 없습니다. 게시한 작품은 공개 기간이 끝날 때까지 서버에 남고, 이 브라우저의 저장본도 남습니다.</p><div class="modal-foot"><button class="button outline" data-close>계속 사용</button><button class="button danger" data-confirm-signout>로그아웃</button></div>`);$('[data-confirm-signout]')?.addEventListener('click',async()=>{const button=$('[data-confirm-signout]');button.disabled=true;const {error}=await supabase.auth.signOut();if(error){button.disabled=false;toast('로그아웃하지 못했어요. '+error.message);return}user=null;stopWatchingStories();renderAuth()})}
function confirmDeleteAccount(){const note='\uACC4\uC815\uACFC \uC11C\uBC84\uC5D0 \uAC8C\uC2DC\uD55C \uBCF8\uC778 \uC791\uD488\uC740 \uC0AD\uC81C\uB429\uB2C8\uB2E4. \uC774 \uAE30\uAE30\uC5D0 \uCE90\uC2DC\uB41C \uBCF8\uC778 \uC791\uD488\uC740 \uC9C0\uC6CC\uC9C0\uC9C0\uB9CC, \uB0B4\uB824\uBC1B\uC740 \uD30C\uC77C\uACFC \uB2E4\uB978 \uC774\uC6A9\uC790\uAC00 \uC774\uBBF8 \uC800\uC7A5\uD55C \uBCF5\uC0AC\uBCF8\uC740 \uD68C\uC218\uD560 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4. \uC774 \uC791\uC5C5\uC740 \uB418\uB3CC\uB9B4 \uC218 \uC5C6\uC2B5\uB2C8\uB2E4.';showModal('<div class="modal-head"><span class="eyebrow">ACCOUNT</span><button class="close" data-close>\u00d7</button></div><h2>\uACC4\uC815\uC744 \uC0AD\uC81C\uD560\uAE4C\uC694?</h2><p class="info-copy">'+note+'</p><div class="modal-foot"><button class="button outline" data-cancel-delete>\uCDE8\uC18C</button><button class="button danger" data-confirm-delete>\uC601\uAD6C \uC0AD\uC81C</button></div>');$('[data-cancel-delete]')?.addEventListener('click',()=>$('#overlay').innerHTML='');$('[data-confirm-delete]')?.addEventListener('click',async()=>{const button=$('[data-confirm-delete]');button.disabled=true;const id=user.id;const {error}=await supabase.functions.invoke('delete-account',{body:{}});if(error){button.disabled=false;toast('\uACC4\uC815\uC744 \uC0AD\uC81C\uD558\uC9C0 \uBABB\uD588\uC5B4\uC694. '+error.message);return}await removeCachedByAuthor(id);localStorage.setItem('storyon-stories',JSON.stringify(JSON.parse(localStorage.getItem('storyon-stories')||'[]').filter(s=>s.author_id!==id)));await supabase.auth.signOut({scope:'local'});user=null;stories=stories.filter(s=>s.author_id!==id);renderAuth();toast('\uACC4\uC815\uACFC \uC791\uD488\uC744 \uC0AD\uC81C\uD588\uC5B4\uC694.')})}async function removeCachedByAuthor(id){try{const db=await dbOpen();await new Promise(resolve=>{const tx=db.transaction(STORE,'readwrite');const store=tx.objectStore(STORE);const req=store.getAll();req.onsuccess=()=>req.result.filter(s=>s.author_id===id).forEach(s=>store.delete(s.id));tx.oncomplete=resolve;tx.onerror=resolve});db.close()}catch{}}function setting(k,title,desc){return `<label class="setting"><span><b>${title}</b><small>${desc}</small></span><span class="toggle"><input type="checkbox" data-pref="${k}" ${prefs[k]?'checked':''}><i></i></span></label>`}
async function validateCoverFile(file) {
 if(!file)return '표지 이미지를 선택해주세요.';
 if(file.size>MAX_COVER_SIZE)return '표지는 3MB 이하만 올릴 수 있어요.';
 const extension=file.name.toLowerCase().endsWith('.jpg')?'.jpg':file.name.toLowerCase().endsWith('.png')?'.png':'';
 if(!extension||!['image/jpeg','image/png'].includes(file.type)||(extension==='.jpg'&&file.type!=='image/jpeg')||(extension==='.png'&&file.type!=='image/png'))return 'JPG 또는 PNG 이미지 파일만 올릴 수 있어요.';
 try {
  const bytes=new Uint8Array(await file.slice(0,8).arrayBuffer());
  const jpeg=bytes.length>=3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff;
  const png=bytes.length===8&&bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47&&bytes[4]===0x0d&&bytes[5]===0x0a&&bytes[6]===0x1a&&bytes[7]===0x0a;
  if((extension==='.jpg'&&!jpeg)||(extension==='.png'&&!png))return '이미지 파일의 형식을 확인해주세요.';
 } catch { return '이미지 파일을 읽지 못했어요.'; }
 return '';
}
function openEditor() {
 let selectedCover=null,previewUrl='';
 showModal('<div class="modal-head"><span class="eyebrow">A NEW STORY</span><button class="close" data-close>×</button></div><h2>이야기를 시작해볼까요?</h2><p class="modal-sub">짧은 한 편도 괜찮아요. 제목 25자, 본문 3,000자까지.</p><form id="story-form" class="story-form"><label>제목 <span class="counter" id="title-count">0 / 25</span><input name="title" maxlength="25" placeholder="이야기의 제목" required></label><div class="form-row"><label>장르<select name="genre"><option>기타</option><option>로맨스</option><option>판타지</option><option>미스터리</option><option>일상</option></select></label><label>이름 <input name="author" maxlength="20" placeholder="필명 (선택)"></label></div><label>본문 <span class="counter" id="body-count">0 / 3,000</span><textarea name="content" maxlength="3000" rows="9" placeholder="당신의 이야기를 적어주세요…" required></textarea></label><div class="file-row"><label class="file-button">.txt 불러오기<input id="txt-file" type="file" accept=".txt,text/plain" hidden></label><span id="file-name">텍스트 파일을 불러와 이어 쓸 수 있어요.</span></div><section class="cover-picker"><div class="cover-picker-copy"><b>책 표지</b><small>선택 사항 · JPG/PNG · 최대 3MB</small></div><div class="file-row"><label class="file-button">표지 이미지 선택<input id="cover-file" type="file" accept=".jpg,.png,image/jpeg,image/png" hidden></label><span id="cover-name">이미지가 소설 카드와 읽기 화면에 표시돼요.</span></div><div class="cover-preview-wrap"><img id="cover-preview" class="cover-preview" alt="선택한 표지 미리보기" hidden><button id="cover-remove" class="text-button" type="button" hidden>선택 취소</button></div></section><div class="publish-foot"><span>서버 게시 후 30일 동안 공개됩니다.</span><button class="button primary" type="submit">게시하기 <span>↗</span></button></div></form>');
 const form=$('#story-form'),titleInput=form.elements.namedItem('title'),bodyInput=form.elements.namedItem('content'),coverInput=$('#cover-file'),preview=$('#cover-preview'),removeCover=$('#cover-remove');
 titleInput.oninput=()=>$('#title-count').textContent=titleInput.value.length+' / 25';
 bodyInput.oninput=()=>$('#body-count').textContent=bodyInput.value.length.toLocaleString()+' / 3,000';
 $('#txt-file').onchange=async e=>{const file=e.target.files?.[0];if(!file)return;if(!file.name.toLowerCase().endsWith('.txt')&&file.type!=='text/plain'){toast('.txt 파일만 불러올 수 있어요.');e.target.value='';return;}try{bodyInput.value=(await file.text()).slice(0,3000);bodyInput.dispatchEvent(new Event('input'));$('#file-name').textContent=file.name;}catch{toast('텍스트 파일을 읽지 못했어요.');}};
 coverInput.onchange=async e=>{
  const file=e.target.files?.[0];if(!file)return;const error=await validateCoverFile(file);
  if(error){e.target.value='';selectedCover=null;$('#cover-name').textContent='이미지가 소설 카드와 읽기 화면에 표시돼요.';preview.hidden=true;toast(error);return;}
  selectedCover=file;if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(file);preview.src=previewUrl;preview.hidden=false;removeCover.hidden=false;$('#cover-name').textContent=file.name;
 };
 removeCover.onclick=()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl='';selectedCover=null;coverInput.value='';preview.removeAttribute('src');preview.hidden=true;removeCover.hidden=true;$('#cover-name').textContent='이미지가 소설 카드와 읽기 화면에 표시돼요.';};
 form.onsubmit=async e=>{
  e.preventDefault();const data=new FormData(form),id=crypto.randomUUID(),title=String(data.get('title')||'').trim(),content=String(data.get('content')||'').trim();
  if(!title||!content)return toast('제목과 본문을 입력해주세요.');
  if(title.length>25||content.length>3000)return toast('제목 25자, 본문 3,000자까지 입력할 수 있어요.');
  if(selectedCover){const coverError=await validateCoverFile(selectedCover);if(coverError)return toast(coverError);if(!supabase)return toast('표지 업로드를 사용하려면 서버 설정이 필요해요.');}
  const coverPath=selectedCover?user.id+'/'+id+(selectedCover.type==='image/png'?'.png':'.jpg'):null;
  const entry={id,title,content,genre:String(data.get('genre')||'기타'),author_name:String(data.get('author')||'').trim()||'익명 작가',author_id:user.id,cover_path:coverPath};
  const button=form.querySelector('button[type="submit"]'),originalButton=button.innerHTML;button.disabled=true;button.textContent='게시 중…';let inserted=false,uploaded=false;
  try {
   if(supabase){
    const {data:row,error}=await supabase.from('stories').insert(entry).select().single();if(error)return toast('게시하지 못했어요. '+error.message);inserted=true;Object.assign(entry,row);
    if(selectedCover){
     const {error:uploadError}=await supabase.storage.from(COVER_BUCKET).upload(coverPath,selectedCover,{contentType:selectedCover.type,upsert:false,cacheControl:'3600'});
     if(uploadError){await supabase.from('stories').delete().eq('id',id);inserted=false;return toast('표지를 업로드하지 못했어요. '+uploadError.message);}uploaded=true;
     const {data:finalized,error:finalizeError}=await supabase.from('stories').update({cover_bytes:0}).eq('id',id).eq('author_id',user.id).select().single();
     if(finalizeError){await supabase.storage.from(COVER_BUCKET).remove([coverPath]);uploaded=false;await supabase.from('stories').delete().eq('id',id);inserted=false;return toast('표지 저장을 마무리하지 못했어요. '+finalizeError.message);}
     Object.assign(entry,finalized,{cover_blob:selectedCover});
    }
   } else {
    entry.created_at=new Date().toISOString();entry.expires_at=new Date(Date.now()+30*864e5).toISOString();if(selectedCover)entry.cover_blob=selectedCover;
    const metadata={...entry};delete metadata.cover_blob;localStories.unshift(metadata);localStorage.setItem('storyon-stories',JSON.stringify(localStories));
   }
   const cached=await cacheStory(entry);stories.unshift(cached);$('#overlay').innerHTML='';toast('이야기를 게시했어요.');render();
  } catch(error) {
   if(uploaded)try{await supabase.storage.from(COVER_BUCKET).remove([coverPath]);}catch{}
   if(inserted)try{await supabase.from('stories').delete().eq('id',id);}catch{}
   toast('게시 중 문제가 생겼어요. '+(error?.message||'잠시 후 다시 시도해주세요.'));
  } finally {button.disabled=false;button.innerHTML=originalButton;}
 };
}
function openStory(id) {
 const s=stories.find(item=>item.id===id);if(!s)return;currentStory=s;
 const remaining=Math.max(0,Math.ceil((new Date(s.expires_at||Date.now()+30*864e5)-Date.now())/864e5));
 const badge=s.local_only?'기기에 저장됨 · 서버 공개 종료':esc(s.genre||'이야기')+' · '+remaining+'일간 공개';const count=prefs.experimental?' · '+(s.content||'').length.toLocaleString()+'자':'';const author=esc(s.author_name||'익명 작가');const date=new Date(s.created_at||Date.now()).toLocaleDateString('ko-KR');const cover=coverSrc(s);
 const coverMarkup=cover?'<img class="reader-cover" src="'+esc(cover)+'" alt="'+esc(s.title)+' 표지">':'';
 const html='<div class="modal-head"><span class="eyebrow">'+badge+count+'</span><button class="close" data-close>×</button></div><article class="reader">'+coverMarkup+'<h2>'+esc(s.title)+'</h2><div class="reader-meta">'+author+' · '+date+count+'</div><div class="reader-text">'+esc(s.content||'').replace(/\n/g,'<br>')+'</div></article><div class="modal-foot"><button class="button outline" data-download="'+esc(s.id)+'">기기에 저장</button><button class="button primary" data-close>다 읽었어요</button></div>';
 showModal(html);$('[data-download]')?.addEventListener('click',()=>downloadStory(s));
}
async function downloadStory(s) {
 const safeTitle=s.title.replace(/[\\/:*?"<>|]/g,'_');const blob=new Blob([s.title+'\n'+'—'.repeat(Math.min(25,s.title.length))+'\n\n'+s.content+'\n\n— '+(s.author_name||'익명 작가')+' · Storyon'],{type:'text/plain;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=safeTitle+'.txt';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);await cacheStory(s);toast('작품을 기기에 저장했어요.');
}
function showModal(html) { const overlay=$('#overlay');if(!overlay)return;overlay.innerHTML='<div class="modal">'+html+'</div>';overlay.querySelectorAll('[data-close]').forEach(button=>button.onclick=closeOverlay); }
function toast(msg){let t=$('.toast');if(!t){t=document.createElement('div');t.className='toast';document.body.append(t)}t.textContent=msg;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),3000)}

async function start() {
 if(supabase){
  const {data}=await supabase.auth.getSession();user=data.session?.user||null;
  supabase.auth.onAuthStateChange((_event,session)=>{user=session?.user||null;if(!user){stopWatchingStories();renderAuth();}});
 }
 if(user){watchStories();await loadStories();render();}else renderAuth();
}
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register(import.meta.env.BASE_URL+'sw.js').catch(() => {}));
start();


