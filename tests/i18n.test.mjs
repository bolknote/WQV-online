import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LANGUAGE_KEY, languages, readLanguage, getLanguage, setLanguage, onLanguageChange,
  tr, quantity, locale, formatNumber, formatText, LocalizedError } from '../dist/i18n.mjs';
import { russian } from '../dist/translations.mjs';
import { japanese } from '../dist/translations-ja.mjs';
import { german } from '../dist/translations-de.mjs';
import { spanish } from '../dist/translations-es.mjs';
import { extendedTranslations } from '../dist/translations-extended.mjs';
import { finnish } from '../dist/translations-fi.mjs';
import { clockPayload } from '../dist/calendar.mjs';
import { normalizeWatchJPEG } from '../dist/jpeg.mjs';

afterEach(() => setLanguage('en', { persist: false }));

test('English is the default; only an explicit saved language changes it', () => {
  assert.equal(getLanguage(), 'en');
  for (const saved of [null, '', 'da', 'RU', '{"language":"ru"}']) {
    assert.equal(readLanguage({ getItem: () => saved }), 'en');
  }
  assert.equal(readLanguage({ getItem: () => 'ru' }), 'ru');
  assert.equal(readLanguage({ getItem: () => 'ja' }), 'ja');
  assert.equal(readLanguage({ getItem: () => 'de' }), 'de');
  assert.equal(readLanguage({ getItem() { throw new Error('storage blocked'); } }), 'en');
});

test('the chosen language persists, and one change emits one notification', () => {
  const saved = new Map(), changes = [];
  const storage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  const unsubscribe = onLanguageChange(value => changes.push(value));
  try {
    setLanguage('ru', { storage });
    setLanguage('ru', { storage });
    assert.equal(saved.get(LANGUAGE_KEY), 'ru');
    assert.equal(readLanguage(storage), 'ru');
    assert.deepEqual(changes, ['ru']);
    setLanguage('ja', { storage });
    assert.equal(saved.get(LANGUAGE_KEY), 'ja');
    assert.equal(readLanguage(storage), 'ja');
    assert.deepEqual(changes, ['ru', 'ja']);
  } finally { unsubscribe(); }
});

test('existing messages and nested counts translate without recreating the operation', () => {
  const message = tr('Received: {0}', quantity(21, 'photos'));
  assert.equal(String(message), 'Received: 21 photos');
  setLanguage('ru', { persist: false });
  assert.equal(String(message), 'Получено: 21 снимок');
  assert.equal(JSON.stringify({ message }), '{"message":"Получено: 21 снимок"}');
  setLanguage('ja', { persist: false });
  assert.equal(String(message), '受信: 21枚');
  setLanguage('en', { persist: false });
  assert.equal(String(message), 'Received: 21 photos');
});

test('Russian counts distinguish one, few, many, and the teen exceptions', () => {
  const values = [0, 1, 2, 5, 11, 21, 22, 25, 101];
  assert.deepEqual(values.map(n => String(quantity(n, 'photos'))),
    ['0 photos', '1 photo', '2 photos', '5 photos', '11 photos', '21 photos', '22 photos', '25 photos', '101 photos']);
  setLanguage('ru', { persist: false });
  assert.deepEqual(values.map(n => String(quantity(n, 'photos'))),
    ['0 снимков', '1 снимок', '2 снимка', '5 снимков', '11 снимков', '21 снимок', '22 снимка', '25 снимков', '101 снимок']);
  assert.equal(String(quantity(2, 'days')), '2 дня');
  assert.equal(String(quantity(5, 'files')), '5 файлов');
});

test('Arabic counters use the base noun at zero and the accusative for counts ending in 11–99', () => {
  setLanguage('ar', { persist: false });
  const counts = [0, 1, 2, 3, 11, 101];
  const expected = {
    photos: ['٠ صورة', 'صورة', 'صورتان', '٣ صور', '١١ صورة', '١٠١ صورة'],
    days: ['٠ يوم', 'يوم', 'يومان', '٣ أيام', '١١ يومًا', '١٠١ يوم'],
    files: ['٠ ملف', 'ملف', 'ملفان', '٣ ملفات', '١١ ملفًا', '١٠١ ملف'],
    dates: ['٠ تاريخ', 'تاريخ', 'تاريخان', '٣ تواريخ', '١١ تاريخًا', '١٠١ تاريخ'],
    drivers: ['٠ برنامج تشغيل', 'برنامج تشغيل', 'برنامجا تشغيل', '٣ برامج تشغيل', '١١ برنامج تشغيل', '١٠١ برنامج تشغيل'],
  };
  for (const [noun, forms] of Object.entries(expected)) {
    assert.deepEqual(counts.map(n => String(quantity(n, noun))), forms, noun);
  }
  assert.deepEqual([10, 99, 100, 102, 103, 110, 111].map(n => String(quantity(n, 'days'))),
    ['١٠ أيام', '٩٩ يومًا', '١٠٠ يوم', '١٠٢ يوم', '١٠٣ أيام', '١١٠ أيام', '١١١ يومًا']);
});

