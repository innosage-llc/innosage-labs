(() => {
  'use strict';
  const base = location.pathname;
  let main = document.querySelector('#app');
  let mounted = false;
  let onCountChange = null;
  let focus = new URLSearchParams(location.search).get('focus');
  const byEvent = true;
  const el = (tag, cls='', label='') => {
    const item = document.createElement(tag);
    if (cls) item.className=cls;
    if (label) item.textContent=label;
    return item;
  };
  const button = (label, cls, action) => {
    const b=el('button',cls,label);
    b.type='button'; b.onclick=action;
    return b;
  };
  const fmt = value => {
    const seconds=Math.max(0,Math.round(value));
    return [Math.floor(seconds/60),seconds%60].map(v=>String(v).padStart(2,'0')).join(':');
  };
  const top=el('div','lib-top'), totals=el('span','lib-totals'), search=el('input','lib-search');
  const heading=el('div','lib-heading');
  const info=button('ⓘ','pc-info',()=>{});
  info.setAttribute('aria-label','精选素材库说明');
  info.dataset.tip='精选素材库实时同步所有当前保留的照片与视频片段。原件未移动，导出时按日期事件复制。';
  heading.append(el('h1','','精选素材库'),info,totals);
  search.type='search';search.placeholder='搜索事件、片段或日期';
  search.setAttribute('aria-label',search.placeholder);
  const list=el('div','lib-list'), notice=el('p','lib-notice','正在读取已选素材…');
  top.append(heading,search);
  const selected=new Set();
  const readOnly=()=>document.body.hasAttribute('data-audio-locked');
  document.addEventListener('folder-access',sync);
  const bar=el('footer','lib-bar'), inner=el('div','lib-inner'), stats=el('div','lib-stats');
  const tally=el('strong'), detail=el('span','lib-hint'), reset=button('清空','lib-reset',()=>{if(!readOnly()){selected.clear();sync()}});
  const create=button('一键成片','lib-create',()=>{const choice=selection();if(choice.tiles.length)movie(choice)});
  create.prepend(el('span','lib-star','✦'));create.disabled=true;reset.hidden=true;
  let exporting=false;
  const save=button('导出精选集','lib-export',exportChoice);
  save.disabled=true;
  save.dataset.tip='按日期和事件复制所选照片和视频。精选片段单独保存为原速 MP4。';
  create.dataset.tip='使用勾选的素材，选择风格生成一部视频。';
  const note=el('span','lib-hint lib-storage','仅记录选片，导出时才复制素材。');
  stats.setAttribute('aria-live','polite');stats.append(tally,detail,note);
  const jobKey='curator-export-'+base;
  function setJob(id){
    try{if(id)sessionStorage.setItem(jobKey,id);else sessionStorage.removeItem(jobKey)}catch{}
  }
  async function exportChoice(){
    const keys=selection().tiles.map(t=>t.pick_key);
    if(readOnly()||!keys.length||exporting)return;
    exporting=true;sync();
    try{
      const r=await fetch(base+'library-export',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({tiles:keys,by_event:byEvent})});
      const j=await r.json();
      if(!r.ok)throw Error(j.error||'导出未启动。');
      setJob(j.id);await follow(j.id);
    }catch(e){finishExport('导出未启动，'+e.message,true)}
  }
  function finishExport(message,failed){
    exporting=false;sync();
    note.textContent=message;note.classList.toggle('lib-error',failed);
    note.dataset.tip=message;
  }
  async function follow(id){
    exporting=true;sync();
    note.classList.remove('lib-error');
    let failures=0;
    for(;;){
      try{
        const r=await fetch(base+'library-export/'+id,{cache:'no-store'});
        const job=await r.json();
        if(r.status===404){setJob(null);finishExport('进度记录已过期，请查看「精选集」文件夹。',true);return}
        if(!r.ok)throw Error();
        failures=0;
        if(!job.active){
          setJob(null);
          const dir=job.folders.length===1?'精选集 / '+job.folders[0]:'精选集（'+job.folders.length+' 个事件）';
          finishExport(job.error?'已完成 '+job.done+' / '+job.total+' 项。'+job.error:
            '已导出 '+job.done+' 项到 '+dir+(job.reused?'，复用 '+job.reused+' 项':''),!!job.error);
          return;
        }
        if(!exporting)return;
        note.textContent='正在导出 '+job.done+' / '+job.total+' 项，请勿移动原件。';
        save.textContent='导出中 '+job.done+'/'+job.total;
      }catch{
        if(++failures>=3){finishExport('暂时无法读取进度，请刷新查看。',true);return}
      }
      await new Promise(resolve=>setTimeout(resolve,600));
    }
  }
  inner.append(stats,reset,save,create);bar.append(inner);bar.hidden=true;document.body.append(bar);
  function selection(){
    const tiles=[],groups=[];
    for(const e of events){
      const picks=e.tiles.filter(t=>selected.has(t.pick_key));
      if(picks.length){groups.push(e);tiles.push(...picks)}
    }
    tiles.sort((a,b)=>(a.time||'9999').localeCompare(b.time||'9999'));
    return {tiles,count:groups.length,title:groups.length===1?groups[0].title:'VLOG'};
  }
  function sync(){
    const choice=selection(), n=choice.tiles.length, videos=choice.tiles.filter(t=>t.video).length;
    const counts=[];
    if(n>videos)counts.push((n-videos)+' 张照片');
    if(videos)counts.push(videos+' 段视频');
    tally.textContent=n?'已选 '+counts.join(' · '):'已选 0 项';
    detail.textContent=n?choice.count+' 个事件 · 封面 '+choice.title:'可跨事件选择';
    create.disabled=save.disabled=!n||exporting||readOnly();
    reset.disabled=readOnly();reset.hidden=!n;
    if(!exporting)save.textContent='导出精选集';
    for(const box of document.querySelectorAll('.lib-check')){
      box.disabled=readOnly();
      box.checked=selected.has(box.value);
      box.closest('.lib-item')?.classList.toggle('lib-picked',box.checked);
    }
    for(const box of list.querySelectorAll('.lib-all input')){
      const total=box.groupKeys.length, checked=box.groupKeys.filter(k=>selected.has(k)).length;
      box.disabled=readOnly();
      box.checked=checked===total;box.indeterminate=checked>0&&checked<total;
      box.nextElementSibling.textContent=box.checked?'取消全选':'全选';
      box.parentElement.querySelector('small').textContent=checked?checked+' / '+total:'';
    }
  }
  function check(tile,full=false){
    const wrap=el('label',full?'lib-in-view':'lib-choice'), input=el('input','lib-check');
    input.type='checkbox';input.value=tile.pick_key;input.checked=selected.has(tile.pick_key);
    input.setAttribute('aria-label','选择素材 '+tile.label+(tile.video?' '+fmt(tile.at):''));
    input.disabled=readOnly();
    input.onchange=()=>{if(readOnly())return sync();if(input.checked)selected.add(input.value);else selected.delete(input.value);sync()};
    wrap.append(input);if(full)wrap.append('选择素材');
    return wrap;
  }
  function all(tiles){
    const wrap=el('label','lib-all'), input=el('input');
    input.type='checkbox';input.groupKeys=tiles.map(t=>t.pick_key);
    wrap.title='选择本事件全部 '+tiles.length+' 项，包含折叠的素材';
    input.disabled=readOnly();
    input.onchange=()=>{
      if(readOnly())return sync();
      for(const k of input.groupKeys){if(input.checked)selected.add(k);else selected.delete(k)}
      sync();
    };
    wrap.append(el('small'),input,el('span','','全选'));return wrap;
  }
  const dialog=el('dialog','lib-view');
  const h=el('div','lib-head'), title=el('h2'), headActions=el('div','lib-head-actions'), stage=el('div','lib-stage'), foot=el('div','lib-foot');
  title.id='lib-title';dialog.setAttribute('aria-labelledby',title.id);
  const liveToggle=button('▶ 播放实况','lib-live-btn',()=>{}); liveToggle.hidden=true;
  const close=button('×','lib-close',()=>dialog.close());close.setAttribute('aria-label','关闭');
  headActions.append(liveToggle,close);
  h.append(title,headActions);dialog.append(h,stage,foot);document.body.append(dialog);
  let release=()=>{}, step=null;
  function clear(){
    const end=release;release=()=>{};end();
    step=null;
    liveToggle.hidden=true;
    liveToggle.onclick=null;
    const old=stage.querySelector('video');
    if(old){old.pause();old.removeAttribute('src');old.load()}
    stage.replaceChildren();foot.replaceChildren();
  }
  function show(label){
    clear();title.textContent=label;
    if(!dialog.open)dialog.showModal();
  }
  dialog.onclose=()=>{if(!dialog.open)clear()};
  dialog.onkeydown=e=>{
    if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing)return;
    if((e.key==='l'||e.key==='L')&&!liveToggle.hidden&&e.target.tagName!=='INPUT'){
      e.preventDefault();liveToggle.click();return;
    }
    if(!step||e.target.tagName==='VIDEO'||!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();step(e.key==='ArrowLeft'?-1:1);
  };
  function preview(event,index,playLive=false){
    const tile=event.tiles[index];if(!tile)return;
    show(tile.label);
    const meta=el('span','lib-hint',tile.name+'　·　'+tile.source+(tile.time?' '+tile.time:'')+
      (tile.video?'　·　'+fmt(tile.at)+' – '+fmt(tile.end):tile.live?'　·　实况照片':''));
    if(tile.reason)meta.append(el('span','lib-reason',(tile.whole?'整段可用 · ':tile.video?'片段说明 · ':'照片建议 · ')+tile.reason));
    if(tile.live_sound_advice)meta.append(el('span','lib-reason','实况原声 · '+tile.live_sound_advice));
    step=d=>preview(event,index+d,false);
    const prev=button('‹ 上一项','',()=>step(-1)), next=button('下一项 ›','',()=>step(1));
    prev.disabled=!index;next.disabled=index===event.tiles.length-1;
    foot.append(prev,meta,check(tile,true),next);
    if (!tile.video) {
      if (tile.live) {
        liveToggle.hidden=false;
        liveToggle.textContent=playLive?'查看静图':'▶ 播放实况';
        liveToggle.onclick=()=>preview(event,index,!playLive);
      }
      if (playLive && tile.live) {
        const v=el('video');v.controls=true;v.playsInline=true;v.preload='auto';v.muted=false;
        if(tile.live_cover_source!=='unavailable')v.poster=base+tile.thumb;
        const status=el('span','lib-live-status','正在准备实况预览…');
        const setAction=(label,handler)=>{status.hidden=false;status.textContent=label;status.classList.add('is-action');status.onclick=handler};
        v.onplaying=()=>{status.hidden=true};
        v.onended=()=>{
          if(!stage.contains(v))return;
          setAction('▶ 重播实况',()=>{status.hidden=true;v.currentTime=0;v.play().catch(()=>{})});
        };
        v.onerror=()=>{
          if(!stage.contains(v))return;
          v.remove();
          if(tile.live_cover_source!=='unavailable'){const img=el('img');img.alt=tile.label;img.src=base+tile.thumb;stage.prepend(img)}
          setAction('实况加载失败，点此重试',()=>preview(event,index,true));
        };
        v.src=base+'live/'+tile.id;
        stage.append(v,status);
        v.play().catch(()=>{
          if(!stage.contains(v))return;
          setAction('▶ 点击播放',()=>{status.hidden=true;v.play().catch(()=>{})});
        });
        return;
      }
      if (tile.live_cover_source==='unavailable') {
        stage.append(el('span','lib-busy','实况封面暂不可用'));
        return;
      }
      const img=el('img');img.alt=tile.label; img.src=base+tile.thumb;stage.append(img);
      return;
    }
    const v=el('video');v.controls=true;v.playsInline=true;v.muted=false;v.poster=base+tile.thumb;
    let done=false,handle=0;
    const stop=()=>{
      if(v.currentTime>=tile.end){done=true;v.pause()}
      if(!v.paused) handle=requestAnimationFrame(stop);
    };
    v.onloadedmetadata=()=>{v.currentTime=tile.at;v.play().catch(()=>{})};
    v.onplay=()=>{if(done||v.currentTime<tile.at||v.currentTime>=tile.end){done=false;v.currentTime=tile.at}
      cancelAnimationFrame(handle);handle=requestAnimationFrame(stop)};
    v.onseeking=()=>{if(v.currentTime<tile.at-.01||v.currentTime>tile.end+.01)v.currentTime=tile.at};
    v.onerror=()=>{meta.textContent='视频预览不可用，请回到视频页检查。'};
    release=()=>{cancelAnimationFrame(handle);v.onerror=v.onplay=v.onseeking=v.onloadedmetadata=null};
    stage.append(v);v.src=base+tile.play+'#t='+tile.at+','+tile.end;
  }
  function movie(event){
    if(readOnly())return;
    show('选择成片风格');
    const tiles=event.tiles, clips=tiles.filter(t=>t.video), voices=clips.filter(t=>t.speech);
    const hasSound=clips.some(t=>t.has_audio!==false);
    const hasRoute=clips.some(t=>t.route);
    const styles=[
      {id:'memory',name:'回忆电影',sub:'轻钢琴 · 舒缓叠化',pick:tiles.find(t=>!t.video)||tiles[0],
        info:clips.length?'照片缓缓推近，镜头柔和衔接。说话时配乐自动减弱。':'照片缓缓推近，配合轻钢琴和柔和转场。'},
      {id:'reel',name:'精彩集锦',sub:'律动配乐 · 快切',pick:clips.find(t=>t.compressible)||clips[0]||tiles[1]||tiles[0],
        info:clips.length?'快切照片，长画面段围绕精彩瞬间缩短。对白和手调区间保留全长。':'照片跟着节拍切换，适合快速回看连拍和动作。'},
      {id:'diary',name:'原声日记',sub:'现场原声 · 无配乐',pick:voices[0]||clips[clips.length-1]||tiles[tiles.length-1],
        info:!hasSound?'请勾选有声音的视频。':voices.length?'保留对白和现场声。合适时让说话声延续到同一事件的照片上。':'只用视频原声，不加音乐。所选片段没有标记出的对白。'}
    ];
    const endpoint=base+'event-movie';
    const post=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const jobs=new Map();
    let stopped=false,active=null,timer,video,sequence=0;
    const closeJob=job=>fetch(endpoint,{...post({close:job}),keepalive:true}).catch(()=>{});
    const heartbeat=setInterval(()=>{
      for(const [id,s] of jobs)if(s.ready)
        fetch(endpoint+'/'+s.job,{cache:'no-store'}).then(r=>{
          if(!r.ok&&jobs.get(id)===s)jobs.delete(id);
        }).catch(()=>{});
    },30000);
    const prompt=el('div','lib-brief'),line=el('div','lib-brief-line'),input=el('input','lib-brief-input');
    const field=el('label','lib-brief-label','一句话补充');
    field.htmlFor='movie-brief';input.id=field.htmlFor;input.type='text';input.maxLength=200;
    input.autocomplete='off';input.placeholder=hasRoute?'选填，例如保留原速、节奏轻快或 30 秒以内':'选填，例如多留笑脸，节奏轻快，30 秒以内';
    const feedback=el('div','lib-brief-note'),transfer=el('div','lib-assist');
    feedback.setAttribute('aria-live','polite');
    const ask=button('交给 ChatGPT 编排','lib-ask',requestPlan);
    ask.title='仅在你发起并把编排码发到对话后，ChatGPT 才能读取所选素材的标签和说明';
    line.append(field,input,ask);prompt.append(line,feedback,transfer);
    let ticket='',brief='',variants=null,planning=false,planSeq=0,waitTimer,debounce;
    let releasing=Promise.resolve();
    const chosen=tiles.map(t=>t.pick_key);
    const contents=()=>({tiles:chosen,by_event:byEvent,brief,ticket});
    async function send(data){
      const res=await fetch(endpoint,{...post(data),cache:'no-store'});
      const body=await res.json();
      if(!res.ok||body.error)throw Error(body.error||'请刷新素材库后重试。');
      return body;
    }
    function cancelPlan(){
      clearTimeout(waitTimer);clearTimeout(debounce);planSeq++;
      if(ticket)send({assist:'cancel',ticket}).catch(()=>{});
      ticket='';transfer.replaceChildren();input.readOnly=false;
    }
    function discard(){
      const closing=Array.from(jobs.values(),s=>closeJob(s.job));
      releasing=Promise.all([releasing,...closing]);jobs.clear();
    }
    function refresh(){
      ask.disabled=!brief||planning;ask.hidden=!brief||!!ticket;
      for(const [i,card] of Array.from(stage.querySelectorAll('.lib-style')).entries()){
        const style=styles[i],meta=variants?.[style.id];
        const silent=style.id==='diary'&&!(meta?.audio??hasSound);
        card.disabled=!!(planning||silent||meta?.error||(brief&&!meta));
        const caption=card.querySelector('.lib-style-row small');
        caption.textContent=meta?.error?'暂不可用':silent?'缺少原声':jobs.get(style.id)?.ready?'播放':
          meta?meta.count+' 项 · '+fmt(meta.seconds):'生成预览';
        card.querySelector('.lib-art b').textContent=meta?.title||event.title;
        const tile=tiles.find(t=>t.pick_key===meta?.cover)||style.pick;
        const img=card.querySelector('img');
        if(img&&img.getAttribute('src')!==base+tile.thumb)img.src=base+tile.thumb;
        const off=meta?.music==='off';
        card.querySelector('.lib-tone').textContent=off&&style.id!=='diary'?'不加配乐 · '+(meta.audio?'视频原声':'静音'):style.sub;
        card.querySelector('.lib-info').textContent=meta?.error||(silent?'本版需要包含有声视频。':
          off&&style.id!=='diary'?(style.id==='memory'?'照片柔和叠化，保留选中区间的现场声。':'按动作快切，保留入选区间的现场声。'):style.info);
      }
    }
    function update(text,busy=false){
      planning=busy;feedback.textContent=text;feedback.hidden=!text;refresh();
    }
    async function estimate(id){
      try{
        const body=await send({...contents(),mode:'estimate'});
        if(stopped||id!==planSeq)return;
        variants=body.versions;
        const ok=Object.values(variants).find(v=>!v.error);
        if(!ok){update(variants.memory.error);return}
        const notes=ok.notes.length?(ticket?'':'本机识别到 · ')+ok.notes.join(' · '):'';
        update([notes,ok.speed_note].filter(Boolean).join('　'));
      }catch(e){
        if(stopped||id!==planSeq)return;
        variants=null;update(e.message);
      }
    }
    function change(){
      cancelPlan();discard();variants=null;brief=input.value.trim();
      if(!brief&&!hasRoute){update('');return}
      update('正在估算时长…',true);
      const id=planSeq;
      debounce=setTimeout(()=>estimate(id),360);
    }
    input.addEventListener('input',e=>{if(!e.isComposing)change()});
    input.addEventListener('compositionstart',()=>{clearTimeout(debounce);planSeq++;update('输入中…',true)});
    input.addEventListener('compositionend',change);
    async function requestPlan(){
      if(!brief||planning)return;
      cancelPlan();discard();input.readOnly=true;
      const id=planSeq;
      update('正在本机准备编排码…',true);
      try{
        const result=await send({...contents(),mode:'request'});
        if(stopped||id!==planSeq){send({assist:'cancel',ticket:result.ticket}).catch(()=>{});return}
        ticket=result.ticket;
        const phrase='处理成片要求 '+ticket;
        const copy=button('复制指令','lib-ask',async()=>{
          try{await navigator.clipboard.writeText(phrase);copy.textContent='已复制'}
          catch(e){copy.textContent='请手动复制'}
        });
        const cancel=button('取消编排','lib-ask',change);
        transfer.replaceChildren(el('code','',phrase),copy,cancel);
        update('请把以下指令发给当前 ChatGPT 对话，并保持窗口打开。对话会读取你的要求及所选素材的事件、标签、说明和片段信息。原片留在本机。编排码 30 分钟内有效。',true);
        let failures=0;
        async function watch(){
          if(id!==planSeq||stopped)return;
          try{
            const status=await send({assist:'status',ticket});
            if(id!==planSeq||stopped)return;
            if(status.ready){
              transfer.replaceChildren(button('改用本机规则','lib-ask',change));
              input.readOnly=false;await estimate(id);return;
            }
            failures=0;
          }catch(e){
            if(id!==planSeq||stopped)return;
            if(++failures>=3){cancelPlan();variants=null;update(e.message);return}
          }
          waitTimer=setTimeout(watch,2000);
        }
        watch();
      }catch(e){if(id===planSeq&&!stopped){cancelPlan();update(e.message)}}
    }
    function resetPlayer(){
      if(video){video.onerror=null;video.pause();video.removeAttribute('src');video.load();video=null}
    }
    release=()=>{
      stopped=true;sequence++;clearInterval(heartbeat);clearTimeout(timer);resetPlayer();
      stage.classList.remove('lib-style-stage');
      cancelPlan();discard();
    };
    function choices(){
      resetPlayer();title.textContent='选择成片风格';
      stage.classList.add('lib-style-stage');
      const cards=el('div','lib-styles');
      for(const style of styles){
        const card=button('','lib-style '+style.id,()=>choose(style));
        const cover=el('span','lib-art'),img=el('img');
        img.alt='';img.src=base+style.pick.thumb;img.onerror=()=>img.remove();
        const label=el('b','',event.title);
        cover.append(img,label);
        const row=el('span','lib-style-row');
        row.append(el('strong','',style.name),el('small','',jobs.get(style.id)?.ready?'播放':'生成预览'));
        card.append(cover,row,el('span','lib-tone',style.sub),el('span','lib-info',style.info));
        if(style.id==='diary'&&!hasSound){card.disabled=true;row.lastChild.textContent='缺少原声'}
        cards.append(card);
      }
      stage.replaceChildren(prompt,cards);refresh();
      foot.replaceChildren(el('span','lib-hint','已选 '+tiles.length+' 项 · '+event.count+' 个事件。点一种风格在本机生成，已生成的版本可直接切换。'));
    }
    function fail(reason){
      const s=jobs.get(active.id);
      if(s)closeJob(s.job);
      jobs.delete(active.id);resetPlayer();
      stage.replaceChildren(el('p','lib-busy',reason));
      foot.replaceChildren(button('换风格','',choices),button('重试','lib-create',()=>choose(active)));
    }
    function play(s){
      const detail=s.details||{};
      const url=endpoint+'/'+s.job+'/preview.mp4';
      const tabs=el('div','lib-switch');
      for(const style of styles){
        const plan=variants?.[style.id];
        if(plan?.error||(style.id==='diary'&&!(plan?.audio??hasSound)))continue;
        const cached=jobs.get(style.id)?.ready;
        const tab=button(style.name+(cached?'':' ＋'),'',()=>choose(style));
        tab.title=(cached?'播放':'生成')+style.name;
        tab.setAttribute('aria-pressed',String(style===active));
        tabs.append(tab);
      }
      const save=el('a','lib-create','下载 MP4');
      save.download=[(tiles[0].time||'').slice(0,10),(detail.title||event.title).slice(0,75),active.name].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]/g,'-')+'.mp4';
      save.href=url;
      const notes=['1080p',fmt(detail.seconds||0)];
      if(detail.speed_note)notes.push(detail.speed_note);
      if(detail.shortened)notes.push('压缩了 '+detail.shortened+' 段纯画面');
      if(detail.bridges)notes.push(detail.bridges+' 张照片衔接原声');
      if(!detail.sound&&active.id==='diary')notes.push('所选素材没有音轨，本版静音');
      if(detail.count&&detail.count!==tiles.length)notes.push('采用 '+detail.count+' / '+tiles.length+' 项');
      foot.replaceChildren(tabs,el('span','lib-hint',notes.join(' · ')),button('改要求','lib-ask',choices),save);
      video=el('video');video.controls=true;video.playsInline=true;video.muted=false;
      video.onerror=()=>fail('临时预览不可用，请重新生成。');
      stage.replaceChildren(video);video.src=url;video.play().catch(()=>{});
    }
    function choose(style){
      if(readOnly())return;
      if(planning||brief&&!variants?.[style.id]||variants?.[style.id]?.error)return;
      resetPlayer();active=style;
      title.textContent=style.name+' · '+(variants?.[style.id]?.title||event.title);
      stage.classList.remove('lib-style-stage');
      const cached=jobs.get(style.id);
      if(cached?.ready){play(cached);return}
      const msg=el('p','lib-busy','正在读取 '+(variants?.[style.id]?.count||tiles.length)+' 项素材…');
      msg.setAttribute('role','status');stage.replaceChildren(msg);
      foot.replaceChildren(el('span','lib-hint',brief||style.info));
      let failures=0;
      const request=++sequence;
      async function poll(){
        if(stopped||request!==sequence)return;
        await releasing;
        if(stopped||request!==sequence)return;
        const job=jobs.get(style.id)?.job;
        try{
          const r=await fetch(job?endpoint+'/'+job:endpoint,
            {...(job?{}:post({...contents(),style:style.id})),cache:'no-store'});
          const status=await r.json();
          if(stopped||request!==sequence){if(status.job)closeJob(status.job);return}
          if(!r.ok||status.error){fail(status.error||'成片任务不可用，请重试。');return}
          jobs.set(style.id,status);failures=0;
          if(status.ready){play(status);return}
          if(status.total)msg.textContent=status.done===status.total?'正在合并画面和声音…':
            '正在本机合成 · 已完成 '+status.done+' / '+status.total+' 项';
          timer=setTimeout(poll,850);
        }catch(e){
          if(stopped||request!==sequence)return;
          if(++failures>3){fail('连接不到本机选片台。若选片台已重启，请在新页面重试。');return}
          msg.textContent='正在重新连接本机选片台…';
          timer=setTimeout(poll,1000*failures);
        }
      }
      poll();
    }
    choices();
    if(hasRoute)change();
  }
  function card(event, tile, i){
    const b=button('','lib-tile',()=>preview(event,i));
    b.title=[tile.name, tile.source+' '+tile.time,tile.reason].filter(Boolean).join('\n');
    const thumb=el('span','lib-thumb');
    if (tile.live_cover_source==='unavailable') {
      thumb.append(el('span','lib-placeholder','封面暂不可用'));
    } else {
      const img=el('img');
      img.alt='';img.loading='lazy';img.decoding='async';
      let attempts=0;
      img.onerror=()=>{
        // A cold desk can be decoding several first-time previews at once.
        if(attempts<2){
          const n=++attempts;
          const sep=tile.thumb.includes('?')?'&':'?';
          setTimeout(()=>{if(img.isConnected)img.src=base+tile.thumb+sep+'retry='+n},n*650);
          return;
        }
        img.remove();thumb.prepend(el('span','lib-placeholder','暂无预览'));
      };
      img.src=base+tile.thumb;thumb.append(img);
    }
    if(tile.video)thumb.append(el('span','lib-duration',(tile.whole?'▶ 整段 ':'▶  ')+fmt(tile.end-tile.at)));
    else if(tile.live)thumb.append(el('span','lib-duration lib-live-badge'+(tile.live_sound?' is-sound':''),tile.live_sound?'▶ LIVE · 有原声':'▶ LIVE'));
    const caption=el('span','lib-caption');
    const clock=tile.time ? tile.time.slice(11) : '时间未知';
    caption.append(el('b','',tile.label),el('time','',(tile.source==='拍摄时间'?'':tile.time?'约 ':'')+clock));
    b.append(thumb,caption);
    b.setAttribute('aria-label','预览 '+tile.label);
    const wrap=el('div','lib-item');wrap.classList.toggle('lib-picked',selected.has(tile.pick_key));
    wrap.append(b,check(tile));return wrap;
  }
  function group(event){
    const section=el('section','lib-event'), head=el('div','lib-head'), left=el('div');
    const tiles=event.tiles, first=tiles[0], last=tiles[tiles.length-1];
    const n=tiles.filter(t=>t.video).length, counts=[];
    if(tiles.length-n)counts.push((tiles.length-n)+' 张照片');
    if(n)counts.push(n+' 段视频');
    const end=last.time.slice(11,16);
    const date=first.time ? first.time.slice(0,16)+(end!==first.time.slice(11,16)?' – '+end:''):'拍摄时间未知';
    const approx=tiles.some(t=>t.source==='文件修改时间')?'修改时间 ':tiles.some(t=>t.source==='文件名时间')?'含文件名时间　':'';
    left.append(el('h2','',event.title),el('p','lib-hint',approx+date+'　·　'+counts.join('　')));
    const choose=all(tiles);
    if(tiles.length===1){
      section.classList.add('lib-single');
      const tile=card(event,first,0);
      tile.querySelector('.lib-caption').remove();
      if(first.label!==event.title)left.append(el('div','lib-subject',first.label));
      section.append(tile,left,choose);
      return section;
    }
    head.append(left,choose);
    const grid=el('div','lib-grid');
    section.append(head,grid);
    let limit=5;
    function draw(){
      grid.replaceChildren(...tiles.slice(0,limit).map((t,i)=>card(event,t,i)));
      more.textContent=limit<tiles.length?'展开其余 '+(tiles.length-limit)+' 项 ﹀':'收起 ︿';
      more.setAttribute('aria-expanded',String(limit>=tiles.length));
    }
    const more=button('','lib-more',()=>{limit=limit<tiles.length?tiles.length:5;draw()});
    if(tiles.length>5)section.append(more);
    draw();return section;
  }
  let events=[],skipped=0,latest='',request=0;
  const normalized=s=>s.toLocaleLowerCase().replace(/\s+/g,'');
  function render(){
    const q=normalized(search.value);
    const visible=events.filter(e=>(!focus||e.key===focus)&&(!q||e.query.includes(q)));
    totals.textContent=visible.length+' 个事件 · '+visible.reduce((n,e)=>n+e.tiles.length,0)+' 项素材';
    const notes=[];
    if(skipped)notes.push(skipped+' 个源文件或预览暂时不可用，请返回选片页核对。');
    if(focus&&!visible.length)notes.push('本事件暂无可用素材，请回到选片页检查照片和视频的保留状态。');
    else if(!events.length)notes.push('这里会实时显示所有保留的照片、视频精选片段和整段可用视频，原件无需移动。');
    else if(q)notes.push(visible.length?'搜索不会清空已选素材。':'没有匹配的事件。已选素材仍保留。');
    notice.textContent=notes.join(' ');notice.hidden=!notes.length;
    list.replaceChildren();
    if(focus)list.append(button('查看全部事件素材','lib-more',()=>{
      focus=null;
      const p=new URLSearchParams(location.search); p.delete('focus');
      history.replaceState(null,'',base+'?'+p);
      search.value=''; render();
    }));
    let cursor=0;
    function batch(){
      const part=visible.slice(cursor,cursor+15);cursor+=part.length;
      list.append(...part.map(group));sync();
      if(cursor<visible.length)list.append(button('显示更多事件','lib-more',e=>{e.target.remove();batch()}));
    }
    batch();
  }
  async function load(force=false){
    if(!mounted)return;
    const ticket=++request;
    try{
      const r=await fetch(base+'highlights',{cache:'no-store'}), body=await r.text();
      if(ticket!==request||(!force&&body===latest&&r.ok))return;
      const data=JSON.parse(body);
      if(!r.ok)throw Error(data.error);
      events=data.events.map(e=>({...e,query:normalized([e.title,...e.tiles.map(t=>
        [t.time,t.name,t.label,t.title,t.reason,...(t.tags||[])].join(' '))].join(' '))}));
      const current=new Set(events.flatMap(e=>e.tiles.map(t=>t.pick_key)));
      for(const k of selected)if(!current.has(k))selected.delete(k);
      skipped=data.skipped;
      onCountChange?.(data.total_tiles ?? current.size);
      render(); latest=body;
    }catch(e){if(ticket!==request)return;
      if(!readOnly()){
        events=[];latest='';list.replaceChildren();sync();totals.textContent='';
      }
      notice.hidden=false;
      notice.replaceChildren(document.createTextNode(e.message+'　'),button('重试','',()=>load(true)))}
  }
  search.addEventListener('input',render);
  document.addEventListener('visibilitychange',()=>{
    if(mounted&&!document.hidden&&!dialog.open)load();
  });
  window.v2Library={
    mount(target,opts={}){
      main=target; mounted=true;
      focus=opts.focus||null;
      onCountChange=opts.onCount||null;
      main.replaceChildren(top,notice,list);
      sync();
      bar.hidden=false;
      latest='';
      load(true);
      try{const id=sessionStorage.getItem(jobKey);if(/^[0-9a-f]{32}$/.test(id))follow(id)}catch{}
    },
    unmount(){
      request++;
      mounted=false;
      bar.hidden=true;
      if(dialog.open)dialog.close();
    },
    reload(){ if(mounted) load(true); },
  };
})();
