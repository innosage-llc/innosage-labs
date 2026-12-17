// Live Photo controls augment the existing review page without changing AI decisions.
if(new URLSearchParams(location.search).get('live')==='sound') mode=6;
if(new URLSearchParams(location.search).get('types')==='1') mode=4;
const originalCard=card, originalGallery=drawGallery, originalResult=drawResult;
const relationshipLabels={exact:'完全重复',near:'近似候选',burst_candidate:'连拍候选'};
const observationLabels={blur:'清晰度',exposure:'曝光',composition:'构图',expression:'表情或闭眼',occlusion:'遮挡',framing:'画面取舍'};
function confirmedLive(item){
  const all=Object.fromEntries((state.items||[]).map(x=>[x.id,x]));
  if(item.kind==='photo'){
    const v=all[item.paired_id];
    return v&&v.kind==='live_attachment'&&v.paired_id===item.id?{photo:item,video:v}:null;
  }
  if(item.kind==='live_attachment'){
    const p=all[item.paired_id];
    return p&&p.kind==='photo'&&p.paired_id===item.id?{photo:p,video:item}:null;
  }
  return null;
}
function liveCover(photo){
  return photo.live_cover_source==='unavailable' ? '' :
    base+'preview/'+photo.id+'?cover='+(photo.live_cover_version||0);
}