test('Japanese counters join the number and suffix without English spacing or plural forms', () => {
  setLanguage('ja', { persist: false });
  assert.deepEqual([0, 1, 2, 21].map(n => String(quantity(n, 'photos'))), ['0枚', '1枚', '2枚', '21枚']);
  assert.equal(String(quantity(2, 'days')), '2日');
  assert.equal(String(quantity(5, 'files')), '5ファイル');
  assert.equal(String(quantity(3, 'dates')), '3件');
});

test('Korean counters use compact numeral forms in totals and calendar labels', () => {
  setLanguage('ko', { persist: false });
  assert.equal(String(quantity(0, 'drivers')), '0개');
  assert.equal(String(quantity(1, 'photos')), '1장');
  assert.equal(String(quantity(2, 'days')), '2일');
  assert.equal(String(quantity(3, 'files')), '3개');
  assert.equal(String(quantity(0, 'dates')), '0건');
  assert.equal(String(tr('{0} in {1}', quantity(2, 'days'), 2026)), '2026년: 2일');
});

for (const [language, photoCounts, datePrefix, progress] of [
  ['en', ['0 photos', '1 photo', '2 photos'], 'Marked dates in the new calendar:',
    (count, bytes) => `Photos: 0/${count} · Bytes: 0/${bytes}`],
  ['fi', ['0 kuvaa', '1 kuva', '2 kuvaa'], 'Merkittyjä päivämääriä uudessa kalenterissa:',
    (count, bytes) => `Kuvat: 0/${count} · Tavut: 0/${bytes}`],
  ['ru', ['0 снимков', '1 снимок', '2 снимка'], 'Отмеченные даты в новом календаре:',
    (count, bytes) => `Снимки: 0/${count} · 0 / ${bytes} Б`],
  ['de', ['0 Fotos', '1 Foto', '2 Fotos'], 'Markierte Tage im neuen Kalender:',
    (count, bytes) => `Fotos: 0 von ${count} · 0 / ${bytes} Byte`],
  ['es', ['0 fotos', '1 foto', '2 fotos'], 'Fechas marcadas en el nuevo calendario:',
    (count, bytes) => `Fotos: 0/${count} · 0 / ${bytes} B`],
  ['pt', ['0 foto', '1 foto', '2 fotos'], 'Datas marcadas no novo calendário:',
    (count, bytes) => `Fotos: 0/${count} · Bytes: 0/${bytes}`],
  ['nl', ['0 foto’s', '1 foto', '2 foto’s'], 'Aantal gemarkeerde datums in de nieuwe kalender:',
    (count, bytes) => `Foto’s: 0/${count} · Bytes: 0/${bytes}`],
  ['sv', ['0 foton', '1 foto', '2 foton'], 'Antal markerade datum i den nya kalendern:',
    (count, bytes) => `Bilder: 0/${count} · 0 / ${bytes} byte`],
  ['fr', ['0 photo', '1 photo', '2 photos'], 'Dates marquées dans le nouveau calendrier\u00a0:',
    (count, bytes) => `Photos\u00a0: 0/${count} · 0 / ${bytes}\u00a0o`],
  ['it', ['0 foto', '1 foto', '2 foto'], 'Date contrassegnate nel nuovo calendario:',
    (count, bytes) => `0 foto di ${count} · 0 / ${bytes} byte`],
]) {
  test(`${language} calendar and transfer totals handle zero, one and multiple items`, () => {
    setLanguage(language, { persist: false });
    const modelPrompt = "Replace the calendar on {0} for 2000–2039?\n\nMarked dates in the new calendar: {1}. Other months will change too.\n\nThe watch's current calendar will be read and backed up before writing.";
    const watchPrompt = "Replace all holiday marks on the watch for 2000–2039?\n\nMarked dates in the new calendar: {0}. Other months will change too.\n\nThe watch's current calendar will be read and backed up before writing.";
    for (const count of [0, 1, 2]) {
      assert.equal(String(quantity(count, 'photos')), photoCounts[count]);
      const markedDates = `${datePrefix} ${count}.`;
      assert.ok(String(tr(modelPrompt, 'WQV-3', count)).includes(markedDates));
      assert.ok(String(tr(watchPrompt, count)).includes(markedDates));
      const bytes = count * 7229;
      assert.equal(String(tr('Photos: {0}/{1} · Bytes: {2}/{3}', 0, count, 0, bytes)),
        progress(count, bytes));
    }
  });
}

