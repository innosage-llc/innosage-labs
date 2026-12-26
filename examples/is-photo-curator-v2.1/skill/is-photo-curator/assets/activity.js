// Use the same listening agent in the analysis stage and the folder's audio strip.
window.drawDeskAgent = function(art) {
  art.setAttribute('aria-hidden','true');
  art.innerHTML=`<svg class="ac-robot" viewBox="0 0 160 160" aria-hidden="true">
<ellipse cx="75" cy="146" rx="47" ry="6" fill="#c0d4c3"/>
<path class="ac-arms" d="M51 124 Q38 133 27 121 M98 124 Q113 133 126 121" stroke="#fff9eb" stroke-width="13" stroke-linecap="round" fill="none"/>
<g class="ac-body"><path d="M70 43 Q72 18 52 18" stroke="#244135" stroke-width="5" fill="none"/><circle cx="51" cy="18" r="8" fill="#f18b40"/>
<rect x="39" y="92" width="64" height="49" rx="21" fill="#f39b50"/><path d="M38 110 Q18 119 25 129" fill="none" stroke="#fff9ea" stroke-width="15" stroke-linecap="round"/>
<rect x="14" y="34" width="115" height="78" rx="34" fill="#fff9eb" stroke="#d8dfd1" stroke-width="2"/>
<rect x="30" y="48" width="92" height="50" rx="24" fill="#18392e"/>
<g class="ac-eyes" fill="#d1faba"><rect x="63" y="62" width="10" height="21" rx="5"/><rect x="94" y="62" width="10" height="21" rx="5"/></g>
<path d="M59 122h23" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
<g class="ac-phones" fill="#eb8c3b" stroke="#244135" stroke-width="4">
<path d="M12 79C4 5 139 5 133 79" fill="none" stroke-width="7"/>
<rect x="3" y="62" width="18" height="37" rx="9"/><rect x="124" y="62" width="18" height="37" rx="9"/></g>
<g class="ac-lens"><path d="M102 124l21-28" stroke="#243c30" stroke-width="9" stroke-linecap="round"/><circle cx="132" cy="80" r="23" fill="#c8f4eb70" stroke="#365847" stroke-width="5"/><path d="M119 77q2-9 11-11" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/><circle cx="105" cy="121" r="11" fill="#fff9ea"/></g></g></svg>`;
  const wave=document.createElement('div');
  wave.className='ac-wave';
  for(let i=0;i<9;i++)wave.append(document.createElement('i'));
  art.append(wave);
};

