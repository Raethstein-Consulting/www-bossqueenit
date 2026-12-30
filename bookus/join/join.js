// Book Us invite page: someone opens the organizer's link and shares their free/busy.
(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const g = params.get('g') || '';
  const k = params.get('k') || '';
  const memKey = `bookus:${g}`;

  const ERRORS = {
    cancelled: 'Connecting was cancelled. You can try again.',
    noscope: 'Google did not share your free/busy times. Please try again and leave the free/busy box ticked.',
    google: 'Google sign-in failed. Please try again.',
    expired: 'That took too long or was opened in another browser. Please try again.',
    noemail: 'Google did not share a verified email address.',
    full: 'This group is full. Please let the organizer know.',
  };

  function banner(text, kind = 'error') {
    const b = $('banner');
    b.textContent = text;
    b.className = text ? `banner ${kind}` : 'banner hidden';
  }

  function showJoined(on) {
    $('joined').classList.toggle('hidden', !on);
    $('choose').classList.toggle('hidden', on);
  }

  // After Google, the server sends us back with #pid=..&rk=.. (kept out of server logs). Save it so this browser can remove it later.
  const frag = new URLSearchParams(location.hash.slice(1));
  if (frag.get('pid') && frag.get('rk')) {
    localStorage.setItem(memKey, JSON.stringify({ pid: frag.get('pid'), rk: frag.get('rk') }));
  }
  const err = params.get('error');
  history.replaceState(null, '', `/bookus/join/?g=${encodeURIComponent(g)}&k=${encodeURIComponent(k)}`);

  (async () => {
    let info;
    try {
      const res = await fetch(`/api/bookus/invite?g=${encodeURIComponent(g)}&k=${encodeURIComponent(k)}`);
      info = await res.json();
      if (!res.ok) throw new Error(info.error || 'This invite link is not valid.');
    } catch (e) {
      $('loading').classList.add('hidden');
      return banner(e.message);
    }
    $('loading').classList.add('hidden');
    $('i-title').textContent = info.title;
    $('i-org').textContent = info.organizerName;
    $('i-when').textContent = `Looking at: ${info.summary} (${info.timeZone.replace(/_/g, ' ')}).`;
    if (info.note) {
      $('i-note').textContent = info.note;
      $('i-note').classList.remove('hidden');
    }
    $('google').href = `/api/bookus/auth/google?as=guest&g=${encodeURIComponent(g)}&k=${encodeURIComponent(k)}`;
    $('v-invite').classList.remove('hidden');
    showJoined(Boolean(localStorage.getItem(memKey)));
    if (err) banner(ERRORS[err] || 'Something went wrong. Please try again.');
  })();

  $('leave').addEventListener('click', async () => {
    const saved = JSON.parse(localStorage.getItem(memKey) || '{}');
    try {
      const res = await fetch('/api/bookus/invite/leave', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ g, pid: saved.pid, removeKey: saved.rk }) });
      if (!res.ok && res.status !== 404) throw new Error((await res.json()).error);
      localStorage.removeItem(memKey);
      showJoined(false);
      banner('Your calendar was removed from this group.', 'ok');
    } catch (e) {
      banner(e.message || 'Could not remove it. Please ask the organizer.');
    }
  });

  $('feed-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('ff-err').textContent = '';
    const body = { g, k, name: $('ff-name').value.trim(), email: $('ff-email').value.trim(), url: $('ff-url').value.trim() };
    if (!body.name) return ($('ff-err').textContent = 'Please enter your name.');
    if (!body.url) return ($('ff-err').textContent = 'Please paste your calendar link.');
    $('ff-go').disabled = true;
    try {
      const res = await fetch('/api/bookus/invite/feed', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Something went wrong.');
      localStorage.setItem(memKey, JSON.stringify({ pid: data.pid, rk: data.removeKey }));
      showJoined(true);
      banner('');
    } catch (e2) {
      $('ff-err').textContent = e2.message;
    } finally {
      $('ff-go').disabled = false;
    }
  });
})();
