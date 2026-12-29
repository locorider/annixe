'use strict';

const auditView = (() => {
  let current;

  function clear() {
    current = undefined;
  }

  function path(query, before, exporting, limit) {
    const params = new URLSearchParams({limit:String(limit)});
    if (query.through) params.set('through', query.through);
    if (query.actor) params.set('actor', query.actor);
    if (before) params.set('before', before);
    if (query.mode !== 'all') params.set('changed', String(query.mode === 'changes'));
    if (exporting) params.set('export', 'true');
    return 'audit?' + params.toString();
  }

  function record(event) {
    const {seq, action, actor_id:actor, at, changed, request_id:request, event_id:id, object_id:object, version} = event;
    return `<details class="auditEvent">
      <summary>
        <span class="auditTitle">${esc(action)}<small><time datetime="${esc(at)}">${esc(at.slice(0,19).replace('T',' '))}</time> · #${esc(seq)}</small></span>
        <span class="auditPerson">Actor ${esc(actor.slice(0,8))}<small>${version === null ? 'No revision' : 'Revision ' + esc(version)}</small></span>
        ${tag(changed ? 'Change' : 'Access', changed ? 'blue' : '')}${icon('down')}
      </summary>
      <dl>
        <dt>Actor ID</dt><dd>${esc(actor)}</dd>
        <dt>Request ID</dt><dd>${esc(request)}</dd>
        <dt>Event ID</dt><dd>${esc(id)}</dd>
        <dt>Recorded</dt><dd>${esc(at)}</dd>
        ${object === null ? '' : '<dt>Object ID</dt><dd>' + esc(object) + '</dd>'}
      </dl>
      ${current.actor ? '' : btn('auditActor:' + actor, 'Show this actor’s events', 'people', 'plain')}
    </details>`;
  }

  function render(focus) {
    const {events, mode, actor, cursors, next_before:next, through} = current;
    const tabs = [['all','All events'],['changes','Changes'],['access','Access']].map(([key,title]) =>
      `<button type="button" class="${key === mode ? 'chosen' : ''}" aria-pressed="${key === mode}" data-action="auditMode:${key}">${title}</button>`
    ).join('');
    const multiple = next || cursors.length > 1;
    modal('Audit trail',`
      <section class="audit">
        <p>${esc(p.name)} · Newest first in UTC. Actor IDs are pseudonyms. Opening and exporting this trail also records access.</p>
        <div class="auditTools">
          <div class="switch" role="group" aria-label="Event type">${tabs}</div>
          ${btn('auditRefresh','Refresh','clock')}
        </div>
        ${actor ? `<div class="auditActor"><span>Actor ${esc(actor)}</span>${btn('auditEveryone','All actors','close','plain')}</div>` : ''}
        <div class="auditList">${events.map(record).join('') || empty('No events match these filters.')}</div>
        <div class="auditTools">
          <small role="status">Page ${cursors.length} · ${plural(events.length, 'event')} · Through #${esc(through)}</small>
          <div class="flex">
            ${cursors.length > 1 ? btn('auditNewer','Newer') : ''}
            ${next ? btn('auditOlder','Older') : ''}
          </div>
        </div>
        ${events.length ? `<div class="auditExport">
          ${multiple ? btn('auditPage','Download page') : ''}
          ${btn('auditExport','Download JSON','export','primary')}
        </div>
        <small class="auditNote">JSON includes every matching event in this snapshot, up to 20,000 per file.</small>` : ''}
      </section>`,true);
    const target = Array.from(dialog.querySelectorAll('[data-action]')).find(b => b.dataset.action === focus);
    (target || dialog.querySelector('[aria-pressed="true"]')).focus({preventScroll:true});
  }

  async function load(query, focus) {
    const result = await api(p.id + '/' + path(query, query.cursors.at(-1), false, 20));
    current = {...query, ...result};
    render(focus);
  }

  async function exportTrail() {
    const snapshot = current;
    const property = p.id;
    const events = [];
    let before;
    do {
      const data = await api(property + '/' + path(snapshot, before, true, 500));
      if (current !== snapshot || !dialog.open) return;
      if (data.through !== snapshot.through || data.property_id !== property) {
        throw Error('The audit trail changed. Refresh it and try again.');
      }
      events.push(...data.events);
      before = data.next_before;
      if (before && events.length >= 20000) {
        throw Error('Over 20,000 matches. Filter by actor or event type, or download individual pages.');
      }
    } while (before);
    const body = {property_id:property, through:snapshot.through, changed:snapshot.changed,
      actor:snapshot.actor, events, next_before:null};
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([JSON.stringify(body)], {type:'application/json'}));
    downloads.add(url);
    link.href = url;
    link.download = `annixe-${property}-audit-${snapshot.through}.json`;
    link.click();
    setTimeout(() => { URL.revokeObjectURL(url); downloads.delete(url); }, 5000);
  }

  async function act(key, value) {
    if (!owns()) return;
    if (key === 'auditOpen') return load({mode:'all', cursors:[null]});
    if (!current) return;
    const first = {...current, cursors:[null]};
    switch (key) {
      case 'auditRefresh': return load({...first, through:null}, key);
      case 'auditMode': return load({...first, mode:value}, 'auditMode:' + value);
      case 'auditActor': return load({...first, actor:value}, 'auditEveryone');
      case 'auditEveryone': return load({...first, actor:null});
      case 'auditOlder':
        if (current.next_before) return load({...current, cursors:[...current.cursors, current.next_before]}, key);
        break;
      case 'auditNewer':
        if (current.cursors.length > 1) return load({...current, cursors:current.cursors.slice(0,-1)}, key);
        break;
      case 'auditPage':
        return download(path(current, current.cursors.at(-1), true, 20),
          `annixe-${p.id}-audit-${current.through}-page-${current.cursors.length}.json`);
      case 'auditExport': return exportTrail();
    }
  }

  return {act, clear};
})();
