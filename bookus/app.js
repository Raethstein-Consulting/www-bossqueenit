// Book Us organizer page. Plain JavaScript, no build step. Talks to /api/bookus/*.
(() => {
  const $ = (id) => document.getElementById(id);
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
  let me = null;
  let current = null; // the open group's detail

  const ERRORS = {
    notallowed: 'Book Us is in private preview, and that Google account is not on the list.',
    noscope: 'Google did not share your free/busy times. Sign in again and leave the calendar box ticked.',
    cancelled: 'Sign-in was cancelled.',
    expired: 'That sign-in took too long or was opened in another browser. Please try again.',
    google: 'Google sign-in failed. Please try again.',
    noemail: 'Google did not share a verified email address.',
    invite: 'That invite link is no longer valid.',
  };

  function banner(text, kind = 'error') {
    const b = $('banner');
    b.textContent = text;
    b.className = `banner ${kind}`;
    if (!text) b.className = 'banner hidden';
  }

  async function api(method, path, body) {
    const res = await fetch(`/api/bookus${path}`, {
      method,
      headers: { 'X-BookUs': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      me = null;
      show('v-signin');
    }
    if (!res.ok) throw new Error(data.error || 'Something went wrong.');
    return data;
  }

  function show(id) {
    for (const v of ['v-signin', 'v-list', 'v-form', 'v-group']) $(v).classList.toggle('hidden', v !== id);
    window.scrollTo(0, 0);
  }

  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v);
    }
    for (const k of kids) if (k) n.append(k);
    return n;
  };

  // ---------- formatting in the meeting's time zone ----------
  const fmt = (ms, tz, opts) => new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }).format(new Date(ms));
  const fmtTime = (ms, tz) => fmt(ms, tz, { hour: 'numeric', minute: '2-digit' });
  const fmtDay = (ms, tz) => fmt(ms, tz, { weekday: 'long', month: 'short', day: 'numeric' });

  function gcalLink(title, start, end, guests, note) {
    const f = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
    const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${f(start)}/${f(end)}`, details: note || 'Time found with Book Us.' });
    if (guests.length) q.set('add', guests.join(','));
    return `https://calendar.google.com/calendar/render?${q}`;
  }

  // ---------- routing ----------
  async function router() {
    banner('');
    if (!me?.signedIn) return show('v-signin');
    const h = location.hash.replace(/^#/, '') || '/';
    let m;
    try {
      if (h === '/new') return openForm(null);
      if ((m = h.match(/^\/g\/([\w-]+)\/edit$/))) return openForm(m[1]);
      if ((m = h.match(/^\/g\/([\w-]+)$/))) return openGroup(m[1]);
      return openList();
    } catch (err) {
      banner(err.message);
    }
  }

  async function openList() {
    show('v-list');
    $('cal-warn').classList.toggle('hidden', !!me.calendarConnected);
    const box = $('groups');
    box.textContent = 'Loading...';
    const { groups } = await api('GET', '/groups');
    box.textContent = '';
    if (!groups.length) box.append(el('p', { class: 'note', text: 'No meetings yet. Start with "New meeting".' }));
    for (const g of groups) {
      box.append(
        el('div', { class: 'card click', role: 'link', tabindex: '0', onclick: () => (location.hash = `#/g/${g.id}`), onkeydown: (e) => e.key === 'Enter' && (location.hash = `#/g/${g.id}`) },
          el('strong', { text: g.title }),
          el('div', { class: 'note', text: `${g.summary} · ${g.people} joined` })
        )
      );
    }
  }

  // ---------- form ----------
  function fillTz(selected) {
    const sel = $('f-tz');
    if (!sel.options.length) {
      const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [browserTz];
      const top = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu'];
      for (const z of [...new Set([browserTz, ...top, ...zones])]) sel.append(el('option', { value: z, text: z.replace(/_/g, ' ') }));
    }
    sel.value = selected;
  }

  function setDays(days) {
    for (const b of $('f-days').children) b.setAttribute('aria-pressed', String(days.includes(Number(b.dataset.d))));
  }
  function getDays() {
    return [...$('f-days').children].filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => Number(b.dataset.d));
  }

  function readForm() {
    return {
      title: $('f-title').value.trim(),
      note: $('f-note').value.trim(),
      constraints: {
        timeZone: $('f-tz').value,
        durationMin: Number($('f-dur').value),
        dateFrom: $('f-from').value,
        dateTo: $('f-to').value,
        days: getDays(),
        windowStart: $('f-start').value,
        windowEnd: $('f-end').value,
      },
    };
  }

  function writeConstraints(c) {
    const sel = $('f-dur');
    if (![...sel.options].some((o) => Number(o.value) === c.durationMin)) sel.append(el('option', { value: c.durationMin, text: `${c.durationMin} min` }));
    sel.value = String(c.durationMin);
    $('f-from').value = c.dateFrom;
    $('f-to').value = c.dateTo;
    setDays(c.days);
    $('f-start').value = c.windowStart;
    $('f-end').value = c.windowEnd;
    fillTz(c.timeZone);
  }

  let editing = null;
  async function openForm(id) {
    editing = id;
    $('form-err').textContent = '';
    $('ai-box').classList.toggle('hidden', !me.ai);
    $('ai-msg').textContent = 'Claude fills in the settings below. Check them before you save.';
    $('f-ai').value = '';
    if (id) {
      const d = await api('GET', `/groups/${id}`);
      $('form-title').textContent = 'Edit meeting';
      $('f-title').value = d.group.title;
      $('f-note').value = d.group.note || '';
      writeConstraints(d.group.constraints);
    } else {
      $('form-title').textContent = 'New meeting';
      $('f-title').value = '';
      $('f-note').value = '';
      writeConstraints({ ...me.defaults, timeZone: browserTz });
    }
    show('v-form');
    $('f-title').focus();
  }

  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('form-err').textContent = '';
    const body = readForm();
    if (!body.title) return ($('form-err').textContent = 'Give the meeting a name.');
    $('save').disabled = true;
    try {
      if (editing) {
        await api('PUT', `/groups/${editing}`, body);
        location.hash = `#/g/${editing}`;
      } else {
        const { id } = await api('POST', '/groups', body);
        location.hash = `#/g/${id}`;
      }
    } catch (err) {
      $('form-err').textContent = err.message;
    } finally {
      $('save').disabled = false;
    }
  });

  $('ai-go').addEventListener('click', async () => {
    const text = $('f-ai').value.trim();
    if (!text) return;
    $('ai-go').disabled = true;
    $('ai-msg').textContent = 'Thinking...';
    try {
      const r = await api('POST', '/parse', { text, current: readForm().constraints });
      writeConstraints(r.constraints);
      $('ai-msg').textContent = `${r.summary} Check the settings below, then save.`;
    } catch (err) {
      $('ai-msg').textContent = err.message;
    } finally {
      $('ai-go').disabled = false;
    }
  });

  for (let d = 0; d < 7; d++) {
    const i = (d + 1) % 7; // Monday first
    const b = el('button', { type: 'button', class: 'chip', 'aria-pressed': 'false', text: DAYS[i] });
    b.dataset.d = i;
    b.addEventListener('click', () => b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true')));
    $('f-days').append(b);
  }
  document.querySelectorAll('[data-days]').forEach((b) => b.addEventListener('click', () => setDays(b.dataset.days.split(',').map(Number))));

  // ---------- one group ----------
  async function openGroup(id) {
    const d = await api('GET', `/groups/${id}`);
    current = d;
    $('g-title').textContent = d.group.title;
    $('g-summary').textContent = `${d.group.summary} (${d.group.constraints.timeZone.replace(/_/g, ' ')})`;
    $('g-edit').href = `#/g/${id}/edit`;
    $('g-link').value = d.inviteUrl;
    $('results').textContent = '';
    renderPeople(d);
    show('v-group');
  }

  function renderPeople(d) {
    const ul = $('g-people');
    ul.textContent = '';
    ul.append(el('li', {}, el('span', { text: `${me.name || me.email} (you)` }), el('span', { class: `status ${me.calendarConnected ? 'ok' : 'reconnect'}`, text: me.calendarConnected ? 'Google calendar connected' : 'Not connected' })));
    if (!d.people.length) ul.append(el('li', {}, el('span', { class: 'note', text: 'Nobody has joined yet. Send the invite link.' })));
    for (const p of d.people) {
      const how = p.kind === 'google' ? 'Google calendar' : 'Calendar link';
      ul.append(
        el('li', {},
          el('span', {}, el('strong', { text: p.name }), p.email ? el('span', { class: 'note', text: ` ${p.email}` }) : null),
          el('span', {},
            el('span', { class: `status ${p.status}`, text: p.status === 'reconnect' ? `${how}: needs to reconnect` : `${how} connected` }),
            ' ',
            el('button', { type: 'button', class: 'link danger', text: 'Remove', onclick: () => removePerson(p) })
          )
        )
      );
    }
  }

  async function removePerson(p) {
    if (!confirm(`Remove ${p.name}? Their calendar access is deleted.`)) return;
    try {
      await api('DELETE', `/groups/${current.group.id}/people/${p.pid}`);
      openGroup(current.group.id);
    } catch (err) {
      banner(err.message);
    }
  }

  $('g-delete').addEventListener('click', async () => {
    if (!confirm('Delete this meeting group? Everyone\'s calendar access for it is deleted too.')) return;
    try {
      await api('DELETE', `/groups/${current.group.id}`);
      location.hash = '#/';
    } catch (err) {
      banner(err.message);
    }
  });

  async function copy(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      const old = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => (btn.textContent = old), 1500);
    } catch {
      prompt('Copy this:', text);
    }
  }
  $('copy-link').addEventListener('click', (e) => copy($('g-link').value, e.target));
  $('copy-msg').addEventListener('click', (e) => {
    const g = current.group;
    const msg = `Hi! I'm finding a time for "${g.title}" (${g.summary}). Could you share when you're busy using this link? It only shows busy times, never what your events are, and takes about a minute:\n${current.inviteUrl}\n\nThanks!\n${me.name || ''}`.trim();
    copy(msg, e.target);
  });

  $('find').addEventListener('click', async () => {
    const box = $('results');
    box.textContent = 'Checking calendars...';
    $('find').disabled = true;
    try {
      const r = await api('GET', `/groups/${current.group.id}/suggest`);
      renderResults(r);
    } catch (err) {
      box.textContent = '';
      banner(err.message);
    } finally {
      $('find').disabled = false;
    }
  });

  function renderResults(r) {
    const box = $('results');
    box.textContent = '';
    const tz = r.timeZone;
    if (!r.organizerConnected) box.append(el('div', { class: 'banner warn', text: "Your own calendar isn't connected, so these times don't check your schedule." }));
    if (r.unknown.length) {
      box.append(el('div', { class: 'banner warn', text: `Couldn't read ${r.unknown.map((u) => u.name).join(', ')}'s calendar${r.unknown.length > 1 ? 's' : ''}. They aren't counted below. Ask them to open the invite link again.` }));
    }
    box.append(el('p', { class: 'note', text: `Checked ${r.checked} calendar${r.checked === 1 ? '' : 's'}: ${r.people.filter((n, i) => !r.unknown.some((u) => u.name === n)).join(', ') || 'none'}. Times in ${tz.replace(/_/g, ' ')}.` }));

    const card = el('div', { class: 'card' });
    card.append(el('h3', { style: 'margin-top:0', text: r.perfect.length ? 'Everyone is free' : 'No time works for everyone' }));
    if (!r.perfect.length) card.append(el('p', { class: 'note', text: 'Try more days, a wider time window or a shorter meeting.' }));
    renderSlots(card, r.perfect, r, false);
    if (r.windows.length) {
      const byDay = new Map();
      for (const w of r.windows) {
        if (!byDay.has(w.date)) byDay.set(w.date, []);
        byDay.get(w.date).push(`${fmtTime(w.start, tz)} to ${fmtTime(w.end, tz)}`);
      }
      const det = el('details', { style: 'margin-top:14px' }, el('summary', { text: 'All open stretches' }));
      for (const [date, list] of byDay) det.append(el('div', { class: 'windows', text: `${fmtDay(Date.parse(`${date}T12:00:00Z`), 'UTC')}: ${list.join(', ')}` }));
      card.append(det);
    }
    box.append(card);

    if (r.partial.length) {
      const p = el('div', { class: 'card' });
      p.append(el('h3', { style: 'margin-top:0', text: 'Best times if someone can\'t make it' }));
      renderSlots(p, r.partial, r, true);
      box.append(p);
    }
  }

  function renderSlots(parent, slots, r, partial) {
    let day = null;
    let row = null;
    for (const s of slots) {
      if (s.date !== day) {
        day = s.date;
        parent.append(el('div', { class: 'day', text: fmtDay(s.start, r.timeZone) }));
        row = el('div', { class: 'slots' });
        parent.append(row);
      }
      row.append(
        el('div', { class: `slot${partial ? ' partial' : ''}` },
          el('strong', { text: `${fmtTime(s.start, r.timeZone)} to ${fmtTime(s.end, r.timeZone)}` }),
          partial ? el('small', { text: `${s.freeCount} of ${s.total} free. Busy: ${s.busy.join(', ')}` }) : null,
          el('a', { href: gcalLink(r.title, s.start, s.end, r.guests, current.group.note), target: '_blank', rel: 'noopener', text: 'Add to Google Calendar' })
        )
      );
    }
  }

  $('signout').addEventListener('click', async () => {
    await api('POST', '/logout').catch(() => {});
    location.href = '/bookus/';
  });

  // ---------- start ----------
  (async () => {
    const params = new URLSearchParams(location.search);
    const err = params.get('error');
    if (params.has('error') || params.has('signedin')) history.replaceState(null, '', `/bookus/${location.hash}`);
    try {
      me = await (await fetch('/api/bookus/me', { credentials: 'same-origin' })).json();
    } catch {
      me = { signedIn: false };
    }
    if (me.error) banner(me.error);
    if (me.signedIn) {
      $('who').classList.remove('hidden');
      $('who-name').textContent = me.email;
    }
    window.addEventListener('hashchange', router);
    await router();
    if (err) banner(ERRORS[err] || 'Something went wrong. Please try again.');
  })();
})();
