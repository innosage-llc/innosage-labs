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
  art.setAttribute('aria-hidden','true');
  art.innerHTML=`<svg class="ac-robot" viewBox="0 0 160 160" aria-hidden="true">
<ellipse cx="75" cy="146" rx="47" ry="6" fill="#c0d4c3"/>
<g class="ac-body"><path d="M70 43 Q72 18 52 18" stroke="#244135" stroke-width="5" fill="none"/><circle cx="51" cy="18" r="8" fill="#f18b40"/>
<rect x="39" y="92" width="64" height="49" rx="21" fill="#f39b50"/><path d="M38 110 Q18 119 25 129" fill="none" stroke="#fff9ea" stroke-width="15" stroke-linecap="round"/>
<rect x="14" y="34" width="115" height="78" rx="34" fill="#fff9eb" stroke="#d8dfd1" stroke-width="2"/>
<rect x="30" y="48" width="92" height="50" rx="24" fill="#18392e"/>
<g class="ac-eyes" fill="#d1faba"><rect x="63" y="62" width="10" height="21" rx="5"/><rect x="94" y="62" width="10" height="21" rx="5"/></g>
<path d="M59 122h23" stroke="#fff" stroke-width="5" stroke-linecap="round"/>
<g class="ac-lens"><path d="M102 124l21-28" stroke="#243c30" stroke-width="9" stroke-linecap="round"/><circle cx="132" cy="80" r="23" fill="#c8f4eb70" stroke="#365847" stroke-width="5"/><path d="M119 77q2-9 11-11" fill="none" stroke="white" stroke-width="4" stroke-linecap="round"/><circle cx="105" cy="121" r="11" fill="#fff9ea"/></g></g></svg>`;
  const print=el('div','ac-print'), message=el('div','ac-message','正在读取本机预览…');
  const wave=el('div','ac-wave');
  for(let i=0;i<9;i++)wave.append(el('i'));
  art.append(wave);
  const pause=el('button','ac-pause','暂停动效');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let paused=reduced.matches;
  const syncMotion=()=>{
    stage.classList.toggle('still',paused);
    pause.textContent=paused?'开启动效':'暂停动效';
    if(paused)stopFlight();
  };
  pause.onclick=()=>{paused=!paused;syncMotion()};
  const buddy=el('div','ac-buddy');
  art.append(print);
  buddy.append(art,message,pause);
  stage.append(buddy,panel);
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
  root.replaceChildren(stage,title,cards,modal);
  let version='', previous=new Map(), groups=[], selected='', finish=null, flight=[], fetching=false;
  function stopFlight(){
    flight.forEach(a=>a.cancel());flight=[];
  }
  syncMotion();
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
    if(finish)finish(selected);
    selected='';
  };
  let inspecting='', phase='';
  function inspect(){
    const item=previous.get(inspecting);
    if(!item?.poster)return;
    if(print.dataset.id===inspecting){
      message.textContent=phase+' · '+item.group;
      return;
    }
    print.dataset.id=inspecting;
    print.classList.remove('batch');
    print.classList.toggle('film',item.video);
    print.replaceChildren(thumbnail(item));
    message.textContent=phase+' · '+item.group;
  }
  function animate(item,card,n,label){
    stopFlight();
    print.dataset.id='';
    print.replaceChildren(thumbnail(item));
    print.classList.toggle('film',item.video);
    print.classList.toggle('batch',n>1);
    if(n>1)print.append(el('b','','×'+n));
    if(paused||document.hidden||modal.open||!print.animate)return;
    const a=print.getBoundingClientRect(), b=card.getBoundingClientRect();
    if(b.top<0||b.top>innerHeight||a.bottom<0)return;
    const x=b.left+b.width/2-a.left-a.width/2,y=b.top+66-a.top-a.height/2;
    const duration=n>3?480:640, delay=n>3?310:470;
    const copy=print.cloneNode(true);
    copy.setAttribute('aria-hidden','true');
    Object.assign(copy.style,{position:'fixed',left:a.left+'px',top:a.top+'px',width:a.width+'px',height:a.height+'px'});
    document.body.append(copy);
    const fly=copy.animate([{transform:'rotate(6deg)'},{transform:'translate('+x*.48+'px,'+(y*.3-42)+'px) rotate(-9deg) scale(.87)',offset:.5},
      {transform:'translate('+x+'px,'+y+'px) scale(.25)',opacity:0}],{duration,delay,easing:'cubic-bezier(.42,0,.24,1)',fill:'both'});
    fly.oncancel=()=>copy.remove();
    fly.onfinish=()=>{copy.remove();inspect()};
    const badge=el('b','ac-arrival',label==='已读取封面'?'+'+n:label==='视频预览就绪'?'可播放 +'+n:'✓ '+n);
    card.firstChild.append(badge);
    const pop=badge.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,offset:.22},{opacity:1,offset:.75},{opacity:0,transform:'translateY(-6px)'}],
      {duration:1000,delay:duration+delay-100,fill:'both'});
    pop.oncancel=pop.onfinish=()=>badge.remove();
    flight.push(fly,pop,card.animate([{boxShadow:'0 0 0 1px #45895c00'},{boxShadow:'0 0 0 5px #78a98299'},
      {boxShadow:'0 0 0 1px #45895c00'}],{duration:540,delay:duration+delay-120}));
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
      card.append(cover,details);
      card.onclick=()=>{
        stopFlight();strip.scrollLeft=0;
        show(g.items.find(i=>i.playable||(!i.video&&i.poster))||g.items[0]);
        modal.showModal();
      };
      nodes.push(card);
      const arrivals=[];
      for(const item of g.items){
        const old=previous.get(item.id);
        const label=item.playable&&!old?.playable?'视频预览就绪':
          item.reviewed&&!old?.reviewed?'已有筛选建议':
          data.curated&&(!old?.curated||old.group!==g.title)?'已归入':
          !old?.poster?'已读取封面':'';
        if(label&&item.poster&&!item.failed&&(version||run))arrivals.push({item,label});
        current.set(item.id,{...item,group:g.title,curated:data.curated});
      }
      if(arrivals.length){
        const last=arrivals.at(-1);
        changes.push({...last,n:arrivals.filter(a=>a.label===last.label).length,card,g});
      }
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
    if(changes.length){
      const {item,label,card,g,n}=changes.find(c=>c.card.getBoundingClientRect().top>=0&&c.card.getBoundingClientRect().bottom<=innerHeight)||changes[0];
      message.textContent=label+' · '+g.title;
      animate(item,card,n,label);
    }else if(!version||!groups.length){
      const sample=groups.flatMap(g=>g.items).find(i=>i.poster&&(!run?i.video:true))||groups.flatMap(g=>g.items).find(i=>i.poster);
      if(sample){print.replaceChildren(thumbnail(sample));print.classList.toggle('film',sample.video)}
      message.textContent=groups.length?'已有分组可先浏览':'读取到素材后将在这里显示';
    }
    version=data.version;previous=current;
    if(!changes.length)inspect();
  }
  function progress(key,label,sound=false){
    inspecting=key||'';
    phase=label;
    art.classList.toggle('listening',sound);
    compact.textContent=label;
    inspect();
  }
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
      if(!finish&&stage.isConnected&&data.groups)draw(data);
    }catch{message.textContent='正在重新连接本机预览…'}
    finally{clearTimeout(timer);fetching=false}
  }
  function complete(callback){
    finish=callback;
    stopFlight();
    compact.textContent='准备完成';
    if(modal.open)hint.textContent='准备完成，关闭预览后继续筛选本组。';
    else callback('');
  }
  return {refresh,complete,progress};
};