// Zoom follows the visible card order, including any active filter. It never writes selections.
const openPhotoViewer=(()=>{
  const box=modal.querySelector('.photo-box');
  const title=modal.querySelector('.photo-name');
  const position=modal.querySelector('.photo-count');
  const [prev,next]=modal.querySelectorAll('.photo-step');
  const close=modal.querySelector('.photo-close');
  const live=modal.querySelector('.photo-live');
  let group=[],index=0,start=null,skipClickUntil=0,showingLive=false,preferLive=false;
  function clear(){
    const v=box.querySelector('video');
    if(v){v.pause();v.removeAttribute('src');v.load()}
    box.replaceChildren();
  }
  function show(at,motion=preferLive,cut=null){
    if(at<0||at>=group.length)return;
    clear();
    index=at;
    const item=group[index],pair=confirmedLive(item);
    const cover=pair?liveCover(pair.photo):base+'preview/'+item.id;
    title.textContent=(item.path||'').split(/[\\/]/).pop()||'照片';
    title.title=title.textContent;
    position.textContent=group.length>1?(index+1)+' / '+group.length:'';
    prev.hidden=next.hidden=group.length<2;
    prev.disabled=index===0;
    next.disabled=index===group.length-1;
    showingLive=motion&&!!pair;
    live.hidden=!pair;
    live.textContent=motion?'看静态图':'▶ 播放实况';
    live.setAttribute('aria-label',motion?'查看实况封面':'播放实况照片');
    const extra=eventDesk&&['video','video_unverified'].includes(item.kind)&&
      item.video_metadata?.has_video_stream&&!item.paired_id;
    if(extra||(motion&&pair)){
      const v=make('video');
      v.controls=true;v.playsInline=true;v.preload='auto';v.muted=false;
      if(cover)v.poster=cover;
      const status=make('span','photo-message ev-video-status',
        extra?'正在准备本地播放…':'正在准备实况预览…');
      v.onplaying=()=>status.hidden=true;
      v.onended=()=>{
        if(extra||!box.contains(v))return;
        status.hidden=false;status.textContent='▶ 重播实况';
        status.style.pointerEvents='auto';status.style.cursor='pointer';
        status.onclick=()=>{v.currentTime=0;v.play().catch(()=>{})};
      };
      v.onerror=()=>{
        if(!box.contains(v))return;
        v.remove();status.hidden=false;
        if(extra){
          const img=make('img');img.alt=title.textContent;
          img.onerror=()=>img.remove();img.src=cover;box.prepend(img);
          status.textContent='暂时无法播放，文件仍保留在原位。';
        }else{
          if(cover){
            const img=make('img');img.alt=title.textContent;img.src=cover;box.prepend(img);
          }
          status.textContent='实况加载失败，点此重试';
          status.style.pointerEvents='auto';status.style.cursor='pointer';
          status.onclick=()=>show(index,true);
        }
      };
      if(extra&&cut){
        v.onloadedmetadata=()=>{v.currentTime=cut.at};
        v.onplay=()=>{if(v.currentTime>=cut.end||v.currentTime<cut.at)v.currentTime=cut.at};
        v.ontimeupdate=()=>{if(v.currentTime>=cut.end&&!v.paused)v.pause()};
      }
      v.src=extra?base+'event-preview/'+item.id+(cut?'#t='+cut.at+','+cut.end:''):base+'live/'+pair.photo.id;
      box.append(v,status);
      v.play().catch(()=>{
        if(!box.contains(v))return;
        status.hidden=false;status.textContent='▶ 点击播放';
        status.style.pointerEvents='auto';status.style.cursor='pointer';
        status.onclick=()=>v.play().catch(()=>{});
      });
    }else if(cover){
      const img=make('img');
      img.alt=title.textContent;
      img.draggable=false;
      img.onerror=()=>img.replaceWith(make('span','photo-message','暂无预览'));
      img.src=cover;
      box.append(img);
    }else box.append(make('span','photo-message','暂无封面'));
    if(modal.open && (document.activeElement?.disabled||!modal.contains(document.activeElement)))close.focus({preventScroll:true});
  }
  prev.onclick=()=>show(index-1);
  next.onclick=()=>show(index+1);
  live.onclick=()=>{preferLive=!showingLive;show(index)};
  close.onclick=()=>modal.close();
  modal.onclick=e=>{
    if(e.target===modal||(e.target.tagName==='IMG'&&performance.now()>skipClickUntil))modal.close();
  };
  const pairNavigation=()=>eventDesk&&group.length>1&&showingLive;
  modal.addEventListener('keydown',e=>{
    if(!modal.open||e.altKey||e.ctrlKey||e.metaKey||e.isComposing||(!pairNavigation()&&e.target.tagName==='VIDEO'))return;
    if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
      e.preventDefault();
      show(index+(e.key==='ArrowLeft'?-1:1));
    }
  });
  box.addEventListener('touchstart',e=>{
    start=e.touches.length===1&&(e.target.tagName==='IMG'||pairNavigation())&&group.length>1?e.touches[0]:null;
  },{passive:true});
  box.addEventListener('touchcancel',()=>start=null);
  box.addEventListener('touchend',e=>{
    if(!start)return;
    const dx=e.changedTouches[0].clientX-start.clientX,dy=e.changedTouches[0].clientY-start.clientY;
    start=null;
    if(Math.abs(dx)<45||Math.abs(dx)<1.5*Math.abs(dy))return;
    if(e.cancelable)e.preventDefault();
    skipClickUntil=performance.now()+350;
    show(index+(dx<0?1:-1));
  },{passive:false});
  modal.addEventListener('close',()=>{
    if(modal.open)return;
    clear();group=[];start=null;
  });
  return function(item,visible,motion=false,cut=null){
    group=visible?.includes(item)?visible:[item];
    skipClickUntil=0;
    preferLive=motion;
    modal.showModal();
    show(group.indexOf(item),motion,cut);
  };
})();
card=function(item,editable,group){
  const result=originalCard(item,editable,group),pair=confirmedLive(item); result.dataset.itemId=item.id;
  const meta=result.querySelector('.meta');
  if(item.kind==='photo'&&item.reason){
    const tag=meta.querySelector('.badge');
    if(tag){tag.dataset.tip=item.reason;tag.tabIndex=0}
  }
  if(item.analysis_unavailable){
    const badge=result.querySelector('.badge');
    if(badge){badge.textContent='无法分析 · 默认保留';badge.className='badge warn'}
  }
  if(item.kind==='photo'){
    const labels=(item.similarity||[]).map(x=>relationshipLabels[x]).filter(Boolean);
    const findings=(item.observations||[]).map(x=>observationLabels[x]).filter(Boolean);
    if(labels.length)meta.append(make('p','muted',labels.join(' · ')));
    if(findings.length)meta.append(make('p','muted',findings.join(' · ')));
    const best=(state.bursts||[]).find(b=>b.best===item.id);
    if(best)meta.append(make('p','badge','连拍首选'),make('p','muted',best.reason));
    if(item.user_hold){
      const checkbox=meta.querySelector('input[type="checkbox"]');
      if(checkbox){checkbox.checked=false;checkbox.indeterminate=true;}
      meta.append(make('p','badge warn','待复核 · 暂缓移动'));
    }
    if(editable){
      const hold=make('button','live-zoom',item.user_hold?'取消待复核':'标为待复核');
      hold.type='button';hold.setAttribute('aria-pressed',String(Boolean(item.user_hold)));
      hold.onclick=()=>saveControl('hold',{id:item.id,hold:!item.user_hold});
      meta.append(hold);
    }
  }
  if(!pair)return result;
  const media=result.querySelector('.media');
  const cover=liveCover(pair.photo);
  const play=make('button','live-cover');
  play.type='button';play.setAttribute('aria-label','播放实况照片');
  play.dataset.tip='点击播放实况照片，听听拍摄时的声音。';
  const fallback=make('span','muted live-cover-message','封面暂不可用');
  if(cover){
    const preview=make('img');
    preview.alt='';preview.loading='lazy';
    preview.onerror=()=>preview.replaceWith(fallback);
    preview.src=cover;
    play.append(preview);
  }else{
    play.append(fallback);
  }
  play.append(make('span','badge live-cover-badge','● LIVE'),make('span','live-cover-icon','▶'));
  play.onclick=()=>openPhotoViewer(item,group,true);
  media.replaceChildren(play);
  if(cover){
    const zoom=make('button','live-zoom','放大封面');
    zoom.type='button';
    zoom.onclick=()=>openPhotoViewer(item,group);
    meta.append(zoom);
  }
  if(item.kind==='photo'&&item.live_sound_advice){
    const why=make('p','live-moment');
    const oldBadge=meta.querySelector('.badge');
    if(oldBadge&&item.live_sound_keep&&!item.user_hold&&item.recommendation!=null){
      oldBadge.textContent=!item.selection?'未选中 · 建议听原声':item.live_mode==='static'?'已选 · 仅留静态':'AI 建议保留完整实况';
      if(!item.selection||item.live_mode==='static')oldBadge.classList.add('warn');
      if(item.reason&&oldBadge.nextElementSibling?.tagName==='P'){
        const visual=make('details','muted');
        visual.append(make('summary','','仅看静态的评价'),make('p','',item.reason));
        oldBadge.nextElementSibling.replaceWith(visual);
      }
    }
    why.append(make('strong','',item.live_sound_keep?'原声 · ':'建议回听 · '),document.createTextNode(item.live_sound_advice));
    if(!item.selection||item.live_mode==='static'){
      why.append(make('span','muted',' 当前选择不会保留这段原声。'));
    }
    const hear=make('button','live-zoom','听原声');
    hear.type='button';hear.onclick=()=>openPhotoViewer(item,group,true);
    why.append(' ',hear);
    const badge=meta.querySelector('.badge');
    if(badge) badge.after(why); else meta.append(why);
  }
  if(pair.photo.live_cover_source==='video'){
    meta.append(make('p','muted','封面取自实况视频'));
  }
  if(item.kind==='photo'&&editable){
    const label=make('label','','实况保留方式');label.style.marginTop='12px';
    const select=document.createElement('select');
    for(const [value,text] of [['complete','保留完整 Live Photo'],['static','仅保留静态照片']]){
      const option=document.createElement('option');option.value=value;option.textContent=text;select.append(option);
    }
    select.value=item.live_mode||'complete';select.style.width='100%';select.style.padding='7px';
    select.onchange=()=>saveControl('live_mode',{id:item.id,value:select.value});
    meta.append(label,select,make('p','muted','仅保留静态时，实况视频移入「待删除」。淘汰照片时两部分一起移入。'));
  }
  return result;
};
// A fresh video-only inventory has no photo assessment to publish.
function videoReviewOnly(snapshot) {
  return snapshot.mixed_video?.ready && !snapshot.errors?.length && snapshot.items.length > 0 &&
    snapshot.items.every(item => item.kind === 'video' || item.kind === 'other');
}
function mixedConfirmation(snapshot) {
  const batch = snapshot.mixed_video || {};
  const videosOnly = videoReviewOnly(snapshot);
  const photos = snapshot.items.filter(item => item.kind === 'photo');
  const discard = photos.filter(item => item.selection===false && !item.user_hold && !item.analysis_unavailable).length;
  const unified = snapshot.archive_layout === 'unified-v1';
  const archive = unified || snapshot.archive_kept_photos ? snapshot.kept_archive_candidates : 0;
  const screenshots = snapshot.items.filter(item => item.kind === 'screenshot').length;
  const stillOnly = photos.filter(item => item.live_mode === 'static' && item.selection &&
    !item.user_hold && !item.analysis_unavailable && confirmedLive(item)).length;
  const dialog = make('dialog', 'mixed-confirm');
  const heading = make('h2', '', '确认整理范围');
  dialog.setAttribute('aria-label', heading.textContent);
  dialog.append(heading);
  if (!videosOnly) dialog.append(
    make('p', '', `照片 · ${discard} 张移入「${unified?'待删除':'待删除照片'}」，${archive} 张归入「${unified?'保留':'保留照片'}」。其余保留当前位置。`),
    make('p', '', `截图 · ${screenshots} 张归入「截图」。实况附件跟随照片，选择仅保留静态的 ${stillOnly} 个附件归入「${unified?'待删除':'Live动态附件'}」。`),
    make('p', 'muted', `按${unified?'所选根目录':'各自来源目录'}整理。不会永久删除文件，可从照片页一键还原。`));
  const miss=photos.filter(x=>x.live_sound_advice&&!x.user_hold&&(!x.selection||x.live_mode==='static'));
  if(miss.length)dialog.append(make('p','notice',miss.length+' 张带原声提示的实况未选完整保留。可取消并回到「实况原声」试听。'));
  dialog.append(make('p','muted','需要精选副本时，请在精选素材库勾选并导出。'));
  const options = make('fieldset');
  options.append(make('legend', '', '独立视频的原片怎么处理？'));
  const option = (scope, text) => {
    const label = make('label');
    const radio = make('input');
    radio.type = 'radio';
    radio.name = 'scope';
    radio.value = scope;
    radio.checked = scope === (videosOnly ? 'reviewed' : 'photos');
    label.append(radio, make('span', '', text));
    options.append(label);
  };
  if(!videosOnly)option('photos', `仅整理照片 · ${batch.total} 段视频原片保持当前位置`);
  if (batch.can_archive) {
    option('archive', `保留全部视频 · 归入「${unified?'保留':'独立视频'}」`);
  }
  if (batch.ready) {
    option('reviewed', `按视频选片结果整理（Beta）· ${batch.keep} 段保留（录屏单列），${batch.discard} 段移入「${unified?'待删除':'待删除视频'}」，${batch.review} 段暂缓移动`);
  }
  if(snapshot.mixed_video)dialog.append(options);
  const actions = make('div', 'bar');
  const cancel = make('button', '', '取消');
  const accept = make('button', 'primary', '确认整理');
  cancel.onclick = () => dialog.close();
  accept.onclick = () => {
    dialog.close();
    perform('confirm', {layout:snapshot.archive_layout,mixed_token: batch.token, scope: snapshot.mixed_video?options.querySelector('input:checked').value:undefined});
  };
  actions.append(cancel, accept);
  dialog.append(actions);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function photoToolbar(photos, items){
  const batch=state.mixed_video;
  const photoIds=photos.map(x=>x.id);
  const held=photos.filter(x=>x.user_hold).length;
  const discarded=photos.filter(x=>x.selection===false&&!x.user_hold&&!x.analysis_unavailable).length;
  const kept=photos.length-held-discarded;
  const reviewed=photos.filter(x=>x.recommendation!=null).length;
  const unavailable=photos.filter(x=>x.analysis_unavailable).length;
  const desired=state.desired_strength||'smart';
  const changed=desired!==(state.review_strength||'smart');
  const waiting=!state.analysis_complete||changed;
  const sound=photos.filter(x=>x.live_sound_advice).length;
  const media=items.filter(x=>['video','video_unverified','screenshot'].includes(x.kind)).length;
  const live=photos.filter(x=>confirmedLive(x)).length;
  const selectMode=next=>{
    mode=next??0;
    drawGallery();
    main.querySelector('.photo-filter')?.focus({preventScroll:true});
  };
  if(mode===6&&!sound)mode=0;
  if(!photos.length&&media)mode=4;
  const status=[
    [3,'keep','保留',kept],[2,'discard','待删除',discarded],[7,'review','待复核',held]
  ];
  const space=discarded?'预计待删除占用 '+size(estimatedDiscard(photos,items)):'';
  main.append(deskTotals('照片',photos.length,status,mode,selectMode,space));
  const controls=make('div','photo-controls');
  const browse=make('div','photo-browse');
  const picker=make('select','photo-filter');
  picker.setAttribute('aria-label','筛选照片');
  const views=[[0,'全部照片'],[3,'已选保留'],[2,'待删除照片'],[7,'手动待复核'],
    [1,'需复核的组'],[5,'用户已修改']];
  if(sound)views.push([6,'实况原声 · '+sound]);
  if(media||mode===4)views.push([4,'截图与视频 · '+media]);
  for(const [key,label] of views)picker.add(new Option(label,key));
  picker.value=String(mode);
  picker.onchange=()=>selectMode(Number(picker.value));
  browse.append(picker);
  if(mode!==0&&photos.length){
    const clear=make('button','photo-clear','查看全部');
    clear.onclick=()=>selectMode(0);
    browse.append(clear);
  }else if(photos.length){
    const details=[state.groups?.length?state.groups.length+' 个相似组':'', live?live+' 张实况':''];
    if(details.some(Boolean))browse.append(make('span','muted',details.filter(Boolean).join(' · ')));
  }
  const actions=make('div','actions');
  const section=(parent,text)=>{
    const area=make('div','menu-section');
    if(text)area.append(make('p','',text));
    parent.append(area);
    return area;
  };
  if(photos.length){
    const bulk=deskMenu('批量操作');
    const scope=section(bulk.panel,'应用于全部 '+photos.length+' 张照片，包括筛选外的照片。全选会覆盖手动去留和待复核标记。');
    const keepAll=make('button','','全部保留'),discardAll=make('button','','全部淘汰');
    keepAll.onclick=()=>chooseMany(photoIds,true);
    discardAll.onclick=()=>chooseMany(photoIds,false);
    scope.append(keepAll,discardAll);
    if(live){
      const label=make('label','','批量设置实况 · '+live+' 张');
      const select=make('select');
      select.add(new Option('选择处理方式…','mixed'));
      select.add(new Option('全部保留完整 Live Photo','complete'));
      select.add(new Option('全部仅保留静态照片','static'));
      select.onchange=()=>{if(select.value!=='mixed')saveControl('live_mode_all',{value:select.value})};
      label.append(select);
      section(bulk.panel).append(label,make('p','','仍可在每张照片下单独修改。淘汰时两部分一同归档。'));
    }
    section(bulk.panel).append(btn('恢复 AI 推荐','reset'));
    actions.append(bulk.container);
  }
  const more=deskMenu('更多');
  more.panel.append(btn('打开原文件夹','open_folder'));
  if(photos.length){
    const label=make('label','','筛选标准');
    const strength=make('select');
    strength.setAttribute('aria-label','筛选标准');
    for(const [value,name] of [['light','轻度整理'],['smart','智能精选'],['strict','严格精选']]){
      strength.add(new Option(name,value));
    }
    strength.value=desired;
    strength.onchange=()=>saveControl('strength',{value:strength.value});
    label.append(strength);
    section(more.panel).append(label,make('p','','已有 '+reviewed+' 张照片获得 AI 建议。更改标准后需重新分析。'));
    if(state.archive_layout!=='unified-v1'){
      const archiveLabel=make('label');
      const archive=make('input');
      archive.type='checkbox';
      archive.checked=state.archive_kept_photos===true;
      archive.disabled=busy;
      archive.onchange=()=>saveControl('kept_archive',{enabled:archive.checked});
      archiveLabel.append(archive,document.createTextNode(' 将保留照片归入「保留照片」文件夹'));
      section(more.panel).append(archiveLabel);
    }
  }
  if(state.current_round)section(more.panel).append(btn('一键还原','restore'),btn('还原并重新开始','restart'));
  section(more.panel,`更改自动保存。取消勾选的照片会在确认整理时移入「${state.archive_layout==='unified-v1'?'待删除':'待删除照片'}」。手动待复核的照片和实况附件暂缓移动。`);
  const confirm=btn(batch?'确认整理…':'确认整理','confirm',true);
  confirm.disabled=waiting||busy;
  confirm.onclick=()=>mixedConfirmation(state);
  actions.append(more.container,confirm);
  controls.append(browse,actions);
  main.append(controls);

  const note=(text,important=false)=>main.append(make('p','photo-note'+(important?' important':''),text));
  if(waiting)note(changed?'筛选标准已更改，请在对话中重新分析照片，或在「更多」恢复原标准。':
    '照片已分析 '+reviewed+' / '+photos.length+' 张。可以先选，手动选择会保留。',true);
  if(unavailable)note(unavailable+' 张照片无法分析，默认保留。可在「需复核的组」中查看。',true);
  if(mode===1)note('显示含待复核、优先检查或无法分析照片的整组，方便对比。');
  if(mode===7)note('这里只显示手动标为待复核的照片，整理时会暂缓移动。');
  const changes=[];
  if(state.kept_archive_candidates)changes.push('将 '+(state.kept_archive_candidates||0)+' 张照片归入「保留」');
  const staticOnly=photos.filter(x=>x.live_mode==='static'&&x.selection&&!x.user_hold&&!x.analysis_unavailable&&confirmedLive(x)).length;
  if(staticOnly)changes.push(staticOnly+' 张实况仅保留静态，动态部分移入「待删除」');
  if(changes.length)note('确认整理时，'+changes.join('，')+'。');
  if(batch?.ready)note('视频已复核 · 保留 '+batch.keep+' · 待删除 '+batch.discard+' · 待确认 '+batch.review+'。确认整理时可选择原片去向。');
  else if(batch?.preparing)note('视频在后台处理，可以先选照片。');
  else if(nextDesk&&batch?.unprepared)note('有 '+batch.total+' 段独立视频。点击顶部的视频入口才会生成预览，需要时间和本机磁盘空间。');
  const reconciliation=state.last_reconciliation;
  if(reconciliation?.metadata_exceptions?.length){
    note('上次恢复核验中，'+reconciliation.verified_materials+' 个素材内容与原始清单一致。Finder 元数据 .DS_Store 已缺失或变化，无法由本工具还原，照片和视频不受影响。',true);
  }
}
function chooseMany(ids,value){return saveControl('selection_batch',{ids,selection:value})}

drawGallery=function(){
  const batch = state.mixed_video;
  if (videoReviewOnly(state)) {
    main.replaceChildren();
    title('确认视频整理', '原片按选择归档。精选副本可在精选素材库单独导出。');
    const summary = make('div', 'notice');
    if (batch.ready) {
      summary.append(make('div', '', `原片选择 · 保留 ${batch.keep} · 待删除 ${batch.discard} · 待确认 ${batch.review}`));
    }
    const actions = make('div', 'bar actions');
    const confirm = make('button', 'primary', '确认整理…');
    confirm.disabled = busy;
    confirm.onclick = () => mixedConfirmation(state);
    const link = make('a', '', '查看或调整精选');
    link.href = base + '?next=1&video=1';
    actions.append(link, btn('打开原文件夹','open_folder'), confirm);
    if (state.current_round) actions.append(btn('一键还原','restore'),btn('还原并重新开始','restart'));
    main.append(summary, actions);
    return;
  }
  originalGallery();
  const photoSet=new Set((state.items||[]).filter(x=>x.kind==='photo').map(x=>x.id));
  for(const group of main.querySelectorAll('.group')){
    const ids=Array.from(group.querySelectorAll('.card')).map(c=>c.dataset.itemId).filter(id=>photoSet.has(id));
    if(ids.length<2)continue;
    const head=group.querySelector('.grouphead');if(!head)continue;
    const controls=make('span','bar');const keep=make('button','','本组全保留'),discard=make('button','','本组全淘汰');
    if([2,3,5,6,7].includes(mode)){keep.textContent='显示的全保留';discard.textContent='显示的全淘汰'}
    keep.onclick=()=>chooseMany(ids,true);discard.onclick=()=>chooseMany(ids,false);controls.append(keep,discard);head.append(controls);
    if(mode===0){
      const members=new Set(ids);
      for(const burst of state.bursts||[]){
        if(!burst.items.every(id=>members.has(id)))continue;
        const download=make('button','',`下载连拍 GIF · ${burst.items.length} 张`);
        download.type='button';download.onclick=()=>downloadBurst(burst,download);
        controls.append(download);
      }
    }
  }
};
async function downloadBurst(burst,button){
  if(busy)return;
  busy=true;
  const label=button.textContent;
  button.textContent='正在生成 GIF…';button.disabled=true;
  try{
    const result=await post('burst_export',{id:burst.id});
    const link=make('a');link.href=base+result.path;link.download=`连拍-${burst.id}.gif`;
    document.body.append(link);link.click();link.remove();
  }catch(error){
    alert(error.message);
  }finally{
    busy=false;button.textContent=label;button.disabled=false;
  }
}
async function saveControl(action,payload){
  if(busy)return;
  busy=true;
  try{await post(action,payload)}
  catch(error){alert('保存失败：'+error.message)}
  finally{busy=false;last='';await refresh(true)}
}
const originalDraw=draw;
const originalError=drawError;
drawError=function(){
  originalError();
  if(state.current_round && ['confirm','resume'].includes(state.last_action)){
    main.querySelector('.actions')?.append(btn('继续上次整理','resume',true));
  }
};
draw=function(){
  const header = document.querySelector('body > header');
  const nav = header.querySelector('.mixed-links');
  const showVideo = state?.mixed_video || state?.standalone_video;
  nav?.remove();
  if (showVideo || state?.items?.length) {
    const links = make('nav', 'video-links mixed-links');
    const photos = make('a', '', '照片');
    const videos = videoDeskLink('视频 Beta', '视频 Beta · 生成本地预览');
    photos.href = deskUrl();
    photos.setAttribute('aria-current', 'page');
    links.append(photos);
    if (showVideo) links.append(videos);
    const library = make('a', '', '精选素材库');
    library.href = base + (nextDesk ? '?next=1&library=1' : '?library=1');
    library.onclick = e => { if (busy) e.preventDefault(); };
    links.append(library);
    if(!state.standalone_video){
      const events=make('a','','事件整理 Beta');
      events.href=base+'?next=1&events=1';
      events.onclick=e=>{if(busy)e.preventDefault()};
      links.append(events);
    }
    header.append(links);
  }
  if(state?.status==='scanning'){
    main.replaceChildren();
    title('正在扫描照片','程序正在读取文件并生成预览。');
    const total=state.total||0, done=state.done||0;
    const meter=document.createElement('progress');meter.max=Math.max(total,1);meter.value=done;
    main.append(meter,make('p','',`${done} / ${total} 个文件`));
    return;
  }
  originalDraw();
};
drawResult=function(){
  originalResult();const r=state.current_summary||state.last_result;
  if(!r||!state.last_result||!state.last_result.verified)return;
  for(const el of main.querySelectorAll('.stat span'))if(el.textContent==='实况附件已归档')el.textContent='仅静态（实况）';
  if(r.held_photos)main.querySelector('.stats')?.append(stat('待复核暂缓',r.held_photos));
  if(r.kept_photos_pending)main.querySelector('.notice')?.after(make('p','',`有 ${r.kept_photos_pending} 张保留照片的位置待调整。点击“继续调整”，复核后确认整理。`));
  const panel=main.querySelector('.panel');
  if(panel){panel.replaceChildren(make('h2','','实况与视频状态'),
    make('p','',`已确认 ${r.live_total||0} 对实况：完整保留 ${r.live_complete||0} 对，仅保留静态 ${r.live||0} 对，两部分均在待删除目录 ${r.live_discarded||0} 对；还有 ${r.live_mismatch||0} 对沿用上一轮分离状态。`),
    make('p','',`保留视频 ${r.videos} 段，录屏 ${r.recordings||0} 段，待删除视频 ${r.videos_discarded||0} 段。暂缓移动 ${r.videos_held||0} 段，另有 ${r.unknown_videos} 段类型未确认。待删除文件占用 ${size(r.pending_bytes)}，程序未永久删除文件。`));}
  const copies = state.last_result.excerpts;
  if (panel && copies?.length) {
    const output = make('details');
    output.append(make('summary', '', `已另存 ${copies.length} 份 MP4 到「精选片段」`));
    for (const path of copies) output.append(make('p', 'error-text', path));
    output.append(make('p', 'muted', '一键还原会保留这些精选副本。'));
    panel.append(output);
  }
  if(r.live_pending){
    const heading=main.querySelector('h1');if(heading)heading.textContent='实况处理待确认';
    const intro=main.querySelector('p');if(intro)intro.textContent='上一轮文件已核验；新的实况保留规则尚未执行。';
    const n=main.querySelector('.notice');if(n)n.textContent=`上轮文件完整性已核对。有 ${r.live_pending} 对实况的当前位置与当前选择不同；点击“继续调整”并确认后才会应用新规则。默认保留完整 Live Photo。`;
  }
  if(r.live_pending)for(const b of main.querySelectorAll('button'))if(b.textContent==='结束整理'){b.disabled=true;b.title='请先确认并应用实况照片处理方式';}
};
if(state)draw();
