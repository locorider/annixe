'use strict';

const mailView=(()=>{
  let preview;
  const clear=()=>{preview=undefined;};
  document.querySelector('#dialog').addEventListener('close',clear);

  function act(key) {
    if(!edits()||key!=='mailOpen')return;
    clear();
    modal('Import email',form('mailRead',
      `<p>Preview a saved email for <b>${esc(p.name)}</b>. You choose what to add to Documents.</p>
       <label class="drop">Email file (.eml)<input type="file" name="file" accept=".eml,message/rfc822" required></label>
       <small>One message up to 1 MiB. Use fictional records. The local reader opens no links or remote images.</small>
       <p class="mailProgress" role="status"></p>`,'Preview email'));
  }

  function messageFile(data){
    const metadata=Object.entries(data.headers).filter(([,value])=>value).map(([k,v])=>k+': '+v);
    metadata.push('Source email SHA-256: '+data.sha256);
    if(data.converted_html)metadata.push('Converted from HTML to plain text.');
    return new File([metadata.join('\n')+'\n\n'+data.body], 'Email '+data.sha256.slice(0,12)+'.txt',{type:'text/plain'});
  }

  function choice(value,name,size,hint,disabled=false) {
    return `<label class="mailChoice"><input type="checkbox" name="include" value="${value}" ${disabled?'disabled':''}>
      <span>${esc(name)}<small>${size.toLocaleString('en-GB')} bytes · ${esc(hint)}</small></span></label>`;
  }

  function review(data) {
    const message=data.body?messageFile(data):null;
    const details=Object.entries(data.headers).filter(([k,v])=>k!=='Subject'&&v)
      .map(([k,v])=>`<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
    const files=data.attachments.map((file,i)=>{
      const pdf=file.name.toLowerCase().endsWith('.pdf')&&!state.settings.pdf?.enabled;
      return choice(i,file.name,file.bytes,pdf?'PDF import is off on this server':'SHA-256 '+file.sha256.slice(0,12),pdf);
    }).join('');
    preview={pid:p.id,version:p.version,message,attachments:data.attachments};
    modal('Review email',form('mailImport',`<div class="mailReview">
      <section>
        <h3>${esc(data.headers.Subject||'No subject')}</h3>
        <dl>${details}</dl>
        <small>Sender and date come from the message. Verify them separately.</small>
        ${data.body?`<pre tabindex="0" aria-label="Email text">${esc(data.body)}</pre>`:'<p>No readable message text.</p>'}
        ${data.converted_html?'<small>Converted from HTML. Formatting and images are omitted.</small>':''}
      </section>
      <section>
        <h3>Add to ${esc(p.name)}</h3>
        <p>Only selected items enter the review queue. Anyone with full property access can read them.</p>
        ${message?choice('message','Message and headers',message.size,'Text copy with the email fingerprint'):''}
        ${files}
        ${data.skipped?`<p>${plural(data.skipped,'unsupported or extra part')} omitted.</p>`:''}
        <small>Keep the original email separately. Check attachments before use.</small>
        <p class="mailProgress" role="status"></p>
      </section>
    </div>`,'Import selected'),true);
    const f=dialog.querySelector('form');
    const update=()=>{
      const n=f.querySelectorAll('input:checked').length;
      f.querySelector('.primary').disabled=!n;
      f.querySelector('.mailProgress').textContent=n?plural(n,'item')+' selected':'Select the items to import.';
    };
    f.addEventListener('change',update);
    update();
    dialog.querySelector('h3').setAttribute('tabindex','-1');
    dialog.querySelector('h3').focus();
  }

  function decode(index){
    if(index==='message')return preview.message;
    const file=preview.attachments[Number(index)];
    const bytes=Uint8Array.from(atob(file.base64),c=>c.charCodeAt(0));
    return new File([bytes],file.name);
  }

  async function submitForm(key,id,data,f) {
    if(!edits())return;
    const progress=f.querySelector('.mailProgress');
    if(key==='mailRead'){
      if(!data.file?.size||data.file.size>1024*1024||!data.file.name.toLowerCase().endsWith('.eml'))
        throw Error('Choose one .eml message of up to 1 MiB.');
      progress.textContent='Reading the message locally…';
      try {
        const result=await api(p.id+'/mail',new FormData(f));
        if(session&&dialog.open)review(result);
      }finally{progress.textContent='';}
      return;
    }
    if(key!=='mailImport')return;
    if(!preview||p.id!==preview.pid||p.version!==preview.version)
      throw Error('This preview has expired. Open the email again.');
    const selected=new FormData(f).getAll('include');
    if(!selected.length)throw Error('Choose at least one item.');
    const files=selected.map(decode);
    clear();
    for(const el of f.querySelectorAll('input,button.primary'))el.disabled=true;
    const imported=[],errors=[];
    for(const [index,file] of files.entries()){
      const input=new FormData();
      input.append('file',file);
      progress.textContent=`Importing ${index+1} of ${files.length}…`;
      try{
        const result=await api(p.id+'/upload',input);
        imported.push(result.id);
        p.version++;
      }catch(err){
        if(!session)return;
        errors.push(file.name+' · '+err.message);
      }
    }
    progress.textContent=`Imported ${imported.length} of ${files.length}.`;
    tab='Documents';
    filter='To review';
    await refresh();
    if(!session)return;
    if(errors.length){
      modal('Email import results',`<p>${esc(progress.textContent)} Check Documents before trying again.</p>
        ${errors.map(error=>`<p>${esc(error)}</p>`).join('')}
        <footer>${btn('close','Back to documents')}</footer>`);
      return;
    }
    dialog.close();
    await showDoc(imported[0]);
  }

  return {act,clear,submitForm};
})();
