// A calendar view over the original decisions. Only the all-files dialog can start an archive.
(() => {
  'use strict';
  const home = base + '?next=1&events=1', library = home+'&library=1';
  const header=document.querySelector('body > header'), player=window.eventVideo;
  document.title='事件整理 Beta · InnoSage 选片台';
  header.querySelector('strong').textContent='选片台';
  header.querySelector('.header-sub').hidden=true;
  const el=make;
  const button=(label, fn, cls='')=>{
    const b=el('button',cls,label);
    b.type='button'; b.onclick=fn; return b;
  };
  const link=(label,href,cls='')=>{
    const a=el('a',cls,label);a.href=href;return a;
  };
  const nav=el('nav','ev-nav');
  nav.append(link('事件整理 Beta',home,'current'),link('精选素材库',library),link('原版选片台',base));
  nav.addEventListener('click',event=>{
    if(busy||player.busy()){
      event.preventDefault();
      toast('正在保存，请稍后再切换');
    }
  });
  header.append(nav);
  let model, items, videos, locked, ticket=0, filter='';
  const label={new:'待筛选',active:'筛选中',later:'稍后处理',done:'已完成'};
  const status=e=>el('span','ev-badge '+e.status,label[e.status]);
  const short=t=>t?.slice(0,5)||'时间待确认';
  const range=e=>short(e.start)+(short(e.start)!==short(e.end)?' – '+short(e.end):'');
  const dayText=d=>/^\d{4}-/.test(d)?d.slice(0,4)+'年'+Number(d.slice(5,7))+'月'+Number(d.slice(8))+'日':d;
  const ids=e=>e.scenes.flatMap(s=>s.ids);
  const name=i=>i.path.split(/[\\/]/).pop();
  const kept=i=>i.selection&&!i.user_hold;
  const choice=v=>!v?.analysis||v.preview_unavailable?'review':v.selection||v.visual_review?.recommendation||v.recommendation||'review';
  const top=(title,badge)=>{
    const box=el('div','ev-title'), h=el('h1','',title);
    box.append(h);
    if(badge)box.append(badge);
    main.append(box);return box;
  };
  const toast=text=>{
    const message=el('div','ev-toast',text);
    message.role='status';document.body.append(message);setTimeout(()=>message.remove(),3600);
  };
  function action(fn){
    return async ()=>{
      if(busy||player.busy())return;
      busy=true;main.inert=true;
      try{await fn()}catch(err){alert(err.message);await load()}
      finally{busy=false;main.inert=false}
    };
  }
  async function mark(e,status){
    const response=await post('event-progress',{key:e.key,revision:e.revision,status,token:model.token});
    model.token=response.token;
  }
  async function go(key,replace=false){
    if(key&&!locked){
      const entry=model.events.find(x=>x.key===key);
      if(entry&&['new','later'].includes(entry.status))await mark(entry,'active');
    }
    history[replace?'replaceState':'pushState'](null,'',home+(key?'&event='+key:''));
    await load(true);
  }
  const open=e=>action(()=>go(e.key));
  const change=(route,body)=>action(async()=>{await post(route,body);await load()});
  function cover(e){
    const k=e.cover, v=videos.get(k);
    const image=el('img','ev-cover');
    image.alt=e.title;image.loading='lazy';
    const frame=v?.segments?.representative?.poster||v?.analysis?.frames?.[0]?.file;
    image.src=frame?base+'video-asset/'+k+'/'+frame:base+'preview/'+k;
    image.onerror=()=>image.replaceWith(el('span','ev-empty','暂无封面'));
    return image;
  }
  function eventCard(e){
    const card=el('article','ev-event'), block=el('div','ev-description');
    const thumb=button('',open(e),'ev-open');
    thumb.append(cover(e));thumb.setAttribute('aria-label','打开'+e.title);
    const title=el('div','ev-inline');
    title.append(button(e.title,open(e),'ev-name'),status(e));
    const info=el('div','ev-info',range(e)+'　 ·　'+e.photos+' 张照片　 ·　'+e.videos+' 条视频'+(e.related_count?'　 ·　'+e.related_count+' 条关联短片':''));
    if(e.clips_only)info.textContent=range(e)+'　 ·　'+e.related_count+' 条短片 · 仅预览';
    block.append(title,info);
    if(e.summary)block.append(el('p','ev-story',e.summary));
    else block.append(el('p','ev-story',e.scenes.length+' 组记录，按拍摄时间排列。'));
    const foot=el('div','ev-line'), idea=el('div','ev-idea');
    if(e.idea)idea.append(el('strong','',e.daily?'✧  筛选建议':'✧  AI 创作建议'),el('span','',e.idea));
    const controls=el('div','ev-controls');
    if(e.status==='done'&&!e.clips_only){
      controls.append(link('查看精选集',library+'&focus='+e.key,'ev-outline'));
    }
    controls.append(button(locked?'查看':e.clips_only?'查看短片':e.status==='done'?'重新查看':e.status==='new'?'开始筛选  →':'继续筛选  →',open(e),
                           e.status==='done'?'ev-text':'primary'));
    foot.append(idea,controls);block.append(foot);card.append(thumb,block);
    return card;
  }
  function bottom(summary,...controls){
    const bar=el('div','ev-bottom'), inner=el('div','ev-inner'), buttons=el('div','ev-controls');
    const info=el('div','ev-count',summary);
    if(!locked && controls.some(c=>c.textContent.startsWith('完成本组')))
      info.append(el('small','ev-save-note','进度自动保存，确认整理全部文件后才移动原件。'));
    buttons.append(...controls);inner.append(info,buttons);bar.append(inner);main.append(bar);
  }
  let extrasOpen;
  function clipDuration(raw){
    const seconds=Number(raw);
    if(!Number.isFinite(seconds)||seconds<=0)return '';
    const n=Math.max(1,Math.round(seconds)), pad=v=>String(v).padStart(2,'0');
    return (n>=3600?Math.floor(n/3600)+':':'')+pad(Math.floor(n/60)%60)+':'+pad(n%60);
  }
  function extraTile(i,group){
    const movie=i.kind!=='screenshot', meta=i.video_metadata||{};
    const playable=movie&&meta.has_video_stream&&!i.paired_id;
    const caption=playable?'播放':'放大查看', duration=clipDuration(meta.duration);
    const tile=button('',()=>openPhotoViewer(i,group),'ev-file');
    tile.setAttribute('aria-label',caption+' '+name(i)+(duration?'，时长 '+duration:''));
    tile.title=name(i)+(movie&&i.reason?' · '+i.reason:'');
    const frame=el('span','ev-file-frame'), img=el('img');
    img.loading='lazy';img.alt='';img.decoding='async';
    img.onerror=()=>img.replaceWith(el('span','ev-empty',playable?'点击播放':'暂无预览'));
    img.src=base+'preview/'+i.id;
    frame.append(img);
    if(playable){
      const play=el('span','ev-file-play','▶');play.setAttribute('aria-hidden','true');
      frame.append(play);
      if(duration)frame.append(el('span','ev-file-duration',duration));
    }
    tile.append(frame,el('span','ev-file-name',name(i)));
    const stamp=el('time','',i.recorded_at||'时间待确认');
    stamp.title=i.recorded_source||'';
    if(i.recorded_source==='文件修改时间'&&i.recorded_at)stamp.textContent+=' · 修改';
    tile.append(stamp);
    const reason=model.clip_reasons?.[i.id];
    if(reason)tile.append(el('span','ev-info','暂未关联 · '+reason));
    return tile;
  }
  function assignClip(item){
    const dialog=el('dialog','ev-confirm ev-assign');
    dialog.setAttribute('aria-label','设置短片归属');
    const day=model.assignable[item.id];
    const select=el('select'), title=el('input');
    select.setAttribute('aria-label','短片归属');
    title.setAttribute('aria-label','新事件名称');
    title.placeholder='新事件名称';title.maxLength=100;
    select.add(new Option('选择所属事件',''));
    if(day){
      for(const e of model.events.filter(e=>e.day===day))
        select.add(new Option(range(e)+'　'+e.title,e.key));
      select.add(new Option('新建事件','new'));
    }
    select.add(new Option('保持独立','keep'));
    const controls=el('div','ev-controls');
    const save=button('保存归属',action(async()=>{
      const target=select.value;
      const payload={token:model.token,id:item.id,action:'link',event:target};
      if(target==='new'){payload.action='new';payload.title=title.value.trim()}
      if(target==='keep')payload.action='keep';
      dialog.close();
      await post('event-clip',payload);
      await load();
      toast('归属已保存，原件未移动');
    }),'primary');
    function update(){
      title.hidden=select.value!=='new';
      save.disabled=!select.value||(!title.hidden&&!title.value.trim());
    }
    select.onchange=title.oninput=update;update();
    controls.append(button('取消',()=>dialog.close()),save);
    dialog.append(el('h2','','设置短片归属'),el('p','',name(item)),
      el('p','ev-info',day?dayText(day)+' · 仅关联到同日事件，原件留在原位。':'缺少可靠的拍摄日期，暂时只能保持独立。'),
      select,title,controls);
    document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
  }
  function addExtras(){
    const linked=new Set(model.events.flatMap(e=>e.scenes.map(s=>s.short_id).filter(Boolean)));
    const extras={...model.extras,video_unverified:(model.extras.video_unverified||[]).filter(id=>!linked.has(id))};
    const labels={screenshot:'截图',screen:'录屏',video_unverified:'类型待确认'};
    const notes={screenshot:'整理时移入「截图」',screen:'整理时移入「录屏」',video_unverified:'可预览，暂留原位'};
    const groups=Object.keys(labels).filter(k=>extras[k]?.length);
    if(!groups.length)return;
    const details=el('details','ev-extra');
    details.id='extras';
    details.open=extrasOpen??true;
    details.ontoggle=()=>{if(details.isConnected)extrasOpen=details.open};
    details.append(el('summary','',groups.map(k=>labels[k]+' '+extras[k].length).join('　·　')));
    for(const k of groups){
      const group=extras[k].map(i=>items.get(i)).filter(Boolean)
        .sort((a,b)=>(a.recorded_at||'~').localeCompare(b.recorded_at||'~')||name(a).localeCompare(name(b)));
      const area=el('section','ev-files '+k),title=el('div','ev-inline');
      title.append(el('strong','',labels[k]),el('span','ev-info',notes[k]));
      if(k==='video_unverified'){
        title.append(link('到原版确认类型',base+'?types=1','ev-text'));
        if(!locked&&!model.can_assign)title.append(el('span','ev-info','在对话中用菜单 2 继续复核短片。'));
      }
      const grid=el('div','ev-file-grid');
      for(const i of group){
        const tile=extraTile(i,group);
        if(!locked&&model.can_assign&&model.clip_holds?.[i.id]){
          const cell=el('div','ev-assign-cell');
          const edit=button('设置归属',()=>assignClip(i),'ev-text');
          edit.setAttribute('aria-label','设置归属 '+name(i));
          cell.append(tile,edit);grid.append(cell);
        }else grid.append(tile);
      }
      area.append(title,grid);details.append(area);
    }
    main.append(details);
    if(location.hash==='#extras'&&extrasOpen===undefined)requestAnimationFrame(()=>details.scrollIntoView());
  }
  function videoWait(){
    const p=model.video.preparation, box=el('div',p?.error?'notice error':'ev-message');
    box.append(p?.error||'视频预览尚未生成，已有勾选会保留。 ',button(p?.error?'重试':'生成本地预览',()=>{
      if(updating||busy||player.busy())return;
      player.stopPreview();
      updatePreviews(model,++ticket,{revision:model.video.revision,audio:!!model.video.speech_ready});
    }));
    return box;
  }
  function homeView(){
    const all=model.events, count=all.filter(e=>e.status==='done').length;
    const np=all.reduce((n,e)=>n+e.photos,0), nv=all.reduce((n,e)=>n+e.videos,0);
    const heading=top((state.roots?.[0]||'选片台').split(/[\\/]/).pop());
    heading.append(link('全部照片  '+np,deskUrl(),'ev-outline'));
    if(nv)heading.append(link('独立视频  '+nv,deskUrl(true),'ev-outline'));
    const linked=all.reduce((n,e)=>n+(e.related_count||0),0);
    if(linked)heading.append(el('span','ev-info','已关联短片 '+linked+' 条 · 原件留在原位'));
    const coverage=model.coverage;
    if(coverage?.total){
      const {grouped,total,pending}=coverage;
      const summary=el('div','ev-inline ev-coverage');
      const percent=Math.floor(grouped*1000/total)/10;
      summary.append(el('strong','',(model.curated?'视频归组 ':'视频初分 ')+grouped+' / '+total+' · '+percent+'%'));
      if(pending)summary.append(button('查看未归组的 '+pending+' 条',()=>{
        const panel=document.getElementById('extras');
        if(panel){
          panel.open=true;
          (panel.querySelector('.video_unverified')||panel).scrollIntoView({block:'center'});
        }
      },'ev-text'));
      summary.append(el('span','ev-info','含关联短片，已配对实况和录屏另计'));
      main.append(summary);
    }
    if(model.report && window.curationTiming){
      const report=el('div','pc-times');
      window.curationTiming(report,model.report);
      main.append(report);
    }
    const search=el('input','ev-search');
    search.type='search';search.placeholder='搜索日期、事件或文件名';search.value=filter;
    search.setAttribute('aria-label',search.placeholder);heading.append(search);
    if(!model.curated&&all.length)main.append(el('p','ev-message',
      !locked&&!state.analysis_complete&&!state.current_round?
      '已按拍摄时间初分。要让助手实时筛选照片和视频，请在对话中说「帮我按事件筛选这个文件夹」。':
      '目前按拍摄时间初分。完成画面与原声分析后，可按内容细分事件。'));
    if((model.video.status==='unprepared'||model.video.preparation?.active)&&nv&&!locked)main.append(videoWait());
    const list=el('div','ev-days');
    main.append(list);
    function render(){
      list.replaceChildren();
      const q=filter.trim().toLowerCase(), days=new Map();
      for(const e of all){
        if(!days.has(e.day))days.set(e.day,[]);
        days.get(e.day).push(e);
      }
      let shown=0;
      for(const [day,entries] of days){
        const matched=entries.filter(e=>!q||[e.title,e.day,dayText(e.day),e.summary,e.idea,...e.scenes.map(s=>s.title),
          ...e.scenes.filter(s=>s.short_id).map(s=>name(items.get(s.short_id))),...ids(e).map(i=>model.media[i].name)].join(' ').toLowerCase().includes(q));
        if(!matched.length)continue;
        const wrap=el('section','ev-day'), title=el('div','ev-day-title');
        const done=entries.filter(e=>e.status==='done').length;
        const meter=el('progress');meter.max=entries.length;meter.value=done;
        title.append(el('h2','',dayText(day)),el('span','ev-info','已完成 '+done+' / '+entries.length),meter);
        wrap.append(title,...matched.map(eventCard));list.append(wrap);shown++;
      }
      if(!shown)list.append(el('p','ev-message',q?'没有匹配的事件。':'没有可筛选的照片或独立视频。'));
    }
    search.oninput=()=>{filter=search.value;render()};render();addExtras();
    if(locked){bottom('已整理 · 可返回原版查看结果和还原',link('查看整理结果',base,'ev-outline'));return}
    const todo=all.find(e=>e.status==='active')||all.find(e=>e.status==='new')||all.find(e=>e.status!=='done');
    const finish=button('确认整理全部文件',confirmFiles,'primary');
    finish.disabled=!!todo||!all.length&&!(model.extras.screenshot?.length||model.extras.screen?.length);
    if(!todo&&!np&&!nv&&!model.extras.screenshot?.length&&!model.extras.screen?.length){
      bottom('短片已保留在原位，确认类型后可参与筛选',link('确认文件类型',base+'?types=1','ev-outline'));
      return;
    }
    const buttons=todo?[button('继续筛选  →',open(todo),'primary')]:[finish];
    bottom('已完成 '+count+' / '+all.length+' 组　·　'+(todo?'进度自动保存，原件未移动':'全部筛选完毕，等待确认整理'),...buttons);
  }
  function photoVerdict(i,live){
    if(i.user_hold)return ['待复核','active'];
    if(i.analysis_unavailable)return ['无法分析','active'];
    if(i.recommendation==null)return ['尚未分析',''];
    if(live){
      if(!i.selection&&i.live_sound_advice)return ['未选中 · 建议听原声','active'];
      if(i.selection&&i.live_mode==='static')return ['已选 · 仅留静态',i.live_sound_advice?'active':''];
      if(i.selection&&i.live_sound_keep)return ['AI 建议保留实况','done'];
      if(!i.selection&&i.recommendation)return ['已取消保留',''];
      if(i.selection&&!i.recommendation)return ['已选 · 保留完整实况','done'];
    }
    return i.recommendation?['AI 建议保留','done']:['AI 建议删',''];
  }
  function pairedOutcome(i){
    if(i.user_hold)return '待复核，照片和实况视频都暂缓移动。';
    if(i.analysis_unavailable)return '暂时无法分析，原件留在原位。';
    if(!i.selection)return '未选中，整理时照片和实况视频一起移入「待删除」。';
    if(i.live_mode==='static')return '只留静态照片，实况视频移入「待删除」。';
    return '照片与实况视频一起保留。';
  }
  function photoCard(i,group){
    const node=el('article','ev-photo'), media=el('div','ev-frame');
    node.dataset.feedbackId=i.id; node.dataset.itemId=i.id;
    const photo=button('',()=>openPhotoViewer(i,group,true),'ev-preview'), img=el('img');
    img.alt=name(i);img.loading='lazy';img.onerror=()=>img.replaceWith(el('span','ev-empty','暂无预览'));
    const src=liveCover(i); if(src){img.src=src;photo.append(img)}else photo.append(el('span','ev-empty','暂无预览'));media.append(photo);
    const tick=el('input','ev-tick');tick.type='checkbox';tick.disabled=locked;
    tick.checked=!!kept(i);tick.indeterminate=!!i.user_hold;tick.setAttribute('aria-label','保留 '+name(i));
    tick.onchange=change('selection',{id:i.id,selection:!kept(i)});media.append(tick);
    const live=confirmedLive(i);
    if(live){
      const listen=i.live_sound_advice&&(!kept(i)||i.live_mode==='static');
      const play=button(listen?'▶ 听原声':'▶ LIVE',()=>openPhotoViewer(i,group,true),'ev-live');
      play.dataset.tip='点击播放实况照片，听听拍摄时的声音。';
      media.append(play);
    }
    node.append(media);
    const line=el('div','ev-filename');
    line.append(el('span','',name(i)),el('time','',model.media[i.id].time));
    line.title=name(i)+' · '+model.media[i.id].source;
    const reason=el('details','ev-reason');
    const [advice,tone]=i.analysis_unavailable?['无法分析 · 留在原位','active']:photoVerdict(i,live);
    const summary=el('summary');
    summary.dataset.tip=i.reason||'点开详情，查看 AI 的判断依据。';
    summary.append(el('span','ev-badge '+tone,advice),el('span','ev-more','详情'));
    reason.append(summary);
    if(i.reason)reason.append(el('p','',(live&&i.live_sound_advice?'画面 · ':'')+i.reason));
    if(live&&i.live_sound_advice)reason.append(el('p','','原声 · '+i.live_sound_advice));
    if(live)reason.append(el('p','ev-outcome',pairedOutcome(i)));
    if(!locked){
      reason.append(button(i.user_hold?'取消待复核':'标为待复核',change('hold',{id:i.id,hold:!i.user_hold}),'ev-text'));
      if(live&&kept(i)){
        const select=el('select');
        select.setAttribute('aria-label','实况保留方式');
        select.add(new Option('保留完整 Live Photo','complete'));select.add(new Option('仅保留静态照片','static'));
        select.value=i.live_mode||'complete';
        select.onchange=()=>change('live_mode',{id:i.id,value:select.value})();
        reason.append(select);
      }
    }
    node.append(line,reason);
    return node;
  }
  function photoActions(head,group){
    if(locked||group.length<2)return;
    const select=value=>change('selection_batch',{ids:group.map(i=>i.id),selection:value});
    const actions=el('div','ev-controls');
    actions.append(button('本组全保留',select(true),'ev-text'),button('本组全淘汰',select(false),'ev-text'));
    head.append(actions);
  }
  function photoSetsForScene(photos,byPhoto){
    const included=new Set(photos.map(i=>i.id));
    return Array.from(new Set(photos.map(i=>byPhoto.get(i.id)))).map(set=>({
      number:set.number, items:set.items.filter(i=>included.has(i.id))
    })).sort((a,b)=>sortkey(a.items[0]).localeCompare(sortkey(b.items[0])));
  }
  function photoGrid(group){
    const grid=el('div','ev-grid'+(group.length===1?' single':''));
    grid.style.setProperty('--n',Math.min(group.length,6));
    grid.append(...group.map(i=>photoCard(i,group)));
    return grid;
  }
  function sceneCard(scene,byPhoto){
    const row=el('section','ev-scene'), time=el('time','ev-clock',short(scene.time));
    const box=el('div','ev-box'), heading=el('div','ev-group-title');
    if(scene.short_id){
      const item=items.get(scene.short_id), tile=extraTile(item,[item]);
      box.classList.add('ev-linked');
      const text=el('div','ev-related-info');
      heading.append(el('h3','',scene.title),el('span','ev-badge','关联短片'));
      text.append(heading);
      if(scene.advice){
        const advice=el('div','ev-advice');
        advice.append(el('strong','',scene.manual?'归属说明':'✧  AI 建议'),el('span','',scene.advice));
        text.append(advice);
        if(scene.pick){
          const stamp=n=>String(Math.floor(n/60)).padStart(2,'0')+':'+(n%60).toFixed(1).padStart(4,'0');
          text.append(button('▶  预览建议片段  '+stamp(scene.pick.at)+' – '+stamp(scene.pick.end),
            ()=>openPhotoViewer(item,[item],false,scene.pick),'ev-outline'));
        }
      }else text.append(el('p','ev-info','已关联事件，尚未分析片段。'));
      text.append(el('p','ev-info','文件类型待确认，原件保留在原位，暂不进入精选集。'),
        link('到原版确认类型',base+'?types=1','ev-text'));
      box.append(tile,text);row.append(time,box);return row;
    }
    const photos=scene.ids.map(i=>items.get(i)).filter(i=>i.kind==='photo');
    const clips=scene.ids.filter(i=>model.media[i].video);
    const counts=[photos.length?photos.length+' 张照片':'',clips.length?clips.length+' 条视频':''].filter(Boolean);
    const first=videos.get(clips[0]);
    heading.append(el('h3','',scene.title||first?.visual_review?.event||(photos.length>1?'相似照片':photos.length?'随拍':'视频')),
                   el('span','ev-info',counts.join('  ·  ')));
    const sets=photoSetsForScene(photos,byPhoto);
    if(sets.length===1)photoActions(heading,sets[0].items);
    box.append(heading);
    let advice=scene.advice||(sets.length===1&&(photos.find(i=>i.recommendation)?.reason||photos[0]?.reason));
    const repeats=clips.map(k=>videos.get(k)?.comparison).filter(c=>c&&clips.includes(c.keeper));
    if(repeats.length&&repeats.length===clips.length-1&&repeats.every(c=>c.keeper===repeats[0].keeper)){
      const keeper=videos.get(repeats[0].keeper);
      const allRated=photos.length&&photos.every(i=>typeof i.recommendation==='boolean');
      const tally=allRated?'照片建议留 '+photos.filter(i=>i.recommendation).length+' 张。':'';
      advice=tally+'视频建议留「'+(keeper.visual_review?.event||keeper.name)+'」，其余 '+repeats.length+' 条取景重复，建议删。';
    }
    const note=el('div','ev-advice');
    if(advice)note.append(el('strong','',scene.advice?'✧  AI 建议':'✧  照片建议'),el('span','',advice));
    if(sets.length>1){
      const area=el('div','ev-photos ev-sets');
      if(advice)area.append(note);
      for(const {number,items:group} of sets){
        const section=el('section','ev-set'), head=el('div','ev-group-title');
        const title=number?'相似组 '+number+' · '+group.length+' 张':'独立照片';
        head.append(el('h4','',title),el('time','ev-info',model.media[group[0].id].time));
        photoActions(head,group);
        section.append(head,photoGrid(group));
        area.append(section);
      }
      box.append(area);
    }else if(sets.length){
      const area=el('div','ev-photos'+(photos.length<=2&&advice?' few':''));
      area.append(photoGrid(sets[0].items));
      if(advice)area.append(note);
      box.append(area);
    }else if(scene.advice)box.append(note);
    for(const id of clips){
      const v=videos.get(id);
      if(v)box.append(player.card(v));
      else box.append(el('p','ev-message',model.media[id].name+' · 视频预览待准备，原片保留原位。'));
    }
    row.append(time,box);return row;
  }
  function detail(e){
    const day=model.events.filter(x=>x.day===e.day), index=day.indexOf(e);
    const trail=el('div','ev-trail');
    trail.append(button('‹  返回 '+dayText(e.day),action(()=>go(null)),'ev-text'),
      el('span','ev-info','第 '+(index+1)+' 组，共 '+day.length+' 组'));
    main.append(trail);
    const heading=top(e.title,status(e));
    const info=el('div','ev-controls');
    info.append(el('span','ev-info',range(e)+(e.clips_only?'　 ·　仅预览':'　 ·　'+e.photos+' 张照片')));
    if(e.videos||e.related_count){
      let cursor=0;
      const jump=button([e.videos?e.videos+' 条视频':'',e.related_count?e.related_count+' 条关联短片':''].filter(Boolean).join(' · ')+'  ↓',()=>{
        const list=main.querySelectorAll('.video-row,.ev-linked');
        if(list.length)list[cursor++%list.length].scrollIntoView({block:'center',behavior:'smooth'});
        else toast('请回到事件首页生成视频预览');
      },'ev-text');
      jump.title='逐条定位视频';info.append(jump);
    }
    heading.append(info);
    if(e.summary&&!e.daily)main.append(el('p','ev-message',e.summary));
    const all=ids(e),p=all.map(i=>items.get(i)).filter(i=>i.kind==='photo'),v=all.map(i=>videos.get(i)).filter(Boolean);
    const list=el('div','ev-timeline');
    const byPhoto=new Map();
    for(const set of photoComparisonGroups(state.items.filter(i=>i.kind==='photo'),state.groups)){
      for(const i of set.items)byPhoto.set(i.id,set);
    }
    list.append(...e.scenes.map(scene=>sceneCard(scene,byPhoto)));main.append(list);
    const n=p.filter(kept).length, c=v.filter(i=>choice(i)==='keep').length;
    const lines=[e.clips_only?'仅预览 · 原件留在原位':'已选 '+n+' 张照片'];
    if(e.videos)lines.push(c+' 条原视频');
    if(locked){bottom(lines.join('　·　'),link('返回事件',home,'ev-outline'));return}
    const indexInList=model.events.indexOf(e);
    const next=[...model.events.slice(indexInList+1),...model.events.slice(0,indexInList)].find(x=>x.status==='new'||x.status==='active');
    const done=button(next?'完成本组，进入下一组  →':'完成本组  ✓',action(async()=>{
      await mark(e,'done');await go(next?.key,true);toast('已保存本组选择，原件未移动');
    }),'primary');
    if(e.videos&&(!v.length||model.video.preparation?.active)){
      done.disabled=true;
      main.append(videoWait());
    }
    const later=button('稍后处理',action(async()=>{await mark(e,'later');await go(next?.key,true)}));
    bottom(lines.join('　·　'),...(e.status==='done'?[]:[later]),done);
  }
  function confirmFiles(){
    const photos=state.items.filter(i=>i.kind==='photo'), v=[...videos.values()].filter(i=>model.media[i.id]);
    if(state.errors?.length||photos.length&&(!state.analysis_complete||(state.desired_strength||'smart')!==(state.review_strength||'smart'))){
      alert('请先完成照片分析并核对读取错误。已保存本次事件进度。');return;
    }
    const dialog=el('dialog','ev-confirm');dialog.setAttribute('aria-label','确认整理全部文件');
    const drops=photos.filter(i=>!i.user_hold&&!i.analysis_unavailable&&i.selection===false).length;
    const archive=photos.filter(i=>kept(i)&&!i.analysis_unavailable).length;
    const still=photos.filter(i=>kept(i)&&!i.analysis_unavailable&&i.live_mode==='static'&&confirmedLive(i)).length;
    const missed=photos.filter(i=>!i.user_hold&&i.live_sound_advice&&(!i.selection||i.live_mode==='static'));
    const count=t=>v.filter(i=>choice(i)===t).length;
    dialog.append(el('h2','','确认整理全部文件'),
      el('p','',drops+' 张照片移入「待删除」，'+archive+' 张移入「保留」，其余照片留在原位。'),
      el('p','',still+' 张仅保留静态，动态部分移入「待删除」。其他已配对实况随照片一起处理。'),
      el('p','',count('keep')+' 条视频移入「保留」，'+count('discard')+' 条移入「待删除」，'+count('review')+' 条待确认原位保留。'),
      el('p','',(model.extras.screenshot?.length||0)+' 张截图、'+(model.extras.screen?.length||0)+' 条录屏分别归档，'+(model.extras.video_unverified?.length||0)+' 条类型待确认的文件留在原位，包含已关联到事件的短片。'),
      el('p','','只移动原件，不会永久删除。需要副本时，请在精选素材库勾选并导出。'));
    if(missed.length)dialog.append(el('p','ev-message',missed.length+' 张有原声提示的照片未选完整实况 · '+
      missed.slice(0,3).map(name).join('、')+(missed.length>3?' 等':'')+'。可取消并回到对应事件试听。'));
    const controls=el('div','ev-controls');
    controls.append(button('取消',()=>dialog.close()),button('确认整理全部文件',action(async()=>{
      dialog.close();
      await post('confirm',{event_token:model.token,layout:'unified-v1'});
      location.assign(deskUrl());
    }),'primary'));
    dialog.append(controls);document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
  }
  let updating=false;
  async function updatePreviews(data,current,request){
    updating=true;
    window.scrollTo(0,0);
    const panel=el('section','panel video-preparing'), label=el('h2','','正在检查视频预览…');
    const meter=el('progress'), count=el('strong'), line=el('div','vp-line'), note=el('p','muted');
    meter.setAttribute('aria-label','视频预览进度');
    line.append(label,count);
    panel.append(line,meter,note,link('返回照片页',base,'ev-text'));
    const activity=window.eventActivity(main,panel);
    const live=()=>current===ticket&&panel.isConnected;
    const problem=message=>{
      activity.progress(null,'预览更新暂停',{mode:'hold'});
      label.textContent='预览更新暂停';
      note.textContent=message;
      panel.append(button('重试',()=>{
        panel.lastChild.remove();
        if(request)begin();
        else location.reload();
      },'primary'));
    };
    const poll=async()=>{
      if(!live())return;
      try{
        const p=await videoProgress();
        if(live())paint(p);
      }catch{
        if(!live())return;
        activity.progress(null,'等待连接本机选片台',{mode:'hold'});
        note.textContent='正在重新连接本机…';
        setTimeout(poll,1800);
      }
    };
    function paint(p){
      const waiting=activity.progress(p.inspecting,p.label||'正在生成播放预览',{clip:p.clip,now:p.now,
        mode:p.phase==='sound'?'sound':'film',done:p.done,total:p.total});
      activity.refresh();
      if(!p.active){
        if(p.error)return problem(p.error);
        label.textContent='预览已就绪';
        activity.complete(id=>{
          if(!live())return;
          updating=false;
          main.classList.remove('ac-root');
          load(false,id);
        });
        return;
      }
      label.textContent=p.label||'正在准备视频';
      count.textContent=p.total?p.done+' / '+p.total:'';
      if(p.total){meter.max=p.total;meter.value=p.done}
      const eta=!waiting&&p.remaining>0?'本步还需约 '+Math.ceil(p.remaining/60)+' 分钟。':'';
      note.textContent=eta+'可先浏览照片和已就绪的视频。已保存的选择会保留。';
      setTimeout(poll,p.total?1300:350);
    }
    async function begin(){
      label.textContent='正在检查视频预览…';
      note.textContent='';
      try{
        const p=await post('video/begin',request);
        if(live())paint(p);
      }catch{
        const p=await videoProgress().catch(()=>null);
        if(!live())return;
        if(p?.active)paint(p);
        else problem('暂时无法更新视频预览，已保存的选择仍然有效。');
      }
    }
    const old=data.video.preparation;
    if(old?.active||old?.phase==='display'&&old.error&&request?.display_only)paint(old);
    else {
      activity.progress(null,'正在连接本机任务…',{mode:'film'});
      activity.refresh();
      await begin();
    }
  }
  async function load(scroll=false,focus=''){
    if(updating)return;
    const current=++ticket;
    try{
      const r=await fetch(base+'events',{cache:'no-store'}), data=await r.json();
      if(current!==ticket)return;
      if(!r.ok)throw Error(data.error||'读取事件失败');
      if(data.curating)return follow(data.curating);
      if(data.initial_scan)return location.replace(home);
      if(!data.state){
        main.replaceChildren(el('p','ev-message','当前正在处理文件，或有上次操作需要核对。'),link('查看进度和恢复选项',base));
        if(['organizing','restoring','auditing','scanning'].includes(data.status))setTimeout(()=>load(),1500);
        return;
      }
      player.stopPreview();
      const job=data.video.preparation;
      if(data.status!=='organized'){
        if(job?.active)return updatePreviews(data,current);
        if(data.display_pending&&data.video.status==='review')
          return updatePreviews(data,current,{revision:data.video.revision,display_only:true});
      }
      model=data;state=data.state;locked=data.status==='organized';
      player.setState(data.video);
      items=new Map(state.items.map(i=>[i.id,i]));videos=new Map(data.video.items.map(i=>[i.id,i]));
      const params=new URLSearchParams(location.search);
      focus=focus||params.get('focus');
      const entry=(focus&&model.events.find(e=>ids(e).includes(focus)))||
        model.events.find(e=>e.key===params.get('event'));
      if(focus)history.replaceState(null,'',home+(entry?'&event='+entry.key:''));

      main.replaceChildren();
      if(entry)detail(entry);else homeView();
      if(scroll)window.scrollTo(0,0);
      if(entry&&focus&&/^[a-f0-9]{20}$/.test(focus))requestAnimationFrame(()=>{
        const item=main.querySelector('[data-item-id="'+focus+'"],[data-feedback-id="'+focus+'"]');
        (item||main).scrollIntoView({block:item?'center':'start'});
      });
      if(entry&&location.hash==='#live-check'&&current===1){
        const first=entry.scenes.flatMap(s=>s.ids).map(k=>items.get(k))
          .find(i=>i.live_sound_advice&&!i.user_hold&&(!i.selection||i.live_mode==='static'));
        if(first)requestAnimationFrame(()=>main.querySelector('.ev-photo[data-item-id="'+first.id+'"]')?.scrollIntoView({block:'center'}));
      }
    }catch(err){
      if(current!==ticket)return;
      main.replaceChildren(el('p','ev-message','事件读取失败 · '+err.message),
        button('重试',()=>load()),link('返回原版',base));
      console.error(err);
    }
  }
  function follow(run){
    if(!busy&&!player.busy())location.replace(base+'?curating='+encodeURIComponent(run));
  }
  // A calendar can predate the agent's run. Watch the small receipt, never reload
  // the inventory on a timer or interrupt a save in flight.
  async function watchRun(){
    try{
      if(!document.hidden){
        const response=await fetch(base+'event-run',{cache:'no-store'});
        if(response.ok){
          const {run,preview}=await response.json();
          if(run)follow(run);
          else if(preview&&model&&!locked&&!updating&&!busy&&!player.busy()&&
              !document.hidden&&!document.querySelector('dialog[open]'))load();
        }
      }
    }catch{/* Reconnect on the next poll. */}
    finally{setTimeout(watchRun,1800)}
  }
  setTimeout(watchRun,1800);
  window.eventReload=load;
  window.addEventListener('popstate',()=>load(true));
  window.addEventListener('pageshow',e=>{if(e.persisted)load()});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!busy&&!player.busy()&&!document.querySelector('dialog[open]'))load()});
  load();
})();
