// sagas feature - uses window.TV (see README "Feature files").
// You finish a film of a saga: the next one you have not seen goes to "Continue watching" ("Next in the saga"). The order is the release order:
//  - the Marvel Cinematic Universe as a whole: TMDB's keyword 180547, feature films only: no shorts (the one-shots), documentaries (the making-ofs) or entries
//    hardly anyone rated (a podcast), so Captain America leads to whatever Marvel film came next;
//  - any other saga: TMDB's collection of the film (Harry Potter, John Wick...).
// Each saga keeps one card, the film after the last one you saw; it goes when you see it (the one after takes its place) or remove it from the row.
(function () {
  var TV = window.TV;
  var MCU = 180547, LIST_TTL = 7 * 864e5, KEEP = 6;
  var LISTS = 'sagaLists.v1';   // saga id -> {at, name, ids: [tmdb ids in release order], m: {id: TMDB result}} for every profile

  var next = TV.store('sagaNext') || {};   // per profile: saga id -> {card, at, after: the film you saw}
  function save() {
    var ids = Object.keys(next).sort(function (a, b) { return next[b].at - next[a].at; });
    ids.slice(KEEP).forEach(function (k) { delete next[k]; });
    TV.store('sagaNext', next);
  }
  function lists() { try { return JSON.parse(localStorage.getItem(LISTS) || '{}'); } catch (e) { return {}; } }
  function keepList(id, l) {
    var all = lists(); all[id] = l;
    var ks = Object.keys(all).sort(function (a, b) { return all[b].at - all[a].at; });
    ks.slice(20).forEach(function (k) { delete all[k]; });
    try { localStorage.setItem(LISTS, JSON.stringify(all)); } catch (e) { /* full: asked again next time */ }
  }
  function today() { return new Date().toISOString().slice(0, 10); }
  function slim(m) { return {id: m.id, title: m.title, overview: m.overview, release_date: m.release_date, backdrop_path: m.backdrop_path, poster_path: m.poster_path, vote_average: m.vote_average, popularity: m.popularity}; }

  // the films of a saga, in release order, out already
  function sagaList(sid, load) {
    var l = lists()[sid];
    if (l && Date.now() - l.at < LIST_TTL) return Promise.resolve(l);
    return load().then(function (r) {
      var films = r.films.filter(function (m) { return m.release_date && m.release_date <= today(); })
        .sort(function (a, b) { return a.release_date < b.release_date ? -1 : a.release_date > b.release_date ? 1 : 0; });
      var out = {at: Date.now(), name: r.name, ids: films.map(function (m) { return m.id; }), m: {}};
      films.forEach(function (m) { out.m[m.id] = slim(m); });
      keepList(sid, out);
      return out;
    });
  }
  function mcu() {
    var q = '&with_keywords=' + MCU + '&with_runtime.gte=60&without_genres=99&vote_count.gte=10&sort_by=primary_release_date.asc&primary_release_date.lte=' + today(), films = [];
    function page(n) {
      return TV.tmdb('discover/movie', q + '&page=' + n).then(function (r) {
        films = films.concat(r.results || []);
        return n < Math.min(r.total_pages || 1, 6) ? page(n + 1) : {name: 'Marvel Cinematic Universe', films: films};
      });
    }
    return page(1);
  }
  function collection(c) { return TV.tmdb('collection/' + c.id).then(function (r) { return {name: r.name || c.name, films: r.parts || []}; }); }

  // a film's saga: {sid, l} (its list, see sagaList), or null when it is in none
  function sagaOf(id) {
    return TV.tmdb('movie/' + id, '&append_to_response=keywords').then(function (d) {
      var kws = ((d.keywords || {}).keywords || []).map(function (k) { return k.id; });
      var sid = kws.indexOf(MCU) >= 0 ? 'mcu' : d.belongs_to_collection ? 'c' + d.belongs_to_collection.id : null;
      if (!sid) return null;
      return sagaList(sid, sid === 'mcu' ? mcu : function () { return collection(d.belongs_to_collection); }).then(function (l) { return {sid: sid, l: l}; });
    });
  }
  // a film was seen: the first one after it in its saga that you have not seen nor turned down
  function follow(id) {
    return sagaOf(id).then(function (g) {
      if (!g) return;
      var sid = g.sid;
      return Promise.resolve(g.l).then(function (l) {
        var at = l.ids.indexOf(+id);
        if (at < 0) return;
        for (var i = at + 1; i < l.ids.length; i++) {
          var x = {tmdb: {type: 'movie', id: l.ids[i]}};
          if (TV.seen.has(x) || TV.seen.skipped(x)) continue;
          var card = Object.assign(TV.fromTmdb(l.m[l.ids[i]]), {cont: true, cap: 'Next in the saga  ·  ' + l.name});
          next[sid] = {card: card, at: Date.now(), after: +id};
          save(); TV.refresh();
          return;
        }
        if (next[sid]) { delete next[sid]; save(); TV.refresh(); }   // the saga is done
      });
    }).catch(function () { /* offline: the next film you see asks again */ });
  }
  TV.seen.onChange(function (it, on) { if (on && it.tmdb && it.tmdb.type === 'movie') follow(it.tmdb.id); });

  // at start: the last film you saw, when it was marked elsewhere (Trakt) and no card follows it yet
  setTimeout(function () {
    var last = TV.seen.list().filter(function (x) { return x.tmdb && x.tmdb.type === 'movie'; })
      .sort(function (a, b) { return (b.seenAt || 0) - (a.seenAt || 0); })[0];
    if (!last || TV.store('sagaChecked') === +last.tmdb.id) return;   // asked once per film: most films are in no saga
    TV.store('sagaChecked', +last.tmdb.id);
    follow(last.tmdb.id);
  }, 12000);

  TV.sagas = {
    // the whole saga of a film, in release order: {name, films: [items], at: where this film is}, or null when it is in none (the row of a film's page)
    saga: function (id) {
      return sagaOf(id).then(function (g) {
        if (!g || g.l.ids.length < 2) return null;
        return {name: g.l.name, at: g.l.ids.indexOf(+id), films: g.l.ids.map(function (x) { return TV.fromTmdb(g.l.m[x]); })};
      });
    },
    // dated by when the film before it was seen, so the row keeps its order of what you did last
    cards: function () {
      return Object.keys(next).map(function (k) { return Object.assign({}, next[k].card, {at: next[k].at}); })
        .filter(function (c) { return !TV.seen.has(c) && !TV.seen.skipped(c); });
    }
  };
})();
