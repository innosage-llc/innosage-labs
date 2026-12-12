// Live Photo controls augment the existing review page without changing AI decisions.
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
function playLive(pair, cover){
  const img=modal.querySelector('img'); img.style.display='none';
  const old=modal.querySelector('video'); if(old){old.pause();old.remove()}
  const note=make('p','muted','正在准备本地播放预览…'); note.id='live-status';
  const existing=modal.querySelector('#live-status'); if(existing)existing.remove();
  const v=document.createElement('video');v.controls=true;v.playsInline=true;v.preload='metadata';
  v.style.maxWidth='90vw';v.style.maxHeight='78vh';v.style.display='block';
  if(cover)v.poster=cover;
  v.src=base+'live/'+pair.photo.id;
  v.addEventListener('loadeddata',()=>{note.textContent='实况动态预览 · 原始视频未修改'});
  v.addEventListener('error',()=>{note.textContent='无法播放此实况预览。请确认配对视频仍可读取，或重新打开审核台后重试。'});
  modal.append(v,note);modal.showModal();v.play().catch(()=>{});
}
modal.onclick=e=>{if(e.target===modal||e.target.tagName==='IMG'||e.target.tagName==='P')modal.close()};
modal.addEventListener('close',()=>{
  const v=modal.querySelector('video');if(v){v.pause();v.remove()}
  const n=modal.querySelector('#live-status');if(n)n.remove();
  modal.querySelector('img').style.display='';
});
card=function(item,editable){
  const result=originalCard(item,editable),pair=confirmedLive(item); result.dataset.itemId=item.id;
  const meta=result.querySelector('.meta');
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
  const cover=pair.photo.live_cover_source==='unavailable' ? '' :
    base+'preview/'+pair.photo.id+'?cover='+(pair.photo.live_cover_version||0);
  const play=make('button','live-cover');
  play.type='button';play.setAttribute('aria-label','播放实况照片');
  play.title='播放实况照片';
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
  play.onclick=()=>playLive(pair,cover);
  media.replaceChildren(play);
  if(cover){
    const zoom=make('button','live-zoom','放大封面');
    zoom.type='button';
    zoom.onclick=()=>{modal.querySelector('img').src=cover;modal.showModal()};
    meta.append(zoom);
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
    meta.append(label,select,make('p','muted','若淘汰此照片，静态与动态部分会一起归入待删除目录。'));
  }
  return result;
};
function mixedConfirmation(snapshot) {
  const batch = snapshot.mixed_video;
  const photos = snapshot.items.filter(item => item.kind === 'photo');
  const discard = photos.filter(item => !item.selection && !item.user_hold).length;
  const archive = snapshot.archive_kept_photos ? snapshot.kept_archive_candidates : 0;
  const screenshots = snapshot.items.filter(item => item.kind === 'screenshot').length;
  const stillOnly = photos.filter(item => item.live_mode === 'static' && item.selection &&
    !item.user_hold && confirmedLive(item)).length;
  const dialog = make('dialog', 'mixed-confirm');
  const heading = make('h2', '', '确认整理范围');
  dialog.setAttribute('aria-label', heading.textContent);
  dialog.append(heading,
    make('p', '', `照片 · ${discard} 张移入「待删除照片」，${archive} 张归入「保留照片」。其余保留当前位置。`),
    make('p', '', `截图 · ${screenshots} 张归入「截图」。实况附件跟随照片，选择仅保留静态的 ${stillOnly} 个附件归入「Live动态附件」。`),
    make('p', 'muted', '按各自来源目录整理。不会永久删除文件，可从照片页一键还原。'));
  const options = make('fieldset');
  options.append(make('legend', '', '独立视频怎么处理？'));
  const option = (scope, text) => {
    const label = make('label');
    const radio = make('input');
    radio.type = 'radio';
    radio.name = 'scope';
    radio.value = scope;
    radio.checked = scope === 'photos';
    label.append(radio, make('span', '', text));
    options.append(label);
  };
  option('photos', `仅整理照片 · ${batch.total} 段独立视频保持当前位置`);
  if (batch.can_archive) {
    option('archive', `沿用原归档方式 · ${batch.total} 段全部归入「独立视频」，不做选片`);
  }
  if (batch.ready) {
    option('reviewed', `按视频选片结果整理（Beta）· ${batch.keep} 段归入「独立视频」，${batch.discard} 段移入「待删除视频」，${batch.review} 段暂缓移动`);
  }
  dialog.append(options);
  const actions = make('div', 'bar');
  const cancel = make('button', '', '取消');
  const accept = make('button', 'primary', '确认整理');
  cancel.onclick = () => dialog.close();
  accept.onclick = () => {
    dialog.close();
    perform('confirm', {mixed_token: batch.token, scope: options.querySelector('input:checked').value});
  };
  actions.append(cancel, accept);
  dialog.append(actions);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

drawGallery=function(){
  originalGallery();
  const photos=(state.items||[]).filter(item=>item.kind==='photo');
  const reviewed=photos.filter(item=>item.recommendation!=null).length;
  const unavailable=photos.filter(item=>item.analysis_unavailable).length;
  const desired=state.desired_strength||'smart';
  const waiting=!state.analysis_complete||desired!==(state.review_strength||'smart');
  const info=make('div','notice',waiting
    ? `视觉审核 ${reviewed} / ${photos.length}，另有 ${unavailable} 张无法分析。更改标准后，请在 Codex 再次调用 $photo-curator 发布建议。`
    : `视觉审核已发布 · ${reviewed} 张有建议 · ${unavailable} 张无法分析并默认保留。`);
  const toolbar=main.querySelector('.actions');
  if(toolbar)toolbar.before(info);
  const batch = state.mixed_video;
  if (batch) {
    const bar = make('div', 'mixed-review');
    const message = batch.ready
      ? `视频复核完成 · 保留 ${batch.keep} · 待删除 ${batch.discard} · 待确认 ${batch.review}`
      : `有 ${batch.total} 段独立视频，可直接整理照片。`;
    const link = make('a', '', batch.ready ? '查看视频选择 · Beta' : '视频选片 · Beta →');
    link.href = deskUrl(true);
    bar.append(make('span', '', message), link);
    info.after(bar);
  }
  const confirm = toolbar?.querySelector('button.primary');
  if (confirm) {
    confirm.disabled = waiting || busy;
    if (batch) {
      confirm.textContent = '确认整理…';
      confirm.onclick = () => mixedConfirmation(state);
    }
  }
  const standard=make('div','bar actions');
  const selectStrength=document.createElement('select');
  selectStrength.setAttribute('aria-label','筛选标准');
  for(const [value,label] of [['light','轻度整理'],['smart','智能精选'],['strict','严格精选']]){
    const option=document.createElement('option');option.value=value;option.textContent=label;selectStrength.append(option);
  }
  selectStrength.value=desired;
  selectStrength.onchange=()=>saveControl('strength',{value:selectStrength.value});
  standard.append(make('span','muted','筛选标准'),selectStrength);
  const archiveBar=make('div','bar actions');
  const archiveLabel=make('label');
  const archiveKept=document.createElement('input');
  archiveKept.type='checkbox';
  archiveKept.checked=state.archive_kept_photos===true;
  archiveKept.disabled=busy;
  archiveKept.onchange=()=>saveControl('kept_archive',{enabled:archiveKept.checked});
  archiveLabel.append(archiveKept,document.createTextNode(' 将保留照片归入「保留照片」文件夹'));
  archiveBar.append(archiveLabel,make('span','muted',`当前有 ${state.kept_archive_candidates||0} 张符合归档条件。待复核和无法分析的照片保留当前位置。`));
  if(toolbar)toolbar.after(standard,archiveBar);
  const reconciliation=state.last_reconciliation;
  if(reconciliation&&(reconciliation.metadata_exceptions||[]).length){
    const info=make('div','notice',`上次恢复核验：${reconciliation.verified_materials} 个素材内容与原始清单一致。Finder 元数据 .DS_Store 已缺失或变化，无法由本工具还原；照片和视频不受影响。`);
    const actions=main.querySelector('.actions');if(actions)actions.before(info);
  }
  const photoIds=(state.items||[]).filter(x=>x.kind==='photo').map(x=>x.id);
  const chooseMany=(ids,value)=>saveControl('selection_batch',{ids,selection:value});
  const allBar=make('div','bar actions');
  const keepAll=make('button','','全部保留'),discardAll=make('button','','全部淘汰');
  keepAll.onclick=()=>chooseMany(photoIds,true);discardAll.onclick=()=>chooseMany(photoIds,false);
  allBar.append(make('span','muted','批量选择全部照片：'),keepAll,discardAll);
  const existingActions=main.querySelector('.actions');if(existingActions)existingActions.after(allBar);
  const photoSet=new Set(photoIds);
  for(const group of main.querySelectorAll('.group')){
    const ids=Array.from(group.querySelectorAll('.card')).map(c=>c.dataset.itemId).filter(id=>photoSet.has(id));
    if(ids.length<2)continue;
    const head=group.querySelector('.grouphead');if(!head)continue;
    const controls=make('span','bar');const keep=make('button','','本组全保留'),discard=make('button','','本组全淘汰');
    if(mode===2||mode===3){keep.textContent='显示的全保留';discard.textContent='显示的全淘汰'}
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
  const pairs=(state.items||[]).filter(x=>x.kind==='photo'&&confirmedLive(x));
  if(!pairs.length)return;
  const bar=make('div','bar actions'),label=make('span','muted','批量设置实况：'),select=document.createElement('select');
  for(const [value,text] of [['mixed','选择处理方式…'],['complete','全部保留完整 Live Photo'],['static','全部仅保留静态照片']]){
    const option=document.createElement('option');option.value=value;option.textContent=text;select.append(option);
  }
  select.value='mixed';select.style.padding='9px';select.style.border='1px solid #dce7df';select.style.borderRadius='9px';
  select.onchange=()=>{if(select.value!=='mixed')saveControl('live_mode_all',{value:select.value})};
  bar.append(label,select,make('span','muted','可在每张 LIVE 照片下单独修改；淘汰时两部分一同归档。'));
  const actions=main.querySelector('.actions');if(actions)actions.after(bar);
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
  if (showVideo && !nav) {
    const links = make('nav', 'video-links mixed-links');
    const photos = make('a', '', '照片');
    const videos = make('a', '', '视频 Beta');
    photos.href = deskUrl();
    photos.setAttribute('aria-current', 'page');
    videos.href = deskUrl(true);
    links.append(photos, videos);
    header.append(links);
  } else if (!showVideo) {
    nav?.remove();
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
    make('p','',`「独立视频」${r.videos} 段，「待删除视频」${r.videos_discarded||0} 段。暂缓移动 ${r.videos_held||0} 段，另有 ${r.unknown_videos} 段类型未确认。待删除文件占用 ${size(r.pending_bytes)}，程序未永久删除文件。`));}
  if(r.live_pending){
    const heading=main.querySelector('h1');if(heading)heading.textContent='实况处理待确认';
    const intro=main.querySelector('p');if(intro)intro.textContent='上一轮文件已核验；新的实况保留规则尚未执行。';
    const n=main.querySelector('.notice');if(n)n.textContent=`上轮文件完整性已核对。有 ${r.live_pending} 对实况的当前位置与当前选择不同；点击“继续调整”并确认后才会应用新规则。默认保留完整 Live Photo。`;
  }
  if(r.live_pending)for(const b of main.querySelectorAll('button'))if(b.textContent==='结束整理'){b.disabled=true;b.title='请先确认并应用实况照片处理方式';}
};
if(state)draw();