test('Russian, German and Spanish diagnostics distinguish received blocks from expected blocks', () => {
  for (const [language, message] of [
    ['ru', (received, total) => `изображение неполное. Получено блоков: ${received} из ${total}.`],
    ['de', (received, total) => `unvollständiges Bild (empfangene Blöcke: ${received} von ${total}).`],
    ['es', (received, total) => `imagen incompleta (bloques recibidos: ${received} de ${total}).`],
  ]) {
    setLanguage(language, { persist: false });
    for (const [received, total] of [[0, 1], [1, 3], [2, 3]]) {
      assert.equal(String(tr('truncated image: received {0} of {1} blocks.', received, total)), message(received, total));
    }
  }
});

test('transfer logs handle empty and short replies', () => {
  for (const count of [0, 1, 2, 21]) {
    for (const [language, label] of [['en', 'Bytes received'], ['fi', 'Vastaanotetut tavut'], ['nl', 'Ontvangen bytes'], ['pt', 'Bytes recebidos']]) {
      setLanguage(language, { persist: false });
      assert.equal(String(tr('Bytes received: {0}', count)), `${label}: ${count}`);
    }
    setLanguage('ru', { persist: false });
    assert.equal(String(tr('Bytes received: {0}', count)), `Получено: ${count} Б`);
    assert.equal(String(tr('Command {0}, reply {1} bytes: {2}', '03', count, '…')), `Команда 03, ответ (${count} Б): …`);
    setLanguage('es', { persist: false });
    assert.equal(String(tr('Bytes received: {0}', count)), `Bytes recibidos: ${count}`);
    assert.equal(String(tr('Command {0}, reply {1} bytes: {2}', '03', count, '…')), `Orden 03, respuesta de ${count} B: …`);
  }
});

test('French transfer messages handle finished photos, truncated blocks and short byte counts', () => {
  setLanguage('fr', { persist: false });
  assert.equal(String(tr('Ready for {0}: {1}.', 'WQV-3', quantity(1, 'files'))), 'Prêt pour WQV-3\u00a0: 1 fichier.');
  assert.equal(String(tr('{0} in {1}', quantity(1, 'days'), 2026)), '1 jour en 2026');
  assert.throws(() => normalizeWatchJPEG(new Uint8Array()), { message: 'JPEG\u00a0: début de fichier non valide.' });
  for (const count of [0, 1, 2]) {
    assert.equal(String(tr('Photos: {0}/{1} · Bytes: {2}/{3}', count, count, count, count)),
      `Photos\u00a0: ${count}/${count} · ${count} / ${count}\u00a0o`);
    assert.equal(String(tr('truncated image: received {0} of {1} blocks.', count, 3)),
      `image tronquée (blocs reçus\u00a0: ${count}/3).`);
    assert.equal(String(tr('Bytes received: {0}', count)), `Octets reçus\u00a0: ${count}`);

    const unit = new RegExp(`${count}\\u00a0o\\b`, 'u');
    for (const message of [
      tr('The calendar must contain exactly {0} bytes.', count),
      tr('All {0} bytes matched when read back.', count),
      tr('Imported {0} ({1} bytes of JPEG data).', 'archive.bin', count),
      tr('Photo {0}: {1}, {2}×{3}, {4} bytes.', 1, 'watch.jpg', 176, 144, count),
      tr('{0} / {1} bytes', 0, count),
      tr('Command {0}, reply {1} bytes: {2}', '03', count, '00'),
      tr('Incomplete register reply: {0}, {1}/{2} bytes.', 'ok', 0, count),
      tr('{0} bytes: {1}', count, '00'),
      tr('USB OUT: {0}, {1}/{2} bytes.', 'ok', 0, count),
    ]) assert.match(String(message), unit);
  }
});

