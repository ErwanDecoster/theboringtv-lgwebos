// episodes feature - uses window.TV (see README "Feature files").
// Series followed episode by episode. TV Home cannot see what you play inside an app, so what you saw comes from you, asked for as little as possible:
//  - the details page of a series lists its seasons and episodes (OK marks one, holding OK marks everything up to it), and its Watch buttons name the next episode;
//  - back from an app, the question names the episodes you probably watched, guessed from how long the app stayed in front (the helper service keeps that);
//  - "Continue watching" shows the next episode, drops a series once you are up to date, and brings it back when a new episode airs.
// Kept per profile in TV.store('episodes'); trakt.js sends the changes to Trakt and brings Trakt's episodes in.
(function () {
  var TV = window.TV, esc = TV.esc;
  var DAY = 864e5, SHOW_TTL = 12 * 3600e3, SHOW_MAX = 150, RECENT_MS = 60 * DAY;

  // ---------- what you saw ----------
  // {"<tmdb id>": {s: {"<season>": "1101"}, at}}: in a season's string, character n-1 is episode n ('1' seen). at: when it last changed.
  var eps = TV.store('episodes') || {}, listeners = [], updates = [];
  var saveTimer = 0;   // written once for a burst of changes (a Trakt sync brings hundreds of series at once)
  function save() { if (!saveTimer) saveTimer = setTimeout(function () { saveTimer = 0; TV.store('episodes', eps); }, 300); }
  function has(id, s, e) { var r = eps[id], str = r && r.s[s]; return !!str && str.charAt(e - 1) === '1'; }
  // list: [[season, episode]...]. quiet: learnt from outside (Trakt), not sent back. at: when (Trakt's date), else now
  function setMany(id, list, on, quiet, at) {
    var r = eps[id] || {s: {}, at: 0}, changed = [];
    list.forEach(function (x) {
      var s = x[0], e = x[1], str = r.s[s] || '';
      if ((str.charAt(e - 1) === '1') === on) return;
      while (str.length < e) str += '0';
      str = (str.slice(0, e - 1) + (on ? '1' : '0') + str.slice(e)).replace(/0+$/, '');
      if (str) r.s[s] = str; else delete r.s[s];
      changed.push([s, e]);
    });
    if (!changed.length) return changed;
    r.at = Math.max(r.at || 0, at || Date.now());
    if (Object.keys(r.s).length) eps[id] = r; else delete eps[id];
    save();
    if (!quiet) listeners.forEach(function (fn) { try { fn(id, changed, on); } catch (e) { /* a listener must not break the others */ } });
    updated(id);
    return changed;
  }
  function seenCount(id) { var r = eps[id], n = 0; if (r) Object.keys(r.s).forEach(function (s) { n += r.s[s].split('1').length - 1; }); return n; }

  // ---------- what the series has ----------
  // From TMDB's tv/<id>, kept 12 h for every profile: seasons [[number, episodes]], the last aired episode [s, e, date], the next one {s, e, air}, a runtime, a card.
  var SHOWS = 'epShows.v2', shows = null, asking = {};
  function showsMap() { if (!shows) { try { shows = JSON.parse(localStorage.getItem(SHOWS) || '{}'); } catch (e) { shows = {}; } } return shows; }
  function saveShows() {
    var m = showsMap(), ids = Object.keys(m);
    if (ids.length > SHOW_MAX) ids.sort(function (a, b) { return m[a].at - m[b].at; }).slice(0, ids.length - SHOW_MAX).forEach(function (id) { delete m[id]; });
    try { localStorage.setItem(SHOWS, JSON.stringify(m)); } catch (e) { /* storage full: asked again next time */ }
  }
  function slim(d) {
    var l = d.last_episode_to_air, n = d.next_episode_to_air, c = TV.fromTmdb(Object.assign({media_type: 'tv'}, d));
    return {at: Date.now(),
      seasons: (d.seasons || []).filter(function (x) { return x.season_number > 0 && x.episode_count > 0; }).map(function (x) { return [x.season_number, x.episode_count, x.air_date || '']; })
        .sort(function (a, b) { return a[0] - b[0]; }),
      last: l ? [l.season_number, l.episode_number, l.air_date || ''] : null,
      next: n ? {s: n.season_number, e: n.episode_number, air: n.air_date || ''} : null,
      rt: (d.episode_run_time || [])[0] || (l && l.runtime) || 0,
      ahead: (d.origin_country || []).some(function (c) { return AHEAD.indexOf(c) >= 0; }),
      card: {title: c.title, sub: String(c.sub || '').slice(0, 300), meta: c.meta, img: c.img, bg: c.bg, blur: c.blur}};
  }
  function known(id) { return showsMap()[id] || null; }
  function show(id, fresh) {
    var m = showsMap(), e = m[id];
    if (e && !fresh && Date.now() - e.at < SHOW_TTL) return Promise.resolve(e);
    if (!asking[id]) asking[id] = TV.tmdb('tv/' + id).then(function (d) {
      delete asking[id]; m[id] = slim(d); saveShows(); updated(id); return m[id];
    }, function (err) { delete asking[id]; if (e) return e; throw err; });
    return asking[id];
  }
  // TMDB dates an episode by its first broadcast at home: a Japanese series' episode of the 11th is on Crunchyroll here on the evening of the 10th. For the countries
  // ahead of Europe, an episode counts as out from the day before its date.
  var AHEAD = ['JP', 'KR', 'CN', 'TW', 'AU', 'NZ'];
  function today(sh) { var d = new Date(Date.now() + (sh && sh.ahead ? DAY : 0)); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  // the last episode out: TMDB's, or its "next" once that date has passed (TMDB was asked before it aired)
  function lastOut(sh) {
    if (sh.next && sh.next.air && sh.next.air <= today(sh)) return [sh.next.s, sh.next.e, sh.next.air];
    return sh.last;
  }
  function count(sh, s) { for (var i = 0; i < sh.seasons.length; i++) if (sh.seasons[i][0] === s) return sh.seasons[i][1]; return 0; }
  function aired(sh, s, e) { var l = lastOut(sh); return !!l && (s < l[0] || (s === l[0] && e <= l[1])) && (s !== l[0] ? e <= count(sh, s) : true); }
  function after(sh, s, e) {   // the episode that follows, or null
    if (e < count(sh, s)) return [s, e + 1];
    for (var i = 0; i < sh.seasons.length; i++) if (sh.seasons[i][0] > s) return [sh.seasons[i][0], 1];
    var l = lastOut(sh); return l && l[0] === s && e < l[1] ? [s, e + 1] : null;   // a season TMDB counts short while it airs
  }
  function highest(id) {       // the furthest episode seen [s, e], or null
    var r = eps[id]; if (!r) return null;
    var ss = Object.keys(r.s).map(Number).sort(function (a, b) { return b - a; });
    for (var i = 0; i < ss.length; i++) { var j = r.s[ss[i]].lastIndexOf('1'); if (j >= 0) return [ss[i], j + 1]; }
    return null;
  }
  // where you are: {next: [s, e] aired and waiting, or null when up to date; upcoming: [s, e, date] not out yet; seen; total aired}
  function progress(id, sh) {
    var h = highest(id), nx = h ? after(sh, h[0], h[1]) : (sh.seasons[0] ? [sh.seasons[0][0], 1] : null), total = 0, l = lastOut(sh);
    sh.seasons.forEach(function (x) { if (l && x[0] < l[0]) total += x[1]; else if (l && x[0] === l[0]) total += l[1]; });
    var up = null;
    if (nx && !aired(sh, nx[0], nx[1])) { if (sh.next && sh.next.s === nx[0] && sh.next.e === nx[1]) up = [nx[0], nx[1], sh.next.air]; nx = null; }
    return {next: nx, upcoming: up, seen: seenCount(id), total: total};
  }
  function label(s, e) { return 'S' + s + ' E' + e; }
  function range(a, b) { return label(a[0], a[1]) + (b ? ' → ' + (b[0] === a[0] ? 'E' + b[1] : label(b[0], b[1])) : ''); }
  function dateText(iso) {
    var d = new Date(iso + 'T12:00:00');
    return isNaN(d) ? iso : d.toLocaleDateString(window.UI_LOCALE || 'en-US', {weekday: Math.abs(d - Date.now()) < 6 * DAY ? 'long' : undefined, day: 'numeric', month: 'long'});
  }

  // A season's episodes (names, stills, runtimes, dates): asked when its tab is shown, kept for the session
  var seasonMem = {}, seasonOrder = [];
  function season(id, s) {
    var k = id + ':' + s;
    if (!seasonMem[k]) {
      seasonMem[k] = TV.tmdb('tv/' + id + '/season/' + s).then(function (d) {
        return (d.episodes || []).map(function (e) { return {e: e.episode_number, name: e.name, still: e.still_path, rt: e.runtime, air: e.air_date || ''}; });
      });
      seasonMem[k].catch(function () { delete seasonMem[k]; });
      seasonOrder.push(k); if (seasonOrder.length > 24) delete seasonMem[seasonOrder.shift()];
    }
    return seasonMem[k];
  }

  // ---------- changes ----------
  var refreshTimer = 0;
  function updated(id) {
    clearTimeout(refreshTimer); refreshTimer = setTimeout(function () { TV.refresh(); }, 50);   // one home rebuild for a burst of changes
    updates.forEach(function (fn) { try { fn(id); } catch (e) { /* a listener must not break the others */ } });
  }
  // Everything aired seen: the series counts as seen (out of the suggestions, in "Recently finished"); one episode unseen again: it does not.
  // `own` is set while this file marks the series itself, so the listener below does not take it for you pressing "Mark as seen".
  var own = false;
  function syncSeen(id, it) {
    var sh = known(id); if (!sh) return;
    var p = progress(id, sh), item = {title: (it && it.title) || sh.card.title, sub: sh.card.sub, meta: sh.card.meta, img: sh.card.img, bg: sh.card.bg, blur: sh.card.blur,
      src: (it && it.src) || '', tmdb: {type: 'tv', id: +id}};
    var done = p.total > 0 && p.seen >= p.total && !p.next;
    if (done !== TV.seen.has(item)) { own = true; try { TV.seen.mark(item, done); } finally { own = false; } }
  }
  // the details page's "Mark as seen" on a series: every aired episode; "Seen" pressed again: none
  TV.seen.onChange(function (it, on) {
    if (own || !it.tmdb || it.tmdb.type !== 'tv') return;
    var id = String(it.tmdb.id);
    show(id).then(function (sh) {
      var list = [], l = lastOut(sh);
      if (on) sh.seasons.forEach(function (x) { for (var e = 1; e <= x[1]; e++) if (aired(sh, x[0], e)) list.push([x[0], e]); });
      else { var r = eps[id]; if (r) Object.keys(r.s).forEach(function (s) { for (var e = 1; e <= r.s[s].length; e++) if (r.s[s].charAt(e - 1) === '1') list.push([+s, e]); }); }
      if (list.length) setMany(id, list, on);
      return l;
    }).catch(function () { /* offline: the series alone is marked */ });
  });
  function mark(it, list, on) {
    var id = String(it.tmdb.id);
    setMany(id, list, on);
    syncSeen(id, it);
  }
  // every episode seen from (s, e) on, later seasons included
  function seenFrom(id, s, e) {
    var r = eps[id], list = [];
    if (r) Object.keys(r.s).forEach(function (k) { var n = +k, str = r.s[k]; for (var x = 1; x <= str.length; x++) if (str.charAt(x - 1) === '1' && (n > s || (n === s && x >= e))) list.push([n, x]); });
    return list;
  }
  // every aired episode up to (s, e), earlier seasons included
  function upTo(sh, s, e) {
    var list = [];
    sh.seasons.forEach(function (x) { for (var n = 1; n <= x[1]; n++) if ((x[0] < s || (x[0] === s && n <= e)) && aired(sh, x[0], n)) list.push([x[0], n]); });
    if (!count(sh, s)) for (var n = 1; n <= e; n++) list.push([s, n]);
    return list;
  }

  // ---------- Continue watching ----------
  // A series with episodes seen and an aired one waiting, active in the last 60 days (you saw one, or the waiting one came out): its card names the episode.
  // Dated by the later of the two, so a new episode brings an old series back to the front. Up to date with what aired: it leaves the row (upToDate).
  function cards() {
    var out = [];
    Object.keys(eps).forEach(function (id) {
      var sh = known(id), r = eps[id];
      if (!sh) return;
      var p = progress(id, sh);
      if (!p.next || !p.seen) return;
      // New: the last episode out came after you last saw anything of it (a day of margin: you saw it the day before it was dated, for the series ahead of Europe).
      // Its date brings the card back to the front whatever the number of episodes waiting: with only the first, a second one coming out (a weekly series left
      // alone for a few weeks) took the card away again as soon as your last viewing was more than 60 days old.
      var l = lastOut(sh), isNew = !!l && Date.parse(l[2]) > r.at - DAY;
      var at = Math.max(r.at, isNew ? Date.parse(l[2]) || 0 : 0);
      if (Date.now() - at > RECENT_MS) return;
      out.push(Object.assign({}, sh.card, {src: r.src || '', tmdb: {type: 'tv', id: +id}, at: at, cont: true,
        cap: (isNew ? 'New episode' : 'Up next') + '  ·  ' + label(p.next[0], p.next[1])}));
    });
    return out;
  }
  // When you last saw anything of a series: what Trakt or this screen says (a series seen five years ago counts as well as one seen yesterday)
  function seenAt(it) { var r = eps[String(it.tmdb.id)]; return Math.max(TV.seen.at(it), (r && r.at) || 0); }
  // A season that began after you last saw the series, and not long ago: the "New season" tag of its card (any card of a title, whatever the row)
  function newSeason(it) {
    if (!it.tmdb || it.tmdb.type !== 'tv') return false;
    var sh = known(String(it.tmdb.id)), at = seenAt(it);
    if (!sh || !at || !sh.seasons.length) return false;
    var last = sh.seasons[sh.seasons.length - 1], t = Date.parse(last[2]);
    return last[0] >= 2 && !isNaN(t) && t > at - DAY && Date.now() - t < 120 * DAY;
  }
  // A series you saw (Trakt, or marked here) that has an episode out since, out in the last 90 days: it may be suggested again, whenever you saw it
  function renewed(it) {
    if (!it.tmdb || it.tmdb.type !== 'tv') return false;
    var id = String(it.tmdb.id), sh = known(id), at = seenAt(it);
    if (!sh || !at) return false;
    var l = lastOut(sh), t = l ? Date.parse(l[2]) : NaN;
    if (isNaN(t) || Date.now() - t > 90 * DAY || t <= at - DAY) return false;
    if (eps[id]) return !!progress(id, sh).next;   // followed episode by episode: only when one really waits
    return true;
  }
  // a series seen, not known here yet: its data fetched in the background (a few per session) so that a later draw of the home screen can tell
  var warmed = {}, warmedN = 0;
  function warm(it) {
    var id = it.tmdb && String(it.tmdb.id);
    if (!id || known(id) || warmed[id] || warmedN >= 40) return;
    warmed[id] = 1; warmedN++; show(id).catch(function () { /* later */ });
  }
  function upToDate(key) {
    if (key.indexOf('tv:') !== 0) return false;
    var id = key.slice(3), sh = known(id);
    if (!sh || !eps[id]) return false;
    return !progress(id, sh).next;
  }
  // the series you follow: their TMDB data refreshed in the background (12 h old at most), a few at a time, then the row redrawn once
  function refreshAll() {
    var ids = Object.keys(eps).filter(function (id) { var sh = known(id); return !sh || Date.now() - sh.at > SHOW_TTL; })
      .sort(function (a, b) { return eps[b].at - eps[a].at; }).slice(0, 30);
    (function next() { var id = ids.shift(); if (id) show(id).then(next, next); })();
    (function next() { var id = ids.shift(); if (id) show(id).then(next, next); })();
  }
  // The home screen is first drawn from its cache, before this file is there: the row would then miss the new episodes until the data changed (every 12 h, at a refresh).
  // So the row is drawn again once at start if it has something to say, then whenever what it says changes (a new day makes an episode "out" for the series ahead
  // of Europe, a new one airs) - when you are not in the middle of moving about.
  var shownSig = '';
  function resync(force) {
    var sig = cards().map(function (c) { return c.tmdb.id + c.cap; }).join();
    if (sig === shownSig) return;
    if (!force && (TV.view() !== 'home' || Date.now() - TV.idleSince() < 60000)) return;   // later: not under your fingers
    shownSig = sig; TV.refresh();
  }
  setTimeout(function () { resync(true); }, 600);
  setInterval(function () { resync(false); }, 5 * 60e3);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) setTimeout(function () { resync(false); }, 1500); });
  setTimeout(refreshAll, 8000);
  setInterval(refreshAll, 6 * 3600e3);

  // ---------- the details page ----------
  // section(it): the "Episodes" part of a series' page: a line saying where you are, the season tabs, the episodes of the chosen season. One per page, kept while it
  // is open (details.js puts it back after each redraw), redrawn in place when something changes. nav() gives its two rows.
  function section(it, changed) {
    var id = String(it.tmdb.id), box = TV.el('div', 'deps'), head = TV.el('div', 'ehead'), tabs = TV.el('div', 'etabs'), strip = TV.el('div', 'estrip'), cur = 0, shown = '';
    box.appendChild(head); box.appendChild(tabs); box.appendChild(strip);
    function paintHead(sh, p) {
      var t;
      if (p.next) t = '<span>' + (p.seen ? 'Up next' : 'Start with') + '</span> <b>' + label(p.next[0], p.next[1]) + '</b>' + (p.total ? '<span class="edim">  ·  ' + p.seen + ' / ' + p.total + ' seen</span>' : '');
      else if (p.upcoming) t = '<span>Up to date</span><span class="edim">  ·  ' + label(p.upcoming[0], p.upcoming[1]) + ' ' + esc(dateText(p.upcoming[2])) + '</span>';
      else t = '<span>' + (p.total ? 'All seen' : 'Not aired yet') + '</span>';
      head.innerHTML = t;
    }
    function paintTabs(sh, p) {
      tabs.innerHTML = '';
      sh.seasons.forEach(function (x) {
        var s = x[0], r = eps[id], str = (r && r.s[s]) || '', n = str.split('1').length - 1, out = 0;
        for (var e = 1; e <= x[1]; e++) if (aired(sh, s, e)) out++;
        var info = !out ? (x[2] ? dateText(x[2]) : '') : n >= out && n ? '✓' : n ? n + '/' + out : '';
        var t = TV.el('span', 'etab f' + (s === cur ? ' on' : ''), 'Season ' + s + (info ? ' <i>' + esc(info) + '</i>' : ''));
        t.onok = function () { pick(s, true); };
        t.onfocused = function () { pick(s, false); };
        tabs.appendChild(t);
      });
    }
    function paintStrip(sh, list) {
      var s = cur, focusAt = 0, p = progress(id, sh);
      strip.innerHTML = '';
      strip.style.transform = '';
      list.forEach(function (ep, i) {
        var seen = has(id, s, ep.e), out = aired(sh, s, ep.e), c = TV.el('div', 'ecard f' + (seen ? ' seen' : '') + (out ? '' : ' soon'));
        c.innerHTML = '<div class="epic">' + (ep.still ? '<img src="' + TV.IMG + 'w300' + ep.still + '" alt="" loading="lazy" decoding="async">' : '') +
          '<b class="enum">E' + ep.e + '</b>' + (seen ? '<span class="eck">✓</span>' : '') + '</div>' +
          '<div class="ename">' + esc(ep.name || '') + '</div>' +
          '<div class="einfo">' + esc([ep.rt ? ep.rt + ' min' : '', !out && ep.air ? dateText(ep.air) : ''].filter(Boolean).join('  ·  ')) + '</div>';
        c.onok = function () {
          var on = !has(id, s, ep.e); mark(it, [[s, ep.e]], on);
          TV.toast((on ? 'Seen: ' : 'Not seen: ') + label(s, ep.e));
        };
        // held: on an episode not seen, everything up to it is seen; on one seen, it and everything after it are not (you are back just before it)
        c.onhold = function () {
          if (has(id, s, ep.e)) {
            mark(it, seenFrom(id, s, ep.e), false);
            return TV.toast('Not seen from ' + label(s, ep.e));
          }
          mark(it, upTo(sh, s, ep.e).concat(out ? [] : [[s, ep.e]]), true);   // what TMDB says is not out yet but you saw (a date late for here) counts too
          TV.toast('Seen up to ' + label(s, ep.e));
        };
        if (p.next) { if (p.next[0] === s && p.next[1] === ep.e) focusAt = i; }
        else if (out) focusAt = i;   // nothing waiting: going down lands on the last episode out (the last one seen), the end of the list
        strip.appendChild(c);
      });
      return focusAt;
    }
    // the chosen season's episodes; `press`: chosen with OK (focus goes down to the episodes) rather than just passing over the tab
    var want = 0;
    function pick(s, press) {
      var sh = known(id); if (!sh) return;
      if (s === cur && shown === id + ':' + s) { if (press) changed('down'); return; }
      cur = s; want++;
      var my = want;
      [].forEach.call(tabs.children, function (t, i) { t.classList.toggle('on', sh.seasons[i] && sh.seasons[i][0] === s); });
      strip.innerHTML = '<span class="dnone">Loading…</span>';
      season(id, s).then(function (list) {
        if (my !== want) return;
        shown = id + ':' + s;
        var at = paintStrip(sh, list);
        changed(press ? 'down' : 'strip', at);
      }, function () { if (my === want) strip.innerHTML = '<span class="dnone">Could not load the episodes</span>'; });
    }
    function paint() {
      var sh = known(id); if (!sh) return;
      var p = progress(id, sh);
      paintHead(sh, p);
      // nothing waiting (all seen, or up to date): the last season you saw, not the first or one still to come
      if (!cur) cur = p.next ? p.next[0] : (highest(id) || lastOut(sh) || p.upcoming || [sh.seasons.length ? sh.seasons[0][0] : 1])[0];
      paintTabs(sh, p);
      if (shown === id + ':' + cur) season(id, cur).then(function (list) { var at = paintStrip(sh, list); changed('strip', at); });
      else pick(cur, false);
    }
    var onUpdate = function (x) { if (x === id && box.parentNode) paint(); };
    updates.push(onUpdate);
    box.done = function () { updates = updates.filter(function (f) { return f !== onUpdate; }); };
    show(id).then(paint, function () { head.innerHTML = '<span class="edim">Could not load the episodes</span>'; });
    if (TV.episodes.fromTrakt) TV.episodes.fromTrakt(id);   // what Trakt knows of this series (trakt.js): redrawn when it brings something
    box.rows = function () { return [[].slice.call(tabs.children), [].slice.call(strip.querySelectorAll('.ecard'))]; };
    return box;
  }
  // "S2 E5" for the Watch buttons: the episode waiting for you, '' when none (not followed, up to date, not known yet)
  function nextLabel(it) {
    var id = String(it.tmdb.id), sh = known(id), p = sh && progress(id, sh);
    return p && p.next ? label(p.next[0], p.next[1]) : '';
  }

  // ---------- back from an app: what did you watch? ----------
  // Asked instead of watched.js's "Seen it?" for a series. The guess: as many episodes as fit in the time the app was in front (an episode counts from ~70 %),
  // starting at the one waiting. One OK in the usual case; "Another episode" opens the series' page on its episodes.
  var box = TV.el('div'), cur = null;
  box.id = 'epseen'; box.hidden = true;
  document.body.appendChild(box);
  function ask(p) {   // p: watched.js's pending entry, plus ms (time in the app, or null when not known)
    var id = String(p.tmdb.id), fromTrakt = TV.episodes.fromTrakt ? TV.episodes.fromTrakt(id).catch(function () {}) : null;
    return Promise.all([show(id), fromTrakt]).then(function (r) {
      var sh = r[0];
      var pr = progress(id, sh);
      if (!pr.next) return false;                           // up to date: nothing to ask about
      var rt = sh.rt || 45, n = p.ms != null ? Math.floor(p.ms / 60000 / rt + 0.3) : 1;
      n = Math.max(1, Math.min(n, 6));
      var seq = [pr.next];
      while (seq.length < Math.max(n, 2)) { var a = after(sh, seq[seq.length - 1][0], seq[seq.length - 1][1]); if (!a || !aired(sh, a[0], a[1])) break; seq.push(a); }
      n = Math.min(n, seq.length);
      TV.openView('epseen', {p: p, sh: sh, seq: seq, n: n});
      return true;
    });
  }
  function close(how) {
    var c = cur; cur = null;
    if (c && c.done) c.done(how);
    TV.closeView();
  }
  function choice(text, fn, cls) { var b = TV.el('span', 'dbtn f' + (cls ? ' ' + cls : ''), text); b.onok = fn; return b; }
  function render(a) {
    var p = a.p, it = Object.assign({}, a.sh.card, p), seq = a.seq, n = a.n, bg = TV.fullBg(it);
    var mins = p.ms != null ? Math.round(p.ms / 60000) : null;
    box.innerHTML = '<img class="dbg" alt="" decoding="async"' + (bg ? ' src="' + esc(bg) + '"' : '') + '><div class="dshade"></div>' +
      '<div class="dbody"><div class="dsrc">What did you watch?</div><h1>' + esc(it.title) + '</h1>' +
      '<p class="tsub">' + (mins != null ? 'Watched for ' + (mins >= 60 ? Math.floor(mins / 60) + ' h ' + ('0' + mins % 60).slice(-2) : mins + ' min') + ' in ' + esc(p.svcName || 'the app') : 'You opened it a while ago') + '</p>' +
      '<div class="dbtns"></div></div>';
    if (!bg) TV.blurredBg(it).then(function (k) { var im = box.querySelector('.dbg'); if (im && im.nodeName === 'IMG' && !im.getAttribute('src')) { k.className = 'dbg'; im.parentNode.replaceChild(k, im); } }, function () { /* none */ });
    var b = box.querySelector('.dbtns');
    function seenUpTo(k) { return function () { mark(it, seq.slice(0, k), true); TV.toast('Seen: ' + range(seq[0], k > 1 ? seq[k - 1] : null)); close('yes'); }; }
    b.appendChild(choice('✓ ' + range(seq[0], n > 1 ? seq[n - 1] : null), seenUpTo(n)));
    if (n > 1) b.appendChild(choice('✓ ' + label(seq[0][0], seq[0][1]) + ' only', seenUpTo(1)));
    else if (seq.length > 1) b.appendChild(choice('✓ ' + range(seq[0], seq[1]), seenUpTo(2)));
    b.appendChild(choice('Another episode', function () { close('later'); TV.itemDetails(Object.assign({}, it, {at: 0, focusEps: true})); }));
    b.appendChild(choice('Not finished', function () { close('part'); }));
    b.appendChild(choice('Ask me later', function () { close('later'); }));
    if (window.I18N) window.I18N.done(box);
  }
  TV.addView('epseen', {
    nav: function () { return [[].slice.call(box.querySelectorAll('.dbtns .f'))]; },
    show: function (a) { cur = a.p; render(a); box.hidden = false; },
    hide: function () { box.hidden = true; box.innerHTML = ''; },
    back: function () { close('later'); }
  });

  // ---------- for the other files ----------
  TV.episodes = {
    cards: cards, upToDate: upToDate, newSeason: newSeason, renewed: renewed, warm: warm, section: section, nextLabel: nextLabel, ask: ask,
    // every aired episode seen (what "Seen" means for a series), or null while the series is not known yet. TV.seen.has says more: Trakt counts a
    // series as watched from its first episode, which keeps it out of the suggestions but must not tick "Seen" on its page.
    complete: function (it) {
      var id = String(it.tmdb.id), sh = known(id); if (!sh) return null;
      var p = progress(id, sh); return p.total > 0 && !p.next && p.seen >= p.total;
    },
    // Trakt's episodes ([{number, episodes: [{number, last_watched_at}]}]), added quietly; at: when the show was last watched there
    importTrakt: function (id, seasons, at) {
      var list = [];
      (seasons || []).forEach(function (s) { if (s.number > 0) (s.episodes || []).forEach(function (e) { list.push([s.number, e.number]); }); });
      return setMany(String(id), list, true, true, at).length;
    },
    onChange: function (fn) { listeners.push(fn); },   // fn(id, [[s, e]...], on): what you marked here
    followed: function (id) { return !!eps[String(id)]; }
  };
  // the opened series' app, for its card when Continue watching shows it from here
  var opened = TV.onOpened;
  TV.onOpened = function (it) {
    if (it.tmdb && it.tmdb.type === 'tv' && eps[it.tmdb.id] && it.svc) { eps[it.tmdb.id].src = it.svc.name; save(); }
    if (opened) opened(it);
  };
})();
