// No URL, stack, raw error, selection, media ID or text is recorded.
(() => {
  const key='pc-diagnostic-events';
  let records=[];
  try {
    const stored=JSON.parse(sessionStorage.getItem(key));
    if(Array.isArray(stored))records=stored.slice(-63);
  }catch{}
  function record(event){
    if(records.at(-1)?.event===event)return;
    records.push({event,at:Date.now()});
    records=records.slice(-64);
    try{sessionStorage.setItem(key,JSON.stringify(records))}catch{}
  }
  record('opened');
  addEventListener('error',()=>record('script_error'));
  addEventListener('unhandledrejection',()=>record('promise_error'));
  async function download(){
    record('download');
    const browser=navigator.userAgent.match(/(?:Edg|Firefox|Chrome|Version)\/\d+/)?.[0]
      ?.replace('Edg/','Edge/').replace('Version/','Safari/');
    const events=records.map(r=>({event:r?.event,age_s:Math.floor((Date.now()-r?.at)/1000)}));
    const response=await fetch(location.pathname+'diagnostics',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({events,browser})
    });
    if(!response.ok)throw Error();
    const a=document.createElement('a');
    a.href=URL.createObjectURL(await response.blob());
    a.download='Photo-Curator-Diagnostics-'+Date.now()+'.zip';
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  window.pcDiagnostics={record,download:async()=>{
    try{await download()}
    catch{alert('暂时无法导出。请在原文件夹的 Codex 对话中说「导出选片诊断」。')}
  }};
})();
