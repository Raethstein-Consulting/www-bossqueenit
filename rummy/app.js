// Rummy scorekeeper page. Raise PAGE_VERSION below with every change.
// Paste your web app address (it ends in /exec) between the quotes.
var API = 'https://script.google.com/macros/s/AKfycbwjE_zpVJtZ8xcDgaxOOtczraj_fNXfLACuwd6IUAF3qJ4f4PxR1YaMRZXub1tpZj1kWg/exec';
var S, editing = null, pendingKey = null, fresh = false, busy = false, shown = '';
var live = false; // true once Google has sent the scores; until then the page may be showing the copy kept on this phone
var $ = function (id) { return document.getElementById(id); };
function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
function row(cells, tag, attr) { return '<tr ' + (attr || '') + '>' + cells.map(function (c) { return '<' + (tag || 'td') + '>' + esc(c) + '</' + (tag || 'td') + '>'; }).join('') + '</tr>'; }
function label(n) { return n === 'Rounds' ? (S.mainLabel || 'Main table') : n; }
function remember(v) { try { localStorage.setItem('rummy.table', v); } catch (e) {} }
function recall() { try { return localStorage.getItem('rummy.table') || localStorage.getItem('table') || 'Rounds'; } catch (e) { return 'Rounds'; } }
function buildInputs(p) {
  $('inputs').innerHTML = p.map(function (n, i) {
    return '<div><div class="name">' + esc(n) + '</div><input id="s' + i + '" inputmode="numeric" autocomplete="off"><button class="sign" data-i="' + i + '">+ / −</button></div>';
  }).join('');
}
function render(s, isCopy) {
  live = !isCopy;
  if (live) keepCopy(s);
  var who = JSON.stringify([s.table, s.players]);
  if (who !== shown) { shown = who; buildInputs(s.players); reset(); remember(s.table); }
  S = s; $('save').disabled = $('fresh').disabled = busy || !live; var c = s.current, p = s.players, top = Math.max.apply(null, c.totals);
  document.body.style.setProperty('--cols', p.length === 2 || p.length === 4 ? 2 : 3);
  $('pick').innerHTML = s.names.map(function (n) { return '<option value="' + esc(n) + '"' + (n === s.table ? ' selected' : '') + '>' + esc(label(n)) + '</option>'; }).join('') + (canEdit() ? '<option value="+">+ New table…</option>' : '');
  $('newBox').hidden = true;
  $('title').textContent = 'Game ' + c.id + ' · first to ' + s.target;
  $('totals').innerHTML = c.totals.map(function (v, i) {
    return '<div class="' + (c.rounds.length && v === top ? 'lead' : '') + '"><div class="name">' + esc(p[i]) + '</div><div class="total">' + v + '</div></div>';
  }).join('');
  var d = s.lastDone;
  $('banner').hidden = !(d && !c.rounds.length);
  if (d) $('banner').textContent = '🏆 ' + p[d.winner] + ' won game ' + d.id + ' with ' + d.totals[d.winner] + '. Game ' + c.id + ' is ready.';
  $('rounds').innerHTML = row(['#'].concat(p), 'th') + c.rounds.map(function (r, i) { return row([i + 1].concat(r.scores.map(function (v) { return v === '' ? '–' : v; })), 'td', 'data-k="' + esc(r.key) + '"'); }).reverse().join('');
  if (canEdit() && d && !c.rounds.length) $('rounds').innerHTML += '<tr id="undoWin"><td colspan="' + (p.length + 1) + '">Fix the winning round of game ' + d.id + '</td></tr>';
  $('fresh').hidden = !c.rounds.length || !!editing;
  $('statTitle').textContent = 'Record · ' + s.completed + ' finished games' + (s.streak.n ? ' · ' + s.streak.name + ' has won ' + s.streak.n + ' in a row' : '');
  $('stats').innerHTML = row([''].concat(p), 'th') + [['Wins', 'wins'], ['Win %', 'rate'], ['Average', 'avg'], ['Best', 'best']].map(function (k) { return row([k[0]].concat(s.stats.map(function (x) { return x[k[1]]; }))); }).join('');
  $('recent').innerHTML = row(['Game'].concat(p), 'th') + s.recent.map(function (g) { return row([g.id + (g.winner < 0 ? ' (unfinished)' : '')].concat(g.totals)); }).join('');
}
function lock(on) {
  busy = on;
  ['del', 'cancel', 'pick', 'create'].forEach(function (i) { $(i).disabled = on; });
  $('save').disabled = $('fresh').disabled = on || !live; // nothing to save into until Google has sent the scores
}
function reset() {
  editing = null; pendingKey = null; fresh = false;
  document.querySelectorAll('#inputs input').forEach(function (el) { el.value = ''; });
  $('editBar').hidden = true; $('formTitle').textContent = 'This round'; $('save').textContent = 'Save round'; $('fresh').textContent = 'Start a new game';
}
function store(k, v) { try { if (v === undefined) return localStorage.getItem(k) || ''; localStorage.setItem(k, v); } catch (e) {} return ''; }
// The last scores seen are kept on this phone so the page can show them while Google answers.
// They are erased on sign-out, and whenever the script stops accepting the sign-in.
function keepCopy(s) {
  if (token && store('rummy.token') === token) store('rummy.copy', JSON.stringify({ page: PAGE_VERSION, state: s }));
}
function dropCopy() { try { localStorage.removeItem('rummy.copy'); } catch (e) {} }
function showCopy() {
  try {
    var c = JSON.parse(store('rummy.copy') || 'null');
    if (!c || c.page !== PAGE_VERSION || c.state.table !== recall()) return;
    setEditor(true); render(c.state, true);
  } catch (e) { S = undefined; shown = ''; dropCopy(); }
}
var PAGE_VERSION = '2.3', scriptVersion = '';
try { localStorage.removeItem('token'); } catch (e) {} // left over from 2.0, no longer valid
var token = store('rummy.token');
// Random ID for this browser. A sign-in code only works in the browser that asked for it.
var browserId = store('rummy.browser');
if (!browserId) {
  browserId = Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(16)), function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  store('rummy.browser', browserId);
}
function showVersion() { $('ver').textContent = 'Page ' + PAGE_VERSION + (scriptVersion ? ' · Script ' + scriptVersion : '') + (store('rummy.signout') ? ' · Signed out here. Sign-out will finish when you are online.' : ''); }
function canEdit() { return !document.documentElement.classList.contains('viewer'); }
function setEditor(on) {
  document.documentElement.classList.toggle('viewer', !on);
  if (on) return;
  live = false; dropCopy();
  if (token) { token = ''; store('rummy.token', ''); }
}
// A plain-text POST keeps the browser from sending a preflight that Apps Script can't answer.
function post(action, args, tok) {
  return fetch(API, { method: 'POST', body: JSON.stringify({ action: action, args: args, token: tok }) });
}
function api(action, args) {
  var used = token;
  return post(action, args, used)
    .then(function (r) { return r.json(); }, function () { throw new Error('No connection. Your numbers are still here, so try again.'); })
    .then(function (o) {
      scriptVersion = o.version || 'older than 2.0'; showVersion();
      if (o.signedOut && used === token) showSignIn();
      if (action === 'getState' && !o.error && used === token) {
        setEditor(o.canEdit);
        if (!o.canEdit) { showSignIn(); throw new Error('Please sign in.'); }
      }
      if (o.error) { var err = new Error(o.error); err.stale = o.stale; throw err; }
      return o.result;
    });
}
function call(fn, args, done, note, failed) {
  lock(true); $('msg').textContent = $('viewMsg').textContent = note || 'Saving…';
  api(fn, args).then(function (s) { lock(false); $('msg').textContent = $('viewMsg').textContent = ''; done(s); })
    .catch(function (e) { lock(false); if (S) $('pick').value = S.table; $('msg').textContent = $('viewMsg').textContent = 'That did not work: ' + e.message; if (failed) failed(e); });
}
function showSignIn() { setEditor(false); $('app').hidden = true; $('signin').hidden = false; }
// Without a sign-in the page shows no scores, not even the copy.
function showApp() {
  if (!token) return showSignIn();
  $('signin').hidden = true; $('app').hidden = false;
  if (!S) showCopy();
  load(recall());
}
function authStep(action, args, done) {
  $('send').disabled = $('check').disabled = true; $('authMsg').textContent = 'One moment…';
  api(action, args).then(done).catch(function (e) { $('authMsg').textContent = e.message; })
    .then(function () { $('send').disabled = $('check').disabled = false; });
}
$('send').onclick = function () {
  authStep('requestCode', [$('email').value, browserId], function () {
    $('codeBox').hidden = false; $('authMsg').textContent = 'If that address is approved, a code is on its way. Enter it here, in this same browser. You can ask for one code a minute, up to 10 a day.';
  });
};
$('check').onclick = function () {
  authStep('verify', [$('email').value, $('code').value, browserId], function (t) {
    token = t; store('rummy.token', t); $('code').value = ''; $('codeBox').hidden = true; $('authMsg').textContent = ''; showApp();
  });
};
$('out').onclick = function () {
  if (busy && live) return; // let a save finish first
  store('rummy.signout', token); setEditor(false);
  location.reload(); // clears the scores from the page; finishSignOut runs as it loads
};
// Ends the session on Google's side too. If there is no connection, it tries again later.
function finishSignOut() {
  var old = store('rummy.signout');
  if (!old) return;
  post('signOut', [], old).then(function (r) { return r.json(); }).then(function (o) {
    if ((o.result || o.signedOut) && store('rummy.signout') === old) store('rummy.signout', '');
  }).catch(function () {}).then(showVersion);
}
function values() {
  return S.players.map(function (n, i) { var t = $('s' + i).value.trim(); return t === '' ? '' : /^-?\d+$/.test(t) ? Number(t) : null; });
}
$('save').onclick = function () {
  var v = values(), filled = v.filter(function (x) { return x !== ''; });
  if (v.indexOf(null) >= 0 || (v.length === 2 ? filled.length < 2 : filled.length < 2)) { $('msg').textContent = v.length === 2 ? 'Enter a whole number for both players (0 is fine).' : 'Enter whole numbers. Leave blank only for someone sitting out.'; return; }
  if (filled.some(function (x) { return Math.abs(x) > 2000; })) { $('msg').textContent = 'One score is over 2000. Check it and try again.'; return; }
  if (filled.some(function (x) { return x % 5; }) && !confirm('One score is not a multiple of 5. Save anyway?')) return;
  if (editing) saveFix(v, 'Fixed.');
  else {
    pendingKey = pendingKey || Date.now() + '-' + Math.random().toString(36).slice(2);
    var c = S.current, n = c.rounds.length, key = pendingKey;
    var expect = { game: fresh && n ? c.id + 1 : c.id, after: n ? c.rounds[n - 1].key : '' };
    call('addRound', [S.table, v, key, fresh, expect], function (s) {
      reset(); render(s);
      if (!s.savedAs) { $('msg').textContent = 'Saved to your Google Sheet.'; return; }
      // An earlier try did get through, with different numbers. Replace them with the ones on screen.
      edit({ key: key, scores: v }, 'Fix the round just saved');
      saveFix(v, 'Saved to your Google Sheet, with your corrected numbers.');
    }, 'Saving…', refreshIfStale);
  }
};
function saveFix(v, text) {
  call('editRound', [S.table, editing, v], function (s) { reset(); render(s); $('msg').textContent = text; });
}
// Another phone saved first. Show the latest scores and keep the numbers typed here.
function refreshIfStale(e) {
  if (!e.stale) return;
  pendingKey = null; fresh = false;
  $('formTitle').textContent = 'This round'; $('fresh').textContent = 'Start a new game';
  call('getState', [S.table], function (s) { render(s); $('msg').textContent = e.message; }, 'Loading…');
}
$('inputs').onclick = function (e) {
  if (!e.target.classList.contains('sign')) return;
  var el = $('s' + e.target.dataset.i); el.value = el.value.charAt(0) === '-' ? el.value.slice(1) : '-' + el.value;
};
$('fresh').onclick = function () {
  fresh = !fresh;
  $('formTitle').textContent = fresh ? 'Round 1 of a new game' : 'This round';
  $('fresh').textContent = fresh ? 'Cancel new game' : 'Start a new game';
};
function edit(r, text) {
  reset(); editing = r.key;
  r.scores.forEach(function (v, i) { $('s' + i).value = v; });
  $('editBar').hidden = false; $('fresh').hidden = true; $('formTitle').textContent = text; $('save').textContent = 'Save fix'; window.scrollTo(0, 0);
}
$('rounds').onclick = function (e) {
  var tr = e.target.closest('tr'); if (!tr || busy || !live) return;
  if (tr.id === 'undoWin') {
    var id = S.lastDone.id;
    call('lastRoundOf', [S.table, id], function (r) { if (r) edit(r, 'Fix game ' + id + ', last round'); }, 'Loading…');
    return;
  }
  var i = S.current.rounds.findIndex(function (r) { return r.key === tr.dataset.k; });
  if (i >= 0) edit(S.current.rounds[i], 'Fix round ' + (i + 1));
};
$('cancel').onclick = function () { reset(); render(S); $('msg').textContent = ''; };
$('del').onclick = function () { if (confirm('Delete this round?')) call('deleteRound', [S.table, editing], function (s) { reset(); render(s); $('msg').textContent = 'Deleted.'; }); };
$('pick').onchange = function () {
  if (this.value === '+') { $('newBox').hidden = false; $('names').focus(); return; }
  call('getState', [this.value], render, 'Loading…');
};
$('create').onclick = function () {
  call('createTable', [$('names').value.split(',')], function (s) { $('names').value = ''; render(s); }, 'Creating…');
};
function load(t) {
  call('getState', [t], render, S && !live ? 'Showing your last scores. Checking for new ones…' : 'Loading…', function () {
    if (live) return;
    if (S) $('msg').textContent = 'Showing your last scores. Can\'t get the latest yet. Trying again…';
    else $('title').textContent = 'Can\'t load the scores yet. Trying again…';
  });
}
// If Google hasn't sent the scores yet, keep trying.
function retryLoad() { if (!live && token && !busy && !document.hidden && !$('app').hidden) load(recall()); }
setInterval(retryLoad, 10000);
window.addEventListener('online', function () { retryLoad(); finishSignOut(); });
// Refresh when the phone wakes up, unless a score is half typed.
document.addEventListener('visibilitychange', function () {
  if (!document.hidden) { retryLoad(); finishSignOut(); }
  var typed = Array.prototype.some.call(document.querySelectorAll('#inputs input'), function (el) { return el.value; });
  if (!document.hidden && S && !$('app').hidden && !busy && !editing && !fresh && !typed) load(S.table);
});
showVersion();
finishSignOut();
showApp();
