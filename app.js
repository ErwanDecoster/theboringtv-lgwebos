// Google-TV-style home for webOS. Works with remote arrow keys AND the Magic Remote pointer.
(function () {
  var C = window.CONFIG;
  var $ = function (id) { return document.getElementById(id); };
  var IMG = 'https://image.tmdb.org/t/p/';
  var onTV = typeof window.PalmServiceBridge === 'function';
  // Start-up timings (ms since the page was opened): kept in localStorage.perfMarks and sent to the helper's log, see reportPerf().
  var marks = {};
  function mark(name) { marks[name] = Math.round(performance.now()); try { performance.mark(name); } catch (e) { /* not available */ } }
  mark('scripts');

  // Set by profiles.js (loaded before this file): {prefix, name, color, extraQ, hideApps}.
  var P = window.TV_PROFILE || {};
  function store(k, v) { // per-profile localStorage; store(k) reads JSON, store(k, v) writes
    try {
      if (arguments.length > 1) localStorage[(P.prefix || '') + k] = JSON.stringify(v);
      else return JSON.parse(localStorage[(P.prefix || '') + k] || 'null');
    } catch (e) { return null; }
  }

  // ---------- settings (saved on the TV in localStorage) ----------
  var LANGS = [['hi', 'Hindi'], ['en', 'English'], ['ta', 'Tamil'], ['te', 'Telugu'], ['ml', 'Malayalam'], ['kn', 'Kannada'],
    ['bn', 'Bengali'], ['mr', 'Marathi'], ['pa', 'Punjabi'], ['gu', 'Gujarati'], ['ko', 'Korean'], ['ja', 'Japanese'], ['es', 'Spanish'], ['fr', 'French']];
  var COUNTRIES = [['IN', 'India'], ['US', 'United States'], ['GB', 'United Kingdom'], ['CA', 'Canada'], ['AU', 'Australia'], ['AE', 'UAE'],
    ['SG', 'Singapore'], ['DE', 'Germany'], ['FR', 'France'], ['JP', 'Japan'], ['KR', 'South Korea'], ['BR', 'Brazil']];
  var S = {region: C.REGION, langs: ['fr'], services: C.SERVICES.filter(function (x) { return x.on; }).map(function (x) { return x.name; }),
    youtube: true, autoplay: true, hqImages: true, clock24: true, weatherCity: (window.KEYS || {}).WEATHER_CITY || 'Paris', iconShape: 'circle', mergeRows: true, newRow: true, liveTab: true, profileBtn: true, uiLang: 'fr', theme: 'google'};
  Object.assign(S, store('settings') || {});
  document.body.classList.toggle('shape-rounded', S.iconShape === 'rounded');
  // Settings → Theme; "?theme=tvos" in the address overrides it (handy for previews in a browser)
  var themeParam = /[?&]theme=(\w+)/.exec(location.search);
  document.body.classList.toggle('theme-tvos', (themeParam ? themeParam[1] : S.theme) === 'tvos');
  C.REGION = S.region;
  var SERVICES = C.SERVICES.filter(function (x) { return S.services.indexOf(x.name) >= 0; });
  function pickLabel() {
    return S.langs.length ? 'Popular in ' + LANGS.filter(function (l) { return S.langs.indexOf(l[0]) >= 0; }).map(function (l) { return l[1]; }).join(', ') : 'Trending today';
  }
  function langQ() { return (S.langs.length ? '&with_original_language=' + S.langs.join('%7C') : '') + (P.extraQ || ''); }

  // ---------- webOS luna bridge ----------
  function luna(uri, params) {
    return new Promise(function (ok, fail) {
      if (!onTV) return fail({errorText: 'not on webOS'});
      var b = new window.PalmServiceBridge(), done = false;
      b.onservicecallback = function (m) { done = true; var d = JSON.parse(m); d.returnValue === false ? fail(d) : ok(d); };
      b.call('luna://' + uri, JSON.stringify(params || {}));
      setTimeout(function () { if (!done) fail({errorText: 'timeout'}); }, 5000);
    });
  }
  function launch(id, params) {
    if (!onTV) return toast('Would open ' + id);
    luna('com.webos.applicationManager/launch', {id: id, params: params || {}})
      .catch(function (e) { toast('Could not open ' + id + ': ' + (e.errorText || e)); });
  }

  // ---------- apps: the TV denies listLaunchPoints to non-system apps, so probe our list ----------
  var apps = [];
  // Root helpers in the TV Home service (service/service.js), reached over the TV's loopback.
  // The quick settings' picture, sound, backlight, inputs and screen-off calls are served by the helper service (port 45621).
  function helper(path, body) {
    return fetch('http://127.0.0.1:45621' + path, body === undefined ? {} : {method: 'POST', body: JSON.stringify(body)}).then(function (r) { return r.json(); });
  }
  var HELPER_CALLS = {
    getAv: function () {
      return helper('/state').then(function (r) {
        return {returnValue: true, picture: {pictureMode: r.picture.mode, backlight: r.picture.backlight}, sound: {soundMode: r.sound.mode}};
      });
    },
    getInputs: function () {
      return helper('/inputs').then(function (r) {
        if (!r.inputs) return r;
        return {returnValue: true, inputs: r.inputs.map(function (i) { return {id: i.appId, label: i.name, connected: i.connected, active: i.active}; })};
      });
    },
    setPicture: function (p) { return helper('/picture', p.pictureMode ? {mode: p.pictureMode} : {backlight: p.backlight}); },
    setSound: function (p) { return helper('/sound', {mode: p.soundMode}); },
    screenOff: function () { return helper('/screen', {on: false}); }
  };
  function svc(name, params) {
    if (HELPER_CALLS[name]) return HELPER_CALLS[name](params || {});
    return fetch('http://127.0.0.1:45620/' + name, {method: 'POST', body: JSON.stringify(params || {})})
      .then(function (r) { return r.json(); });
  }
  // Icons are cached by app id and never refreshed, so the key carries a version: bump it whenever the icon the service picks
  // changes (e.g. a bigger size), or users keep the old copies for good. The unversioned key of earlier releases is deleted on load.
  var ICON_CACHE = 'appIcons.v2';
  function loadApps() {
    if (!onTV) { apps = C.APPS.slice(); return Promise.resolve(); }
    // Real installed apps and icons when the service is running (rooted TV); otherwise probe config.js's list.
    return svc('getApps').then(function (r) {
      if (!r.apps || !r.apps.length) throw new Error('no apps');
      var icons = {};
      try { icons = JSON.parse(localStorage.getItem(ICON_CACHE) || '{}'); localStorage.removeItem('appIcons'); } catch (e) { /* storage unavailable */ }
      apps = r.apps;
      return Promise.all(apps.map(function (a) {
        if (icons[a.id]) { a.img = icons[a.id]; return null; }
        return svc('getIcon', {id: a.id}).then(function (i) { if (i.icon) a.img = icons[a.id] = i.icon; }, function () {});
      })).then(function () { try { localStorage.setItem(ICON_CACHE, JSON.stringify(icons)); } catch (e) { /* too big or blocked */ } });
    }).catch(loadAppsFromHelper).catch(probeApps);
  }
  // The Launcher's helper service (rooted TV, port 45621) lists the installed apps and serves their real icons as
  // plain URLs, so no base64 copies are needed. The apps in config.js come first, in that order, with their short titles;
  // each keeps its bundled icon (a 130 px copy of the TV's own) as a fallback if the service stops answering.
  var HELPER = 'http://127.0.0.1:45621';
  var iconsRaw = null, iconsObj = {};   // parsed once per change: the icon cache is large
  function readIcons() { try { var raw = localStorage.getItem(ICON_CACHE) || '{}'; if (raw !== iconsRaw) { iconsObj = JSON.parse(raw); iconsRaw = raw; } return iconsObj; } catch (e) { return {}; } }
  function loadAppsFromHelper() {
    // what is plugged into each HDMI port (the service asks the TV); the last answer is kept for when the service is slow or away
    var names = {};
    try { names = JSON.parse(localStorage.getItem('inputNames') || '{}'); } catch (e) { /* storage unavailable */ }
    var inputs = fetch(HELPER + '/inputs').then(function (r) { return r.json(); }).then(function (r) {
      if (r.inputs) { names = {}; r.inputs.forEach(function (i) { names[i.appId] = i.name; }); try { localStorage.setItem('inputNames', JSON.stringify(names)); } catch (e) { /* ignore */ } }
    }).catch(function () {});
    return Promise.all([fetch(HELPER + '/apps').then(function (r) { return r.json(); }), inputs]).then(function (both) {
      var r = both[0];
      if (!r.apps || !r.apps.length) throw new Error('no apps');
      var known = {}, rank = {}, icons = readIcons(), missing = [];
      C.APPS.forEach(function (a, i) { known[a.id] = a; rank[a.id] = i; });
      apps = r.apps.map(function (a) {
        var k = known[a.id] || {}, url = a.icon ? HELPER + '/icon/' + encodeURIComponent(a.id) : undefined;
        if (url && !icons[a.id]) missing.push({id: a.id, url: url});
        return {id: a.id, title: names[a.id] || k.title || a.title, color: k.color || a.color || '#2c2c2e', icon: k.icon, img: icons[a.id] || url, removable: !!a.removable};
      }).sort(function (a, b) { return (rank[a.id] === undefined ? 1e4 : rank[a.id]) - (rank[b.id] === undefined ? 1e4 : rank[b.id]); });
      cacheIcons(missing); // keep them, so the icons are still there when the service is not
    });
  }
  // Fetches each icon once and stores it in the same cache as the service's own getIcon (a data URI by app id).
  function cacheIcons(list) {
    if (!list.length) return;
    var icons = readIcons();
    Promise.all(list.map(function (m) {
      return fetch(m.url).then(function (r) { return r.blob(); }).then(function (b) {
        return new Promise(function (ok) { var f = new FileReader(); f.onload = function () { icons[m.id] = String(f.result); ok(); }; f.onerror = ok; f.readAsDataURL(b); });
      }).catch(function () {});
    })).then(function () { try { localStorage.setItem(ICON_CACHE, JSON.stringify(icons)); } catch (e) { /* too big or blocked */ } });
  }
  function probeApps() {
    return Promise.all(C.APPS.map(function (a) {
      return luna('com.webos.applicationManager/getAppLoadStatus', {appId: a.id})
        .then(function (r) { return r.exist ? a : null; }, function () { return a; });
    })).then(function (list) { var icons = readIcons(); apps = list.filter(Boolean); apps.forEach(function (a) { if (icons[a.id]) a.img = icons[a.id]; }); });
  }
  // Apps row order and removed apps are per profile (store); profile.js's hideApps also applies.
  function visibleApps() {
    var hidden = (P.hideApps || []).concat(store('appHidden') || []), order = store('appOrder') || [];
    var rank = function (a) { var i = order.indexOf(a.id); return i < 0 ? 1e4 + apps.indexOf(a) : i; };
    return apps.filter(function (a) { return hidden.indexOf(a.id) < 0; }).sort(function (a, b) { return rank(a) - rank(b); });
  }
  function hiddenApps() {
    var gone = P.hideApps || [], hidden = store('appHidden') || [];
    return apps.filter(function (a) { return gone.indexOf(a.id) < 0 && hidden.indexOf(a.id) >= 0; });
  }
  function svcFor(name) {
    name = name.toLowerCase();
    return C.SERVICES.filter(function (s) { return name.indexOf(s.match) >= 0; })[0];
  }

  // ---------- data ----------
  function get(url) { return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }); }
  function tmdb(path, q) { return get('https://api.themoviedb.org/3/' + path + '?api_key=' + C.TMDB_KEY + '&language=' + C.LANG + (q || '')); }
  function fromTmdb(m, svc) {
    var type = m.media_type || (m.title ? 'movie' : 'tv'), date = m.release_date || m.first_air_date || '', pic = m.backdrop_path || m.poster_path; // poster when there's no backdrop
    return {
      title: m.title || m.name, sub: m.overview,
      meta: [date.slice(0, 4), type === 'movie' ? 'Movie' : 'Series', m.vote_average ? '★ ' + m.vote_average.toFixed(1) : ''].filter(Boolean).join('  ·  '),
      img: IMG + 'w500' + pic, bg: IMG + 'w1280' + pic, blur: IMG + 'w154' + pic,
      src: svc ? svc.name : pickLabel(), svc: svc, tmdb: {type: type, id: m.id}, pop: m.popularity || 0
    };
  }
  // The home refresh issues ~30 requests at once. They would queue in front of the ones a details page needs (TV.tmdb is not queued), so they go
  // through this queue instead: 4 at a time, and none starts while a page other than the home screen is open.
  var bgQueue = [], bgActive = 0, bgTimer2 = 0;
  function bgPump() {
    if (view !== 'home') { if (bgQueue.length && !bgTimer2) bgTimer2 = setTimeout(function () { bgTimer2 = 0; bgPump(); }, 800); return; }
    while (bgActive < 4 && bgQueue.length) {
      bgActive++;
      bgQueue.shift()().then(bgDone, bgDone);
    }
  }
  function bgDone() { bgActive--; bgPump(); }
  function lazyTmdb(path, q) {
    return new Promise(function (ok, fail) { bgQueue.push(function () { return tmdb(path, q).then(ok, fail); }); bgPump(); });
  }
  function mix(a, b) { var out = []; for (var i = 0; i < 20; i++) [a[i], b[i]].forEach(function (m) { if (m && m.backdrop_path) out.push(m); }); return out; }
  function providerOf(svc, providers) {
    var name = function (x) { return x.provider_name.toLowerCase(); };
    return providers.filter(function (x) { return name(x) === svc.match; })[0] || providers.filter(function (x) { return name(x).indexOf(svc.match) >= 0; })[0];
  }
  // A service's titles, most popular first: only what is INCLUDED in the subscription ("flatrate"). Without that TMDB also returns
  // what the service only rents or sells. `extra` narrows it (the dates of "New on …").
  function serviceRow(svc, providers, extra, title) {
    var p = providerOf(svc, providers);
    if (!p) return Promise.resolve(null);
    var q = '&watch_region=' + C.REGION + '&with_watch_providers=' + p.provider_id + '&with_watch_monetization_types=flatrate&sort_by=popularity.desc' + langQ();
    return Promise.all([lazyTmdb('discover/tv', q + ((extra && extra.tv) || '')), lazyTmdb('discover/movie', q + ((extra && extra.movie) || ''))]).then(function (rs) {
      return {title: title || 'Popular on ' + svc.name, svc: svc, items: mix(rs[0].results, rs[1].results).map(function (m) { return fromTmdb(m, svc); })};
    });
  }
  // Settings → Streaming rows: the services with similar catalogues (Netflix, Disney+, Canal+...) share one row, the others (Crunchyroll...)
  // keep their own, wherever they were in the list.
  // A row with only a card or two (TMDB knows few titles for some services in some countries) is not worth a row of its own.
  var MIN_ROW_ITEMS = 4;
  function arrangeServiceRows(rows, mergedTitle) {
    rows = rows.filter(function (r) { return r && r.items.length >= MIN_ROW_ITEMS || (r && S.mergeRows && r.svc.merge !== false); });
    if (!S.mergeRows) return rows;
    var group = rows.filter(function (r) { return r.svc.merge !== false; });
    if (group.length < 2) return rows;
    var merged = mergeServiceRows(group, mergedTitle), out = [], placed = false;
    rows.forEach(function (r) {
      if (r.svc.merge === false) out.push(r);
      else if (!placed && merged) { out.push(merged); placed = true; }
    });
    return out;
  }
  // One row for all of your services instead of a row each. Every list is sorted by TMDB's own popularity, which is the common yardstick,
  // but movies and series are not on the same scale: each title is measured against the 10th most popular of its own kind, then all
  // are ranked together. A title on several services appears once and says so; opening it goes to the first of them in your list.
  function mergeServiceRows(rows, title) {
    var byKey = {}, all = [];
    rows.filter(Boolean).forEach(function (row) {
      row.items.forEach(function (it) {
        var k = it.tmdb.type + ':' + it.tmdb.id, seen = byKey[k];
        if (seen) { if (seen.svcs.indexOf(it.svc) < 0) seen.svcs.push(it.svc); return; }
        it.svcs = [it.svc]; byKey[k] = it; all.push(it);
      });
    });
    if (!all.length) return null;
    var ref = {};
    ['movie', 'tv'].forEach(function (t) {
      var pops = all.filter(function (x) { return x.tmdb.type === t; }).map(function (x) { return x.pop; }).sort(function (a, b) { return b - a; });
      ref[t] = pops.length ? pops[Math.min(9, pops.length - 1)] || 1 : 1;
    });
    all.forEach(function (x) { x.score = x.pop / ref[x.tmdb.type]; });
    all.sort(function (a, b) { return b.score - a.score; });
    all.forEach(function (x) { x.src = x.svcs.map(function (s) { return s.name; }).join(', '); x.svc = x.svcs[0]; });
    return {title: title || 'Popular on your services', items: all.slice(0, 36)};
  }
  // ---------- Picked for you ----------
  // Built from YOUR history: the titles you saved or opened from this screen. TMDB gives, for each, the titles people who liked it liked;
  // they are scored (newer and saved titles count more, a title suggested by several of yours counts more) and kept only if one of YOUR
  // services includes it in the subscription. Nothing you already opened or saved is suggested. With no history yet, it falls back to
  // the best-rated titles on your services (see topRated). Needs one call per candidate to learn where it streams; answers are kept
  // for a day (localStorage "availCache.v1") so the home screen does not ask again.
  var AVAIL_KEY = 'availCache.v1', AVAIL_TTL = 24 * 3600e3, avail = null;
  function readAvail() { if (!avail) { try { avail = JSON.parse(localStorage.getItem(AVAIL_KEY) || '{}'); } catch (e) { avail = {}; } } return avail; }
  function saveAvail() {
    var a = readAvail(), keys = Object.keys(a).sort(function (x, y) { return a[y].at - a[x].at; });
    keys.slice(500).forEach(function (k) { delete a[k]; });
    try { localStorage.setItem(AVAIL_KEY, JSON.stringify(a)); } catch (e) { /* full: asked again next time */ }
  }
  // ids of the providers that include a title in the subscription, in your region
  function flatrateIds(type, id) {
    var a = readAvail(), k = type + ':' + id, e = a[k];
    if (e && Date.now() - e.at < AVAIL_TTL) return Promise.resolve(e.ids);
    return lazyTmdb(type + '/' + id + '/watch/providers').then(function (r) {
      var here = (r.results || {})[C.REGION] || {};
      var ids = (here.flatrate || []).map(function (p) { return p.provider_id; });
      a[k] = {at: Date.now(), ids: ids};
      return ids;
    });
  }
  // runs fn over list with at most `size` calls at a time; resolves with the results in order (null where one failed)
  function pool(list, size, fn) {
    var out = new Array(list.length), next = 0;
    function worker() {
      var i = next++;
      if (i >= list.length) return Promise.resolve();
      return fn(list[i], i).then(function (v) { out[i] = v; }, function () { out[i] = null; }).then(worker);
    }
    var ws = [];
    for (var k = 0; k < Math.min(size, list.length); k++) ws.push(worker());
    return Promise.all(ws).then(function () { return out; });
  }
  function keyOf(x) { return x.tmdb.type + ':' + x.tmdb.id; }
  function minePerProvider(providers) {
    var mine = {};
    SERVICES.forEach(function (s) { var p = providerOf(s, providers); if (p) mine[p.provider_id] = s; });
    return mine;
  }
  function forYou(providers) {
    var mine = minePerProvider(providers), saved = store('watchlist') || [], opened = store('recent') || [], got = {}, seeds = [], owned = {}, savedKeys = {};
    // what you marked as seen counts most (it is what you really watched), and nothing seen or skipped is ever suggested
    seen.slice(0, 4).forEach(function (x) { savedKeys[keyOf(x)] = 1; });
    saved.forEach(function (x) { if (x.tmdb) savedKeys[keyOf(x)] = 1; });
    Object.keys(synced).forEach(function (k) { owned[k] = 1; });
    skipped.forEach(function (x) { owned[keyOf(x)] = 1; });
    seen.slice(0, 4).concat(opened, saved).forEach(function (x) { if (x && x.tmdb) { owned[keyOf(x)] = 1; if (!got[keyOf(x)]) { got[keyOf(x)] = 1; seeds.push(x); } } });
    seen.forEach(function (x) { owned[keyOf(x)] = 1; });
    var seenOnly = Object.assign({}, synced); seen.forEach(function (x) { seenOnly[keyOf(x)] = 1; }); skipped.forEach(function (x) { delete seenOnly[keyOf(x)]; });
    seeds = seeds.slice(0, 8);
    if (!seeds.length || !Object.keys(mine).length) return Promise.resolve([]);
    return pool(seeds, 4, function (sd) { return lazyTmdb(sd.tmdb.type + '/' + sd.tmdb.id + '/recommendations').then(function (r) { return r.results || []; }); }).then(function (lists) {
      var cand = {};
      lists.forEach(function (res, si) {
        var weight = (1 - si * 0.08) * (savedKeys[keyOf(seeds[si])] ? 1.4 : 1);
        (res || []).forEach(function (m, rank) {
          var type = m.media_type || (m.title ? 'movie' : 'tv'), k = type + ':' + m.id;
          if (!m.backdrop_path || type === 'person' || (owned[k] && !(seenOnly[k] && !savedKeys[k] && renewed({tmdb: {type: type, id: m.id}})))) return;
          var gain = weight * (1 - rank / 25) * (0.6 + Math.min(m.vote_average || 0, 9) / 15);
          var c = cand[k] || (cand[k] = {m: m, type: type, score: 0, best: 0, why: ''});
          c.score += gain;
          if (gain > c.best) { c.best = gain; c.why = seeds[si].title; }
        });
      });
      var ranked = Object.keys(cand).map(function (k) { return cand[k]; }).sort(function (x, y) { return y.score - x.score; }).slice(0, 45);
      return pool(ranked, 6, function (c) { return flatrateIds(c.type, c.m.id); }).then(function (ids) {
        saveAvail();
        var out = [];
        ranked.forEach(function (c, i) {
          var svcs = [];
          (ids[i] || []).forEach(function (pid) { if (mine[pid] && svcs.indexOf(mine[pid]) < 0) svcs.push(mine[pid]); });
          if (!svcs.length) return;           // not on any of your services
          var it = fromTmdb(c.m, svcs[0]);
          it.svcs = svcs; it.why = true; it.src = 'Because you viewed ' + c.why;
          out.push(it);
        });
        return out.slice(0, 30);
      });
    });
  }
  // The fallback (no history yet, or too few suggestions): the best-rated titles included in your subscriptions.
  function topRated(providers) {
    var ids = Object.keys(minePerProvider(providers));
    if (!ids.length) return Promise.resolve([]);
    var q = '&watch_region=' + C.REGION + '&with_watch_providers=' + ids.join('%7C') + '&with_watch_monetization_types=flatrate&sort_by=vote_average.desc' + langQ();
    return Promise.all([lazyTmdb('discover/movie', q + '&vote_count.gte=1500'), lazyTmdb('discover/tv', q + '&vote_count.gte=600')]).then(function (rs) {
      return mix(rs[0].results, rs[1].results).map(function (m) { var it = fromTmdb(m); it.why = true; it.src = 'Top rated on your services'; return it; });
    });
  }
  var NEW_DAYS = 150;
  function ago0(days) { return new Date(Date.now() - days * 864e5).toISOString().slice(0, 10); }
  function recentWindow() {
    return {tv: '&first_air_date.gte=' + ago0(NEW_DAYS) + '&first_air_date.lte=' + ago0(0) + '&vote_count.gte=3',
      movie: '&primary_release_date.gte=' + ago0(NEW_DAYS) + '&primary_release_date.lte=' + ago0(0) + '&vote_count.gte=3'};
  }

  function youtube() {
    return get('https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&chart=mostPopular&maxResults=20&regionCode=' + C.REGION + '&key=' + C.YT_KEY)
      .then(function (r) {
        return {title: 'Trending on YouTube', items: r.items.map(function (v) {
          var t = v.snippet.thumbnails, img = t.medium.url, big = (t.maxres || t.standard || t.high).url;
          var views = +(v.statistics && v.statistics.viewCount) || 0;
          return {title: v.snippet.title, sub: v.snippet.description, img: img, bg: big, blur: t.default.url, src: 'YouTube',
            meta: v.snippet.channelTitle + (views ? '  ·  ' + (views >= 1e6 ? (views / 1e6).toFixed(1) + 'M' : Math.round(views / 1e3) + 'K') + ' views' : ''),
            svc: {name: 'YouTube', app: 'youtube.leanback.v4'}, params: {contentTarget: 'https://www.youtube.com/tv?v=' + v.id}};
        })};
      });
  }

  // Continue watching: titles opened from this home screen (other apps don't share their history).
  var recent = [];
  recent = store('recent') || [];
  function remember(it) {
    var keep = {title: it.title, sub: it.sub, meta: it.meta, img: it.img, bg: it.bg, blur: it.blur, src: it.src, svc: it.svc, params: it.params, tmdb: it.tmdb, at: Date.now()};
    recent = [keep].concat(recent.filter(function (x) { return x.title !== it.title; })).slice(0, 12);
    store('recent', recent);
    if (window.TV && window.TV.onOpened) window.TV.onOpened(keep);
    buildRows();
  }
  // Full-screen pictures. A picture that fills the screen must be sharp: it needs at least MIN_FULL pixels of width (the TV is 1080p, but below that the
  // art is visibly soft once stretched, and TMDB holds many 1280 or 1920 px backdrops). For each title we ask TMDB once for all its text-free backdrops, keep the widest,
  // and remember {path, w} for 30 days. A title with no backdrop that wide is never shown full-screen (hero, ambient slideshow, details page): only as a card.
  var BEST_KEY = 'bgBest.v2', BEST_TTL = 30 * 864e5, MIN_FULL = 2560, best = null;
  function bestMap() { if (!best) { try { best = JSON.parse(localStorage.getItem(BEST_KEY) || '{}'); } catch (e) { best = {}; } } return best; }
  function bkey(it) { return it.tmdb.type + ':' + it.tmdb.id; }
  function info(it) { var e = it && it.tmdb && bestMap()[bkey(it)]; return e && e.at ? e : null; }
  function fullOk(it) { var e = info(it); return !!(e && e.path && e.w >= MIN_FULL); }
  function useBest(it, path) { it.bg = IMG + 'w1280' + path; it.blur = IMG + 'w154' + path; }
  function applyBest(list) { (list || []).forEach(function (it) { var e = info(it); if (e && e.path) useBest(it, e.path); }); }
  function saveBest() { try { localStorage.setItem(BEST_KEY, JSON.stringify(bestMap())); } catch (e) { /* storage full: asked again next time */ } }
  // the widest text-free backdrop among TMDB's list (details.js passes the list it already has)
  function noteBackdrops(it, list) {
    var top = (list || []).filter(function (b) { return !b.iso_639_1; }).sort(function (a, b) { return b.width - a.width || b.vote_average - a.vote_average; })[0];
    var e = bestMap()[bkey(it)] = {path: top ? top.file_path : null, w: top ? top.width : 0, at: Date.now()};
    if (e.path) useBest(it, e.path);
    return e;
  }
  // the picture to put full-screen for a title: TMDB's full-size file (or the 1280 one when Settings → Picture quality says Standard), or '' when none is good enough
  function fullBg(it) {
    var e = info(it);
    if (!e || !e.path || e.w < MIN_FULL) return '';
    return IMG + (S.hqImages !== false ? 'original' : 'w1280') + e.path;
  }
  // the slideshow draws from every card: learn their pictures quietly, a few at a time, once the home screen is up (answers are kept 30 days)
  var prefetched = false;
  function prefetchBest() {
    if (prefetched) return; prefetched = true;
    var items = []; base.forEach(function (row) { (row.items || []).forEach(function (it) { if (it.tmdb) items.push(it); }); });
    refineBest(items.slice(0, 120), true).then(function () { applyBest(items); });
  }
  // `quiet`: through the home refresh's queue (nobody is waiting for the answer); otherwise straight away (a details page or the slideshow wants it now)
  function refineBest(list, quiet) {
    var m = bestMap(), todo = (list || []).filter(function (it) { var e = info(it); return it.tmdb && (!e || Date.now() - e.at > BEST_TTL); });
    return pool(todo, 4, function (it) {
      return (quiet ? lazyTmdb : tmdb)(it.tmdb.type + '/' + it.tmdb.id + '/images', '&include_image_language=null').then(function (r) {
        noteBackdrops(it, r.backdrops);
        if (heroItems[heroIdx] === it && view === 'home') showHero();
      });
    }).then(saveBest);
  }
  // Seen / not interested: what the recommendations must not suggest again. `seen` holds the titles you marked (with what a card needs),
  // `synced` the keys ("movie:603") that came from Trakt or an import (no card data), `skipped` the titles you said you are not interested in.
  var seen = store('seen') || [], skipped = store('skipped') || [], synced = store('syncedKeys') || {}, seenListeners = [];
  function skey(x) { return x.tmdb.type + ':' + x.tmdb.id; }
  function isSeen(x) { var k = skey(x); return !!synced[k] || seen.some(function (y) { return skey(y) === k; }); }
  function isSkipped(x) { var k = skey(x); return skipped.some(function (y) { return skey(y) === k; }); }
  function slim(x) { return {title: x.title, sub: x.sub, meta: x.meta, img: x.img, bg: x.bg, blur: x.blur, src: x.src, tmdb: x.tmdb}; }
  function setSeen(x, on) {
    var k = skey(x);
    seen = seen.filter(function (y) { return skey(y) !== k; });
    // finished: it leaves "Continue watching" (a title you marked yourself; what Trakt says is not used, a series there is "seen" from its first episode)
    if (on) { recent = recent.filter(function (y) { return !y.tmdb || skey(y) !== k; }); store('recent', recent); cont = cont.filter(function (y) { return !y.tmdb || skey(y) !== k; }); store('continueTrakt', cont); }
    if (on) { var c = slim(x); c.seenAt = Date.now(); seen.unshift(c); seen = seen.slice(0, 200); skipped = skipped.filter(function (y) { return skey(y) !== k; }); store('skipped', skipped); }
    else if (synced[k]) { delete synced[k]; store('syncedKeys', synced); }
    store('seen', seen);
    seenListeners.forEach(function (fn) { try { fn(x, on); } catch (e) { /* a listener must not break the screen */ } });
    buildRows();
  }
  function setSkipped(x, on) {
    var k = skey(x);
    skipped = skipped.filter(function (y) { return skey(y) !== k; });
    if (on) { skipped.unshift(slim(x)); skipped = skipped.slice(0, 300); }
    store('skipped', skipped);
    buildRows();
  }
  // titles finished elsewhere (Trakt) shown in "Recently finished": added quietly, nothing is sent back
  function importSeen(cards) {
    var have = {}, n = 0;
    seen.forEach(function (y) { have[skey(y)] = 1; });
    cards.forEach(function (x) {
      var k = skey(x); if (have[k]) return;
      var c = slim(x); c.seenAt = x.seenAt || Date.now(); seen.push(c); have[k] = 1; n++;
      recent = recent.filter(function (y) { return !y.tmdb || skey(y) !== k; });
    });
    if (!n) return 0;
    seen.sort(function (a, b) { return (b.seenAt || 0) - (a.seenAt || 0); }); seen = seen.slice(0, 200);
    store('seen', seen); store('recent', recent); buildRows();
    return n;
  }
  // keys learnt from outside ({"movie:603": timestamp}): kept as plain keys, they only exclude titles
  function mergeSynced(map) {
    var n = 0;
    Object.keys(map || {}).forEach(function (k) { if (!synced[k]) { synced[k] = map[k]; n++; } });
    if (n) { store('syncedKeys', synced); buildRows(); }
    return n;
  }
  // rows of the home screen without what you have seen (only in the suggestion rows) or are not interested in (everywhere)
  function unwanted(row, skipKeys, seenKeys) {
    var strict = row.title === 'Picked for you' || /^New on /.test(row.title);
    if (!row.items) return row;
    return Object.assign({}, row, {items: row.items.filter(function (it) { var k = it.tmdb && skey(it); return !it.tmdb || !(skipKeys[k] || (strict && seenKeys[k] && !renewed(it))); })});
  }
  // "Continue watching": what Trakt says you are in the middle of (when connected), then the titles you opened from here that you did not finish
  var cont = store('continueTrakt') || [], dismissed = store('contDismissed') || {};
  function continuing() {
    // One list, newest first, whatever the source. Trakt knows what you scrobbled or marked there (its date is when), TV Home knows what you opened from here (its date is when):
    // Crunchyroll and most apps tell Trakt nothing, so Trakt's dates can be weeks old for a series you started yesterday. A title in both keeps Trakt's card (next episode, progress)
    // and the more recent of the two dates. A movie you finished leaves it. A series you marked finished comes back when Trakt reports an episode you have not seen
    // (a new one aired): Trakt's card is trusted, our own "opened" entries are not (marking it finished already dropped those). A title you removed by hand stays out until
    // something newer than the removal happens to it (you open it again).
    var byKey = {}, out = [];
    function mine(x) { var k = skey(x); return seen.some(function (y) { return skey(y) === k; }); }
    // a finished series: only Trakt's "Up next" (an episode really waits) counts; a "Resume" is a pause Trakt kept from long ago and proves nothing
    cont.forEach(function (x) { if (x.tmdb && (!mine(x) || (x.tmdb.type === 'tv' && /^Up next/.test(x.cap || '')))) byKey[skey(x)] = x; });
    recent.forEach(function (x) {
      if (!x.tmdb) return out.push(x);
      var k = skey(x);
      if (mine(x) || (x.tmdb.type === 'movie' && synced[k])) return;       // finished (a movie Trakt has watched is done; a series is only started)
      var t = byKey[k];
      if (!t) byKey[k] = x;
      else if ((x.at || 0) > (t.at || 0)) byKey[k] = Object.assign({}, t, {at: x.at});
    });
    // A series followed episode by episode (features/episodes.js) knows better than both: its card names the next episode, it comes back when a new one airs
    // (even marked finished), and it leaves the row once you are up to date with what has aired.
    var E = window.TV && window.TV.episodes;
    if (E) {
      E.cards().forEach(function (c) { var k = skey(c), t = byKey[k]; byKey[k] = t ? Object.assign({}, t, {cap: c.cap, cont: true, at: Math.max(t.at || 0, c.at || 0)}) : c; });
      Object.keys(byKey).forEach(function (k) { if (E.upToDate(k)) delete byKey[k]; });
    }
    // the next film of a saga you are going through (features/sagas.js)
    var G = window.TV && window.TV.sagas;
    if (G) G.cards().forEach(function (c) { var k = skey(c); if (!byKey[k] && !mine(c)) byKey[k] = c; });
    Object.keys(byKey).forEach(function (k) { if (!(dismissed[k] && (byKey[k].at || 0) <= dismissed[k])) out.push(byKey[k]); });
    out.sort(function (a, b) { return (b.at || 0) - (a.at || 0); });
    return out.slice(0, 20);
  }
  function isContinuing(x) { var k = skey(x); return continuing().some(function (y) { return y.tmdb && skey(y) === k; }); }
  // take a title off "Continue watching" by hand (on = false puts it back)
  function dismissContinue(x, on) {
    var k = skey(x);
    if (on) dismissed[k] = Date.now(); else delete dismissed[k];
    store('contDismissed', dismissed); buildRows();
  }
  function setContinue(list) { cont = list; store('continueTrakt', list); buildRows(); }
  function ago(t) {
    var m = Math.round((Date.now() - t) / 60000);
    return m < 60 ? (m || 1) + ' min ago' : m < 1440 ? Math.round(m / 60) + ' hr ago' : Math.round(m / 1440) + ' days ago';
  }

  // OK on a title → open the service that streams it.
  // Deep links: Wikidata maps TMDB ids to a service's own title id (Netflix: P1874). Cached per title;
  // falls back to just opening the app when there's no match or Wikidata is slow.
  var DEEP = {
    netflix: {prop: 'P1874', params: function (id) { return {contentTarget: 'm=https://www.netflix.com/title/' + id + '&source_type=4'}; }},
    // JioHotstar: same link LG's voice search sends, minus /watch (that one needs an episode, this opens the show).
    hotstar: {prop: 'P11049', wait: 5000,
      lookup: function (it) { // JustWatch first (via the service), Wikidata if that finds nothing
        return svc('justwatchId', {title: it.title, tmdbId: it.tmdb.id, provider: 'hotstar'})
          .then(function (r) { return r.id || wikidataId(it, 'P11049'); }, function () { return wikidataId(it, 'P11049'); });
      },
      params: function (id) { return {contentTarget: 'https://livingroom.hotstar.com/' + id + '?utm_source=lgtv&utm_medium=partner_homepage'}; }},
    // Prime takes Amazon's title id (as LG's own voice search sends it); the service finds it by title.
    amazon: {wait: 5000, lookup: function (it) { return svc('primeGti', {title: it.title}).then(function (r) { return r.gti || null; }); },
      params: function (gti) { return {contentTarget: gti}; }},
    // Below: the id LG's own catalog gives for the title (the TV's search), found by the helper service. Tried on a C4 (France), Dec 2026:
    // Canal+ opens the series or film page. Disney+ plays films (page=play); its series links (page=browse) end on an error, and the catalog has
    // no episode links, so a Disney+ series opens the app. Apple TV opened Severance (not checked further, no subscription).
    'com.disney.disneyplus-prod': {lookup: lgCatalog('DISNEY', /^page=play&/), params: function (id) { return {contentTarget: id}; }},
    canalplus: {lookup: lgCatalog('CANALPLUS'), params: function (id) { return {contentTarget: id}; }},
    'com.apple.appletv': {lookup: lgCatalog('APPLETV'), params: function (id) { return {contentTarget: id}; }}
  };
  // A lookup for DEEP: the title of that provider in LG's catalog that is the same kind (film or series) and the same one, optionally only ids that match `only`.
  // Same one: the same name, or (the apps name titles their own way: "Marvel Studios' Capitaine America : Le Soldat de l'hiver" for TMDB's "Captain America :
  // Le Soldat de l'hiver") released the same year, give or take one, sharing the most words of 4+ letters with TMDB's name (at least one).
  function lgCatalog(provider, only) {
    var norm = function (s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
    var words = function (s) { return norm(s).split(' ').filter(function (w) { return w.length >= 4; }); };
    return function (it) {
      return helper('/catalog', {query: it.title}).then(function (r) {
        var type = it.tmdb.type === 'movie' ? 'movie' : 'tvshow', year = +((it.meta || '').match(/\b(19|20)\d\d\b/) || [0])[0], mine = words(it.title);
        var list = (r.items || []).filter(function (x) { return x.provider === provider && x.type === type && (!only || only.test(x.id)); });
        var best = null, most = 0;
        list.forEach(function (x) {
          if (norm(x.title) === norm(it.title)) { best = x; most = 1e3; return; }
          if (!year || !x.year || Math.abs(x.year - year) > 1) return;
          var shared = words(x.title).filter(function (w) { return mine.indexOf(w) >= 0; }).length;
          if (shared > most) { best = x; most = shared; }
        });
        if (!best && year) {   // last resort, for names with no word in common (Disney+ uses Quebec titles: "Sens dessus dessous 2" for "Vice-versa 2"):
          var nums = function (s) { return (norm(s).match(/\b\d+\b/g) || []).join(' '); };     // the only one of that exact year, with the same numbers (sequels)
          var same = list.filter(function (x) { return +x.year === year && nums(x.title) === nums(it.title); });
          if (same.length === 1) best = same[0];
        }
        return best ? best.id : null;
      });
    };
  }
  function wikidataId(it, prop) {
    var q = 'SELECT ?v WHERE { ?i wdt:' + (it.tmdb.type === 'movie' ? 'P4947' : 'P4983') + ' "' + it.tmdb.id + '" ; wdt:' + prop + ' ?v } LIMIT 1';
    return get('https://query.wikidata.org/sparql?format=json&query=' + encodeURIComponent(q))
      .then(function (r) { var b = r.results.bindings[0]; return b ? b.v.value : null; });
  }
  function deepParams(it, app) {
    var d = DEEP[app];
    if (!d || !it.tmdb) return Promise.resolve(null);
    var key = 'v3:' + app + ':' + it.tmdb.type + ':' + it.tmdb.id, cache = {}; // v3: LG's catalog added (v2: JustWatch), retry old misses
    try { cache = JSON.parse(localStorage.deepIds || '{}'); } catch (e) { /* storage unavailable */ }
    if (key in cache) return Promise.resolve(cache[key] && d.params(cache[key]));
    var find = d.lookup ? d.lookup(it) : wikidataId(it, d.prop);
    var lookup = find.then(function (id) {
      cache[key] = id;
      try { localStorage.deepIds = JSON.stringify(cache); } catch (e) { /* storage unavailable */ }
      return id && d.params(id);
    });
    var timeout = new Promise(function (ok) { setTimeout(function () { ok(null); }, d.wait || 2500); });
    return Promise.race([lookup, timeout]).catch(function () { return null; });
  }
  // Apps with no deep link but the TV's own keyboard (Crunchyroll): the helper types the title into their search, the first time a text field opens there.
  // The English title: those apps list most series by it (an anime's French title on TMDB is often not theirs).
  var PRETYPE_APPS = ['com.crunchyroll.webapp'];
  function pretype(it, svc) {
    if (!onTV || PRETYPE_APPS.indexOf(svc.app) < 0 || !it.tmdb) return;
    get('https://api.themoviedb.org/3/' + it.tmdb.type + '/' + it.tmdb.id + '?api_key=' + C.TMDB_KEY + '&language=en-US')
      .then(function (d) { return d.name || d.title || it.title; }, function () { return it.title; })
      .then(function (text) { return helper('/pretype', {app: svc.app, text: text}); })
      .catch(function () { /* no helper: nothing typed */ });   // no message: TV Home is behind the app by then, and it showed on the way back
  }
  function launchTitle(it, svc) {
    pretype(it, svc);
    if (it.params) return launch(svc.app, it.params);
    deepParams(it, svc.app).then(function (params) { launch(svc.app, params || undefined); });
  }
  function openItem(it) {
    if (it.svc) { remember(it); return launchTitle(it, it.svc); }
    tmdb(it.tmdb.type + '/' + it.tmdb.id + '/watch/providers').then(function (r) {
      var reg = r.results[C.REGION] || {}, list = (reg.flatrate || []).concat(reg.ads || [], reg.free || []), svc;
      for (var i = 0; i < list.length && !svc; i++) { svc = svcFor(list[i].provider_name); if (svc && S.services.indexOf(svc.name) < 0) svc = null; }
      svc ? (remember(Object.assign({}, it, {svc: svc})), launchTitle(it, svc)) : toast('“' + it.title + '” isn’t on your services in ' + C.REGION);
    }).catch(function () { toast('Could not look up where to watch'); });
  }

  // ---------- render ----------
  var rowsData = [], heroItems = [], base = [], rowProviders = [];
  var rowsTimer = 0;
  function buildRows() {
    rowsStale = false;
    var extra = rowProviders.map(function (fn) { return fn(); }).filter(Boolean);
    // the apps come first, right under the featured titles: most evenings the plan is "open Netflix / YouTube", one press down
    var head = base.slice(0, 2), skipKeys = {}, seenKeys = Object.assign({}, synced);   // sets: the rows hold hundreds of cards
    skipped.forEach(function (x) { skipKeys[skey(x)] = 1; }); seen.forEach(function (x) { seenKeys[skey(x)] = 1; });
    if (head[1] && head[1].apps) head.reverse();
    rowsData = head.concat([{title: 'Continue watching', items: continuing()}], extra, base.slice(2)).map(function (row) { return unwanted(row, skipKeys, seenKeys); })
      .filter(function (x) { return (x.apps || x.items).length; });
    if (base.length) render();
  }
  // Translate a freshly built piece of the page before it is attached: the translator's observer would otherwise walk every new
  // element after the script ends (~350 ms on the TV for the home screen). Marked nodes are skipped by the observer.
  function i18n(node) { if (window.I18N) window.I18N.done(node); return node; }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; }
  function esc(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }

  function appTile(a) {
    var t = el('div', 'app f');
    t.innerHTML = '<div class="disc" style="background:' + a.color + '">' +
      (a.img || a.icon ? '<img src="' + (a.img || 'icons/' + a.icon) + '" alt="" decoding="async">' : '<span class="txt">' + esc(a.title) + '</span>') + '</div><div class="cap">' + esc(a.title) + '</div>';
    var pic = t.querySelector('img');
    if (pic && a.img && a.icon) pic.onerror = function () { pic.onerror = null; pic.src = 'icons/' + a.icon; };
    t.onok = function () { editing ? editApp(a) : launch(a.id); };
    t.app = a;
    return t;
  }
  // Edit mode for the app lists: OK on an app opens Move / Remove instead of launching it.
  var editing = false;
  var PENCIL = '<svg viewBox="0 0 24 24" style="width:46px;height:46px"><path fill="currentColor" d="M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25zM20.7 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>';
  var CHECK = '<svg viewBox="0 0 24 24" style="width:50px;height:50px"><path fill="currentColor" d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>';
  // The Apps tab in edit mode: the apps of the home screen on top, the hidden ones below, and a bar to choose what OK does on a tile:
  // hide / show it, or pick it up to put it elsewhere in the order.
  var editMode = 'hide', pendingRemove = '', pendingT = 0;
  function editTile() {
    var t = el('div', 'app f edit-tile', '<div class="disc">' + PENCIL + '</div><div class="cap">Edit apps</div>');
    t.onok = startEditing;
    return t;
  }
  function startEditing() { if (view !== 'apps') setView('apps'); setEditing(true); }
  function renderEditBar() {
    var bar = $('editbar'); bar.hidden = !editing; bar.innerHTML = '';
    if (!editing) return;
    [['hide', 'Hide / show'], ['order', 'Reorder'], ['remove', 'Uninstall']].forEach(function (m, i) {
      var c = el('span', 'chip f' + (editMode === m[0] ? ' sel' : ''), m[1]);
      c.onok = function () { endMove(); pendingRemove = ''; editMode = m[0]; renderEditBar(); buildNav(); focusEl(bar.children[i]); };
      bar.appendChild(c);
    });
    var done = el('span', 'chip f', 'Done'); done.onok = function () { setEditing(false); }; bar.appendChild(done);
  }
  function setEditing(on) {
    editing = on;
    document.body.classList.toggle('editing', editing);
    if (!editing) endMove();
    editMode = 'hide';
    buildGrid(); buildNav();   // only the grid: the rows behind it do not change by entering or leaving the edit mode
    if (editing) { pos.r = 1; pos.c = 0; focus(); }
    else { var tiles = document.querySelectorAll('.edit-tile'); for (var i = 0; i < tiles.length; i++) if (tiles[i].offsetParent) { focusEl(tiles[i]); break; } }
    toast(editing ? 'Edit mode: choose Hide / show, Reorder or Uninstall, then OK on an app' : 'Done');
  }
  // OK on an app in edit mode.
  function editApp(a) {
    if (editMode === 'remove') return uninstallApp(a);
    if (editMode === 'hide') {
      var hidden = store('appHidden') || [], i = hidden.indexOf(a.id);
      if (i < 0) hidden.push(a.id); else hidden.splice(i, 1);
      store('appHidden', hidden); refreshApps();   // focus stays where it is: the next app slides into its place, handy to hide several in a row
      toast(i < 0 ? a.title + ' hidden from the home screen' : a.title + ' shown on the home screen');
    } else if (hiddenApps().some(function (h) { return h.id === a.id; })) {
      toast('Show it on the home screen first');
    } else {
      moving = a.id; focusApp(a.id); var t = document.querySelector('.focus'); if (t) t.classList.add('moving');
      toast('Left / right to move, OK when done');
    }
  }
  // Uninstall: a second OK on the same app within 4 s confirms (it cannot be undone from here: the app comes back from LG Content Store). The helper service does it, and only
  // for apps the TV says are removable and that this setup does not depend on; the others get a message instead.
  function uninstallApp(a) {
    if (!onTV) return toast('Uninstalling needs the TV');
    if (!a.removable) return toast(a.title + ' cannot be uninstalled');
    if (pendingRemove !== a.id) {
      pendingRemove = a.id; clearTimeout(pendingT); pendingT = setTimeout(function () { pendingRemove = ''; }, 4000);
      return toast('Press OK again to uninstall ' + a.title);
    }
    pendingRemove = ''; clearTimeout(pendingT);
    toast('Uninstalling ' + a.title + '…');
    fetch(HELPER + '/uninstall', {method: 'POST', body: JSON.stringify({id: a.id})}).then(function (r) { return r.json(); }).then(function (r) {
      if (!r.returnValue) return toast('Could not uninstall ' + a.title);
      // gone from the TV: forget it here too (hidden, order) and draw the lists again
      var hidden = (store('appHidden') || []).filter(function (id) { return id !== a.id; }), order = (store('appOrder') || []).filter(function (id) { return id !== a.id; });
      store('appHidden', hidden); store('appOrder', order);
      return loadApps().then(function () { refreshApps(); toast(a.title + ' uninstalled'); });
    }, function () { toast('The TV service is not available'); });
  }
  // LG's own home screen, from the Apps tab. TV Home opens in its place everywhere else; the helper service lets LG's stay in front for a short while when asked here.
  function lgHomeTile() {
    var t = el('div', 'app f', '<div class="disc" style="background:#a50034"><svg viewBox="0 0 24 24" style="width:54px;height:54px"><path fill="currentColor" d="M12 3 2 12h3v8h5v-6h4v6h5v-8h3L12 3z"/></svg></div><div class="cap">LG Home</div>');
    t.onok = function () {
      if (!onTV) return toast('LG Home needs the TV');
      fetch(HELPER + '/lghome', {method: 'POST', body: '{}'}).then(function (r) { return r.json(); }).then(function (r) { if (!r.returnValue) toast('Could not open LG Home'); }, function () { toast('The TV service is not available'); });
    };
    return t;
  }
  // ONE way to slide a horizontal row (home rows, the details page, its episodes, the pointer at the edge, the settings chips all use it).
  // Where the focused card stops: the middle of the screen on the home screen, the left margin on a page of its own (a view: details), and the row never slides
  // past its ends, so the first and last cards leave no empty gap.
  function stripMax(strip) {
    var last = strip.lastElementChild, left = strip.parentNode.getBoundingClientRect().left, width = document.documentElement.clientWidth || 1920;
    if (!last) return 0;
    var end = last.offsetLeft + last.offsetWidth;
    return Math.max(0, views[view] ? end - (width - left - 72) : end + 2 * left - width);
  }
  function stripX(strip) { return -(parseFloat((strip.style.transform.match(/-?[\d.]+/) || [0])[0]) || 0); }   // how far it is slid now
  function stripTarget(e) {   // how far the row must slide for e to be where the focus goes
    var strip = e.parentNode, left = strip.parentNode.getBoundingClientRect().left, width = document.documentElement.clientWidth || 1920;
    var x = views[view] ? e.offsetLeft : left + e.offsetLeft + e.offsetWidth / 2 - width / 2;
    return Math.max(0, Math.min(x, stripMax(strip)));
  }
  function slideStrip(strip, x, instant) {
    heat(strip);
    if (instant) strip.style.transition = 'none';
    strip.style.transform = 'translateX(' + -x + 'px)';
    if (instant) { void strip.offsetWidth; strip.style.transition = ''; }
  }
  function revealCard(e, instant) { slideStrip(e.parentNode, stripTarget(e), instant); }   // the card e is where it goes
  function nudgeStrip(strip, dir) {   // one card that way; false at the end
    var kids = strip.children, step = kids.length > 1 ? kids[1].offsetLeft - kids[0].offsetLeft : 378, cur = stripX(strip), x = Math.max(0, Math.min(cur + dir * step, stripMax(strip)));
    if (x === cur) return false;
    slideStrip(strip, x); return true;
  }
  function focusEl(e) { for (var r = 0; r < nav.length; r++) { var c = nav[r].indexOf(e); if (c >= 0) { pos.r = r; pos.c = c; focus(); return; } } }
  // a small tick on the card of a title you saw: a film marked seen, a series whose aired episodes are all seen (episodes.js; Trakt's "seen" only means started)
  function seenTick(it) {
    if (!it.tmdb || it.cont) return false;
    if (it.tmdb.type === 'movie') return isSeen(it);
    return !!(window.TV && window.TV.episodes && window.TV.episodes.complete(it));
  }
  // the tag of a card: a new season (see episodes.js), else a new episode of a series in Continue watching (its caption says so)
  function newTag(it) { return newSeasonOf(it) ? 'New season' : /^New episode/.test(it.cap || '') ? 'New episode' : ''; }
  function newSeasonOf(it) { var E = window.TV && window.TV.episodes; return !!(E && E.newSeason && E.newSeason(it)); }
  // a series you saw with an episode out since is a suggestion like any other (see features/episodes.js: renewed); its data is fetched in the background when not known
  function renewed(it) { var E = window.TV && window.TV.episodes; if (!E || !it.tmdb || it.tmdb.type !== 'tv') return false; E.warm(it); return E.renewed(it); }
  function card(it) {
    var c = el('div', 'card f', '<div class="pic"><img src="' + it.img + '" alt="" loading="lazy" decoding="async">' +
      (it.src === 'YouTube' ? '' : '<b class="ttl">' + esc(it.title) + '</b>') + (seenTick(it) ? '<span class="tick">✓</span>' : '') + (newTag(it) ? '<span class="newtag">' + newTag(it) + '</span>' : '') + '</div>' +
      '<div class="cap">' + esc(it.cap ? it.cap : it.at ? (it.svc ? it.svc.name : it.src) + '  ·  opened ' + ago(it.at) : it.src === 'YouTube' ? it.title : ((it.svcs || it.why) ? it.src + '  ·  ' : '') + it.meta) + '</div>');
    c.item = it; c.onok = function () { TV.itemOk(it); };
    return c;
  }
  function makeRow(row) {
    var r = el('section', 'row' + (row.apps ? ' apps-row' : '')), s = el('div', 'strip');
    r.appendChild(el('h3', '', esc(row.title)));
    (row.apps || row.items).forEach(function (x) { s.appendChild(row.apps ? appTile(x) : card(x)); });
    if (row.apps) s.appendChild(editTile());
    r.appendChild(s);
    return i18n(r);
  }
  // Only the rows that show up on the first screen are built before the first paint; the others follow one at a time right after it
  // (the first frame of a big page is slow to lay out on the TV's CPU). A newer render() cancels the pending ones.
  var FIRST_ROWS = 3, renderSeq = 0;
  function render() {
    var root = $('rows'); root.innerHTML = '';
    var seq = ++renderSeq, later = rowsData.slice(FIRST_ROWS);
    rowsData.slice(0, FIRST_ROWS).forEach(function (row) { root.appendChild(makeRow(row)); });
    if (later.length) requestAnimationFrame(function () { setTimeout(function addNext() {
      if (seq !== renderSeq) return;
      root.appendChild(makeRow(later.shift()));
      if (later.length) setTimeout(addNext, 0); else buildNav();
    }, 0); });
    buildGrid();
    buildNav();
  }
  // The Apps tab. Built apart from the rows: the home screen is first drawn from the cache, before the list of apps has loaded, and is not
  // rebuilt when the fresh data equals the cache, so the grid must be built again once the apps are known.
  function buildGrid() {
    var g = el('div');   // built apart and translated in one go, then moved into #grid
    var shown = visibleApps(), hid = hiddenApps();
    if (editing) {
      g.appendChild(el('h3', 'gh', 'On the home screen'));
      shown.forEach(function (a) { g.appendChild(appTile(a)); });
      g.appendChild(el('h3', 'gh', 'Hidden apps'));
      if (hid.length) hid.forEach(function (a) { g.appendChild(appTile(a)); }); else g.appendChild(el('p', 'gh dim', 'No hidden app'));
    } else {
      // the Apps tab lists every app: the ones of the home screen, then (if any) the hidden ones in a list of their own
      shown.forEach(function (a) { g.appendChild(appTile(a)); });
      g.appendChild(editTile());
      g.appendChild(lgHomeTile());
      if (hid.length) { g.appendChild(el('h3', 'gh', 'Hidden apps')); hid.forEach(function (a) { g.appendChild(appTile(a)); }); }
    }
    [].forEach.call(g.children, i18n);
    var grid = $('grid'); grid.innerHTML = '';
    while (g.firstChild) grid.appendChild(g.firstChild);
    renderEditBar();
  }

  var SROWS = [
    {key: 'uiLang', title: 'Interface language', hint: 'Menus and messages. The languages of the suggested films are set separately, below', opts: [['fr', 'Français'], ['en', 'English']]},
    {key: 'region', title: 'Country', hint: 'Where to look up what’s streaming', opts: COUNTRIES},
    {key: 'langs', title: 'Recommendation languages', hint: 'Languages of the suggested films and series, not of the menus. Pick any; none = every language', many: true, opts: LANGS},
    {key: 'services', title: 'Your streaming services', hint: 'Their popular titles show up in the rows below', many: true, opts: C.SERVICES.map(function (x) { return [x.name, x.name]; })},
    {key: 'mergeRows', title: 'Streaming rows', hint: 'Services with similar catalogues (Netflix, Disney+, Canal+...) in one row; Crunchyroll and YouTube keep their own', opts: [[true, 'Similar services together'], [false, 'One row per service']]},
    {key: 'newRow', title: 'New on your services row', hint: 'Recent releases included in your subscriptions', opts: [[true, 'On'], [false, 'Off']]},
    {key: 'youtube', title: 'Trending on YouTube row', opts: [[true, 'On'], [false, 'Off']]},
    {key: 'hqImages', title: 'Picture quality', hint: 'High brings in the full-size pictures behind the home screen and in the ambient slideshow: sharper, a little slower to load. Standard keeps the lighter ones', opts: [[true, 'High'], [false, 'Standard']]},
    {key: 'autoplay', title: 'Rotate featured titles', opts: [[true, 'On'], [false, 'Off']]},
    {key: 'liveTab', title: 'Live TV tab', hint: 'The Live tab at the top of the home screen', opts: [[true, 'Show'], [false, 'Hide']]},
    {key: 'profileBtn', title: 'Profile button', hint: 'The round button at the top of the home screen. Auto: shown only when there are several profiles. Profiles stay available from the quick settings', opts: [[true, 'Auto'], [false, 'Hide']]},
    {key: 'clock24', title: 'Clock', opts: [[false, '12-hour'], [true, '24-hour']]},
    {key: 'theme', title: 'Theme', hint: 'The look of the home screen', opts: [['google', 'Google TV'], ['tvos', 'Apple TV']]},
    {key: 'iconShape', title: 'App icon shape', hint: 'A full circle, or a square with rounded corners', opts: [['circle', 'Circle'], ['rounded', 'Rounded square']]},
    {key: 'weatherCity', title: 'Weather city', hint: 'Auto finds your city from your internet connection', opts: [['auto', 'Auto'], ['Lyon', 'Lyon'], ['Paris', 'Paris'], ['Marseille', 'Marseille'], ['Toulouse', 'Toulouse'],
      ['Mumbai', 'Mumbai'], ['Delhi', 'Delhi'], ['Bengaluru', 'Bengaluru'], ['Hyderabad', 'Hyderabad'], ['Chennai', 'Chennai'],
      ['Kolkata', 'Kolkata'], ['Pune', 'Pune'], ['Ahmedabad', 'Ahmedabad'], ['Jaipur', 'Jaipur'], ['Lucknow', 'Lucknow'],
      ['Chandigarh', 'Chandigarh'], ['Kochi', 'Kochi'], ['off', 'Off']]},
    {key: 'unhide', title: 'Your apps', hint: 'Hold OK on an app to move or remove it', opts: [['unhide', 'Show hidden apps']]},
    {key: 'clear', title: 'Continue watching', opts: [['clear', 'Clear history']]}
  ];
  var draft, dirty;
  function renderSettings() {
    $('settings').innerHTML = '<div class="shead"><h2>Settings</h2><span id="sclose" class="f" title="Close">&#10005;</span></div>' + SROWS.map(function (row, r) {
      return '<section class="srow"><h4>' + row.title + '</h4>' + (row.hint ? '<p>' + row.hint + '</p>' : '') + '<div class="strip' + (row.opts.length > 5 ? ' wrap' : '') + '">' +
        row.opts.map(function (o, i) {
          var v = draft[row.key], sel = row.many ? v.indexOf(o[0]) >= 0 : v === o[0];
          return '<span class="chip f' + (sel ? ' sel' : '') + '" data-r="' + r + '" data-i="' + i + '">' + (sel && row.many ? '✓ ' : '') + o[1] + '</span>';
        }).join('') + '</div></section>';
    }).join('');
  }
  // Settings can be reached from the quick settings panel. Back then goes one step back to that panel; the X button closes everything.
  var settingsFromQuick = false;
  function openSettings() {
    settingsFromQuick = false;
    draft = JSON.parse(JSON.stringify(S)); dirty = false; prevView = view;
    renderSettings(); $('spanel').hidden = $('sdim').hidden = false; pos.r = 1; pos.c = 0; mem = {}; view = 'settings'; buildNav();
  }
  var RELOAD_KEYS = ['region', 'langs', 'services', 'mergeRows', 'newRow', 'youtube', 'uiLang', 'weatherCity'];
  // the round profile button is only useful with several profiles (the quick settings keep the way to add one)
  function noAvatar() {
    var n = 0; try { n = JSON.parse(localStorage.profiles || '[]').length; } catch (e) { /* no list: one profile */ }
    return S.profileBtn === false || n <= 1;
  }
  function applyLive() {
    document.body.classList.toggle('shape-rounded', S.iconShape === 'rounded');
    if (!themeParam) document.body.classList.toggle('theme-tvos', S.theme === 'tvos');
    document.querySelector('[data-act=live]').classList.toggle('off', S.liveTab === false);
    $('avatar').classList.toggle('off', noAvatar());
    tick();
    window.dispatchEvent(new Event('tvsettings'));   // features that depend on a setting (ambient mode tells the helper service)
  }
  // `back`: the Back key (one step back, to the quick settings if that is where we came from); otherwise the X button (close everything).
  function closeSettings(back) {
    var toQuick = back === true && settingsFromQuick;
    settingsFromQuick = false;
    if (dirty) {
      store('settings', draft);
      // settings that change what is fetched or drawn from it rebuild the home screen by reloading the page; the others apply at once
      var reload = RELOAD_KEYS.some(function (k) { return JSON.stringify(draft[k]) !== JSON.stringify(S[k]); });
      if (reload) {
        store('homeCache', null);
        // remember to reopen the quick settings afterwards
        if (toQuick) { try { sessionStorage.setItem('reopenQuick', '1'); } catch (e) { /* storage unavailable: lands on the home screen */ } }
        location.reload(); return;
      }
      Object.assign(S, JSON.parse(JSON.stringify(draft)));
      applyLive();
      toast('Settings applied');
    }
    $('spanel').hidden = $('sdim').hidden = true; pos.r = 0; setView(prevView); focusGear();
    if (toQuick) openQuick();
  }
  function openSettingsFromQuick() { closeQuick(); openSettings(); settingsFromQuick = true; }
  var clearArmed = false;
  function choose(e) {
    var row = SROWS[+e.dataset.r], o = row.opts[+e.dataset.i], v = draft[row.key];
    if (row.action) return row.action(o[0]);   // a row added by a feature that does something instead of choosing a value
    if (row.key === 'unhide') { store('appHidden', []); refreshApps(); return toast('Hidden apps are back'); }
    if (row.key === 'clear') {
      if (!clearArmed) { clearArmed = true; setTimeout(function () { clearArmed = false; }, 4000); return toast('Press OK again to confirm'); }
      clearArmed = false; recent = []; store('recent', []); buildRows(); return toast('Continue watching cleared');
    }
    if (row.many) { var i = v.indexOf(o[0]); i >= 0 ? v.splice(i, 1) : v.push(o[0]); } else draft[row.key] = o[0];
    dirty = true;
    var r = pos.r, c = pos.c; renderSettings(); buildNav(); pos.r = r; pos.c = c; focus();
  }

  // ---------- quick settings side panel ----------
  var OUTPUTS = {tv_speaker: 'TV speaker', bt_soundbar: 'Bluetooth soundbar', external_arc: 'HDMI ARC', external_optical: 'Optical',
    headphone: 'Headphones', tv_external_speaker: 'TV + external', lineout: 'Line out'};
  function setText(id, t) { $(id).textContent = t; }
  function refreshQuick() {
    var d = new Date();
    setText('qdate', d.toLocaleDateString(window.UI_LOCALE || 'en-US', {weekday: 'short', month: 'short', day: 'numeric'}));
    setText('qtime', $('clock').textContent + (S.clock24 ? '' : d.getHours() < 12 ? ' AM' : ' PM'));
    if (!onTV) { setText('qwifi', 'Home Wi-Fi'); setText('qaudio', 'TV speaker'); setText('qbt', 'On'); setText('qvol', '37'); return; }
    luna('com.webos.service.connectionmanager/getStatus').then(function (r) {
      setText('qwifi', r.wifi && r.wifi.state === 'connected' ? r.wifi.displayName || r.wifi.ssid || 'Connected' : r.wired && r.wired.state === 'connected' ? 'Ethernet' : 'Not connected');
    }, function () { setText('qwifi', ''); });
    luna('com.webos.service.audio/getSoundOutput').then(function (r) { setText('qaudio', OUTPUTS[r.soundOutput] || r.soundOutput); }, function () {});
    luna('com.webos.service.bluetooth2/adapter/getStatus').then(function (r) { setText('qbt', r.adapters && r.adapters[0] && r.adapters[0].powered ? 'On' : 'Off'); }, function () {});
    luna('com.webos.audio/getVolume').then(function (r) { setText('qvol', r.muteStatus ? 'Muted' : r.volume); }, function () {});
    svc('getAv').then(function (r) {
      av.pic = r.picture.pictureMode; av.snd = r.sound.soundMode; av.bl = +r.picture.backlight;
      setText('qpic', label(PICS, av.pic)); setText('qsnd', label(SOUNDS, av.snd)); setText('qbl', isNaN(av.bl) ? '–' : av.bl);
    }, function () { setText('qpic', 'Needs root'); setText('qsnd', 'Needs root'); });
    svc('getInputs').then(function (r) {
      $('qinputs').innerHTML = r.inputs.filter(function (i) { return i.connected || /hdmi/i.test(i.id); }).map(function (i) {
        return '<span class="chip f' + (i.active ? ' sel' : '') + (i.connected ? '' : ' off') + '" data-q="input" data-id="' + esc(i.id) + '">' + esc(i.label) + '</span>';
      }).join('');
      if (view === 'quick') buildNav();
    }, function () { $('qinputs').innerHTML = '<span class="chip f" data-q="inputs">Inputs</span>'; if (view === 'quick') buildNav(); });
  }
  // Picture / sound modes this TV offers (an unsupported one is skipped with a toast).
  var PICS = [['vivid', 'Vivid'], ['normal', 'Standard'], ['eco', 'Eco'], ['cinema', 'Cinema'], ['sports', 'Sports'], ['game', 'Game'], ['filmMaker', 'Filmmaker']];
  var SOUNDS = [['aiSoundPlus', 'AI Sound Pro'], ['standard', 'Standard'], ['movie', 'Cinema'], ['news', 'Clear Voice'], ['music', 'Music'], ['game', 'Game']];
  var av = {};
  function label(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[i][1]; return v || ''; }
  function next(list, v) { for (var i = 0; i < list.length; i++) if (list[i][0] === v) return list[(i + 1) % list.length][0]; return list[0][0]; }
  function setAv(method, params, ok) {
    svc(method, params).then(function (r) { r.returnValue === false ? toast('Not supported on this TV') : ok(); }, function () { toast('Needs the TV Home service (rooted TV)'); });
  }
  function openQuick() {
    prevView = view; refreshQuick();
    $('qpanel').hidden = $('qdim').hidden = false;
    view = 'quick'; pos.r = 1; pos.c = 0; mem = {}; buildNav();
  }
  // back on the gear that opened the panel
  function focusGear() { var g = document.querySelector('[data-act=settings]'); if (g) focusEl(g); }
  function closeQuick() { $('qpanel').hidden = $('qdim').hidden = true; pos.r = 0; setView(prevView); focusGear(); }
  function volume(dir) {
    luna('com.webos.service.audio/master/' + dir).then(function (r) { setText('qvol', r.volume); }, function (e) { toast('Volume: ' + (e.errorText || e)); });
  }
  function quickAct(q, btn) {
    var tvSettings = function (target) { launch('com.palm.app.settings', {target: target}); };
    ({
      settings: openSettingsFromQuick,
      tip: openSettingsFromQuick,
      close: closeQuick,
      profile: function () { closeQuick(); TV.onAvatar(); },   // the round button of the panel: who is watching
      // TV Home's own idle screen (clock, date, weather, sharp pictures; any key leaves it, OK opens the title). LG's screensaver app, which this tile used to launch,
      // does not hand the remote back reliably, so it is not used here.
      screensaver: function () {
        closeQuick();
        setTimeout(function () { if (!(TV.ambientNow && TV.ambientNow())) toast('Pictures are still loading'); }, 250);
      },
      // webOS 25 has no visible inputcommon window (it is a transparent native card: a black screen). Its input picker is the
      // overlay app quickinputpicker; keep inputcommon for firmware that does not have it.
      inputs: function () {
        closeQuick();
        luna('com.webos.applicationManager/getAppLoadStatus', {appId: 'com.webos.app.quickinputpicker'})
          .then(function (r) { launch(r.exist ? 'com.webos.app.quickinputpicker' : 'com.webos.app.inputcommon'); }, function () { launch('com.webos.app.inputcommon'); });
      },
      wifi: function () { tvSettings('network'); },
      a11y: function () { tvSettings('accessibility'); },
      audio: function () { tvSettings('sound'); },
      bluetooth: function () { tvSettings('bluetooth'); },
      picture: function () { var m = next(PICS, av.pic); setAv('setPicture', {pictureMode: m}, function () { av.pic = m; setText('qpic', label(PICS, m)); }); },
      sound: function () { var m = next(SOUNDS, av.snd); setAv('setSound', {soundMode: m}, function () { av.snd = m; setText('qsnd', label(SOUNDS, m)); }); },
      bldown: function () { var b = Math.max(0, (av.bl || 0) - 10); setAv('setPicture', {backlight: b}, function () { av.bl = b; setText('qbl', b); }); },
      blup: function () { var b = Math.min(100, (av.bl || 0) + 10); setAv('setPicture', {backlight: b}, function () { av.bl = b; setText('qbl', b); }); },
      screenoff: function () { closeQuick(); svc('screenOff').then(function (r) { if (r.returnValue === false) toast('Not supported on this TV'); }, function () { toast('Needs the TV Home service (rooted TV)'); }); },
      input: function () { closeQuick(); launch(btn.dataset.id); },
      voldown: function () { volume('volumeDown'); },
      volup: function () { volume('volumeUp'); }
    })[q]();
  }

  // ---------- hero / background ----------
  var heroIdx = 0, bgFlip = false, blurFlip = false, lastBg, lastBlur, bgTimer;
  // Puts `src` in an <img> and calls `done` once it shows (Chrome fires `load` on every assignment, even of a src the element already had).
  function loadInto(img, src, done) { img.onload = done; img.src = src; }
  // The blurred background is BAKED: each picture is drawn once into a tiny canvas (128x72) with the blur, saturation and darkening applied
  // there, and the browser's smooth upscaling does the rest. Nothing is blurred on screen any more: a change of background is only the
  // opacity of two stacked layers, over textures a few KB big. The cards around the focus are baked ahead of time (see warm).
  var BAKE_W = 128, BAKE_H = 72, baked = {}, bakedOrder = [];
  function bake(src) {
    if (baked[src]) return baked[src];
    var p = baked[src] = new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () {
        var c = document.createElement('canvas'), x = c.getContext('2d');
        c.width = BAKE_W; c.height = BAKE_H;
        var pad = 10, W = BAKE_W + pad * 2, H = BAKE_H + pad * 2;                 // draw larger than the canvas so the blur has no pale edge
        var k = Math.max(W / im.naturalWidth, H / im.naturalHeight), w = im.naturalWidth * k, h = im.naturalHeight * k;
        if ('filter' in x) x.filter = 'blur(4px) saturate(.8) brightness(.6)';   // a muted tint, not the poster's colours: the colour on screen is the cards' (UI review, Dec 2026)
        x.drawImage(im, (BAKE_W - w) / 2, (BAKE_H - h) / 2, w, h);
        resolve(c);
      };
      im.onerror = reject; im.src = src;
    });
    p.catch(function () { delete baked[src]; });
    bakedOrder.push(src);
    if (bakedOrder.length > 60) delete baked[bakedOrder.shift()];
    return p;
  }
  function loadBlur(layer, src) {
    return bake(src).then(function (c) { var x = layer.getContext('2d'); x.clearRect(0, 0, BAKE_W, BAKE_H); x.drawImage(c, 0, 0); });
  }
  function loadImg(el, src) {
    return new Promise(function (resolve, reject) {
      el.onload = function () { el.onload = null; (el.decode ? el.decode() : Promise.resolve()).then(resolve, resolve); };
      el.onerror = reject; el.src = src;
    });
  }
  // Cross-fades between two stacked layers. The new picture is prepared off-screen on the hidden layer, then fades in ON TOP of the
  // old one, which stays opaque until it is covered (fading both leaves a moment when neither is opaque). A change asked for while a fade is
  // running waits for it to end and only the latest request is then shown, so a layer is never reused while still visible (that popped in
  // instantly) and a fast run of key presses costs one fade, not one per card.
  var FADE_MS = 400;
  // A change of picture is one cross-fade. This used to show the small picture first and then swap the full-size one into the layer already on
  // screen (`img.src = ...`): a pop from blurry to sharp on every card hovered, which looked like a blink as soon as the network was slow.
  function makeFader(a, b, load) {
    var front = b, shown, sharp = true, wanted, wantedLow, wantedHi, hiDone, hiT = 0, busy = false;   // sharp: what is on screen is the full-size picture
    // The old layer is NOT hidden when the new one has faded in: it stays under it (the new one is opaque) and is reset only when it is reused.
    // Hiding it on a timer raced the CSS fade: on a slow CPU the fade can start late, and the old layer vanished halfway, showing a dark frame.
    // The next change waits for the fade to be over (its end event, or a safety timer), then goes on.
    // The layer left under the new one is invisible but would keep its decoded bitmap (a 4K picture is ~32 MB, and the TV has no memory to spare): once it is covered,
    // the picture is let go. Every change loads its picture into the free layer anyway, so nothing is lost.
    function release(layer) { if (layer && layer.tagName === 'IMG') layer.removeAttribute('src'); }
    function whenFaded(layer, fn) {
      var done = false, t = 0;
      function end(e) { if (done || (e && (e.target !== layer || e.propertyName !== 'opacity'))) return; done = true; clearTimeout(t); layer.removeEventListener('transitionend', end); fn(); }
      layer.addEventListener('transitionend', end);
      t = setTimeout(end, FADE_MS + 700);
    }
    function finish(src, back, cur, isSharp) {
      whenFaded(back, function () { busy = false; front = back; shown = src; sharp = isSharp; release(cur); go(); scheduleHi(); });
    }
    // The picture is on screen and nobody has moved for a moment: fade to the full-size version (TMDB's original, often 3840x2160) behind it. It is only
    // fetched when the picture rests, so holding an arrow key never loads these big files, and the first change is as quick as before.
    function scheduleHi() {
      clearTimeout(hiT);
      if (!wantedHi || wantedHi === wanted || hiDone === wantedHi || wanted !== shown || !sharp) return;
      hiT = setTimeout(upgradeHi, 1100);
    }
    function upgradeHi() {
      var hi = wantedHi, key = wanted;
      if (!hi || busy || key !== shown || !sharp || hiDone === hi) return;
      busy = true;
      var back = front === a ? b : a, cur = front;
      back.style.transition = 'none'; back.className = ''; back.style.zIndex = 1; cur.style.zIndex = 0;
      load(back, hi).then(function () {
        if (wanted !== key) { busy = false; return go(); }   // moved on while it loaded
        back.style.transition = 'none'; back.style.opacity = '.01'; back.className = 'on';
        requestAnimationFrame(function () { requestAnimationFrame(function () {
          void back.offsetWidth; back.style.transition = ''; back.style.opacity = '';
          whenFaded(back, function () { busy = false; front = back; hiDone = hi; release(cur); go(); });
        }); });
      }, function () { busy = false; hiDone = hi; go(); });   // not available: keep the usual one
    }
    function go() {
      if (busy || (wanted === shown && sharp)) return;
      clearTimeout(hiT);
      var src = wanted, upgrade = wanted === shown;                        // only the small picture is up: fade to the full-size one
      // The small picture is only for the very first background (nothing to keep on screen yet): after that the previous picture stays up until
      // the full-size one is ready, so a change is one clean fade and never blurry-then-sharp.
      var first = !upgrade && wantedLow && shown === undefined ? wantedLow : wanted, back = front === a ? b : a, cur = front;
      busy = true;
      back.style.transition = 'none'; back.className = ''; back.style.zIndex = 1; cur.style.zIndex = 0;
      var skip = function () { busy = false; go(); };                      // moved on while it loaded: the latest request is shown instead
      var giveUp = function () { busy = false; shown = src; sharp = true; go(); };   // could not be loaded: do not try again and again
      var reveal = function () {
        if (wanted !== src) return skip();
        // Paint the new layer once, invisibly (opacity .01), before fading it in, so the first frame of the fade is not the costly one.
        back.style.transition = 'none'; back.style.opacity = '.01'; back.className = 'on';
        requestAnimationFrame(function () { requestAnimationFrame(function () {
          void back.offsetWidth; back.style.transition = ''; back.style.opacity = '';
          finish(src, back, cur, first === src);
        }); });
      };
      load(back, first).then(reveal, giveUp);
    }
    return {show: function (src, low, hi) { wanted = src; wantedLow = low; wantedHi = hi; go(); scheduleHi(); }};
  }
  // the full-size picture, or the lighter one when it cannot be had
  function loadBg(layer, src) {
    return loadImg(layer, src).catch(function () {
      var small = src.replace('/t/p/original/', '/t/p/w1280/');
      return small !== src ? loadImg(layer, small) : Promise.reject();
    });
  }
  var bgFader = makeFader($('bgA'), $('bgB'), loadBg), blurFader = makeFader($('bgBlur'), $('bgBlur2'), loadBlur);
  function setBlur(src) { if (src && src !== lastBlur) { lastBlur = src; blurFader.show(src); } }
  // Swap backgrounds only once focus rests, so holding an arrow key doesn't decode/blur every card.
  var detailTimer = 0, blurTimer = 0;
  function bgFor(it, scrolled) {
    clearTimeout(bgTimer);
    bgTimer = setTimeout(function () {
      if (scrolled) setBlur(it && it.blur); else { var h = it && fullOk(it) ? it : heroItems[heroIdx]; if (h) setBg(h.bg, h.blur, h !== it); }
    }, 170);
    clearTimeout(warmTimer); warmTimer = setTimeout(warm, 150);
    // the focused card's blurred art is what a details page will show first: ready within a moment of the focus, so OK finds it
    clearTimeout(blurTimer); if (it && it.blur) blurTimer = setTimeout(function () { bakeAhead(it.blur); }, 60);
    // what OK would open: the details page of the focused card, started once the focus has rested (see details.js)
    clearTimeout(detailTimer);
    if (it && it.tmdb) detailTimer = setTimeout(function () { if (window.TV && window.TV.prefetchDetails) window.TV.prefetchDetails(it); }, 450);
  }
  // The background is blurred, so the cards around the focus only need the small picture, fetched ahead of the move: the next press then
  // finds it cached. The focused card gets the full-size one (it is the one likely to be opened, and its sharp background shows at the top).
  var warmTimer, warmed = {}, warmKeep = [];
  function fetchAhead(src) {
    if (!src || warmed[src]) return; warmed[src] = 1;
    var im = new Image(); im.src = src; warmKeep.push(im);
    if (warmKeep.length > 80) warmKeep.shift();
  }
  // For a title with no sharp full-screen picture (see MIN_FULL): its art blurred, as behind the rows of the home screen. A blur hides the softness of a small picture,
  // so a page still has a background instead of a bare dark one. Resolves with a <canvas> to put where the picture goes (a copy: the baked one is shared; and a canvas
  // fed by another site's picture cannot be exported as an image, but it can be drawn onto another canvas).
  function blurredBg(it) {
    if (!it || !it.blur) return Promise.reject(new Error('no picture'));
    // The rows already prepared this blur for the focused card (see bake): reuse it, no network, so a page opened from the home screen has its background at once.
    // That one is dimmed for the rows; lifted here, as the page has its own veil.
    if (baked[it.blur]) return baked[it.blur].then(function (c) {
      var k = document.createElement('canvas'), x = k.getContext('2d'); k.width = c.width; k.height = c.height;
      if ('filter' in x) x.filter = 'brightness(1.4) saturate(1.2)';   // back to about the art's own colours (the rows' tint is muted: see bake)
      x.drawImage(c, 0, 0);
      return k;
    });
    return new Promise(function (resolve, reject) {
      var im = new Image();
      im.onload = function () {
        var k = document.createElement('canvas'), x = k.getContext('2d'); k.width = 128; k.height = 72;
        var pad = 10, W = 128 + pad * 2, H = 72 + pad * 2, f = Math.max(W / im.naturalWidth, H / im.naturalHeight), w = im.naturalWidth * f, h = im.naturalHeight * f;
        if ('filter' in x) x.filter = 'blur(3px) saturate(1.35)';
        x.drawImage(im, (128 - w) / 2, (72 - h) / 2, w, h);
        resolve(k);
      };
      im.onerror = reject; im.src = it.blur;
      if (im.complete && im.naturalWidth) im.onload();   // already in memory: no waiting for the event
    });
  }
  function bakeAhead(src) { if (src) bake(src).catch(function () {}); }
  function warm() {
    var cur = nav[pos.r] && nav[pos.r][pos.c]; if (!cur || !cur.item) return;
    bakeAhead(cur.item.blur); fetchAhead(cur.item.bg);
    [[0, 1], [0, -1], [0, 2], [0, -2], [1, 0], [-1, 0], [0, 3], [1, 1], [-1, 1], [0, 4], [0, 5], [0, 6], [0, -3], [0, -4]].forEach(function (d) {
      var row = nav[pos.r + d[0]]; if (!row) return;
      var c = d[0] ? Math.min(pos.c + d[1], row.length - 1) : pos.c + d[1], e = row[c];
      if (e && e.item) bakeAhead(e.item.blur);
    });
  }
  // `low` (the small picture, usually cached by warm) shows straight away, then the full-size one replaces it once loaded.
  // TMDB's full-size picture for a 1280 px one (the screen is 1920 wide, so the 1280 one is stretched by half); the setting "Picture quality" turns it off
  function bigUrl(url) { return S.hqImages !== false && url && /\/t\/p\/w1280\//.test(url) ? url.replace('/t/p/w1280/', '/t/p/original/') : null; }
  // direct: the featured title (it changes by itself, rarely) goes straight to the full-size picture; hovering cards starts light, then upgrades at rest
  function setBg(src, low, direct) {
    if (!src || src === lastBg) return;
    lastBg = src;
    var big = bigUrl(src);
    // The first picture of all is shown while the full-size one loads: for the featured title the 1280 px one (light and sharp enough), never the 154 px blur
    if (direct && big) bgFader.show(big, src, null); else bgFader.show(src, low, big);
  }
  function showHero() {
    var it = heroItems[heroIdx]; if (!it) return;
    $('heroSrc').textContent = '';   // the "because you watched…" caption is gone; the empty line keeps the space it took (see #heroSrc in the stylesheets)
    $('heroTitle').textContent = it.title;
    $('heroMeta').textContent = it.meta || '';
    $('heroSub').textContent = it.sub || '';
    // what OK really does: a title opens its details page (where to watch is there); other items (YouTube) open their app
    $('heroBtn').textContent = it.tmdb && it.src !== 'YouTube' ? 'View details' : it.svc ? 'Open in ' + it.svc.name : 'Where to watch';
    setBg(it.bg, it.blur, true);
    if (it.blur) bakeAhead(it.blur);   // for its details page (OK on the button)
    clearTimeout(detailTimer); if (it.tmdb) detailTimer = setTimeout(function () { if (window.TV && window.TV.prefetchDetails) window.TV.prefetchDetails(it); }, 900);   // TV does not exist yet when the first hero is drawn
  }
  // The featured titles rotate on their own, slowly, until the first time someone steps through them by hand (or the TV asks for less motion).
  var heroAuto = !(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  function stepHero(d, auto) { if (!heroItems.length) return; if (!auto) heroAuto = false; heroIdx = (heroIdx + d + heroItems.length) % heroItems.length; showHero(); }
  var idleSince = Date.now();
  setInterval(function () { if (S.autoplay && heroAuto && view === 'home' && !document.body.classList.contains('scrolled') && Date.now() - idleSince > 29000) stepHero(1, true); }, 30000);   // every 30 s: the colour of the whole screen changes with it

  // ---------- navigation (keys + pointer) ----------
  var nav = [], pos = {r: 0, c: 0}, mem = {}, view = 'home', prevView = 'home';
  function all(sel) { return [].slice.call(document.querySelectorAll(sel)); }
  function buildNav() {
    // left to right as drawn: a theme may lay the top bar out differently from the order of the markup
    var top = all('#top .f').filter(function (e) { return !e.classList.contains('off') && e.getClientRects().length; })
      .sort(function (a, b) { return a.getBoundingClientRect().left - b.getBoundingClientRect().left; });
    if (views[view]) {
      nav = views[view].nav();
    } else if (view === 'quick') {
      nav = all('#quick .qrow').map(function (r) { return [].slice.call(r.querySelectorAll('.f')); });
    } else if (view === 'settings') {
      nav = [[$('sclose')]].concat(all('#settings .strip').map(function (s) { return [].slice.call(s.children); }));
    } else if (view === 'home') {
      nav = [top, [$('heroBtn')]].concat(all('#rows .strip').map(function (s) { return [].slice.call(s.children); }));
    } else {
      // rows are whatever the tiles actually wrap into (their top edge), not an assumed number of columns
      var tiles = all('#grid .app'), rowTop = null, line;
      nav = [top];
      if (editing) nav.push([].slice.call($('editbar').children));
      tiles.forEach(function (t) { if (t.offsetTop !== rowTop) { rowTop = t.offsetTop; line = []; nav.push(line); } line.push(t); });
    }
    nav = nav.filter(function (r) { return r.length; });
    if (remap) {   // rows were added or removed while you were moving (keep()): the focus and the remembered columns follow their elements, not their row numbers
      var rm = remap, m = {}; remap = null;
      rm.saved.forEach(function (x) { for (var r = 0; r < nav.length; r++) { var c = nav[r].indexOf(x); if (c >= 0) { m[r] = c; break; } } });
      mem = m;
      if (rm.focused) for (var r = 0; r < nav.length; r++) { var c = nav[r].indexOf(rm.focused); if (c >= 0) { pos.r = r; pos.c = c; break; } }
    }
    pos.r = Math.min(pos.r, nav.length - 1);
    focus();
  }
  var remap = null;
  // Only the row being moved gets its own GPU layer (a long row is ~14000 px wide: one layer per row costs a lot of memory on the TV).
  var hotStrip = null;
  function heat(strip) { if (hotStrip === strip) return; if (hotStrip) hotStrip.style.willChange = ''; hotStrip = strip; strip.style.willChange = 'transform'; }
  // where the focus starts on the home screen: the first icon of the row of apps (the most frequent thing to do), the featured title being one press up
  function startRow() {
    for (var r = 2; r < nav.length; r++) if (nav[r] && nav[r][0] && nav[r][0].app) return r;
    return 1;
  }
  function focus(fromPointer) {
    var cur = document.querySelector('.focus'); if (cur) cur.classList.remove('focus');
    if (!nav.length) return;
    var row = nav[pos.r]; pos.c = Math.max(0, Math.min(pos.c, row.length - 1));
    var e = row[pos.c]; e.classList.add('focus'); mem[pos.r] = pos.c;
    if (fromPointer) return; // don't scroll content out from under the pointer
    var strip = e.parentNode;
    if (views[view]) { if (views[view].onFocus) views[view].onFocus(e, pos); return; }
    if (view === 'quick') return;
    if (strip.classList.contains('strip') && view !== 'settings') revealCard(e);
    else if (strip.classList.contains('strip') && !strip.classList.contains('wrap')) slideStrip(strip, Math.max(0, e.offsetLeft - (pos.c ? 40 : 0))); // chips of the settings sheet
    var section = e.closest('.row, .srow');
    var dy = 0, max = Math.max(0, $(view).scrollHeight - 1080 + 40);   // stop at the last row
    if (view === 'home') {
      // The focused row sits in the middle of the screen, but never higher up than the first row of cards (which hides the hero).
      var first = $('rows').querySelector('.row');
      if (section && section.previousElementSibling) dy = Math.max(first ? first.offsetTop - 90 : 0, section.offsetTop + section.offsetHeight / 2 - 540);
    } else {
      var box = section || e;
      dy = box.offsetTop + box.offsetHeight / 2 - 540;
    }
    dy = Math.max(0, Math.min(dy, max));
    $(view).style.transform = 'translateY(' + -dy + 'px)';
    if (view === 'settings') return;
    document.body.classList.toggle('scrolled', dy > 0);
    bgFor(e.item, dy > 0);
  }
  function setView(v) {
    // leaving a page ends the edit mode: it must not follow the user to the other page
    var wasEditing = editing && v !== view;
    if (wasEditing) { editing = false; document.body.classList.remove('editing'); endMove(); }
    view = v; $('home').hidden = v !== 'home'; $('apps').hidden = v !== 'apps';
    all('.tab').forEach(function (t) { t.classList.toggle('cur', t.dataset.tab === v); });
    $('bg').style.opacity = v === 'home' ? 1 : 0;
    ['bgBlur', 'bgBlur2'].forEach(function (id) { $(id).style.visibility = v === 'home' || v === 'settings' || v === 'quick' ? '' : 'hidden'; });
    document.body.classList.toggle('scrolled', v !== 'home');
    if (v === 'home' && rowsStale) buildRows(); else buildNav();   // buildRows draws the rows and builds the navigation
    if (wasEditing) buildGrid();
    if (v === 'apps' && !editing && !store('hintEdit')) { store('hintEdit', 1); toast('Hold OK on an app to hide or move it'); }
  }
  function activate(e) {
    if (e.dataset.tab) return setView(e.dataset.tab);
    if (e.dataset.view) return openView(e.dataset.view);
    if (e.dataset.act === 'live') return launch('com.webos.app.livetv');
    if (e.id === 'avatar') return TV.onAvatar();
    if (e.dataset.act === 'settings') return openQuick();
    if (e.dataset.act === 'weather') return openView('weather');
    if (e.dataset.q) return quickAct(e.dataset.q, e);
    if (e.dataset.r) return choose(e);
    if (e.id === 'sclose') return closeSettings();
    if (e.id === 'heroBtn') return TV.itemOk(heroItems[heroIdx]);
    if (e.onok) e.onok();
  }
  // Column to land on when moving to row `to`. Rows of cards each remember their own column; the grid of apps is a real grid,
  // so there the column stays the same (the focus() clamp handles a shorter last row).
  function columnFor(to) {
    // up to the top bar from the page below: land on the current tab (as tvOS does), not on whatever comes first
    if (to === 0 && (view === 'home' || view === 'apps') && nav[0]) { var t = nav[0].indexOf(document.querySelector('.tab.cur') || document.querySelector('.tab')); if (t >= 0) return t; }
    return view === 'apps' && pos.r > 0 && to > 0 ? pos.c : (mem[to] || 0);
  }
  var holdTimer = 0, holdFired = false, moving = null, keyAt = 0;
  // Settings chips that wrap onto several lines: up / down move between the lines first, to the chip nearest in the same column.
  function wrapStep(d) {
    var cur = nav[pos.r] && nav[pos.r][pos.c];
    if (!cur || !cur.parentNode.classList.contains('wrap')) return false;
    var best = null, bestDist = 1e9, cx = cur.offsetLeft + cur.offsetWidth / 2, line = null;
    [].forEach.call(cur.parentNode.children, function (c) {
      var dy = (c.offsetTop - cur.offsetTop) * d;
      if (dy <= 0) return;
      if (line === null || dy < line) { line = dy; best = null; bestDist = 1e9; }
      if (dy === line) { var dist = Math.abs(c.offsetLeft + c.offsetWidth / 2 - cx); if (dist < bestDist) { bestDist = dist; best = c; } }
    });
    if (!best) return false;
    pos.c = nav[pos.r].indexOf(best);
    return true;
  }
  document.addEventListener('keyup', function (ev) {
    if (ev.keyCode !== 13) return;
    if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; var cur = nav[pos.r] && nav[pos.r][pos.c]; if (cur && cur.onok) cur.onok(); }
    holdFired = false;
  });
  document.addEventListener('keydown', function (ev) {
    if (document.activeElement && document.activeElement.tagName === 'INPUT') return;   // a text field has the TV keyboard: keys are its own
    if (moving && (ev.keyCode === 37 || ev.keyCode === 39)) { ev.preventDefault(); return moveApp(ev.keyCode === 39 ? 1 : -1); }
    if (moving && (ev.keyCode === 461 || ev.keyCode === 27 || ev.keyCode === 8)) { ev.preventDefault(); return endMove(); }
    var k = ev.keyCode, onHero = view === 'home' && pos.r === 1;
    idleSince = keyAt = Date.now();
    if (views[view] && views[view].keydown && views[view].keydown(ev)) { ev.preventDefault(); return; } // view handled it
    if (k === 37) { if (onHero) stepHero(-1); else pos.c--; }
    else if (k === 39) { if (onHero) stepHero(1); else pos.c++; }
    else if ((k === 38 || k === 40) && view === 'settings' && wrapStep(k === 40 ? 1 : -1)) { /* moved to another line of the same chips */ }
    else if (k === 38) { if (pos.r > 0) { pos.c = columnFor(pos.r - 1); pos.r-- ; } }
    else if (k === 40) { if (pos.r < nav.length - 1) { pos.c = columnFor(pos.r + 1); pos.r++; } }
    else if (k === 13) {
      ev.preventDefault();
      var cur = nav[pos.r] && nav[pos.r][pos.c];
      if (!cur) return;     // nothing to press yet (details still loading)
      if (moving) return endMove();
      if (cur && cur.app && !editing) { // app tile: launch on release, menu if held
        if (!ev.repeat && !holdTimer) holdTimer = setTimeout(function () { holdTimer = 0; holdFired = true; startEditing(); }, 550);
        return;
      }
      if (cur && cur.item && cur.item.tmdb && view === 'home' && (cur.item.cont || cur.item.at)) { // a card of "Continue watching": opens the title on release, its details page if held
        if (!ev.repeat && !holdTimer) holdTimer = setTimeout(function () { holdTimer = 0; holdFired = true; TV.itemDetails(cur.item); }, 550);
        return;
      }
      if (cur.onhold) {          // anything with an onhold: OK on release, onhold if held (an episode: "seen up to here")
        if (!ev.repeat && !holdTimer) holdTimer = setTimeout(function () { holdTimer = 0; holdFired = true; cur.onhold(); }, 550);
        return;
      }
      if (ev.repeat) return;     // holding OK must not press again and again (open, then launch)
      return activate(cur);
    }
    else if (k === 461 || k === 27 || k === 8) { if (editing && !views[view]) { ev.preventDefault(); return setEditing(false); } // Back cancels the edit mode first
      if (views[view]) return views[view].back ? views[view].back() : closeView(); if (view === 'settings') return closeSettings(true); if (view === 'quick') return closeQuick(); if (view !== 'home') setView('home'); else { pos.r = startRow(); pos.c = 0; } }
    else return;
    ev.preventDefault();
    focus();
  });
  // Magic Remote scroll wheel: one notch = one row (sideways wheel/trackpad = one item).
  var wheelAt = 0;
  document.addEventListener('wheel', function (ev) {
    ev.preventDefault();
    if (Date.now() - wheelAt < 180) return;
    var dy = ev.deltaY, dx = ev.deltaX;
    if (Math.abs(dy) < 4 && Math.abs(dx) < 24) return;   // a sideways wheel needs a real push: a slight drift must not walk along the row
    wheelAt = Date.now(); idleSince = wheelAt;
    if (Math.abs(dx) > Math.abs(dy)) { if (view === 'home' && pos.r === 1) stepHero(dx > 0 ? 1 : -1); else pos.c += dx > 0 ? 1 : -1; }
    else if (dy > 0 && pos.r < nav.length - 1) { pos.c = columnFor(pos.r + 1); pos.r++; }
    else if (dy < 0 && pos.r > 0) { pos.c = columnFor(pos.r - 1); pos.r--; }
    focus();
  }, {passive: false});
  // Magic Remote pointer: hover moves focus, OK/click activates.
  function locate(target) {
    var e = target.closest && target.closest('.f');
    if (!e) return null;
    for (var r = 0; r < nav.length; r++) { var c = nav[r].indexOf(e); if (c >= 0) return {r: r, c: c, e: e}; }
    return null;
  }
  // Only a real pointer movement moves the focus: when the keys slide the content under a pointer that is not moving, the browser
  // sends a hover too, and that must not take the focus back.
  var mouseAt = {x: -1, y: -1}, edge = null, edgeT = 0;   // mouseAt: the same object for every event
  var ptr = {x: -1, y: -1};   // where the pointer is now, even when it is not moving (the timers below ask)
  document.addEventListener('mousemove', function (ev) { ptr.x = ev.clientX; ptr.y = ev.clientY; });
  // Home Assistant switches an idle TV off and cannot see the pointer: the helper tells it (the remote's keys it reads itself). A move counts from 40 px away from the last
  // sign (the pointer's own jitter must not look like someone there), a click or the wheel always; the helper sends at most one sign every 20 s.
  var actPt = {x: -999, y: -999};
  function sign() { helper('/activity', {}).catch(function () { /* no helper: nothing reported */ }); }
  document.addEventListener('mousemove', function (ev) {
    if (Math.abs(ev.clientX - actPt.x) + Math.abs(ev.clientY - actPt.y) < 40) return;
    actPt.x = ev.clientX; actPt.y = ev.clientY; sign();
  });
  document.addEventListener('click', sign);
  document.addEventListener('wheel', sign, {passive: true});
  // The bottom (and, once the page has gone down, the top) of the screen: the page goes down / up one row at a time, slower than the sides, after a short stay
  // (a pointer only passing must do nothing). It never climbs into the top bar: the tabs stay easy to click.
  var vert = {side: 0, d: 0, t: 0};
  function vertStop() { clearTimeout(vert.d); clearInterval(vert.t); vert.d = vert.t = 0; vert.side = 0; }
  function vertZone(y) { var H = document.documentElement.clientHeight || 1080; return y > H - 80 ? 1 : (y < 80 && document.body.classList.contains('scrolled')) ? -1 : 0; }
  function vertStep() {
    if (vertZone(ptr.y) !== vert.side || Date.now() - keyAt < 900 || view === 'settings' || view === 'quick') return vertStop();
    var minR = view === 'home' ? 2 : view === 'apps' ? 1 : 0, r = pos.r + vert.side;
    if (r < minR || r > nav.length - 1) return vertStop();
    pos.c = columnFor(r); pos.r = r; focus();
  }
  function vertStart(side) {
    if (vert.side === side) return;
    vertStop(); vert.side = side;
    vert.d = setTimeout(function () { vertStep(); vert.t = setInterval(vertStep, 700); }, 400);
  }
  function edgeStop() { if (edgeT) clearInterval(edgeT); edgeT = 0; edge = null; }
  function edgeStep() {
    if (!edge || Date.now() - keyAt < 900 || view === 'settings' || (edge.side > 0 ? ptr.x <= (document.documentElement.clientWidth || 1920) - 120 : ptr.x >= 120)) return edgeStop();
    if (!nudgeStrip(edge.strip, edge.side)) return edgeStop();   // the end of the row
    var x = edge.x, y = edge.y;
    setTimeout(function () {   // the card now under the pointer takes the focus
      var q = locate(document.elementFromPoint(x, y) || document.body);
      if (q && q.r === pos.r && q.c !== pos.c) { pos.c = q.c; focus(true); }
    }, 280);
  }
  document.addEventListener('mousemove', function (ev) {
    if (ev.screenX === mouseAt.x && ev.screenY === mouseAt.y) return;
    // the Magic Remote's pointer trembles in the hand: only a real move (a few pixels from where it last took the focus) counts, and not right after a key
    if (Math.abs(ev.screenX - mouseAt.x) + Math.abs(ev.screenY - mouseAt.y) < 12 && mouseAt.x >= 0) return;
    if (Date.now() - keyAt < 900) { mouseAt.x = ev.screenX; mouseAt.y = ev.screenY; return; }
    mouseAt.x = ev.screenX; mouseAt.y = ev.screenY;
    var p = locate(ev.target); idleSince = Date.now();
    // the pointer at the right (or left) edge of the row you are on: the row slides by one card, again and again for as long as it stays there
    // (a stationary pointer sends no event: a timer keeps going). Not to centre a card: the focus follows the pointer and is already near the edge
    var W = document.documentElement.clientWidth || 1920, side = ev.clientX > W - 120 ? 1 : ev.clientX < 120 ? -1 : 0;
    if (side && !p && edgeT) { edge.x = ev.clientX; edge.y = ev.clientY; return; }   // between two cards: it goes on
    if (side && p && p.r === pos.r && (p.e.parentNode.classList.contains('strip') || p.e.parentNode.classList.contains('estrip')) && view !== 'settings') {
      edge = {side: side, strip: p.e.parentNode, x: ev.clientX, y: ev.clientY};
      if (!edgeT) { edgeStep(); edgeT = setInterval(edgeStep, 320); }
      return;
    }
    edgeStop();
    var vs = view === 'settings' || view === 'quick' ? 0 : vertZone(ev.clientY);
    if (vs) { vertStart(vs); return; }
    vertStop();
    if (p && (p.r !== pos.r || p.c !== pos.c)) { pos.r = p.r; pos.c = p.c; focus(true); if (p.e.item) bgFor(p.e.item, document.body.classList.contains('scrolled')); }
  });
  document.addEventListener('click', function (ev) {
    var p = locate(ev.target);
    if (p) { pos.r = p.r; pos.c = p.c; focus(true); activate(p.e); }
  });

  // ---------- misc ----------
  var toastT;
  function toast(m) { var t = $('toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(function () { t.style.display = 'none'; }, 3500); }
  function tick() { var d = new Date(), h = d.getHours(); $('clock').textContent = (S.clock24 ? ('0' + h).slice(-2) : h % 12 || 12) + ':' + ('0' + d.getMinutes()).slice(-2); }
  setInterval(function () { if (!document.hidden) tick(); }, 10000); tick();
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });   // webOS keeps the page alive behind other apps

  // ---------- weather (Open-Meteo, no key) ----------
  var WX = { // 24px stroke icons
    sun: '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/>',
    moon: '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>',
    cloud: '<path d="M7 18h10.5a4 4 0 0 0 .3-8A6 6 0 0 0 6.2 10.4 3.8 3.8 0 0 0 7 18z"/>',
    rain: '<path d="M7 15h10.5a4 4 0 0 0 .3-8A6 6 0 0 0 6.2 7.4 3.8 3.8 0 0 0 7 15zM9 18l-1 3M13 18l-1 3M17 18l-1 3"/>',
    snow: '<path d="M7 15h10.5a4 4 0 0 0 .3-8A6 6 0 0 0 6.2 7.4 3.8 3.8 0 0 0 7 15zM8.5 19h.01M12 21h.01M15.5 19h.01"/>',
    storm: '<path d="M7 15h10.5a4 4 0 0 0 .3-8A6 6 0 0 0 6.2 7.4 3.8 3.8 0 0 0 7 15zM13 15l-2.5 4h3L11 23"/>',
    fog: '<path d="M4 9h16M6 13h12M4 17h16"/>',
    partly: '<circle cx="8.5" cy="8.5" r="3.2"/><path d="M8.5 2.5v1.3M2.5 8.5h1.3M4.3 4.3l.9.9M12.7 4.3l-.9.9"/><path d="M9 20h8.5a3.6 3.6 0 0 0 .3-7.2A5.3 5.3 0 0 0 8.2 13.4 3.3 3.3 0 0 0 9 20z"/>'
  };
  function wxIcon(code, day) {
    return code <= 1 ? (day ? 'sun' : 'moon') : code === 2 ? (day ? 'partly' : 'cloud') : code <= 3 ? 'cloud' : code <= 48 ? 'fog' :
      (code >= 71 && code <= 77) || code === 85 || code === 86 ? 'snow' : code >= 95 ? 'storm' : 'rain';
  }
  function wxSvg(code, day) {
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + WX[wxIcon(code, day)] + '</svg>';
  }
  function weatherLoc() {
    var city = S.weatherCity || 'auto', saved = store('weatherLoc');
    if (saved && saved.city === city) return Promise.resolve(saved);
    var find = city === 'auto'
      ? get('https://ipapi.co/json/').then(function (r) { return {lat: r.latitude, lon: r.longitude, name: r.city}; })
      : get('https://geocoding-api.open-meteo.com/v1/search?count=1&name=' + encodeURIComponent(city))
        .then(function (r) { var g = r.results[0]; return {lat: g.latitude, lon: g.longitude, name: g.name}; });
    return find.then(function (l) { l.city = city; store('weatherLoc', l); return l; });
  }
  function weather() {
    if (S.weatherCity === 'off') return;
    weatherLoc().then(function (l) {
      return get('https://api.open-meteo.com/v1/forecast?current=temperature_2m,is_day&daily=weather_code&forecast_days=1&timezone=auto&latitude=' + l.lat + '&longitude=' + l.lon)
        .then(function (r) {
          var c = r.current, w = $('weather');
          // the icon is the day's forecast (its most notable weather), the number the temperature now
          w.innerHTML = wxSvg(r.daily.weather_code[0], c.is_day) + Math.round(c.temperature_2m) + '°';
          w.title = l.name; w.hidden = false;
        });
    }).catch(function (e) { console.warn('weather', e); });
  }
  setTimeout(weather, 2500);   // after the first screen: it is only a pill, and the home screen's requests come first
  setInterval(function () { if (!document.hidden) weather(); }, 15 * 60 * 1000);
  $('avatar').textContent = C.NAME;
  if (S.liveTab === false) document.querySelector('[data-act=live]').classList.add('off');
  if (noAvatar()) $('avatar').classList.add('off');
  document.querySelector('.qav').textContent = C.NAME;
  $('qdim').onclick = function () { closeQuick(); };
  $('sdim').onclick = function () { closeSettings(); };

  // ---------- move / remove apps ----------
  // The home rows are not drawn again while the Apps tab is up (editing the list: hide, move, uninstall, one press after another): nobody sees them, and rebuilding the
  // whole home screen (~200 cards) for each press made the tab crawl. Only the grid is; the rows are built when the home screen comes back (see setView).
  var rowsStale = false;
  function refreshApps() {
    base.forEach(function (row) { if (row.apps) row.apps = visibleApps(); });
    if (view === 'apps') { rowsStale = true; buildGrid(); buildNav(); return; }
    buildRows();
  }
  function focusApp(id) { // put focus back on an app tile after re-rendering
    for (var r = 0; r < nav.length; r++) for (var c = 0; c < nav[r].length; c++) if (nav[r][c].app && nav[r][c].app.id === id) { pos.r = r; pos.c = c; focus(); return; }
  }
  function moveApp(d) {
    var list = visibleApps().map(function (a) { return a.id; }), i = list.indexOf(moving), j = i + d;
    if (i < 0 || j < 0 || j >= list.length) return;
    list[i] = list[j]; list[j] = moving;
    store('appOrder', list); refreshApps(); focusApp(moving);
    var t = document.querySelector('.focus'); if (t) t.classList.add('moving');
  }
  function endMove() { if (!moving) return; moving = null; var t = document.querySelector('.moving'); if (t) t.classList.remove('moving'); toast('Saved'); }

  // ---------- plugin API (details.js, search.js, ambient.js, profiles.js) ----------
  // A view = {nav() -> rows of focusable elements, show(arg), hide(), onFocus(el, pos)?, back()?, keydown(ev)?}.
  var views = {}, stack = [];
  function openView(name, arg) {
    stack.push({view: view, r: pos.r, c: pos.c, mem: mem});
    view = name; pos.r = 0; pos.c = 0; mem = {};
    views[name].show(arg); buildNav();
  }
  function closeView() {
    if (views[view] && views[view].hide) views[view].hide();
    var prev = stack.pop() || {view: 'home', r: 1, c: 0, mem: {}};
    view = prev.view; mem = prev.mem; pos.r = prev.r; pos.c = prev.c;
    buildNav();
  }
  var TV = window.TV = {
    C: C, S: S, P: P, LANGS: LANGS, IMG: IMG, onTV: onTV,
    luna: luna, launch: launch, get: get, tmdb: tmdb, fromTmdb: fromTmdb, svcFor: svcFor, store: store,
    openItem: openItem,            // default OK on a title: open its service
    itemOk: openItem,              // override to intercept OK on any title card / hero
    onAvatar: openQuick,           // override to change what the avatar does
    card: card, esc: esc, el: el, toast: toast, setBg: setBg, setBlur: setBlur, stripShift: stripTarget, reveal: revealCard,
    heroItems: function () { return heroItems; },
    view: function () { return view; },
    idleSince: function () { return idleSince; },
    addView: function (name, def) { views[name] = def; },
    openView: openView, closeView: closeView,
    rebuild: function (r, c) { if (r != null) { pos.r = r; pos.c = c || 0; } buildNav(); },
    pos: function () { return pos; },
    // change() adds or removes rows of the current page behind your back (an answer from the network): the focus stays on the card it was on
    keep: function (change) {
      var saved = [];
      nav.forEach(function (row, i) { if (mem[i] != null && row[mem[i]]) saved.push(row[mem[i]]); });
      remap = {focused: document.querySelector('.focus'), saved: saved};
      change(); buildNav(); remap = null;
    },
    setColumn: function (r, c) { mem[r] = c; },   // where focus lands when it moves into row r from another row
    // fn() -> {title, items} | null, shown after Continue watching. The home screen is first drawn from the cache, before the features have registered
    // their rows, and is not rebuilt when the fresh data equals the cache: so a row that has something to show asks for one rebuild, once, whoever registers
    addRow: function (fn) {
      rowProviders.push(fn);
      if (rowsTimer) return;
      rowsTimer = setTimeout(function () { rowsTimer = 0; if (base.length && rowProviders.some(function (p) { return p(); })) buildRows(); }, 0);
    },
    refresh: function () { buildRows(); },
    setContinue: setContinue, traktContinue: function () { return cont; },   // the raw Trakt part; what the row shows is continuing()
    itemDetails: function (it) { return openItem(it); },   // long OK on a card of "Continue watching": details.js shows the details page
    fullOk: fullOk, fullBg: fullBg, blurredBg: blurredBg, noteBackdrops: noteBackdrops, refineBest: refineBest,
    refreshAvatar: function () { $('avatar').classList.toggle('off', noAvatar()); buildNav(); },
    onOpened: null,                // set by watched.js: called with the title just opened from this screen
    isContinuing: isContinuing, dismissContinue: dismissContinue,
    episodes: null,                // set by episodes.js: {cards(), upToDate(key)} for Continue watching
    helper: helper,                // the helper service (rooted TV): helper(path, body?) -> its JSON answer
    seen: {at: function (x) { var k = skey(x), e = seen.filter(function (y) { return skey(y) === k; })[0]; return Math.max(+synced[k] || 0, (e && e.seenAt) || 0); }, has: isSeen, skipped: isSkipped, mark: setSeen, skip: setSkipped, list: function () { return seen; }, merge: mergeSynced, importCards: importSeen,
      onChange: function (fn) { seenListeners.push(fn); }},
    addTab: function (label, viewName) {
      var t = el('span', 'tab f', esc(label)); t.dataset.view = viewName;
      document.querySelector('#top .pill').insertBefore(t, document.querySelector('[data-tab=apps]'));
      buildNav();
    },
    addSetting: function (row, def) { if (S[row.key] === undefined) S[row.key] = def; SROWS.splice(SROWS.length - 1, 0, row); }
  };
  // the standard profile names are stored in English: the letter of the avatar is the one of the translated name
  var pname = P.name ? (window.I18N ? window.I18N.t(P.name) : P.name) : '';
  if (pname) { $('avatar').textContent = document.querySelector('.qav').textContent = pname.charAt(0).toUpperCase(); }
  $('avatar').title = document.querySelector('.qav').title = 'Switch profile';
  $('avatar').setAttribute('aria-label', pname + ' · Switch profile');
  // the same colour on the home screen and in the quick settings, whatever the theme
  $('avatar').style.background = document.querySelector('.qav').style.background = P.color || '#8ab4f8';
  // ---------- weather side panel ----------
  var WXTEXT = {0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Fog', 51: 'Light drizzle', 53: 'Drizzle',
    55: 'Heavy drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow',
    73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Rain showers', 81: 'Rain showers', 82: 'Heavy showers', 85: 'Snow showers',
    86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, hail'};
  var wxPanel = el('div', '', ''), wxDim = el('div', '', '');
  wxPanel.id = 'wxpanel'; wxDim.id = 'wxdim'; wxPanel.hidden = wxDim.hidden = true;
  document.body.appendChild(wxDim); document.body.appendChild(wxPanel);
  wxDim.onclick = function () { closeView(); };
  function hhmm(iso) { var h = +iso.slice(11, 13), m = iso.slice(14, 16); return S.clock24 ? iso.slice(11, 16) : (h % 12 || 12) + ':' + m + (h < 12 ? ' AM' : ' PM'); }
  function renderWx(l, r) {
    var c = r.current, d = r.daily, h = r.hourly, now = c.time.slice(0, 13), start = 0;
    while (start < h.time.length - 1 && h.time[start].slice(0, 13) < now) start++;
    var hours = '', days = '';
    for (var i = start; i < start + 12 && i < h.time.length; i++) {
      hours += '<div class="wxh"><span>' + (i === start ? 'Now' : hhmm(h.time[i]).replace(':00', '')) + '</span>' + wxSvg(h.weather_code[i], h.is_day[i]) + '<b>' + Math.round(h.temperature_2m[i]) + '°</b></div>';
    }
    for (var j = 0; j < d.time.length; j++) {
      var name = j === 0 ? 'Today' : new Date(d.time[j] + 'T12:00').toLocaleDateString(window.UI_LOCALE || 'en-US', {weekday: 'short'});
      days += '<div class="wxd"><span>' + name + '</span>' + wxSvg(d.weather_code[j], 1) + '<i>' + (d.precipitation_probability_max[j] ? d.precipitation_probability_max[j] + '%' : '') +
        '</i><b>' + Math.round(d.temperature_2m_max[j]) + '°</b><em>' + Math.round(d.temperature_2m_min[j]) + '°</em></div>';
    }
    wxPanel.innerHTML = '<div class="wxtop"><div><div class="wxcity">' + esc(l.name) + '</div><div class="wxnow">' + wxSvg(c.weather_code, c.is_day) +
      '<span>' + Math.round(c.temperature_2m) + '°</span></div><div class="wxcond">' + (WXTEXT[c.weather_code] || '') + '  ·  H ' + Math.round(d.temperature_2m_max[0]) +
      '°  L ' + Math.round(d.temperature_2m_min[0]) + '°</div></div><span class="wxbtn f" data-wx="close">&#10005;</span></div>' +
      '<div class="wxstats"><div><small>Feels like</small>' + Math.round(c.apparent_temperature) + '°</div><div><small>Humidity</small>' + c.relative_humidity_2m +
      '%</div><div><small>Wind</small>' + Math.round(c.wind_speed_10m) + ' km/h</div><div><small>Sunrise</small>' + hhmm(d.sunrise[0]) + '</div><div><small>Sunset</small>' + hhmm(d.sunset[0]) + '</div></div>' +
      '<h4>Next 12 hours</h4><div class="wxhours">' + hours + '</div><h4>Next ' + d.time.length + ' days</h4><div class="wxdays">' + days + '</div>' +
      '<div class="wxfoot"><span class="wxbtn wide f" data-wx="city">Change city</span><small>Open-Meteo</small></div>';
    wxPanel.querySelector('[data-wx=close]').onok = closeView;
    wxPanel.querySelector('[data-wx=city]').onok = function () { closeView(); openSettings(); };
    buildNav();
  }
  views.weather = {
    nav: function () { return [].slice.call(wxPanel.querySelectorAll('.f')).map(function (e) { return [e]; }); },
    show: function () {
      wxPanel.hidden = wxDim.hidden = false;
      wxPanel.innerHTML = '<div class="wxtop"><div class="wxload">Loading weather…</div><span class="wxbtn f" data-wx="close">&#10005;</span></div>';
      wxPanel.querySelector('[data-wx=close]').onok = closeView;
      weatherLoc().then(function (l) {
        return get('https://api.open-meteo.com/v1/forecast?timezone=auto&forecast_days=6&latitude=' + l.lat + '&longitude=' + l.lon +
          '&current=temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day' +
          '&hourly=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max')
          .then(function (r) { if (TV.view() === 'weather') renderWx(l, r); });
      }).catch(function () { wxPanel.querySelector('.wxload').textContent = 'Couldn’t load the weather. Check the connection.'; });
    },
    hide: function () { wxPanel.hidden = wxDim.hidden = true; }
  };

  window.dispatchEvent(new Event('tvready'));

  // Relaunch (Home button, or opening TV Home again): appinfo's handlesRelaunch keeps the page alive
  // instead of reloading it behind a splash, so bring ourselves forward. The focus stays on the card it was on (open an app, press Home: that app's card is still the
  // selected one); it only starts over at the row of apps when the page that was up was another one than the home screen (the Apps tab, whose grid is not the home's).
  // It used to reset the position after drawing the focus, so the screen showed one card selected and OK opened another.
  document.addEventListener('webOSRelaunch', function () {
    try { window.PalmSystem.activate(); } catch (e) { /* not on webOS */ }
    if (!$('qpanel').hidden) closeQuick();
    if (!$('spanel').hidden) { $('spanel').hidden = $('sdim').hidden = true; }
    while (views[view]) closeView();
    if (view !== 'home') { setView('home'); buildNav(); pos.r = startRow(); pos.c = 0; focus(); }
    else buildNav();
  });

  // ---------- boot ----------
  // Draw the last home screen straight away (webOS often kills us in the background, so most
  // opens are cold starts), then replace it with fresh data. Kept per profile via store().
  // The stylesheets are plain blocking links (local files), so the page is styled as soon as it is drawn: the loading screen goes away
  // as soon as there is something to show, without waiting for the window "load" (which waits for the network images too).
  function booted() {
    var b = $('boot'); if (!b || b.classList.contains('gone')) return;
    if (/[?&]hold=1/.test(location.search)) return;   // for looking at the loading screen in a preview
    mark('boot-hidden');
    b.classList.add('gone'); setTimeout(function () { b.remove(); }, 700);
    setTimeout(reportPerf, 4000);
  }
  function reportPerf() {
    var paint = {}, nav = {};
    try { performance.getEntriesByType('paint').forEach(function (p) { paint[p.name] = Math.round(p.startTime); }); } catch (e) { /* not available */ }
    try { var n = performance.getEntriesByType('navigation')[0]; if (n) nav = {dcl: Math.round(n.domContentLoadedEventEnd), load: Math.round(n.loadEventEnd)}; } catch (e) { /* not available */ }
    var rep = {at: new Date().toISOString(), cached: !!cachedSig, marks: marks, scripts: window.__m || [], paint: paint, nav: nav};
    try { localStorage.perfMarks = JSON.stringify(rep); } catch (e) { /* storage unavailable */ }
    if (onTV) fetch(HELPER + '/log', {method: 'POST', body: JSON.stringify({perf: rep})}).catch(function () { /* the helper is optional */ });
  }
  var bgSeen = false;
  ['bgA', 'bgB'].forEach(function (id) { $(id).addEventListener('load', function () { if (!bgSeen) { bgSeen = true; mark('first-bg'); } }); });
  var cached = store('homeCache'), HOME_FRESH = 30 * 60e3, homeFresh = false;
  mark('cache-parsed');
  var cachedSig = '';
  if (cached && cached.base && cached.base.length) {
    applyBest(cached.hero);
    heroItems = cached.hero.filter(fullOk);   // only titles known to have a sharp enough picture; the others wait for TMDB's answer below
    base = cached.base;
    // A screen drawn less than HOME_FRESH ago is good enough: no refresh at all (~30 requests saved, and none competing with a details page opened right away).
    // Otherwise keep a copy to tell later whether the fresh data is any different.
    homeFresh = Date.now() - (store('homeAt') || 0) < HOME_FRESH;
    cachedSig = homeFresh ? 'fresh' : JSON.stringify({hero: heroItems, base: base});
    buildRows(); mark('rows-built'); showHero(); mark('hero-shown'); pos.r = startRow(); focus(); mark('cache-drawn'); booted();
    if (heroItems.length < cached.hero.length) refineBest(cached.hero, true).then(function () {   // some were unknown (first start after an update): ask, then show the sharp ones
      var ok = cached.hero.filter(fullOk);
      if (ok.length && !heroItems.length) { heroItems = ok; heroIdx = 0; showHero(); }
    });
  }
  var tries = 0, drawnEarly = false;
  // The list of providers of a region hardly ever changes: kept a week, so the first request of the refresh is not waited for.
  function providersList() {
    var key = 'providers.v1:' + C.REGION;
    try { var c = JSON.parse(localStorage.getItem(key) || 'null'); if (c && Date.now() - c.at < 7 * 864e5) return Promise.resolve(c); } catch (e) { /* storage unavailable */ }
    return lazyTmdb('watch/providers/tv', '&watch_region=' + C.REGION).then(function (pr) {
      var c = {at: Date.now(), results: pr.results};
      try { localStorage.setItem(key, JSON.stringify(c)); } catch (e) { /* full: asked again next time */ }
      return c;
    });
  }
  // The apps load beside the TMDB requests (they only meet where the rows are built).
  var appsReady;
  function loadHome() {
    appsReady = appsReady || loadApps().then(function () {
      if (cachedSig) { buildGrid(); if (view === 'apps') buildNav(); }   // the apps are known now (the cached draw had none)
    });
    var safe = function (p) { return p.catch(function (e) { console.warn(e); return null; }); };
    return safe(providersList()).then(function (pr) {
      var providers = pr ? pr.results : [];
      var rowsFor = function (extra, titleOf) { return Promise.all(SERVICES.map(function (sv) { return safe(serviceRow(sv, providers, extra, titleOf && titleOf(sv))); })); };
      var pMine = providers.length ? safe(forYou(providers)) : null, pRated = providers.length ? safe(topRated(providers)) : null;
      // First start with no cached screen: show the featured titles and the apps as soon as those two answers are in, instead of waiting
      // for the slowest of the 15 or so requests
      if (!cached) Promise.all([pMine, pRated]).then(function (x) {
        var dup = {}, early = [];
        (x[0] || []).concat(x[1] || []).forEach(function (it) { var k = keyOf(it); if (!dup[k] && (!isSeen(it) || renewed(it)) && !isSkipped(it)) { dup[k] = 1; early.push(it); } });
        if (!early.length || drawnEarly || cachedSig) return;
        refineBest(early.slice(0, 24), true).then(function () {
          if (drawnEarly || cachedSig) return;
          drawnEarly = true;
          return appsReady.then(function () {
          var inHero = {}, hero = early.slice(0, 24).filter(fullOk).slice(0, 6);
          hero.forEach(function (it) { inHero[keyOf(it)] = 1; });
          heroItems = hero;
          base = [{title: 'Picked for you', items: early.filter(function (it) { return !inHero[keyOf(it)]; })}, {title: 'Your apps', apps: visibleApps()}];
          buildRows(); showHero(); pos.r = startRow(); focus(); mark('early-drawn'); booted();
          });
        });
      });
      return Promise.all([
        pMine,
        pRated,
        rowsFor(),
        S.newRow ? rowsFor(recentWindow(), function (sv) { return 'New on ' + sv.name; }) : null,
        S.youtube ? safe(youtube()) : null
      ]);
    }).then(function (r) {
      var mine = r[0] || [], rated = r[1] || [], popular = arrangeServiceRows(r[2] || []), fresh = r[3] ? arrangeServiceRows(r[3], 'New on your services') : [];
      // "Picked for you": your own suggestions first, completed by the best-rated titles on your services when there are few
      var taken = {}, picks = [];
      mine.concat(rated).forEach(function (it) { var k = keyOf(it); if (!taken[k] && (!isSeen(it) || renewed(it)) && !isSkipped(it)) { taken[k] = 1; picks.push(it); } });
      // "New on your services" does not repeat what is picked for you; "Popular on your services" shows what is popular, wherever else it appears
      fresh = fresh.map(function (row) { return {title: row.title, svc: row.svc, items: row.items.filter(function (it) { return !taken[keyOf(it)]; })}; })
        .filter(function (row) { return row.items.length >= MIN_ROW_ITEMS; });
      if (!picks.length && !popular.length) { // nothing yet (early boot, network not up): retry
        if (!C.TMDB_KEY) { if (!cached) setText('bootmsg', 'Clé TMDB manquante : ajoutez-la dans keys.js'); return; } // no key: retrying cannot help
        if (++tries < 40) { if (!cached) setText('bootmsg', 'Waiting for the internet…'); setTimeout(loadHome, 5000); }
        return;
      }
      // the featured titles are the first ones with a sharp full-screen picture (see MIN_FULL); the others stay in the row as cards
      var cand = picks.slice(0, 30);
      return Promise.all([refineBest(cand, true), appsReady]).then(function () {
      applyBest(cand);
      setTimeout(prefetchBest, 8000);
      var inHero = {}, hero = cand.filter(fullOk).slice(0, 6);
      hero.forEach(function (it) { inHero[keyOf(it)] = 1; });
      heroItems = hero;
      // services that keep their own row (Crunchyroll...) go last, new then popular; the shared rows stay grouped above them
      var own = function (row) { return row.svc && row.svc.merge === false; };
      base = [{title: 'Picked for you', items: picks.filter(function (it) { return !inHero[keyOf(it)]; })}, {title: 'Your apps', apps: visibleApps()}]
        .concat(fresh.filter(function (x) { return !own(x); }), popular.filter(function (x) { return !own(x); }), r[4] ? [r[4]] : [],
          fresh.filter(own), popular.filter(own));
      var bake = function () { base.slice(0, 5).forEach(function (row) { (row.items || []).slice(0, 6).forEach(function (it) { bakeAhead(it.blur); }); }); }; // first screens ready
      mark('net-home-ready');
      // Same as what the cached screen already shows: nothing to rebuild (a rebuild throws away ~100 elements, decodes the images again
      // and can take the focus away)
      if (cachedSig && JSON.stringify({hero: heroItems, base: base}) === cachedSig) { store('homeAt', Date.now()); bake(); return; }
      store('homeCache', {hero: heroItems, base: base}); store('homeAt', Date.now());
      var first = !cached && !drawnEarly; // keep the user's place if they already started moving around the cached screen
      buildRows(); showHero(); booted();
      bake();
      if (first) { pos.r = startRow(); focus(); }
      });
    });
  }
  mark('before-loadHome');
  if (homeFresh) {
    loadApps().then(function () { buildGrid(); if (view === 'apps') buildNav(); });
    setTimeout(prefetchBest, 8000);   // the slideshow still learns its pictures
  } else loadHome();
  mark('after-loadHome');
  // Back from the settings reloaded the page (a setting changed): put the quick settings back where the user left them.
  try { if (sessionStorage.getItem('reopenQuick')) { sessionStorage.removeItem('reopenQuick'); openQuick(); } } catch (e) { /* storage unavailable */ }
})();
