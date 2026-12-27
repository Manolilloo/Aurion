const test = require('node:test');
const assert = require('node:assert/strict');
const Library = require('../frontend/js/modules/anime_library.js');

const file = (series, episode, extra = {}) => ({
  series, season: 1, episode, title: `${series} - Ep ${episode}`, file_path: `D:/${series}/${episode}.mkv`, size_bytes: 100, resolution: '', modified: 1, ...extra
});

test('separa la serie y el episodio del título de la tarea', () => {
  const parsed = Library.parseTaskTitle('DEATH NOTE - Ep 7');
  assert.equal(parsed.episode, 7);
  assert.deepEqual(Library.parseTaskTitle('NARUTO - T2 Ep 60'), { series: 'NARUTO', episode: 60 });
  assert.equal(Library.normalizeTitle('  Déath   Note '), Library.normalizeTitle('death note'));
});

test('propone nombres de búsqueda sin repetirlos', () => {
  const names = (title, alt) => Library.searchNames(title, alt).map(option => option.name);
  assert.deepEqual(names('DEATH NOTE', 'Death Note'), ['DEATH NOTE']);
  assert.deepEqual(names('Re:Zero kara Hajimeru', ''), ['Re:Zero kara Hajimeru']);
  assert.deepEqual(Library.searchNames('BLEACH: Sennen Kessen-hen - Soukoku-tan', 'BLEACH: TYBW'), [
    { label: 'Original', name: 'BLEACH: Sennen Kessen-hen - Soukoku-tan' },
    { label: 'Inglés', name: 'BLEACH: TYBW' },
    { label: 'Corto', name: 'BLEACH: Sennen Kessen-hen' }
  ]);
  assert.deepEqual(names('', null), []);
});

test('crea la búsqueda de cada sitio con el título escapado', () => {
  const portal = { url: 'https://sitio.test/', search: 'https://sitio.test/buscar?q={q}', drop: '/;?' };
  assert.equal(Library.portalSearchUrl(portal, 'Fate/Zero'), 'https://sitio.test/buscar?q=Fate%20Zero');
  assert.equal(Library.portalSearchUrl({ ...portal, drop: '' }, 'A&B $& #1'), 'https://sitio.test/buscar?q=A%26B%20%24%26%20%231');
  assert.equal(Library.portalSearchUrl(portal, '/?;'), portal.url);
  assert.equal(Library.portalSearchUrl({ url: portal.url }, 'Fate/Zero'), portal.url);
});

test('lee estado y nota sin inventar datos ausentes', () => {
  assert.equal(Library.parseMeta('TERMINADO • ★ 8.4').score, 8.4);
  assert.equal(Library.parseMeta('').score, null);
});

test('agrupa los archivos y junta las copias del mismo episodio', () => {
  const [group] = Library.groupFiles([
    file('Serie', 2), file('Serie', 1, { modified: 5, size_bytes: 40 }), file('Serie', 1, { modified: 9, size_bytes: 70, file_path: 'D:/nuevo.mkv' })
  ]);
  assert.deepEqual(group.episodes.map(ep => [ep.number, ep.copies]), [[1, 2], [2, 1]]);
  assert.equal(group.episodes[0].path, 'D:/nuevo.mkv');
  assert.equal(group.episodes[0].bytes, 70);
  assert.equal(group.bytes, 210);
});

test('separa las temporadas aunque la serie se llame igual', () => {
  const groups = Library.groupFiles([
    file('Aoashi', 1), file('Aoashi', 1, { season: 2 }), file('Koori 2nd Season', 1, { season: 2 })
  ]);
  assert.deepEqual(groups.map(group => [group.label, group.season]), [
    ['Aoashi', 1], ['Aoashi, temporada 2', 2], ['Koori 2nd Season', 2]
  ]);
  assert.equal(groups[1].key, Library.seriesKey('AOASHI', 2));
  assert.equal(groups[2].key, Library.seriesKey('Koori 2nd Season', 1));
});