// Read-only view of committed milestones. Progress polling owns the clock.
window.eventActivity = function(root, panel, run='') {
  const el=(tag,cls='',text='')=>{
    const node=document.createElement(tag);
    node.className=cls;
    node.textContent=text;
    return node;
  };
  const base=location.pathname;
  const stage=el('section','ac-stage'), art=el('div','ac-art');
  window.drawDeskAgent(art);
  const print=el('div','ac-print'), action=el('div','ac-message');
  const pulse=el('span','ac-pulse'), message=el('span','','正在读取本机预览…');
  const lastReport=el('small','ac-report');
  pulse.setAttribute('aria-hidden','true');
  pulse.append(el('i'),el('i'),el('i'));
  action.setAttribute('role','status');
  action.setAttribute('aria-atomic','true');
  action.append(pulse,message);
  const pause=el('button','ac-pause','暂停动效');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let manualPause=false, paused=reduced.matches;
  const syncMotion=()=>{
    paused=manualPause||reduced.matches;
    stage.classList.toggle('still',paused);
    pause.disabled=reduced.matches;
    pause.textContent=reduced.matches?'已减少动态效果':paused?'开启动效':'暂停动效';
    if(paused){
      cancelQueue();
      inspect();
    }
  };
  reduced.onchange=syncMotion;
  pause.onclick=()=>{manualPause=!manualPause;syncMotion()};
  const buddy=el('div','ac-buddy');
  const stack=el('div','ac-stack'), target=el('div','ac-target');
  const side=(content,label)=>{
    const box=el('div','ac-side');
    box.append(content,label);
    return box;
  };
  const pileLabel=el('span','','本机素材'), destination=el('span','','正在读取事件');
  const line=()=>el('div','ac-path','');
  const pair=el('div','ac-pair'), stamp=el('span','ac-stamp','✓');
  const sheet=el('div','ac-sheet'), photoRail=el('div','ac-photo-rail');
  photoRail.hidden=true;
  photoRail.setAttribute('role','img');
  art.append(pair,print,sheet,stamp);
  const scene=el('div','ac-scene');
  scene.append(side(stack,pileLabel),line(),art,line(),side(target,destination));
  const banner=el('div','ac-banner'), headline=el('strong'), counter=el('span','ac-counter');
  const meter=el('progress','ac-meter');
  meter.setAttribute('aria-label','当前步骤进度');
  banner.append(headline,counter,pause);
  const detail=el('div','ac-video'), summary=el('div','ac-summary'), ordinal=el('span');
  const elapsed=el('b','ac-clock'), track=el('div','ac-track'), ribbon=el('div','ac-ribbon');
  const needle=el('i','ac-needle'), warning=el('div','ac-warning');
  summary.append(ordinal,elapsed);
  track.append(ribbon,needle);
  track.setAttribute('aria-hidden','true');
  warning.setAttribute('role','status');
  detail.append(summary,track,warning);
  detail.hidden=true;
  buddy.append(banner,meter,scene,action,lastReport,photoRail,detail);
  stage.append(buddy,panel);
  // Keep the work visible even after the stage scrolls out of sight.
  const pin=el('button','ac-pin'), mini=art.querySelector('svg').cloneNode(true);
  mini.classList.remove('ac-robot');
  const pinText=el('span'), pinCount=el('b'), pinMeter=meter.cloneNode();
  pin.append(mini,pinText,pinMeter,pinCount,el('span','','↑'));
  pin.hidden=true;
  pin.onclick=()=>window.scrollTo({top:0,behavior:paused?'instant':'smooth'});
  const observer=new IntersectionObserver(([entry])=>{
    pin.hidden=entry.isIntersecting||entry.boundingClientRect.top>0;
  },{rootMargin:'-64px 0px 0px 0px'});
  observer.observe(buddy);
  const title=el('div','ac-heading'), cards=el('div','ac-cards');
  const status=el('small','','只读预览 · 原件未移动');
  title.append(el('h2','','事件预览'),status);
  const modal=el('dialog','ac-modal'), bar=el('div','ac-bar'), heading=el('b');
  const close=el('button','','关闭'), viewer=el('div','ac-viewer'), strip=el('div','ac-strip');
  const hint=el('p','ac-hint'), compact=el('small','ac-compact');
  modal.setAttribute('aria-label','只读事件预览');
  close.onclick=()=>modal.close();
  bar.append(heading,compact,close);
  modal.append(bar,viewer,strip,hint);
  root.classList.add('ac-root');
  root.replaceChildren(stage,pin,title,cards,modal);
  let version='', previous=new Map(), groups=[], selected='', finish=null, flight=[], fetching=false;
  function stopFlight(){
    flight.forEach(a=>a.cancel());flight=[];
  }
  function thumbnail(item,lazy=false){
    const img=el('img');
    img.alt='';
    if(lazy)img.loading='lazy';
    img.onerror=()=>{img.hidden=true;if(img.parentNode===viewer)hint.textContent='封面暂不可用，请查看其他素材。'};
    img.src=base+'preview/'+item.id;
    return img;
  }
  function show(item){
    selected=item.id;
    const group=groups.find(g=>g.items.some(x=>x.id===selected));
    if(!group)return;
    heading.textContent=group.title+' · 只读预览';
    viewer.replaceChildren();
    if(item.playable){
      const movie=el('video');
      movie.controls=true;movie.playsInline=true;movie.preload='metadata';
      movie.src=base+'event-clip/'+item.id;
      movie.onerror=()=>hint.textContent='播放副本暂不可用，请稍后重试。';
      viewer.append(movie);
    }else if(item.poster)viewer.append(thumbnail(item));
    else viewer.append(el('span','','正在准备封面'));
    hint.textContent=item.video&&!item.playable?'视频预览准备中，可先看其他素材。':'仅供浏览，完成后可筛选。';
    fillStrip(group);
  }
  function fillStrip(group){
    const signature=JSON.stringify([selected,group.items.map(i=>[i.id,i.poster,i.playable])]);
    if(strip.signature===signature)return;
    strip.signature=signature;
    const left=strip.scrollLeft;
    strip.replaceChildren();
    group.items.forEach((item,i)=>{
      const b=el('button',item.id===selected?'chosen':'');
      b.setAttribute('aria-label',(item.video?'视频':'照片')+' '+(i+1));
      if(item.poster)b.append(thumbnail(item,true));
      if(item.video)b.append(el('span','',item.playable?'▶':'…'));
      b.onclick=()=>show(item);
      strip.append(b);
    });
    strip.scrollLeft=left;
  }
  modal.onclose=()=>{
    viewer.replaceChildren();
    if(finish)finish(selected);else inspect();
    selected='';
  };
  let work=[], phase='', mode='', queue=[], timer, active=false;
  function picture(node,item){
    if(node.dataset.id===(item?.id||'')&&!!node.querySelector('img')===!!item?.poster)return;
    node.dataset.id=item?.id||'';
    node.replaceChildren(...(item?.poster?[thumbnail(item)]:[]));
    node.classList.toggle('film',!!item?.video);
  }
  function destinationFor(g){
    if(!g){
      picture(target,null);destination.textContent='正在读取事件';return;
    }
    const cover=g.items.find(i=>i.poster);
    picture(target,cover);
    destination.textContent=g.title+' · '+g.items.length+' 项';
  }
  // A batch identifies a set, not an ordered series of inferred comparisons.
  const photoSteps={inspect:'正在查看照片',compare:'正在比较相似照片',
    scene:'正在核对场景连续性',confirm:'正在确认筛选建议'};
  const stageWhy={
    inspect:'逐张查看清晰度、表情与构图，避免漏看。',
    compare:'同类连拍横向比较，优先保留最清晰、表情最自然的一张。',
    scene:'核对相邻照片是否属于同一场景，防止同组拆散或误合。',
    confirm:'逐项核验建议完整性后再开放工作台编辑。',
  };
  const criteria={sharpness:'清晰度',expression:'表情',framing:'构图',
    light:'光线',duplicate:'重复画面',action:'动作'};
  let photo=null, gestureKey='', clipId='', reviewLabel='';
  function clearPhotos(){
    if(!gestureKey)return;
    gestureKey='';
    delete art.dataset.gesture;
    photoRail.hidden=true;
    photoRail.replaceChildren();
    sheet.replaceChildren();
    picture(pair,null);
  }
  function drawPhotos(){
    const focus=photo.focus;
    const positions=focus.map(id=>work.indexOf(id));
    const comparing=focus.length===2;
    const gesture=comparing?'compare':focus.length?'close':'batch';
    // Bound preview requests even for a full 64-photo batch. Keep both focused
    // slots visible, including pairs at opposite ends of the batch.
    const visible=new Set(positions);
    for(let d=0;visible.size<Math.min(work.length,9);d++){
      for(const center of positions.length?positions:[0]){
        for(const i of [center+d,center-d]){
          if(i>=0&&i<work.length&&visible.size<9)visible.add(i);
        }
      }
    }
    const slots=[...visible].sort((a,b)=>a-b);
    const key=JSON.stringify([work,photo,slots.map(i=>previous.get(work[i])?.poster)]);
    if(gestureKey===key)return;
    clearPhotos();
    gestureKey=key;
    art.dataset.mode=gesture;
    const first=previous.get(focus[0]), second=previous.get(focus[1]);
    picture(pair,comparing?first:null);
    picture(print,comparing?second:first);
    let last=-1;
    for(const i of slots){
      const item=previous.get(work[i]);
      const cell=el('span','ac-slot');
      cell.dataset.id=work[i];
      if(item?.poster)cell.append(thumbnail(item));
      if(!focus.length&&sheet.childElementCount<6){
        const tile=el('span');
        if(item?.poster)tile.append(thumbnail(item));
        sheet.append(tile);
      }
      const side=positions.indexOf(i);
      const mark=side<0?'':comparing?(side?'右':'左'):'';
      if(side>=0)cell.classList.add('focus');
      cell.append(el('b','',mark+(i+1)));
      if(i>last+1)photoRail.append(el('span','ac-gap','…'));
      photoRail.append(cell);
      last=i;
    }
    if(last<work.length-1)photoRail.append(el('span','ac-gap','…'));
    photoRail.hidden=false;
    const description=comparing?'左侧第 '+(positions[0]+1)+' 张，右侧第 '+(positions[1]+1)+' 张':
      focus.length?'正在查看第 '+(positions[0]+1)+' 张':'整批查看';
    photoRail.setAttribute('aria-label','本批 '+work.length+' 张，'+description);
    const ids=focus.length?focus:work;
    const destinations=groups.filter(g=>g.items.some(i=>ids.includes(i.id)));
    if(destinations.length===1)destinationFor(destinations[0]);
    else{
      picture(target,null);
      destination.textContent=destinations.length?'涉及 '+destinations.length+' 个分组':'正在读取事件';
    }
    // Repeat the inspection pose of this report without advancing its focus.
    // CSS can pause/resume it even if images finish loading under a dialog.
    const photos=comparing?[pair,print]:focus.length?[print]:[];
    const ready=()=>{
      if(gestureKey!==key||active||finish||
        !photos.every(node=>node.querySelector('img')?.naturalWidth))return;
      art.dataset.gesture=gesture;
    };
    for(const node of photos){
      const img=node.querySelector('img');
      if(img&&!img.complete)img.addEventListener('load',ready,{once:true});
    }
    // Commit the resting pose when swapping same-mode pairs with cached images.
    if(photos.length)void art.offsetWidth;
    ready();
  }
  function inspect(){
    if(active||finish)return;
    const current=previous.get(clipId||work[0]);
    if(photo)drawPhotos();
    else{
      if(gestureKey&&!current)destinationFor(groups[0]);
      clearPhotos();
      art.dataset.mode=run&&!current?(mode==='hold'||mode==='idle'?'idle':'search'):
        current?.video&&mode==='inspect'?'film':mode;
    }
    if(current&&!photo){
      const incoming=print.dataset.id!==current.id;
      picture(print,current);
      if(incoming&&mode!=='hold'&&mode!=='idle'&&!paused&&!document.hidden&&!modal.open&&print.animate){
        const a=stack.getBoundingClientRect(), b=print.getBoundingClientRect();
        if(a.bottom>0&&b.width){
          const dx=(a.left-b.left)*print.offsetWidth/b.width;
          const pull=print.animate([{transform:'translate('+dx+'px,-4px) rotate(-8deg) scale(.87)'},
            {transform:'translate('+dx*.5+'px,-23px) rotate(-4deg)'},{transform:'rotate(6deg)'}],
            {duration:560,easing:'ease-out'});
          flight.push(pull);
        }
      }
      destinationFor(groups.find(g=>g.items.some(i=>i.id===current.id)));
    }else if(!photo){
      picture(print,run||mode==='discover'?null:Array.from(previous.values()).find(i=>i.poster&&i.video));
    }
    if(message.textContent!==phase)message.textContent=phase;
    cards.querySelectorAll('.ac-card').forEach((card,i)=>{
      const group=groups[i];
      const working=group.items.some(item=>work.includes(item.id));
      card.classList.toggle('working',working);
      const status=card.querySelector('.ac-state');
      const text=working?(reviewLabel||(detail.hidden?'正在分析':mode==='sound'?'正在听原声':'视频处理中')):mode==='hold'&&card.dataset.state==='分析中'?'等待继续':card.dataset.state;
      if(status.textContent!==text)status.textContent=text;
    });
  }
  function cancelQueue(){
    clearTimeout(timer);
    queue=[];active=false;
    stopFlight();
    art.classList.remove('ac-decide');
  }
  function nextFlight(){
    active=false;
    if(!queue.length||paused||document.hidden||modal.open||finish||mode==='hold'||mode==='idle'){
      queue=[];inspect();return;
    }
    const change=queue.shift();
    const {card,g,label,items}=change;
    if(!card.isConnected)return nextFlight();
    active=true;
    clearPhotos();
    const n=items.length, item=items[0];
    message.textContent=label+' · '+g.title;
    destinationFor(g);
    picture(print,item);
    art.dataset.mode=item.video?'film':'inspect';
    art.classList.toggle('ac-decide',label==='已生成筛选建议');
    const b=card.getBoundingClientRect();
    const landing=b.top>=64&&b.top+85<innerHeight?card.firstChild:target;
    const a=print.getBoundingClientRect(), end=landing.getBoundingClientRect();
    const x=end.left+end.width/2-a.left-a.width/2,y=end.top+end.height/2-a.top-a.height/2;
    const quick=queue.length>1, duration=quick?410:670, delay=quick?160:420;
    // Keep the burst bounded. Every flying image belongs to this destination.
    if(a.bottom>0&&print.animate){
      items.slice(0,3).reverse().forEach((member,i)=>{
        const copy=el('div','ac-print ac-flying');
        picture(copy,member);
        copy.setAttribute('aria-hidden','true');
        Object.assign(copy.style,{left:a.left+'px',top:a.top+'px',width:a.width+'px',height:a.height+'px'});
        document.body.append(copy);
        const fly=copy.animate([{transform:'rotate('+(-9+i*8)+'deg)'},
          {transform:'translate('+x*.48+'px,'+(y*.28-58)+'px) rotate(-8deg) scale(.92)',offset:.5},
          {transform:'translate('+x+'px,'+y+'px) scale(.32)',opacity:0}],
          {duration,delay:delay+i*58,easing:'cubic-bezier(.42,0,.24,1)',fill:'forwards'});
        fly.oncancel=fly.onfinish=()=>copy.remove();
        flight.push(fly);
      });
      const badge=el('b','ac-arrival',(label==='视频预览就绪'?'可播放 ':label==='已生成筛选建议'?'建议 ':'')+'+'+n);
      landing.append(badge);
      const pop=badge.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,offset:.18},{opacity:1,offset:.75},{opacity:0,transform:'translateY(-6px)'}],
        {duration:950,delay:duration+delay-90,fill:'both'});
      pop.oncancel=pop.onfinish=()=>badge.remove();
      flight.push(pop,landing.animate([{transform:'scale(1)'},{transform:'scale(1.045)'},{transform:'scale(1)'}],
        {duration:500,delay:duration+delay-120}));
      flight=flight.filter(f=>f.playState!=='finished'&&f.playState!=='idle');
    }
    timer=setTimeout(()=>{
      art.classList.remove('ac-decide');
      nextFlight();
    },duration+delay+140);
  }
  function draw(data){
    groups=data.groups;
    const current=new Map(), nodes=[], changes=[];
    for(const g of groups){
      // Preserve unchanged DOM (and decoded covers) during long video updates.
      const oldCard=cards.children[nodes.length];
      const signature=JSON.stringify([data.curated,g]);
      if(oldCard?.signature===signature){
        nodes.push(oldCard);
        for(const item of g.items)current.set(item.id,previous.get(item.id));
        continue;
      }
      const card=el('button','ac-card'), cover=el('div','ac-cover');
      card.signature=signature;
      const poster=g.items.find(i=>i.poster), videos=g.items.filter(i=>i.video);
      const ready=videos.filter(i=>i.playable).length, failed=g.items.filter(i=>i.failed).length;
      if(poster)cover.append(thumbnail(poster,true));
      cover.append(el('span','',failed?failed+' 项待复核':data.curated?'事件分组':'暂定分组'));
      const details=el('div','ac-caption');
      details.append(el('small','',g.day),el('b','',g.title),el('small','',g.items.length+' 项'+
        (videos.length?' · 视频 '+ready+' / '+videos.length+' 可播放':'')));
      const reviewed=g.items.filter(i=>i.reviewed).length;
      card.dataset.state=failed?'待复核':!run&&mode==='discover'?'正在读取':!run?(ready===videos.length?'预览就绪':'预览准备中'):
        reviewed===g.items.length?'建议已就绪':reviewed?'分析中':'等待分析';
      const stats=el('div','ac-stats');
      stats.append(el('span','ac-state',card.dataset.state));
      if(run)stats.append(el('span','',reviewed+' / '+g.items.length+' 项有建议'));
      details.append(stats);
      card.append(cover,details);
      card.onclick=()=>{
        cancelQueue();strip.scrollLeft=0;
        show(g.items.find(i=>i.playable||(!i.video&&i.poster))||g.items[0]);
        modal.showModal();
      };
      nodes.push(card);
      const arrivals=new Map();
      for(const item of g.items){
        const old=previous.get(item.id);
        const label=data.curated&&(!old?.curated||old.group!==g.title||old.day!==g.day)?'已归入':
          item.reviewed&&!old?.reviewed?'已生成筛选建议':
          item.playable&&!old?.playable?'视频预览就绪':!old?.poster?'已读取封面':'';
        if(version&&label&&item.poster&&!item.failed){
          if(!arrivals.has(label))arrivals.set(label,[]);
          arrivals.get(label).push(item);
        }
        current.set(item.id,{...item,group:g.title,day:g.day,curated:data.curated});
      }
      for(const [label,items] of arrivals)changes.push({label,items,card,g});
      if(modal.open&&g.items.some(i=>i.id===selected)){
        heading.textContent=g.title+' · 只读预览';
        fillStrip(g);
        const item=g.items.find(i=>i.id===selected);
        if(item.playable&&!viewer.querySelector('video'))show(item);
      }
    }
    const index=Array.from(cards.children).indexOf(document.activeElement);
    nodes.forEach((node,i)=>{
      const old=cards.children[i];
      if(!old)cards.append(node);
      else if(old!==node)old.replaceWith(node);
    });
    while(cards.childElementCount>nodes.length)cards.lastChild.remove();
    if(index>=0)nodes[index]?.focus({preventScroll:true});
    if(modal.open&&!current.has(selected)){
      strip.signature='';
      strip.replaceChildren();
      hint.textContent='分组已调整，关闭预览后可查看最新分组。';
    }
    version=data.version;previous=current;
    const available=Array.from(current.values()).filter(i=>i.poster);
    const pending=available.filter(i=>run?!i.reviewed:i.video&&!i.playable);
    const samples=(pending.length?pending:available).slice(0,3);
    const signature=samples.map(i=>i.id).join(',');
    if(stack.dataset.ids!==signature){
      stack.dataset.ids=signature;
      stack.replaceChildren(...samples.reverse().map(i=>thumbnail(i)));
    }
    pileLabel.textContent=!run?'本机素材':pending.length?'待分析素材':'已读取素材';
    if(!active&&!photo)destinationFor(groups[0]);
    inspect();
    // A burst of real arrivals must not displace the reported inspection.
    if(changes.length&&!work.length&&!paused&&!document.hidden&&!modal.open&&mode!=='hold'&&mode!=='idle'){
      queue=queue.concat(changes).filter(c=>c.card.isConnected).slice(-5);
      if(!active)nextFlight();
    }
  }
  const stages={
    check:'正在核对视频文件',probe:'正在读取视频信息',scene:'正在检测镜头变化',
    frames:'正在提取关键画面',skim:'正在生成动态速览',play:'正在生成播放预览',
    verify:'正在核验播放副本',reuse:'复用已有预览',display:'正在更新胶片画面',
    visual:'正在检查画面内容',moments:'正在寻找精彩片段',compare:'正在比较候选片段',
    context:'正在核对视频线索',speech:'正在识别视频对白',ambient:'正在分析环境声音',
    review:'正在复核视频片段',checked:'已核对视频预览',failed:'预览生成失败 · 待复核'
  };
  function clock(seconds){
    const n=Math.floor(seconds), two=x=>String(x).padStart(2,'0');
    return (n>=3600?two(Math.floor(n/3600))+':':'')+two(Math.floor(n/60)%60)+':'+two(n%60);
  }
  // Reuse the decoded samples. An irregular scene cut can put a thumbnail
  // anywhere on the timeline, so select by media time, never by frame index.
  const sample=el('canvas','ac-sample');
  sample.width=240;sample.height=180;
  function showSample(clip,at){
    if(active||paused||document.hidden||modal.open||print.dataset.id!==clip.id||!clip.times)return;
    let best=null, distance=Infinity;
    Array.from(ribbon.children).forEach((cell,i)=>{
      const img=cell.firstChild, time=clip.times[i];
      if(img?.naturalWidth&&Number.isFinite(time)&&Math.abs(time-at)<distance){
        distance=Math.abs(time-at);best=img;
      }
    });
    if(!best||(sample.dataset.src===best.src&&sample.isConnected))return;
    const scale=Math.max(sample.width/best.naturalWidth,sample.height/best.naturalHeight);
    const w=best.naturalWidth*scale,h=best.naturalHeight*scale;
    sample.getContext('2d').drawImage(best,(sample.width-w)/2,(sample.height-h)/2,w,h);
    sample.dataset.src=best.src;
    print.append(sample);
  }
  const videoTasks={video:'综合复核视频',visual:'初筛视频画面',selection:'复核精选片段',overview:'整理智能速览',
    frames:'核对视频画面',moments:'复核精彩片段',sound:'核对原声线索',
    takes:'比较复拍视频',confirm:'确认视频建议'};
  function drawVideo(clip,now){
    const frames=clip.frames||[], timed=clip.length>0&&Number.isFinite(clip.position);
    const position=timed?Math.min(clip.position,clip.length):0;
    // The output timestamp may include an audio tail. Completion is a separate signal.
    const fraction=timed?Math.min(.999,position/clip.length):0;
    const pct=Math.floor(100*fraction)+'%';
    // Review has no continuous media clock. An unchanged batch says nothing
    // about whether the conversation is still running.
    const review=clip.stage==='review', age=Math.max(0,Math.floor(now-clip.changed));
    const waiting=!review&&age>=30&&clip.stage!=='failed';
    ordinal.textContent='第 '+clip.number+' 条视频'+(clip.duration?' · 时长 '+clock(clip.duration):'');
    if(review&&(clip.example??(work.length>1)))ordinal.textContent='批次示例 · '+ordinal.textContent;
    const extracted=frames.filter(Number.isInteger).length;
    elapsed.textContent=timed?clock(position)+' / '+clock(clip.length)+' · '+pct:
      clip.stage==='frames'?'已提取 '+extracted+' / '+frames.length+' 张':
      clip.stage==='display'?'第 '+clip.picture+' / '+clip.pictures+' 张':
      ['speech','ambient'].includes(clip.stage)?'第 '+clip.part+' / '+clip.parts+' 段':'';
    const early=frames.some(i=>i>=12);
    if(clip.stage==='play'&&timed&&early){
      ordinal.textContent+=' · 已取样 '+extracted+' 帧';
    }
    if(review)elapsed.textContent='上次报告 '+(age<60?age+' 秒':Math.floor(age/60)+' 分 '+age%60+' 秒')+'前';
    warning.textContent=waiting?'等待视频进度更新 · 上次更新于 '+age+' 秒前':'';
    // Early samples and final scene frames can have exactly the same slot count.
    const stripKey=clip.id+(early?'-early':'');
    if(ribbon.dataset.id!==stripKey||ribbon.childElementCount!==frames.length){
      ribbon.dataset.id=stripKey;
      ribbon.replaceChildren(...frames.map(()=>el('span')));
    }
    frames.forEach((index,n)=>{
      const cell=ribbon.children[n];
      if(!Number.isInteger(index)||cell.firstChild)return;
      const img=el('img');
      img.alt='';
      img.onerror=()=>{img.hidden=true};
      img.src=base+'event-frame/'+encodeURIComponent(clip.id)+'/'+index;
      cell.append(img);
    });
    track.hidden=!frames.length&&!timed;
    needle.hidden=!timed;
    track.classList.toggle('ac-no-frames',!extracted);
    stage.classList.toggle('clocked',timed);
    const at=timed?position+(clip.offset||0):null;
    const ratio=timed&&clip.duration>0?Math.min(1,at/clip.duration):fraction;
    stage.style.setProperty('--seek',(ratio*100)+'%');
    return {waiting,at,pct:timed?pct:''};
  }
  function progress(key,label,options={}){
    const {total,done,prefix='',stale,clip,now,reconnecting}=options;
    work=key?[key]:options.working||[];
    if(work.length&&active)cancelQueue();
    const current=clip&&work.includes(clip.id)&&Object.hasOwn(stages,clip.stage);
    clipId=current?clip.id:'';
    const reviewing=current&&clip.stage==='review';
    stage.classList.toggle('review-batch',!!reviewing);
    reviewLabel=reviewing?(stale?'上次复核批次':'视频复核中'):'';
    detail.hidden=!current;
    stage.classList.toggle('video-step',!!current);
    if(!current)stage.classList.remove('clocked');
    const {waiting,pct,at}=current?drawVideo(clip,now):{};
    mode=options.mode;
    if(current){
      label=stages[clip.stage];
      mode=['speech','ambient'].includes(clip.stage)?'sound':'film';
    }
    if(reviewing){
      const taskKey=clip.task||options.requirement;
      const task=Object.hasOwn(videoTasks,taskKey)?videoTasks[taskKey]:'复核视频';
      label=(stale?'上次报告 · ':'正在')+task+' · 本批 '+work.length+' 条';
    }
    photo=null;
    let reported=options.photo;
    // Older progress files identify only the batch. Wait for the catalog
    // before treating an old batch as photos, especially on a fresh tab.
    if(!reported&&!key&&work.length&&work.every(id=>previous.get(id)?.video===false)){
      reported={focus:work.length<=2?work:[],step:work.length===2?'compare':'inspect'};
    }
    if(!current&&mode!=='hold'&&work.length&&reported){
      const {focus,step,criterion}=reported;
      if(Object.hasOwn(photoSteps,step)&&Array.isArray(focus)&&focus.length<=2&&
          new Set(focus).size===focus.length&&focus.every(id=>work.includes(id))){
        photo=reported;
        label=photoSteps[step]+(Object.hasOwn(criteria,criterion)?' · '+criteria[criterion]:'');
      }
    }
    phase=waiting||stale&&current&&!reviewing?'等待更新 · '+label:label;
    if(photo)phase+=' · 本批 '+work.length+' 张';
    const whyText=photo&&Object.hasOwn(stageWhy,photo.step)?stageWhy[photo.step]:
      options.requirement==='events'?'正在核对事件与日期/地点分界，避免活动被拆碎。':
      options.requirement==='finish'?'正在核对相似分组与相邻场景分界，确认无误后再开放编辑。':'';
    action.title=whyText;
    const failed=current&&clip.stage==='failed';
    if(waiting||failed||stale)mode='hold';
    stage.classList.toggle('awaiting',mode==='idle');
    if(mode==='hold'||mode==='idle'){cancelQueue();work=[]}
    stage.classList.toggle('holding',mode==='hold');
    stage.classList.toggle('working',mode!=='hold'&&mode!=='idle');
    pause.hidden=mode==='hold';
    art.classList.toggle('listening',mode==='sound');
    compact.textContent=pinText.textContent=waiting?'等待视频进度更新':phase+(pct?' · '+pct:'');
    headline.textContent=reconnecting?'正在重新连接':reviewing&&stale?'视频复核 · 暂无新结果':failed?'预览生成失败':waiting?'等待进度更新':mode==='hold'?(options.title||(stale?'等待进度更新':'进度已保留')):
      mode==='group'?label:options.title||(run?'正在整理你的回忆':'正在更新视频预览');
    const age=options.reportAge;
    lastReport.hidden=!Number.isFinite(age)||reviewing;
    lastReport.textContent=lastReport.hidden?'':'上次进度报告 · '+(age<60?age+' 秒':Math.floor(age/60)+' 分 '+age%60+' 秒')+'前';
    counter.textContent=pinCount.textContent=reconnecting?'上次进度已保留':total?prefix+' '+done+' / '+total+' 项':
      mode==='hold'||mode==='idle'?'':'正在读取';
    for(const bar of [meter,pinMeter]){
      if(total){bar.max=total;bar.value=done}
      else bar.removeAttribute('value');
    }
    inspect();
    if(!Number.isFinite(at))sample.remove();
    else if(!waiting)showSample(clip,at);
    return waiting||failed;
  }
  syncMotion();
  async function refresh(){
    if(fetching||(document.hidden&&version)||finish||!stage.isConnected)return;
    fetching=true;
    const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),6000);
    try{
      const query=new URLSearchParams({since:version});
      if(run)query.set('run',run);
      const response=await fetch(base+'event-activity?'+query,{cache:'no-store',signal:controller.signal});
      if(!response.ok)throw Error();
      const data=await response.json();
      status.textContent='只读预览 · 原件未移动';
      if(!finish&&stage.isConnected&&data.groups)draw(data);
    }catch{if(stage.isConnected)status.textContent='正在重新连接本机预览…'}
    finally{clearTimeout(timer);fetching=false}
  }
  async function complete(callback){
    // If publication and verification happen between two polls, capture the
    // final group assignment. Never hold the worker or dismiss an open viewer.
    if(run&&version&&!paused&&!document.hidden&&!modal.open&&mode!=='hold'){
      await Promise.race([refresh(),new Promise(resolve=>setTimeout(resolve,450))]);
      if(active&&!modal.open)await new Promise(resolve=>setTimeout(resolve,1200));
    }
    finish=callback;
    reduced.onchange=null;
    stage.classList.remove('working');
    stage.classList.add('holding');
    cancelQueue();observer.disconnect();pin.hidden=true;
    compact.textContent='准备完成';
    if(modal.open)hint.textContent='准备完成，关闭预览后继续筛选本组。';
    else callback('');
  }
  return {refresh,complete,progress};
};

