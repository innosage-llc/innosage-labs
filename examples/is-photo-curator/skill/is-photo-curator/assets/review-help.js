// Shared by the progress page, both desks, separate review and the library.
addEventListener('DOMContentLoaded', () => {
  const header = document.querySelector('body > header');
  if (!header) return;
  const css = document.createElement('style');
  css.textContent = `
    body > header:has(#rh-open){flex-wrap:wrap}
    #rh-open{order:2;padding:7px 11px;font-size:14px;line-height:1.4;min-height:34px;
      background:white;color:#215638;border:1px solid #cfdfd3;border-radius:8px;cursor:pointer}
    body > header:not(:has(nav,.mixed-links)) #rh-open{margin-left:auto}
    #rh{position:fixed;inset:0 0 0 auto;margin:0;padding:0;border:0;border-radius:0;
      width:min(455px,100vw);max-width:100vw;height:100%;max-height:100%;overflow:auto;
      background:white;color:#203929;box-shadow:-10px 0 40px #15291a15;overscroll-behavior:contain;
      text-align:left;line-height:1.6;font-size:15px}
    #rh::backdrop{background:#102b2040}
    #rh .rh-head{position:sticky;top:0;background:white;display:flex;gap:6px;align-items:center;
      border-bottom:1px solid #e4ece5;padding:15px 20px;z-index:1}
    #rh h2{margin:0 auto 0 0;font-size:21px;letter-spacing:0}
    #rh h3{margin:12px 0 6px;font-size:17px}
    #rh button{cursor:pointer;max-width:100%;white-space:normal;font:inherit;font-weight:550;
      background:transparent;border:0;border-radius:8px;padding:7px 10px;color:#21613f}
    #rh button:disabled{opacity:.6;cursor:wait}
    #rh .rh-primary{background:#205f3f;color:white;padding:9px 16px}
    #rh .rh-action{border:1px solid #ccded2;text-align:left;margin:3px 6px 4px 0}
    #rh .rh-confirm{color:white;background:#8e431d}
    #rh button:hover,#rh-open:hover{background:#e7f2eb;color:#123b25}
    #rh :focus-visible,#rh-open:focus-visible{outline:3px solid #c87833;outline-offset:2px}
    #rh .rh-body{padding:0 24px 36px}
    #rh .rh-now{padding:18px 24px;background:#eff6f0}
    #rh .rh-now strong{display:block;font-size:18px}
    #rh p{margin:5px 0 12px;color:#456150;font-size:15px}
    #rh .rh-row{border-bottom:1px solid #e1eae3}
    #rh .rh-row>button{display:flex;justify-content:space-between;align-items:center;text-align:left;
      width:100%;gap:10px;border-radius:0;color:#1f392b;font-size:16px;padding:14px 0}
    #rh .rh-row>button::after{content:'+';color:#54715d;font-size:19px;font-weight:400}
    #rh .rh-row>button[aria-expanded=true]::after{content:'−'}
    #rh .rh-row>div{padding:0 0 15px 14px;border-left:2px solid #b7d6bf;margin-bottom:12px}
    #rh .rh-note{color:#854014;margin:0;padding:10px 24px;background:#fff6ed}
    #rh .rh-note:empty{display:none}
    #rh .rh-small{font-size:13px;color:#537161;margin-top:16px}
    #rh textarea{width:100%;height:130px;font:inherit}
    @media(max-width:420px){#rh .rh-head{padding:12px}#rh .rh-body{padding:0 16px 25px}}
  `;
  document.head.append(css);
  const el = (tag, text='', cls='') => {
    const n = document.createElement(tag);
    n.className=cls; n.textContent=text;
    return n;
  };
  function button(text, click, cls=''){
    const b=el('button',text,cls);
    b.type='button'; b.onclick=click;
    return b;
  }
  let en=false, current, timer, preview, busy=false, topic='', generation=0;
  try{en=sessionStorage.getItem('pc-help-lang')==='en'}catch{}
  const t=(zh,english)=>en?english:zh;
  const dialog=el('dialog'), top=el('div','','rh-head'), now=el('div','','rh-now');
  const note=el('p','','rh-note'), body=el('div','','rh-body');
  dialog.id='rh'; dialog.setAttribute('aria-labelledby','rh-title');
  note.setAttribute('role','status');
  dialog.append(top,now,note,body);
  const open=button(t('帮助','Help'),()=>{
    dialog.showModal();
    current=null; topic=''; preview=null; note.textContent='';
    render();
    refresh();
    timer=setInterval(refresh,3000);
  });
  open.id='rh-open'; open.setAttribute('aria-haspopup','dialog');
  header.insertBefore(open,header.querySelector(':scope > .fb-toolbar'));
  document.body.append(dialog);
  dialog.onclose=()=>{ clearInterval(timer); generation++; open.focus() };
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  const params=new URLSearchParams(location.search);
  const desk=()=>current?.desk || (params.has('events')?'events':params.has('video')?'split':'classic');
  const mode=()=>({classic:t('经典版','Classic'),events:t('事件整理 Beta','Event Review Beta'),split:t('分别筛选','Separate review')})[desk()];
  const labels={
    preparing:['准备素材','Preparing media'],review:['AI 复核','AI review'],checking:['核验结果','Checking results'],
    paused:['分析已暂停','Analysis paused'],pausing:['已请求暂停','Pause requested'],ready:['分析已完成','Analysis complete'],
    idle:['查看工作台','Browsing'],filed:['有整理记录','Filing record found'],blocked:['分析受阻','Analysis blocked'],
    recovery:['请先检查整理记录','Check filing status'],interrupted:['重置中断','Reset interrupted']
  };
  const steps={scan:['读取素材','Reading'],poster:['生成封面','Posters'],preview:['播放预览','Previews'],
    sound:['原声线索','Audio'],photos:['照片','Photos'],videos:['视频','Videos'],events:['事件分组','Events']};
  const actions={
    recommendations:['恢复 AI 推荐','Use AI photo picks'],reassess:['重新进行 AI 分析','Reassess with AI'],
    fresh:['恢复初始工作状态','Start a clean round'],undo:['恢复上次快照','Restore previous snapshot'],
    recover:['恢复重置前的记录','Recover interrupted reset']
  };
  const copy=(label,message)=>button(label,async e=>{
    const b=e.currentTarget;
    try {
      await navigator.clipboard.writeText('$is-photo-curator '+message);
      b.textContent=t('已复制，请粘贴到 Codex','Copied. Paste in Codex');
      window.pcDiagnostics.record('copied');
    } catch {
      const field=el('textarea');
      field.readOnly=true; field.value='$is-photo-curator '+message;
      b.replaceWith(field); field.focus(); field.select();
    }
  },'rh-action');
  function promptFor(target=desk()){
    const command={classic:'1',events:'2',split:t('照片与视频分别筛选','review photos and videos separately')}[target];
    const audio=current.audio===false?t('仅看画面，保持关闭原声分析。',' Preserve visual-only mode.'):'';
    const review=current.independent_review?t('本轮已确认重评。可复用预览与抽帧，待办批次须重新查看证据、独立判断，不可沿用上轮判断文件。',
      ' Reassessment confirmed. Reuse previews and frames. Reinspect pending batches independently. Never reuse prior decision files.'):'';
    return command+t('，请核对当前文件夹的整理状态和工作台，按已授权范围开始或继续。保留选择与有效缓存，逐批处理到核验通过。不要重置、移动原件或启动重复任务。',
      ' Check this folder and desk. Start or resume within the authorized scope. Keep choices and valid caches. Follow each batch through final verification. Do not reset, move originals or start duplicate work.')+audio+review;
  }
  async function api(payload){
    const res=await fetch(location.pathname+'review-help',payload?
      {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{cache:'no-store'});
    const data=await res.json();
    if(!res.ok)throw Error(data.error||'changed');
    return data;
  }
  async function refresh(){
    if(busy||preview)return;
    const id=++generation;
    try{
      const next=await api();
      if(id!==generation||!dialog.open)return;
      const changed=!current||['run','phase','can_reset','can_undo','filed'].some(k=>current[k]!==next[k]);
      current=next;
      if(changed)render(); else statusLine();
    } catch {
      if(id!==generation)return;
      current=null;
      render();
    }
  }
  async function act(payload){
    if(busy)return;
    generation++;
    busy=true; note.textContent='';
    const submit=dialog.querySelector(':focus');
    if(submit)submit.disabled=true;
    try{
      const result=await api(payload);
      if(payload.op==='preview')preview={...result,action:payload.action};
      else {
        preview=null; current=result; topic='resume';
        if(payload.op==='confirm'){
          const query=result.desk==='events'&&result.phase==='paused'?
            '?curating='+encodeURIComponent(result.run):location.search;
          history.replaceState(null,'',location.pathname+query+'#review-help');
          location.reload();
          return;
        }
      }
      render();
      body.querySelector('button')?.focus();
    } catch(err){
      preview=null; current=null;
      note.textContent=err.message==='unfinished'?t('请先完成照片分析。','Finish photo analysis first.'):
        t('操作未确认。请检查文件、进度和其他窗口，重新查看当前状态。','Action unconfirmed. Check files, progress and other tabs, then review the current state.');
      render();
    } finally { busy=false }
  }
  function statusLine(){
    const s=current;
    if(!s){
      now.replaceChildren(el('strong',t('正在核对工作台','Checking the desk')),
        el('p',t('若连接中断，请回 Codex 查看任务，勿重复启动。','If disconnected, check Codex before starting again.')));
      return;
    }
    const count=steps[s.step]&&s.total?t(...steps[s.step])+' '+s.done+' / '+s.total:'';
    const age=s.age!=null&&s.phase==='review'?t('距上次报告 '+s.age+' 秒','Last report '+s.age+' s ago'):'';
    const safety=s.filed||s.phase==='recovery'?t('请核对原件位置','Check original locations'):t('分析不会移动原件','Analysis leaves originals in place');
    const title=[mode(),t(...(labels[s.phase]||labels.idle))].join(' · ');
    const hint=[count,age,safety].filter(Boolean).join(' · ');
    if(!now.firstChild)now.append(el('strong'),el('p'));
    now.firstChild.textContent=title; now.children[1].textContent=hint;
  }
  function render(){
    const title=el('h2',t('选片帮助','Review help')); title.id='rh-title';
    top.replaceChildren(title,button(t('English','中文'),()=>{en=!en;try{sessionStorage.setItem('pc-help-lang',en?'en':'zh')}catch{}open.textContent=t('帮助','Help');render()}),
      button(t('关闭','Close'),()=>dialog.close()));
    now.replaceChildren(); body.replaceChildren();
    statusLine();
    if(!current){
      body.append(button(t('重新连接','Reconnect'),refresh,'rh-action'),
        copy(t('复制诊断指令','Copy diagnostic prompt'),t('导出选片诊断','export diagnostics')));
      return;
    }
    const s=current;
    const ask=action=>button(t(...actions[action]),()=>act({op:'preview',action}),'rh-action');
    if(preview){
      const {action,photos,videos,choices,protected:held,token}=preview;
      const impact={
        recommendations:['用已有推荐替换照片勾选和暂留，并重新确认事件。不会重新分析。','Replace photo picks and holds with existing recommendations. Reconfirm events. No new analysis.'],
        reassess:['重做照片、视频建议和事件分组。保留手动选择、已采纳的反馈和受保护的剪辑。','Renew photo, video and event advice. Keep manual choices, accepted feedback and protected edits.'],
        fresh:['清空本轮勾选、暂留、剪辑选择、反馈和事件完成状态。旧记录存入快照。','Clear current picks, holds, clip edits, feedback and event completion. Save the previous record.'],
        undo:['用上次快照替换当前工作记录，之后重新核验。','Replace current review records with the last snapshot, then verify again.'],
        recover:['恢复中断前的工作记录。','Restore review records from before the interruption.']
      };
      body.append(el('h3',t(...actions[action])),el('p',t(...impact[action])));
      if(photos!=null)body.append(el('p',t(photos+' 张照片 · '+choices+' 张手动选择或暂留 · '+videos+' 条视频 · '+held+' 条受保护',
        photos+' photos · '+choices+' manual picks or holds · '+videos+' videos · '+held+' protected')));
      body.append(el('p',t('原件、导出文件和有效预览保留。仅保留最近一次操作前的快照。','Originals, exports and valid previews stay. Only the latest pre-change snapshot is available.')),
        button(t('取消','Cancel'),()=>{preview=null;render();refresh()},'rh-action'),
        button(t('确认','Confirm'),()=>act({op:'confirm',action,token,desk:desk()}),'rh-confirm'));
      return;
    }
    if(s.phase==='interrupted'){body.append(ask('recover'));return}
    const paragraph=(zh,english)=>el('p',t(zh,english));
    const locked=s.filed||s.phase==='recovery'||s.standalone;
    const pause=()=>button(t('暂停分析','Pause analysis'),()=>act({op:'pause',run:s.run}),'rh-primary');
    const copyResume=()=>copy(t('复制继续指令','Copy resume prompt'),promptFor());
    if(s.can_pause)now.append(pause());
    if(s.phase==='paused'&&!locked)now.append(copyResume());
    if(s.phase==='pausing')now.append(paragraph('等当前操作安全结束。看到「分析已暂停」再换模型。','Wait for the current operation to finish safely. Switch models after “Analysis paused”.'));
    if(locked){
      now.append(paragraph(s.standalone?'请回独立视频页处理当前记录。':'先回照片页检查整理记录。如已归档，点击「一键还原」，等待核验通过后再重试。',
        s.standalone?'Return to standalone video review.':'Check filing on the photo desk. If filed, use 一键还原 and wait for verification before retrying.'));
      const link=el('a',t('查看整理记录','Check filing')); link.href=s.standalone?'?next=1&video=1':'?next=1';now.append(link);
    }
    function row(id,zh,english,...children){
      const group=el('div','','rh-row'), panel=el('div');
      panel.id='rh-'+id; panel.append(...children);
      const b=button(t(zh,english),()=>{
        topic=topic===id?'':id;
        for(const item of body.querySelectorAll('.rh-row')){
          const show=item.lastChild.id==='rh-'+topic;
          item.firstChild.setAttribute('aria-expanded',String(show));
          item.lastChild.hidden=!show;
        }
        b.scrollIntoView({block:'nearest'});
      });
      b.setAttribute('aria-label',t(zh,english));
      b.setAttribute('aria-controls',panel.id);
      b.setAttribute('aria-expanded',String(topic===id)); panel.hidden=topic!==id;
      group.append(b,panel);body.append(group);
    }
    const wait=()=>paragraph('先暂停分析，等状态变为「分析已暂停」。','Pause analysis and wait for confirmation.');
    const active=s.can_pause||s.phase==='pausing';
    row('pause','怎样暂停分析？','How do I pause?',
      paragraph('分析中点上方「暂停分析」，等当前操作保存。暂停动效或关闭网页都不会暂停分析。','During analysis choose Pause analysis and wait for a checkpoint. Pausing animation or closing the tab does not pause analysis.'),
      paragraph('网页不能停止 Codex 正在生成的回复。需要立即停止时，请在 Codex 中点停止。','This page cannot interrupt a Codex response. For an immediate stop, use Stop in Codex.'));
    row('resume','进度没变，怎样继续？','How do I resume?',
      paragraph('先看 Codex 对话。仍在运行就等下一批报告。若已停止，把继续指令粘贴到同一文件夹的对话中。','Check Codex first. If running, wait for the next report. If stopped, paste the resume prompt in a chat for this folder.'),
      paragraph('继续会复用有效进度，直到核验通过。','Resume reuses valid work through final verification.'),
      ...(!locked&&s.phase!=='pausing'&&s.phase!=='paused'?[copyResume()]:[]));
    row('model','想换个模型再试？','Try another model',
      ...(active?[wait()]:[]),
      paragraph('在 Codex 里切换模型。只做剩余任务，复制继续指令即可。想比较新建议，先在「重新开始」选「重新进行 AI 分析」，再复制继续指令。','Switch models in Codex. Resume to finish pending work. For new advice, choose Start over, then Reassess with AI before resuming.'),
      ...(!locked&&!active&&s.phase!=='paused'?[copyResume()]:[]));
    row('reset','重新开始或撤销重置','Start over or undo',
      paragraph('恢复推荐只替换照片勾选。重评保留手动选择。从头开始会清空本轮选择。','Use AI picks to replace photo choices, reassess to keep manual choices, or start clean to clear them.'),
      ...(s.can_reset?[...(s.recommended?['recommendations']:[]),'reassess','fresh',...(s.can_undo?['undo']:[])].map(ask):active?[wait()]:
        [paragraph('请先核对当前工作台状态。','Check the desk status first.')]));
    row('switch','切换经典版和事件整理','Switch desks',
      paragraph('经典版只筛照片。事件整理按日期一起筛照片和视频。切换后保留兼容的建议和选择。','Classic reviews photos. Event Review groups photos and videos by date. Compatible advice and choices stay.'),
      ...(active?[wait()]:locked?[]:['classic','events'].filter(k=>k!==desk()).map(k=>copy(k==='classic'?t('复制经典版指令','Copy Classic prompt'):t('复制事件整理指令','Copy Event prompt'),promptFor(k)))));
    row('files','原件在哪里？如何还原？','Where are my originals?',
      paragraph('分析和完成事件都不移动原件。确认整理后，事件版按保留、待删除、截图、录屏归档。待删除不会自动清空。','Analysis and event completion leave originals in place. Confirm filing to sort into Keep, Pending deletion, Screenshots and Recordings. No automatic deletion.'),
      paragraph('在照片页点「一键还原」恢复位置。已导出的副本仍会保留。','Use 一键还原 on the photo desk to restore locations. Exported copies stay.'),
      paragraph('预览在本机生成。AI 复核时，模型服务可能处理提供给它的画面和文字。','Previews are local. The model service may process images and text shared for AI review.'));
    row('diagnose','遇到问题，怎样提供诊断？','Troubleshoot a problem',
      paragraph('下载后先检查，再自行附到 Codex。诊断包包含阶段、计时和错误类别，不含原件、文件路径或聊天记录。','Inspect the download before attaching it to Codex. It includes stages, times and error categories, excluding media, paths and chats.'),
      button(t('导出诊断包','Export diagnostics'),()=>window.pcDiagnostics.download(),'rh-action'),
      copy(t('复制排查指令','Copy troubleshooting prompt'),t('请检查附上的选片诊断包，说明停在哪一步和安全的继续办法。不要改动文件。','Inspect the attached diagnostics. Explain where progress stopped and how to resume safely. Do not change files.')));
    body.append(el('p',t('本轮版本 ','Run version ')+(s.revision||t('未知，在 Codex 输入 $is-photo-curator 5 查询安装版本','unknown. Check the installation with $is-photo-curator 5')),'rh-small'));
  }
  if(location.hash==='#review-help'){
    history.replaceState(null,'',location.pathname+location.search);
    open.click();
  }
});