test('Italian import, calendar and reception messages agree with their counts', () => {
  setLanguage('it', { persist: false });
  for (const [count, days, dates] of [[0, '0 giorni', '0 date'], [1, '1 giorno', '1 data'], [2, '2 giorni', '2 date']]) {
    assert.equal(String(tr('Ready for {0}: {1}.', 'WQV-3', quantity(count, 'files'))),
      `Tutto pronto per l’invio all’orologio WQV-3: ${count} file.`);
    assert.equal(String(tr('{0} in {1}', quantity(count, 'days'), 2026)), `${days} nel 2026`);
    assert.equal(String(quantity(count, 'dates')), dates);
    assert.equal(String(tr('truncated image: received {0} of {1} blocks.', count, 3)),
      `immagine troncata (blocchi ricevuti: ${count} su 3).`);
    assert.equal(String(tr('Bytes received: {0}', count)), `Byte ricevuti: ${count}`);
    assert.equal(String(tr('All {0} bytes matched when read back.', count)),
      `I dati riletti coincidono con quelli inviati (${count} byte).`);
  }
});

test('dates and numbers follow the selected display language', () => {
  const date = new Date(Date.UTC(2026, 9, 20));
  assert.equal(date.toLocaleString(locale(), { month: 'long', timeZone: 'UTC' }), 'October');
  assert.equal(formatNumber(12.5), '12.5');
  setLanguage('ru', { persist: false });
  assert.equal(date.toLocaleString(locale(), { month: 'long', timeZone: 'UTC' }), 'октябрь');
  assert.equal(formatNumber(12.5), '12,5');
  setLanguage('ja', { persist: false });
  assert.equal(locale(), 'ja-JP');
  assert.equal(date.toLocaleString(locale(), { month: 'long', timeZone: 'UTC' }), '10月');
  assert.equal(formatNumber(12345.5), '12,345.5');
});

test('errors retain Error behavior and translate when read in another language', () => {
  let error;
  try { clockPayload('2040-01-01T12:00'); } catch (caught) { error = caught; }
  assert.ok(error instanceof Error);
  assert.match(error.message, /1 January 2000/);
  const log = tr('Closing session: {0}', error);
  setLanguage('ru', { persist: false });
  assert.match(error.message, /01\.01\.2000/);
  assert.match(String(log), /^Завершение сеанса: Дата должна/);
  assert.equal(formatText(new Error('USB pipe failed')), 'USB pipe failed');
  const timeout = new LocalizedError(tr('Timeout: {0}. Disconnect and reconnect USB.', tr('opening USB')));
  assert.match(timeout.message, /Тайм-аут: открытие USB/);
  setLanguage('ja', { persist: false });
  assert.match(error.message, /2000年1月1日/);
  assert.equal(timeout.message, 'タイムアウト: USBの接続。USBを接続し直してください。');
});

test('blocked persistence still allows switching, and unsupported languages leave state intact', () => {
  setLanguage('ru', { storage: { setItem() { throw new Error('storage blocked'); } } });
  assert.equal(getLanguage(), 'ru');
  assert.throws(() => setLanguage('da'), RangeError);
  assert.equal(getLanguage(), 'ru');
  assert.equal(String(tr('Photo {0}', '{1}<img>')), 'Снимок {1}<img>');
});

test('every interface language has the complete catalog and preserves message substitutions', () => {
  const catalogs = { ru: russian, ja: japanese, de: german, es: spanish, fi: finnish, ...extendedTranslations };
  const keys = Object.keys(russian).sort();
  const placeholders = text => [...text.matchAll(/\{\d+\}/g)].map(match => match[0]).sort();
  assert.deepEqual(Object.keys(catalogs).sort(), languages.filter(code => code !== 'en').sort());
  for (const [language, dictionary] of Object.entries(catalogs)) {
    assert.deepEqual(Object.keys(dictionary).sort(), keys, language);
    for (const [english, translation] of Object.entries(dictionary)) {
      assert.ok(typeof translation === 'string' && translation.trim(), language + ': ' + english);
      assert.deepEqual(placeholders(translation), placeholders(english), language + ': ' + english);
    }
  }
});