test('un archivo sin número de episodio no se pierde ni tapa a otro', () => {
  const [group] = Library.groupFiles([file('Serie', null, { title: 'Película A' }), file('Serie', null, { title: 'Película B' }), file('Serie', 0)]);
  assert.deepEqual(group.episodes.map(ep => ep.number), [0, null, null]);
});

test('ordena y coloca primero la serie activa', () => {
  const groups = Library.groupFiles([
    file('Beta', 1, { modified: 9, size_bytes: 10 }), file('Alfa', 1, { modified: 8, size_bytes: 900 }), file('Zeta', 1, { modified: 7 })
  ]);
  const titles = options => Library.arrangeShelf(groups, options).map(group => group.title);
  assert.deepEqual(titles({}), ['Beta', 'Alfa', 'Zeta']);
  assert.deepEqual(titles({ sort: 'title' }), ['Alfa', 'Beta', 'Zeta']);
  assert.deepEqual(titles({ sort: 'size' }), ['Alfa', 'Zeta', 'Beta']);
  assert.equal(titles({ activeKey: Library.seriesKey('Zeta', 1) })[0], 'Zeta');
});

test('solo reduce portadas de AniList y solo acepta coincidencias exactas', () => {
  assert.match(Library.thumbUrl('https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx1.jpg'), /cover\/medium/);
  assert.equal(Library.thumbUrl('https://example.com/a.jpg'), 'https://example.com/a.jpg');
  assert.equal(Library.pickMatch('Naruto', [{ title: 'Boruto' }]), null);
  assert.equal(Library.pickMatch('Naruto', [{ title: 'X', alt_title: 'NARUTO' }]).title, 'X');
});

test('elige la ilustración panorámica y rechaza direcciones que romperían el CSS', () => {
  const banner = 'https://img.test/b.jpg';
  const image = 'https://img.test/c.jpg';
  assert.equal(Library.artOf({ banner, image }).url, banner);
  assert.equal(Library.artOf({ banner: '', image }).url, image);
  assert.equal(Library.artOf({ banner: 'https://img.test/a") red', image: 'javascript:x' }), null);
  assert.equal(Library.artOf(null), null);
});

test('pregunta una sola vez por los datos de una serie', async () => {
  const before = { pyCall: globalThis.pyCall, localStorage: globalThis.localStorage };
  let calls = 0;
  globalThis.localStorage = { getItem: () => null, setItem: () => {} };
  globalThis.pyCall = async () => { calls += 1; return [{ id: 7, title: 'Serie Única', alt_title: 'Only', image: 'https://img.test/c.jpg', banner: '' }]; };
  try {
    const [a, b] = await Promise.all([Library.detailsFor('Serie Única'), Library.detailsFor('Serie Única')]);
    await Library.detailsFor('Serie Única');
    assert.equal(calls, 1);
    assert.equal(a.alt, 'Only');
    assert.equal(b.image, 'https://img.test/c.jpg');
  } finally {
    Object.assign(globalThis, before);
  }
});

test('cuenta en cada temporada los episodios que son suyos', () => {
  const volumes = [{ season: 1, first: 1, last: 8 }, { season: 2, first: 9, last: 30 }, { season: 3, first: 31, last: null }];
  const groups = Library.groupFiles([
    file('ONE PIECE', 1), file('ONE PIECE', 8), file('ONE PIECE', 9), file('ONE PIECE', 40), // todo en la temporada 1
    file('ONE PIECE', 2, { season: 2 }), file('ONE PIECE', 31, { season: 3 }), file('Otra', 1)
  ]);
  const owned = volumes.map(volume => Library.ownedOf(groups, { title: 'One Piece', ...volume, volumes }));
  assert.deepEqual(owned, [2, 2, 2]);
  assert.equal(Library.ownedOf(groups, { title: 'One Piece' }), 6);
  assert.equal(Library.ownedOf(null, { title: 'One Piece' }), 0);
});