// Both surfaces render the same exclusive intervals. Polling never writes timing.
window.curationTiming = (host, state, stale=false, quiet=false) => {
  const t=state.timing;
  if(!t || !t.totals || typeof t.active!=='string')return;
  const finished=state.status==='ready', rows=state.rows||{};
  const local={check:'检查文件',probe:'读取参数',scene:'检查镜头',frames:'提取画面',skim:'生成短预览',
    play:'生成播放副本',verify:'核验副本',reuse:'复用预览',display:'更新胶片',visual:'检查画面',
    moments:'寻找片段',compare:'比较候选',context:'收集线索',speech:'识别对白',ambient:'分析环境声',
    checked:'记录结果',failed:'检查异常'};
  const agent={inspect:'查看照片',scene:'核对场景',compare:'比较照片',
    video:'综合复核视频',visual:'初筛视频画面',selection:'复核精选片段',overview:'整理智能速览',
    frames:'核对视频画面',moments:'复核精彩片段',sound:'核对原声',takes:'比较复拍',confirm:'确认建议'};
  const phases=finished ? [
    ['读取素材',['scan','poster']],['准备预览',['prepare','preview']],['画面与声音线索',['sound']],
    ['等待领取任务',['waiting']],['无新报告',['unconfirmed']],['照片复核',['photos']],['视频复核',['videos']],
    ['等待复核报告',['review']],['整理事件',['events']],['核验结果',['checking']],
    ['暂停',['paused']],['等待处理',['blocked']],['未归类',['unknown']]
  ] : [
    ['读取素材',['scan','poster']],['准备预览与线索',['prepare','preview','sound']],
    ['等待领取任务',['waiting']],['无新报告',['unconfirmed']],['复核照片与视频',['photos','videos','review']],['整理事件',['events']],
    ['核验并开放编辑',['checking']],['暂停',['paused']],['等待处理',['blocked']],['未归类',['unknown']]
  ];
  const format=n=>{
    const secs=Math.floor(n);
    if(finished && n>0 && secs===0)return '<1 秒';
    if(finished && secs>=3600)return [Math.floor(secs/3600),Math.floor(secs/60)%60,secs%60]
      .map(v=>String(v).padStart(2,'0')).join(':');
    return [Math.floor(secs/60),secs%60].map(v=>String(v).padStart(2,'0')).join(':');
  };
  const values=new Map(Object.entries(t.totals).filter(([,v])=>Number.isFinite(v)&&v>=0));
  const lastContact=state.review_contact||state.claimed_at;
  const gap=!finished&&lastContact&&/^(photos|videos|events|review)\//.test(t.active)?
    Math.max(0,state.now-Math.max(t.since,lastContact+120)):0;
  if(gap)values.set('unconfirmed',(values.get('unconfirmed')||0)+gap);
  if(!finished && Number.isFinite(t.since))
    values.set(t.active,(values.get(t.active)||0)+Math.max(0,state.now-t.since-gap));
  const sum=entries=>entries.reduce((n,[,v])=>n+v,0);
  const total=sum([...values]);
  if(finished&&!total)return;
  // The owner is waiting inside a single preparation interval. Project
  // the current decoder action without attributing that interval to it.
  const joining=state.status==='preparing'&&state.pipeline;
  const liveKey=joining&&state.media_status?['sound','preview'].find(k=>rows[k]?.status==='running'):null;
  const display=joining?(liveKey||'prepare')+'/'+(state.clip?.stage||'general'):t.active;
  const [active]=display.split('/');
  const node=(parent,tag,name)=>{
    const child=document.createElement(tag);
    child.className=name;
    parent.append(child);
    return child;
  };
  const labels={scan:'检查素材',poster:'生成封面',prepare:'准备分析',preview:'视频预览',sound:state.audio?'画面与声音线索':'画面线索',
      unconfirmed:'无新报告',waiting:'等待领取任务',photos:'照片复核',videos:'视频复核',review:'等待复核报告',events:'整理事件',checking:'核验结果'};

  // The phase clock is authoritative. Each closed interval belongs to at most
  // one subject. Traverse backwards so revisits move to the front of the list.
  const subjectName=id=>{
    const [kind,n,round]=id.split(':');
    const name=kind==='video'?'第 '+n+' 条视频':'第 '+n+' 批照片';
    return round?name+' · 清单 '+round:name;
  };
  const validSubject=id=>typeof id==='string'&&/^(video|photos):[1-9]\d*(?::[1-9]\d*)?$/.test(id);
  const subject=!finished&&validSubject(t.item)?t.item:null;
  const intervals=Array.isArray(t.intervals)?t.intervals:[];
  const byItem=keys=>{
    const groups=new Map();
    for(let i=intervals.length-1;i>=0;i--){
      const pair=intervals[i];
      if(!Array.isArray(pair))continue;
      const [id,key,seconds]=pair;
      if(!validSubject(id)||typeof key!=='string'||!Number.isFinite(seconds)||seconds<=0)continue;
      if(keys&&!keys.includes(key.split('/')[0]))continue;
      if(!groups.has(id))groups.set(id,[]);
      groups.get(id).push([key,seconds]);
    }
    return groups;
  };
  const actionName=name=>{
    const [key,action]=name.split('/');
    const names=['photos','videos'].includes(key)?agent:local;
    return Object.hasOwn(names,action)?names[action]:labels[key]||'其他用时';
  };
  const itemTime=seconds=>seconds<1?'不足 1 秒':format(seconds);
  // Refreshes reuse disclosure nodes. A reload can re-open them in this tab.
  const remember=(details,key)=>{
    if(!state.run)return;
    const name='pc-history:'+state.run+':'+(finished?'report:':'live:')+key;
    try{
      const saved=sessionStorage.getItem(name);
      if(saved!==null){
        details.open=saved==='open';
        details.dataset.manual='yes';
      }
    }catch{}
    details.firstChild.addEventListener('click',()=>{
      const next=details.open?'closed':'open';
      try{sessionStorage.setItem(name,next)}catch{}
    });
  };
  const steps=(parent,entries,report=false)=>{
    for(const [key,seconds] of entries){
      const row=node(parent,'div','pc-operation');
      const phase=key.split('/')[0];
      const prefix=report?(['videos','photos'].includes(phase)?'复核 · ':'准备 · '):'';
      node(row,'span','').textContent=prefix+actionName(key);
      node(row,'span','').textContent=itemTime(seconds);
    }
  };
  const renderGroups=(parent,groups,scope)=>{
    // Avoid disturbing focus when a newer item arrives above an open one.
    const nodes=new Map(Array.from(parent.children,d=>[d.dataset.subject,d]));
    for(const [id,d] of nodes)if(!groups.has(id))d.remove();
    let cursor=parent.firstElementChild;
    for(const [id,records] of groups){
      let d=nodes.get(id);
      if(!d){
        d=node(parent,'details','pc-record');
        d.dataset.subject=id;
        const summary=node(d,'summary','');
        node(summary,'span','').textContent=subjectName(id);
        node(summary,'span','pc-time');
        node(d,'section','pc-operations');
        remember(d,scope+':'+id);
      }
      if(d!==cursor)parent.insertBefore(d,cursor);
      cursor=d.nextElementSibling;
      if(Number(d.dataset.count)===records.length)continue;
      d.dataset.count=records.length;
      d.firstChild.lastChild.textContent=itemTime(sum(records));
      d.lastChild.replaceChildren();
      // Long runs keep the individual action rows out of the collapsed DOM.
      d.ontoggle=()=>{
        if(!d.open||d.lastChild.childElementCount)return;
        const v=state.video_history?.[id];
        const review=records.filter(([key])=>key.startsWith('videos/'));
        if(!v||!review.length||Math.abs(sum(review)*1000-v.review_ms)>500){
          steps(d.lastChild,records,finished);
          return;
        }
        steps(d.lastChild,records.filter(([key])=>!key.startsWith('videos/')),finished);
        const metric=(label,value)=>{
          const line=node(d.lastChild,'div','pc-operation');
          node(line,'span','').textContent=label;
          node(line,'span','').textContent=value;
        };
        metric('复核 · 本地命令',itemTime(v.local_ms/1000));
        if(v.retry_wait_ms)metric('失败后至再次提交',itemTime(v.retry_wait_ms/1000));
        metric('复核 · 未归因时间',itemTime(v.unexplained_ms/1000));
        metric('提交次数',String(v.attempts));
        node(d.lastChild,'small','').textContent='未归因时间可能包含模型处理或等待，无法单独计量。';
      };
      d.ontoggle();
    }
  };
  host.classList.add('pc-times');
  const outer=host.firstElementChild||node(host,'details','pc-breakdown');
  if(!outer.firstElementChild){
    outer.open=!finished;
    const title=node(outer,'summary','');
    node(title,'strong','');
    node(title,'span','pc-time');
    remember(outer,'all');
    const help=node(outer,'details','pc-help');
    node(help,'summary','').textContent='如何计时？';
    node(help,'small','').textContent='总用时包含等待。领取任务后超过两分钟没有新报告，超出的时间单列为「无新报告」。复核用时可能包含等待，无法推断模型耗时。素材用时已计入阶段。';
  }
  outer.firstChild.firstChild.textContent=finished?'查看本轮用时报告':'整理进度';
  outer.firstChild.lastChild.textContent='已用 '+format(total);
  if(finished){
    const summary=outer.firstChild;
    summary.firstChild.textContent='本轮分析用时报告';
    summary.lastChild.textContent='总用时 '+format(total);
    const ranked=phases.map(([title,keys])=>({
      title, id:keys[0], seconds:sum([...values].filter(([k])=>keys.includes(k.split('/')[0])))
    })).filter(row=>row.seconds>0).sort((a,b)=>b.seconds-a.seconds);
    const top=ranked.find(row=>row.id!=='unknown');
    const note=summary.querySelector('.pc-longest')||node(summary,'span','pc-longest');
    summary.insertBefore(note,summary.querySelector('.pc-time'));
    note.textContent=top?'最长已知阶段 · '+top.title+' '+format(top.seconds)+'（'+(100*top.seconds/total).toFixed(1)+'%）':'';
    if(values.get('unknown')>=1)note.textContent+='　未归类 '+format(values.get('unknown'));
    if(!outer.dataset.explained)outer.querySelector('.pc-help small').textContent+=' 未归类表示缺少阶段记录。';
    const overlap=state.media_overlap;
    if(!outer.dataset.explained&&overlap?.seconds>0&&Number.isFinite(overlap.preview_s)&&Number.isFinite(overlap.sound_s)){
      outer.querySelector('.pc-help small').textContent+=' 同步准备视频预览 '+format(overlap.preview_s)+
        '，画面与声音线索 '+format(overlap.sound_s)+'。与复核重叠的时间只计一次。';
    }
    outer.dataset.explained='yes';
  }
  const help=outer.querySelector('.pc-help');
  if(finished && intervals.length && !outer.querySelector('.pc-report-items')){
    const groups=byItem();
    if(groups.size){
      const report=node(outer,'details','pc-report-items');
      node(report,'summary','').textContent='按视频和照片批次查看（'+groups.size+'）';
      remember(report,'items');
      renderGroups(node(report,'section','pc-records'),groups,'items');
      outer.insertBefore(report,help);
    }
  }
  for(const [title,keys] of phases){
    const current=!finished&&keys.includes(active), id=keys[0];
    const entries=[...values].filter(([k])=>keys.includes(k.split('/')[0]));
    const related=keys.map(k=>rows[k]).filter(Boolean);
    let item=outer.querySelector('.pc-'+id);
    // Once preparation ends the actual rows identify which planned phases apply.
    const planned=id==='checking'||(state.status==='preparing'&&['events','photos','prepare'].includes(id));
    if(!entries.length&&(finished||(!related.length&&!planned))){
      item?.remove();
      continue;
    }
    const pending=!entries.length&&!current&&!finished&&!related.some(r=>['error','limited','ready'].includes(r.status));
    if(pending){
      if(!item){
        item=node(outer,'div','pc-phase pc-future pc-'+id);
        outer.insertBefore(item,help);
        node(item,'span','pc-name').textContent=title;
        node(item,'span','pc-status').textContent='待开始';
      }
      continue;
    }
    if(item?.classList.contains('pc-future')){
      const replacement=document.createElement('details');
      replacement.className='pc-phase pc-'+id;
      item.replaceWith(replacement);
      item=replacement;
    }
    if(!item||!item.firstChild){
      if(!item){
        item=node(outer,'details','pc-phase pc-'+id);
        outer.insertBefore(item,help);
      }
      const heading=node(item,'summary','');
      node(heading,'span','pc-name').textContent=title;
      node(heading,'span','pc-status');
      node(heading,'span','pc-time');
      node(item,'div','pc-steps');
      remember(item,id);
      heading.onclick=()=>{item.dataset.manual='yes'};
    }
    if(!item.dataset.manual&&!item.contains(document.activeElement))item.open=current&&id!=='waiting';
    item.classList.toggle('pc-active',current);
    const done=finished||related.length&&related.every(r=>['ready','limited'].includes(r.status));
    const status=related.some(r=>r.status==='error')?'需要检查':current?
      (stale?'上次报告':quiet?(joining?'等待衔接':'等待复核'):id==='blocked'?'需要处理':id==='paused'?'已暂停':'进行中'):
      related.some(r=>r.status==='limited')?'部分完成':done||keys.length===1&&entries.length?'已结束':'待处理';
    const duration=sum(entries);
    const share=total?100*duration/total:0;
    if(finished)item.firstElementChild.style.setProperty('--share',share+'%');
    // Waiting may first appear after the planned review rows have rendered.
    const reviewRow=outer.querySelector('.pc-photos');
    if(id==='waiting' && reviewRow && item.nextElementSibling!==reviewRow)
      outer.insertBefore(item,reviewRow);
    item.classList.toggle('pc-wait',current&&(stale||id==='waiting'));
    item.querySelector('.pc-status').textContent=finished?(share>0&&share<0.1?'<0.1%':share.toFixed(1)+'%'):status;
    item.firstElementChild.lastChild.textContent=entries.length?format(duration):'—';
    const body=item.lastChild;
    const line=(parent,text,time,cls='')=>{
      const row=node(parent,'div',cls);
      node(row,'span','').textContent=text;
      node(row,'span','').textContent=format(time);
      if(finished){
        const bar=node(row,'meter','');
        bar.max=total||1;
        bar.value=time;
        bar.setAttribute('aria-label',text+'占总用时');
      }
    };
    if(finished){
      body.replaceChildren();
      for(const key of keys){
        const group=entries.filter(([name])=>name.split('/')[0]===key);
        if(!group.length)continue;
        if(group.length>1)line(body,labels[key]||title,sum(group),'pc-subtotal');
        for(const [name,time] of group)
          line(body,group.length>1&&name.endsWith('/general')?'其他用时':actionName(name),time);
      }
      for(const r of related)if(r.note)node(body,'small','').textContent=r.note;
      continue;
    }
    // Keep the disclosure in the DOM so focus and user choices survive each poll.
    if(!body.firstElementChild){
      node(body,'div','pc-now');
      node(body,'div','pc-recent');
      const own=node(body,'details','pc-own');
      node(own,'summary','');
      node(own,'section','pc-operations');
      const more=node(body,'details','pc-more');
      node(more,'summary','');
      node(more,'div','');
      remember(more,id+':history');
    }
    const [now,recent,,more]=body.children;
    now.hidden=!current;
    const grouped=id==='prepare'||id==='photos';
    const groups=grouped?byItem(keys):new Map();
    const focus=current&&grouped?subject:null;
    const past=groups.get(focus)||[];
    groups.delete(focus);
    const attributed=Boolean(focus||groups.size);
    if(current){
      const clip=state.clip, row=rows[active];
      const context=focus?subjectName(focus):
        clip?.stage==='review'&&clip.example?'本批 '+(state.working||[]).length+' 条':
        clip?.number&&['preview','sound','videos'].includes(active)?'第 '+clip.number+' 条视频':
        row?.total?row.done+' / '+row.total+' 项':'';
      if(!now.firstChild){
        node(now,'strong','');
        node(now,'span','');
      }
      now.classList.add('pc-active');
      const elapsed=Math.max(0,state.now-t.since-gap);
      const prefix=active==='waiting'?'':stale?'上次报告 · ':quiet?(joining?'等待衔接 · ':'等待复核 · '):'';
      now.firstChild.textContent=prefix+(focus?context+' · '+actionName(display):actionName(display)+(context?' · '+context:''));
      now.lastChild.textContent=joining?'本次准备 '+format(elapsed):
        focus?'这一步 '+format(elapsed)+'　'+(focus.startsWith('video:')?'本条 ':'本批 ')+format(sum(past)+elapsed):
        '本次 '+format(elapsed)+'　累计 '+format(values.get(t.active)||0);
    }
    recent.replaceChildren();
    const own=body.querySelector('.pc-own');
    own.hidden=past.length<=2;
    own.firstChild.textContent='其余步骤（'+Math.max(0,past.length-2)+'）';
    own.lastChild.replaceChildren();
    let count;
    if(attributed){
      steps(recent,past.slice(0,2));
      steps(own.lastChild,past.slice(2));
      count=groups.size;
      if(more.dataset.size!==String(intervals.length)||more.dataset.focus!==(focus||'')){
        renderGroups(more.lastChild,groups,id);
        more.dataset.size=intervals.length;
        more.dataset.focus=focus||'';
      }
    }else{
      // Legacy phase totals have no reliable per-item attribution.
      more.lastChild.replaceChildren();
      const order=Array.isArray(t.recent)?t.recent:[];
      const rank=name=>order.includes(name)?order.indexOf(name):Infinity;
      const history=entries.filter(([name,time])=>name!==t.active&&time>=1&&!name.endsWith('/failed'))
        .sort(([a],[b])=>rank(a)-rank(b));
      const limit=current?2:0;
      history.forEach(([name,time],i)=>line(i<limit?recent:more.lastChild,actionName(name),time));
      count=Math.max(0,history.length-limit);
    }
    more.hidden=!count;
    const noun=attributed?'历史记录':'历史步骤';
    more.ontoggle=()=>{
      const heading=more.open?'收起'+noun:'查看'+noun+'（'+count+'）';
      if(more.firstChild.textContent!==heading)more.firstChild.textContent=heading;
    };
    more.ontoggle();
    if(!entries.length)node(recent,'small','').textContent='暂无用时记录';
    for(const r of related)if(r.status==='limited'||r.status==='error')
      node(recent,'small','pc-alert').textContent=r.note||r.label+'需要检查';
    if(entries.some(([name])=>name.endsWith('/failed')))
      node(recent,'small','pc-alert').textContent='曾有视频处理失败，请核对结果';
  }
};