test('each interface catalog declares a message key only once', () => {
  const files = [
    'translations.mjs', 'translations-ja.mjs', 'translations-de.mjs',
    'translations-es.mjs', 'translations-fi.mjs', 'translations-extended.mjs',
  ];
  for (const file of files) {
    // The catalogs declare each quoted message key on its own line.
    // Inspect the declarations because a loaded object has already discarded duplicates.
    const source = readFileSync(new URL('../dist/' + file, import.meta.url), 'utf8');
    const keys = new Set();
    for (const [, quoted] of source.matchAll(/^  ("(?:[^"\\]|\\.)*"):/gm)) {
      const key = JSON.parse(quoted);
      assert.ok(!keys.has(key), file + ' repeats ' + JSON.stringify(key));
      keys.add(key);
    }
    assert.ok(keys.size > 0, file + ' has no recognized message declarations');
  }
});

test('connection instructions retain the IR → PC menu path in every language', () => {
  const instructions = [
    ['{0}. Select IR → PC on the {1}, then choose an operation.', 'USB', 'WQV-10'],
    ['Select IR → PC and press F on WQV-1/2 now.'],
  ];
  for (const language of languages) {
    setLanguage(language, { persist: false });
    for (const [key, ...values] of instructions) {
      assert.match(String(tr(key, ...values)), /IR → PC/, language + ': ' + key);
    }
  }
});

test('Spanish and Finnish cover every message, persist and use natural counters and date formats', () => {
  for (const [language, dictionary, words, month] of [
    ['es', spanish, ['0 fotos','1 foto','2 fotos'], 'noviembre'],
    ['fi', finnish, ['0 kuvaa','1 kuva','2 kuvaa'], 'marraskuu'],
  ]) {
    assert.deepEqual(Object.keys(dictionary).sort(), Object.keys(russian).sort());
    assert.ok(Object.values(dictionary).every(value => typeof value === 'string' && value.trim()));
    const values = new Map();
    const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
    setLanguage(language, { storage });
    assert.equal(readLanguage(storage), language);
    assert.deepEqual([0,1,2].map(n => String(quantity(n, 'photos'))), words);
    assert.equal(new Date(Date.UTC(2026, 10, 4)).toLocaleString(locale(), { month: 'long', timeZone: 'UTC' }), month);
    assert.equal(String(tr('User’s Guide')), language === 'es' ? 'Guía del usuario' : 'Käyttöohje');
    assert.match(String(tr('Press the front button on the watch now.')), language === 'es' ? /botón frontal/ : /etupainiketta/);
  }
});

test('Japanese covers the complete message catalog, including clock, calendar and transfer guidance', () => {
  assert.deepEqual(Object.keys(japanese).sort(), Object.keys(russian).sort());
  assert.ok(Object.values(japanese).every(value => typeof value === 'string' && value.trim()));
  setLanguage('ja', { persist: false });
  assert.equal(String(tr('Start')), 'スタート');
  assert.equal(String(tr('Holiday calendar')), '休日カレンダー');
  assert.equal(String(tr('Press the front button on the watch now.')), '時計の前面ボタンを押してください。');
  assert.equal(String(tr('Untranslated native error')), 'Untranslated native error');
});

test('German covers every message, German counters and locale without changing stored values', () => {
  assert.deepEqual(Object.keys(german).sort(), Object.keys(russian).sort());
  assert.ok(Object.values(german).every(value => typeof value === 'string' && value.trim()));
  setLanguage('de', { persist: false });
  assert.equal(locale(), 'de-DE');
  assert.equal(String(tr('Tools')), 'Extras');
  assert.equal(String(tr('Options…')), 'Optionen…');
  assert.equal(String(tr('WQV-3 User’s Guide')), 'WQV-3 User’s Guide');
  assert.equal(String(quantity(1, 'photos')), '1 Foto');
  assert.equal(String(quantity(2, 'photos')), '2 Fotos');
  assert.equal(String(quantity(1, 'days')), '1 Tag');
  assert.equal(String(quantity(2, 'days')), '2 Tage');
  assert.equal(String(quantity(2, 'files')), '2 Dateien');
  assert.equal(formatNumber(12345.5), '12.345,5');
  assert.equal(new Date(Date.UTC(2026, 2, 1)).toLocaleString(locale(), {month:'long',timeZone:'UTC'}), 'März');
  const error = new LocalizedError(tr('The calendar must contain exactly {0} bytes.', 7305));
  assert.equal(error.message, 'Der Kalender muss genau 7305 Byte enthalten.');
});
