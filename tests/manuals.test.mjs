import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const root = new URL('../dist/manuals/', import.meta.url);
const catalog = JSON.parse(readFileSync(new URL('manifest.json', root), 'utf8'));

test('manual catalog includes every available edition', () => {
  assert.deepEqual(catalog.map(item => item.id).sort(),
    ['wqv10-de', 'wqv10-en', 'wqv10-ja', 'wqv10-ru', 'wqv2-ar', 'wqv2-de', 'wqv2-en', 'wqv2-es', 'wqv2-fr', 'wqv2-it', 'wqv2-ja', 'wqv2-ko', 'wqv2-nl', 'wqv2-pt', 'wqv2-ru', 'wqv2-sv', 'wqv2-zh-Hant', 'wqv3-en', 'wqv3-es', 'wqv3-fi', 'wqv3-ja', 'wqv3-ru']);
  for (const item of catalog) {
    const source = readFileSync(new URL(item.file, root), 'utf8');
    assert.match(source, new RegExp('<html lang="' + item.language + '"'));
    assert.equal([...source.matchAll(/class="source-page"/g)].length, item.pages, item.id);
    assert.equal([...source.matchAll(/<figure\b/g)].length, item.illustrations, item.id);
    assert.ok(item.illustrations > 0, item.id + ': original illustrations missing');
    assert.match(item.sourceSHA256, /^[a-f\d]{64}$/);
    if (item.sourceURL) assert.equal(new URL(item.sourceURL).protocol, 'https:');
    else {
      assert.equal(item.printSource.kind, 'photographed Casio booklet');
      assert.equal(item.pages, item.printSource.pageLabels.length);
      assert.doesNotMatch(source, /2220-photos|<img\b/);
      for (const link of source.matchAll(/href="#([^"]+)"/g)) assert.ok(source.includes('id="' + link[1] + '"'), item.id);
    }
    assert.ok(source.replace(/<[^>]*>/g, '').length > 10000, item.id + ': body text missing');
    assert.doesNotMatch(source, /<object|<embed|<script|onload=/i);
    const ids = [...source.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(ids.length, new Set(ids).size, item.id + ': duplicate section ID');
    for (const [, element, filename] of source.matchAll(/<(use|image) href="([^"#]+)(?:#page)?"/g)) {
      const asset = new URL(filename, root);
      assert.ok(existsSync(asset), item.id + ': missing illustration ' + filename);
      if (asset.pathname.endsWith('.png')) {
        assert.deepEqual([...readFileSync(asset).subarray(0,8)],[137,80,78,71,13,10,26,10]);
      } else {
        const svg = readFileSync(asset, 'utf8');
        assert.match(svg, element === 'use' ? /<svg id="page"/ : /<svg\b/);
        assert.doesNotMatch(svg, /<script|<foreignObject|javascript:/i);
      }
    }
  }
});

test('the English module 2220 guide includes the Viewer and first camera step as text', () => {
  const source = readFileSync(new URL('wqv2-en.html', root), 'utf8');
  assert.match(source, /<p>1\. Press F to enter the Camera Mode\.<\/p>/);
  assert.match(source, /<p>• Pressing B or E while in the Timekeeping Mode displays the Viewer Screen/);
  assert.match(source, /<p>Press D to return from the Viewer Screen to the Timekeeping Mode\.<\/p>/);
  assert.match(source, /<p>• The maximum rest interval is 60 seconds\.<\/p>/);
});

test('module 2411 camera and calendar buttons are available as document text', () => {
  const english = readFileSync(new URL('wqv3-en.html', root), 'utf8');
  assert.match(english, /<p>2\. While viewing the image on the display, point the lens of the watch/);
  assert.match(english, /<p>3\. Press F to release the shutter and record the image\.<\/p>/);
  assert.match(english, /<p>• The maximum rest interval is 60 seconds\.<\/p>/);
  assert.match(english, /<p>• Pressing B or E while in the Timekeeping Mode displays the Calendar screen/);
  assert.match(english, /<p>• Press D to return from the Calendar screen/);
  assert.match(english, /<p>• Pressing D while in the Camera Mode enters the VISUAL DATABANK Mode/);

  const finnish = readFileSync(new URL('wqv3-fi.html', root), 'utf8');
  assert.match(finnish, /<p>• Paina kellonaikatoiminnossa B- tai E-painiketta/);
  assert.match(finnish, /<p>• Paina D-painiketta palataksesi kalenteriruudusta/);
  assert.match(finnish, /<p>• Paina D-painiketta kameratoiminnossa\. Kello siirtyy VISUAL DATABANK/);
});

test('the English 2220 and 2411 procedures retain steps previously inside illustrations', () => {
  const monochrome = readFileSync(new URL('wqv2-en.html', root), 'utf8');
  assert.match(monochrome, /<p>3\. Press F to display the text input screen\.<\/p>/);
  assert.match(monochrome, /<p>2\. After you select an alarm, hold down A until the hour digits/);

  const colour = readFileSync(new URL('wqv3-en.html', root), 'utf8');
  assert.match(colour, /<p>7\. To delete all images, press B or E to move the pointer to YES and then press F\./);
  assert.match(colour, /<p>3\. Press F again to display the image selection screen\.<\/p>/);
  assert.match(colour, /<p>1\. In the Alarm Mode, use B and E to select the alarm \(1 to 5\) whose time you want to set\.<\/p>/);
});

test('the Russian module 2412 image viewer uses four steps in order', () => {
  const source = readFileSync(new URL('wqv10-ru.html', root), 'utf8');
  const procedure = source.match(/Как посмотреть записанные изображения<\/h3>[\s\S]*?<h3\b/)[0];
  assert.deepEqual([...procedure.matchAll(/<p>(\d)\. /g)].map(match => match[1]), ['1', '2', '3', '4']);
  assert.match(procedure, /3\. Нажмите кнопку «С»[^<]+с датой и временем съёмки/);
  assert.match(procedure, /4\. Нажмите кнопку «С» ещё раз, чтобы показать прикреплённый к снимку текст/);
});

test('English time setting starts with A and identifies the model-specific navigation buttons', () => {
  for (const [model, navigation] of [
    ['wqv2', 'Each press of D moves'],
    ['wqv3', 'Use C and D to cycle'],
  ]) {
    const source = readFileSync(new URL(model + '-en.html', root), 'utf8');
    const procedure = source.split('>To set the time and date</h3>')[1].split('<h3')[0];
    const steps = [...procedure.matchAll(/<p>\d+\. ([^<]+)<\/p>/g)].map(match => match[1]);
    assert.equal(steps.length, 3, model);
    assert.match(steps[0], /hold down A for about one second until the seconds digits start to flash/);
    assert.match(steps[1], /use E \(\+\) and B \(–\) to change it/);
    assert.match(steps[2], /press A to exit/);
    assert.ok(procedure.indexOf(navigation) > procedure.indexOf(steps[0]), model);
    assert.ok(procedure.indexOf(navigation) < procedure.indexOf(steps[1]), model);
  }
});

test('Russian troubleshooting tables preserve the watch messages and the original column order', () => {
  const wqv3 = readFileSync(new URL('wqv3-ru.html', root), 'utf8');
  assert.match(wqv3, /<td>WATCH SEND NG [^<]*<br>WATCH RECEIVE NG [^<]*<\/td>/);
  for (const message of ['PLAY ERROR', 'REC ERROR', 'IR COM ERROR', 'WAIT SET NG']) {
    assert.ok(wqv3.includes('<td>' + message + '</td>'), message);
  }
  const wqv10 = readFileSync(new URL('wqv10-ru.html', root), 'utf8');
  assert.match(wqv10, /<td>ERROR SEND [^<]*<br>ERROR RECEIVE [^<]*<\/td>/);
  assert.ok(wqv10.includes('<td>MEMORY FULL</td>'));
  const page = wqv10.split('id="page-11"')[1].split('</section>')[0];
  const [troubleshooting, specifications] = page.split('>Технические характеристики</h2>');
  assert.match(troubleshooting, /пяти минут[^<]*часы автоматически вернутся в исходный режим обмена данными\.<\/p>/);
  const rows = troubleshooting.match(/<tbody>(.*?)<\/tbody>/s)[1];
  assert.equal([...rows.matchAll(/<tr>/g)].length, 8);
  assert.match(specifications, /±15 секунд в месяц/);
});

test('module 2412 setup, image deletion and IR steps are available as document text', () => {
  const source = readFileSync(new URL('wqv10-en.html', root), 'utf8');
  const page = number => source.match(new RegExp(`id="page-${number}"[\\s\\S]*?</section>`))[0];
  assert.match(page(1), /<p>1\. In the Timekeeping Mode, hold down A for about one second/);
  assert.match(page(4), /<p>6\. To delete all images, press B or E to select YES and then press F\./);
  assert.match(page(4), /before confirming YES with F in step 6\./);
  assert.match(page(5), /<p>3\. Press C to display the image selection screen\.<\/p>/);
  assert.match(page(5), /<p>6\. On the sending watch, press F to send the displayed image\.<\/p>/);
  assert.match(page(6), /<p>5\. After setting the date colors for the month, press A to save your settings/);
});

test('the Russian module 2411 guide distinguishes the receive menu from receive standby', () => {
  const source = readFileSync(new URL('wqv3-ru.html', root), 'utf8');
  assert.match(source, /появляется OK, затем показывается принятый снимок/);
  assert.match(source, /возвращаются в меню приёма из шага 3\. Чтобы снова включить ожидание снимка, нажмите F, как в шаге 4\./);
});

test('Russian watch guides retain the display labels and the model-specific stopwatch ranges', () => {
  const mono = readFileSync(new URL('wqv2-ru.html', root), 'utf8');
  assert.match(mono, /<p>3\. Нажмите кнопку «E»[^<]*RECEIVE/);
  assert.match(mono, /<p>7\.[^<]*YES[^<]*NO[^<]*«F»\.<\/p>/);
  assert.match(mono, /сообщение TMR/);
  assert.doesNotMatch(mono, /RKCEIVE|ТМR|NО|Поcлe/);
  assert.match(mono, /23 часа 59 минут 59,99 секунды/);

  const colour = readFileSync(new URL('wqv3-ru.html', root), 'utf8');
  assert.match(colour, /Проверка будильника<\/h3>\s*<p>[^<]*кнопку «C»/);
  const stopwatch = colour.split('>Режим Секундомера</h2>')[1].split('<h2')[0];
  assert.match(stopwatch, /23 часа 59 минут 59,9 секунды/);
  assert.match(stopwatch, /Измерение времени продолжается, даже если Вы выйдете из режима секундомера\./);
  assert.equal([...stopwatch.matchAll(/<figure\b/g)].length, 2);
  const wakingHeadings = catalog.find(entry => entry.id === 'wqv3-ru').headings;
  assert.ok(wakingHeadings.some(heading => heading.text === 'Об «экране пробуждения»'));
  assert.ok(!wakingHeadings.some(heading => heading.text === 'пробуждения»'));
});

test('Russian guides distinguish opening a confirmation from confirming deletion or formatting', () => {
  const cases = [
    ['wqv2', 6, [4, 6], null],
    ['wqv3', 6, [6, 7], null],
    ['wqv10', 6, [5, 7], 3],
  ];
  for (const [model, number, deleteSteps, formatStep] of cases) {
    const source = readFileSync(new URL(model + '-ru.html', root), 'utf8');
    const page = source.split(`id="page-${number}"`)[1].split('</section>')[0];
    for (const step of deleteSteps) {
      const prompt = page.indexOf(`<p>${step}. Нажмите «F»`);
      const choice = page.indexOf(`<p>${step + 1}. Если`, prompt);
      assert.ok(prompt >= 0 && choice > prompt, model + ' step ' + step);
      assert.match(page.slice(prompt, choice), /появится запрос на подтверждение удаления/);
    }
    if (formatStep) {
      assert.ok(page.includes(`<p>${formatStep}. Нажмите «F». На экране появится запрос на подтверждение форматирования.</p>`));
    }
  }
});

test('the WQV-10 camera timer and image-view button sequences are readable as text', () => {
  const editions = {
    en: [/Press E to cycle through 2, 5, and 10 seconds.*B to cycle in reverse/, /Press C again.*image with text.*thumbnail screen/],
    ru: [/«E».*2 → 5 → 10 → 2 секунды.*«B» — в обратном порядке/, /«C» ещё раз.*снимка с текстом к миниатюрам/],
    de: [/Knopf \(E\).*2, 5 und 10 Sekunden.*Knopf \(B\).*umgekehrter Reihenfolge/, /Knopf \(C\) erneut.*Bild mit Text zur Thumbnail-Anzeige/],
    ja: [/Eボタンを押すごとに、2秒 → 5秒 → 10秒 → 2秒.*Bボタンでは逆/, /Cボタンを押します。.*選択画像表示 → メモ表示 → サムネール画面 → 選択画像表示/],
  };
  for (const [language, patterns] of Object.entries(editions)) {
    const source = readFileSync(new URL(`wqv10-${language}.html`, root), 'utf8');
    for (const pattern of patterns) assert.match(source, pattern, language);
  }
});

test('printed module 2220 editions preserve table rows and inline page links', () => {
  for (const item of catalog.filter(item => !item.sourceURL)) {
    const source = readFileSync(new URL(item.file, root), 'utf8');
    const tables = [...source.matchAll(/<table class="manual-table">([\s\S]*?)<\/table>/g)];
    assert.equal(tables.length, 2, item.id);
    const [[, errors], [, waterResistance]] = tables;
    for (const label of ['OTHERS SEND ERROR', 'OTHERS RECEIVE ERROR', 'PLAY 100 FULL']) {
      assert.ok(errors.includes('<td>' + label + '</td>'), item.id + ': ' + label);
    }
    const rows = [...waterResistance.matchAll(/<tr>(<td>.*?)<\/tr>/g)].map(([, row]) =>
      [...row.matchAll(/<td>([^<]*)<\/td>/g)].map(([, cell]) => cell));
    assert.deepEqual(rows.map(row => row[0]), ['I', 'II', 'III', 'IV', 'V'], item.id);
    const yes = rows[4][2];
    const no = rows[0][2];
    assert.notEqual(yes, no, item.id);
    for (const [index, row] of rows.entries()) {
      assert.deepEqual(row.slice(2), Array.from({ length: 4 }, (_, column) => column < index ? yes : no), item.id + ': ' + row[0]);
    }
  }
  const korean = readFileSync(new URL('wqv2-ko.html', root), 'utf8');
  assert.match(korean, /<a href="#page-20"><bdi>K-20<\/bdi><\/a>을/);
});

test('printed module 2220 editions retain the caption characters and the IR screen sequence', () => {
  const symbols = '&amp; → &#x27; → ( → ) → , → - → . → / → : → ? → _ → ~ → •';
  for (const item of catalog.filter(item => !item.sourceURL)) {
    const source = readFileSync(new URL(item.file, root), 'utf8');
    assert.ok(source.includes(symbols), item.id);
    if (item.language === 'ar') assert.ok(source.includes(`<p dir="ltr">${symbols}</p>`));
  }
  const french = readFileSync(new URL('wqv2-fr.html', root), 'utf8');
  assert.match(french, /assets\/wqv2-print\/fr-29-03\.png/);
  assert.match(french, /id="page-30"[\s\S]*?<li value="6">[^<]*<\/li>\s*<\/ol>\s*<figure[^\n]+fr-30-03\.png/);
  const italian = readFileSync(new URL('wqv2-it.html', root), 'utf8');
  const irStart = italian.slice(italian.indexOf('id="page-31"'), italian.indexOf('id="page-32"'));
  assert.match(irStart, /assets\/wqv2-print\/it-31-02\.png/);
  assert.doesNotMatch(irStart, /it-31-01\.png/);
  const arabic = readFileSync(new URL('wqv2-ar.html', root), 'utf8');
  const receive = arabic.slice(arabic.indexOf('id="page-27"'), arabic.indexOf('id="page-28"'));
  const menus = receive.indexOf('ar-27-01.png');
  const standby = receive.indexOf('ar-27-02.png');
  assert.ok(receive.indexOf('value="2"') < menus && menus < receive.indexOf('value="3"'));
  assert.ok(receive.indexOf('value="4"') < standby && standby < receive.indexOf('value="5"'));
});

test('redrawn stopwatch diagrams preserve all three button sequences', () => {
  for (const [locale, figure] of [['it', 'it-29-02'], ['sv', 'sv-24-02'], ['ar', 'ar-24-02']]) {
    const asset = `assets/wqv2-print/${figure}.svg`;
    const page = readFileSync(new URL(`wqv2-${locale}.html`, root), 'utf8');
    assert.ok(page.includes(asset), figure);
    const svg = readFileSync(new URL(asset, root), 'utf8');
    assert.equal([...svg.matchAll(/>([BE])<\/text>/g)].map(match => match[1]).join(''),
      'EEEEB' + 'EBBEB' + 'EBEBB', figure);
  }
});

test('printed date-format comparisons are included in the timekeeping procedures', () => {
  for (const [language, page, image] of [
    ['fr', 21, 'fr-21-02'],
    ['it', 22, 'it-22-01'],
    ['pt', 20, 'pt-20-02'],
    ['sv', 19, 'sv-19-02'],
  ]) {
    const html = readFileSync(new URL(`wqv2-${language}.html`, root), 'utf8');
    const section = html.slice(html.indexOf(`id="page-${page}"`), html.indexOf(`id="page-${page + 1}"`));
    assert.ok(section.includes(`assets/wqv2-print/${image}.png`), image);
    if (language === 'it') assert.equal([...section.matchAll(/<figure\b/g)].length, 1);
  }
});

test('Spanish and Finnish manuals retain reviewed procedures, linked contents and original-source provenance', () => {
  const spanish = JSON.parse(readFileSync(new URL('../docs/manuals/spanish-proofreading.json', import.meta.url), 'utf8'));
  const spanishColor = JSON.parse(readFileSync(new URL('../docs/manuals/wqv3-es-proofreading.json', import.meta.url), 'utf8'));
  const finnish = JSON.parse(readFileSync(new URL('../docs/manuals/finnish-proofreading.json', import.meta.url), 'utf8'))['wqv3-fi'];
  for (const [id, review, count] of [['wqv2-es', spanish, 11], ['wqv3-es', spanishColor, 13], ['wqv3-fi', finnish, 18]]) {
    const item = catalog.find(item => item.id === id);
    assert.equal(item.sourceSHA256, review.sourceSHA256);
    assert.equal(item.pages, count);
    assert.equal(Object.keys(review.pages).length, count);
    assert.ok(Object.values(review.pages).every(page => page.reviewed && page.notes.length));
    const source = readFileSync(new URL(item.file, root), 'utf8');
    assert.match(source, /class="manual-index"/);
    assert.match(source, /class="diagram-viewport" tabindex="0"/);
    for (const link of source.matchAll(/href="#([^"#]+)"/g)) assert.ok(source.includes('id="'+link[1]+'"'), id + ': broken contents link');
  }
  const es = readFileSync(new URL('wqv2-es.html', root), 'utf8');
  assert.equal([...es.matchAll(/class="booklet-panel"/g)].length, 44);
  assert.match(es, /Presione \(F\) para visualizar el menú DEL/);
  assert.match(es, /presione cinco veces \(D\) para ingresar en el modo/);
  assert.match(es, /±15 segundos por mes/);
  assert.match(es, /f\/2,8 fijo/);
  assert.match(es, /115\.200 bps/);
  assert.match(es, /OTHERS RECEIVE ERROR/);
  assert.match(es, /ISO 2281/);
  assert.match(es, /delantero \(F\)/);
  assert.equal([...es.matchAll(/class="manual-table"/g)].length, 2);
  const fi = readFileSync(new URL('wqv3-fi.html', root), 'utf8');
  assert.match(fi, /4\. Paina F-painiketta valitaksesi tekstinsyöttöruudun/);
  assert.match(fi, /Painamalla B-painiketta ajastimen ollessa pysäytetty/);
  assert.match(fi, /Käytä C- ja D-painiketta asetusruudun selaamiseksi alla esitetyssä järjestyksessä/);
  assert.match(fi, /3\. Paina F-painiketta valitaksesi näyttöön suuremman version valitusta kuvasta/);
  assert.match(fi, /WQV Link 2\.0/);
  assert.match(fi, /enintään 115200 bps/);
  assert.match(fi, /Pariston likimääräinen käyttöikä: 6 kuukautta/);
  assert.doesNotMatch(fi, /vaihtuu¨|toimin toa|kuvaamine n|osoittimen osoittimen|WOV Link|pakkkaus/);
});

test('German scan corrections are reviewed and the missing WQV-2 sheet has explicit provenance', () => {
  const review = JSON.parse(readFileSync(new URL('../docs/manuals/german-proofreading.json', import.meta.url), 'utf8'));
  for (const [id, pages] of [['wqv2-de',11], ['wqv10-de',27]]) {
    const item = catalog.find(item => item.id === id), record = review[id];
    assert.equal(item.sourceSHA256, record.sourceSHA256);
    assert.equal(item.pages, pages);
    assert.equal(Object.keys(record.pages).length, pages);
    assert.ok(Object.values(record.pages).every(page => page.reviewed && page.notes.length));
    const source = readFileSync(new URL(item.file, root), 'utf8');
    assert.doesNotMatch(source, /Arbeitsfassung|noch nicht vollständig geprüft|Knopf\s*[©®@&]/);
    assert.match(source, /±15 Sekunden pro Monat/);
    assert.match(source, /2000 bis 2039/);
    assert.match(source, /115\.200 bps/);
  }
  const german = catalog.find(item => item.id === 'wqv2-de');
  assert.deepEqual(Object.keys(german.printSource.pages), ['12','13','14','15']);
  assert.deepEqual(german.printSource, review['wqv2-de'].printSource);
  assert.deepEqual(german.missingOriginalPages, ['G-12','G-13','G-14','G-15']);
  const source = readFileSync(new URL(german.file, root), 'utf8');
  assert.match(source, /G-12 bis G-15 sind aus einem gedruckten deutschen Original übertragen/);
  assert.doesNotMatch(source, /Aus dem englischen Original ergänzt/);
  assert.match(source, /das erste Bild zusammen und drücken Sie danach den Knopf \(F\)/);
  assert.match(source, /das zweite Bild zusammen und drücken Sie danach den Knopf \(F\)/);
  for (const text of ['B (dunkler) und E (heller)', '15 Pegeln', 'Pegel 8',
    'in Räumen mit 50 Hz', 'in Räumen mit 60 Hz', 'Mischmodus', 'Kunstmodus']) assert.ok(source.includes(text), text);
  assert.equal(existsSync(new URL('wqv3-de.html', root)), false);
  const color = readFileSync(new URL('wqv10-de.html', root), 'utf8');
  assert.match(color, /CNT1 bis CNT9/);
  assert.match(color, /Vorgabepegel beträgt ±0/);
  assert.match(color, /3\. Drücken Sie den Knopf \(F\), um das DELETE-Menü/);
  assert.match(color, /class="manual-table"/);
  assert.match(color, /Automatische Stromsparfunktion/);
  assert.match(color, /ENDANWENDER-LIZENZVEREINBARUNG/);
});

test('German illustration crops include source callouts at the edges', () => {
  const review = JSON.parse(readFileSync(new URL('../docs/manuals/german-proofreading.json', import.meta.url), 'utf8'));
  // Independently read label bounds in PDF points, including the trailing
  // alignment distance and the captions on the separate power-save insert.
  const labels = [
    ['wqv2-de',2,[406,808,416,816]],
    ['wqv2-de',5,[274,534,308,541]], // full Kalendertag label
    ['wqv2-de',3,[132,516,170,523]], // complete Objektiv caption
    ['wqv2-de',6,[343,338,396,344]], // Alarm-Ein-Indikator
    ['wqv2-de',7,[282,628,313,641]], // Maximal 30 Grad
    ['wqv2-de',8,[353,602,409,608]],
    ['wqv2-de',9,[385,369,427,374]],
    ['wqv2-de',4,[370,374,410,382]],
    ['wqv10-de',6,[327,476,368,505]], // leftmost watch and its time
    ['wqv10-de',8,[328,376,374,383]],
    ['wqv10-de',9,[348,293,400,300]],
    ['wqv10-de',10,[36,413,89,428]],
    ['wqv10-de',10,[381,278,415,295]],
    ['wqv10-de',11,[19,243,27,253]], // complete circled A callout
    ['wqv10-de',12,[25,353,33,363]],
    ['wqv10-de',13,[450,501,497,507]],
    ['wqv10-de',18,[103,392,189,408]], // Ein/Aus-Status label with its leader line
    ['wqv10-de',26,[282,626,327,632]],
    ['wqv10-de',26,[355,626,399,632]],
  ];
  for (const [id,page,[x0,y0,x1,y1]] of labels) {
    assert.ok(review[id].pages[page].figures.some(([left,top,right,bottom]) =>
      left <= x0 && top <= y0 && right >= x1 && bottom >= y1), id + ': clipped source callout on page ' + page);
  }
});

test('German text completes clipped words and preserves grammatical hyphens', () => {
  const mono = readFileSync(new URL('wqv2-de.html', root), 'utf8');
  const color = readFileSync(new URL('wqv10-de.html', root), 'utf8');
  for (const source of [mono,color]) {
    assert.match(source, /ein- oder/);
    assert.doesNotMatch(source, /einoder|Stundenund|Alarmund|Oberund|Bildaufnahmeund|BMP-oder/);
    assert.match(source, /class="reconstructed-label"/);
    assert.match(source, />Restliche Zeitdauer<\/text>/);
    assert.match(source, />des Rastintervalls<\/text>/);
    assert.match(source, /class="illustration-repair-note">Beschriftung ergänzt/);
  }
  assert.match(mono, /zwischen der Wochentagsanzeige und der Monatsanzeige umgeschaltet\./);
  assert.doesNotMatch(mono, /umgeschal-<\/p>|<p>tet\.<\/p>/);
  assert.match(color, /Sie können kein Bild aufnehmen, während/);
  assert.match(color, /Die Batterie kann nicht richtig eingesetzt werden, wenn sich die Dichtung nicht an der richtigen Stelle befindet\./);
  for (const label of ['Beleuch-', 'tungstyp', 'Speicherkapazität', 'Abgelaufene Zeit', 'Zwischenzeit', 'Zwei Endzeiten']) {
    assert.ok(color.includes('>' + label + '</text>'), label);
  }
  assert.match(color, /<figcaption>Der Ein\/Aus-Status jedes Alarms wird hier angezeigt\.<\/figcaption>/);
});

test('German guides keep complete procedure paragraphs and readable tables', () => {
  for (const [id,page] of [['wqv2',10],['wqv10',23]]) {
    const source = readFileSync(new URL(id + '-de.html', root), 'utf8');
    const specs = source.match(new RegExp('<section class="source-page" id="page-' + page + '"[\\s\\S]*?</section>'))[0];
    for (const field of ['Ganggenauigkeit bei Normaltemperatur:', 'Infrarot-Kommunikation:', 'Batterie:', 'Ungefähre Batterielebensdauer:']) {
      assert.ok(specs.includes('<p>' + field), id + ': specification lost its paragraph: ' + field);
    }
    assert.equal((source.match(/<table\b/g) || []).length, (source.match(/class="manual-table-wrap(?: wide-table)?"/g) || []).length);
    assert.match(source, /<td>WATER RESISTANT<\/td>/);
    assert.match(source, /<td>MEMORY FULL<\/td>|<td>PLAY 100 FULL<\/td>/);
    assert.doesNotMatch(source, /<p>Januar 2000 begonnen\.<\/p>|<p>können eine spezielle|<p>Pixel:|<p>Bedingungen:<\/p>/);
  }
  const color = readFileSync(new URL('wqv10-de.html', root), 'utf8');
  assert.match(color, /1\. Januar 2000 begonnen\./);
  assert.match(color, /bevor Sie die Bilder in Schritt 6 tatsächlich löschen/);
  assert.match(color, /<td>REC ERROR<\/td>/);
  const mono = readFileSync(new URL('wqv2-de.html', root), 'utf8');
  for (const asset of ['g12-brightness','g13-lighting','g14-modes','g14-merge']) {
    assert.ok(mono.includes('assets/wqv2-de-' + asset + '.png'));
  }
});

test('Japanese watch diagrams retain their button letters and time-display callouts', () => {
  // Bounds of lettering checked on the full 2400 × 1692 source-page renders.
  // These are label bounds, not copies of the generator's crop rectangles.
  const labels = {
    'wqv2-ja': [
      [185,419,321,457], [544,412,677,447], [412,607,548,645],
      [150,1273,275,1333], [342,1148,460,1176], [306,1444,450,1480],
      [774,1148,844,1179], [1929,408,2058,551], [1803,607,1939,642],
      [1929,1064,2062,1207], [1807,1263,1936,1294],
    ],
    'wqv3-ja': [
      [195,495,314,530], [628,498,747,530], [401,752,538,791],
      [855,506,1060,733], [324,1277,450,1334], [565,1172,691,1197],
      [774,1277,847,1350], [576,1483,687,1511],
    ],
  };
  for (const [id, regions] of Object.entries(labels)) {
    const source = readFileSync(new URL(id + '.html', root), 'utf8');
    const page = source.match(/<section class="source-page" id="page-7"[\s\S]*?<\/section>/)?.[0];
    assert.ok(page, id + ': operation overview missing');
    const crops = [...page.matchAll(/viewBox="([\d. -]+)"[^>]*><image[^>]*transform="matrix\(([\d. -]+)\)"/g)]
      .map(([, viewport, matrix]) => {
        const [x,y,width,height] = viewport.split(' ').map(Number);
        const [a,,,d,e,f] = matrix.split(' ').map(Number);
        return [(x-e)*2400/a, (y-f)*1692/d, (x+width-e)*2400/a, (y+height-f)*1692/d];
      });
    for (const [x0,y0,x1,y1] of regions) {
      assert.ok(crops.some(([left,top,right,bottom]) =>
        left <= x0 && top <= y0 && right >= x1 && bottom >= y1),
      id + ': clipped annotation ' + [x0,y0,x1,y1]);
    }
    assert.doesNotMatch(page, /<p>(?:午後マーク|Bボタン|秒)<\/p>/,
      id + ': diagram annotations should stay attached to their original drawings');
    assert.match(page, /使うモードへの切り替え方は10ページをご覧ください。/,
      id + ': surrounding body text must remain selectable HTML');
  }
  const wqv10 = readFileSync(new URL('wqv10-ja.html', root), 'utf8');
  assert.match(wqv10, /通信モードを除く/);
  for (const button of ['A','B','C','D','E','F']) assert.ok(wqv10.includes(button + 'ボタン') || wqv10.includes(button + ' ボタン'), 'WQV-10: missing button ' + button);
  assert.doesNotMatch(wqv10, /MASSON LEON|At 582 Am/);
});

test('Japanese guide text has readable contents, button names and model-specific instructions', () => {
  for (const model of ['wqv2','wqv3','wqv10']) {
    const source = readFileSync(new URL(model + '-ja.html', root), 'utf8');
    assert.doesNotMatch(source, /[©®④⑤⑥⑧@€]\s*ボタン|通言|通佶|通偪|時効セット|山謦告|PC転送信時|RECEVE/);
    assert.doesNotMatch(source, /<p>[^<>。]*(?:のしかた|の使い方|の合わせ方|電源について)[一ー][^<>。]+<\/p>/);
    assert.match(source, /極性（＋と－の向き）/);
    assert.match(source, /精度：平均月差±15秒以内/);
    assert.match(source, /共通機能<\//);
    assert.doesNotMatch(source, /共通信機能/);
    const contents = source.match(/<section class="source-page" id="page-6"[\s\S]*?<\/section>/)[0];
    assert.match(contents, /時計同士のデータ通信 — \d+/);
    assert.match(contents, /電池交換のしかた — \d+/);
    assert.doesNotMatch(contents, /2112222117|21470猪|・。。a/);
    const entry = catalog.find(item => item.id === model + '-ja');
    for (const heading of entry.headings) {
      assert.ok(source.includes('id="' + heading.id + '"'), model + ': stale contents anchor');
      const escaped = heading.text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#x27;');
      assert.ok(source.includes('>' + escaped + '</h'), model + ': stale contents text');
    }
  }
  const mono = readFileSync(new URL('wqv2-ja.html', root), 'utf8');
  assert.match(mono, /Bボタンを押して「SEND」（送信）、またはEボタンを押して「RECEIVE」（受信）を選び、Fボタンを押します/);
  assert.match(mono, /劇画調撮影は、モノクロ2階調で表現する撮影方法です/);
  assert.match(mono, /1\/100秒単位/);
  const wqv3 = readFileSync(new URL('wqv3-ja.html', root), 'utf8');
  const transfer = wqv3.split('id="page-17"')[1].split('</section>')[0];
  const captions = [...transfer.matchAll(/<div>\s*<p>(＜[送受]信の場合＞[^<]+)<\/p>\s*<figure\b[^\n]*?viewBox="([\d.]+) /g)];
  assert.deepEqual(captions.map(match => match[1]), [
    '＜送信の場合＞画像選択になります。', '＜受信の場合＞受信待機状態になります。',
    '＜送信の場合＞画像選択（操作4）に戻ります。', '＜受信の場合＞受信選択（操作3）に戻ります。',
  ]);
  // Both printed pages show the sender's diagram to the left of the receiver's.
  for (const start of [0, 2]) assert.ok(Number(captions[start][2]) < Number(captions[start + 1][2]));
  assert.match(wqv3, /含む16画像のサムネール画面になります/);
  assert.match(wqv3, /Fボタンを押します。→選択画像が大きく表示されます/);
  const stopwatch = wqv3.match(/<h2 id="section-24-3">[\s\S]*?<h2 id="section-24-5">/)[0];
  assert.match(stopwatch, /時刻モードのときにDボタンを5回押します/);
  assert.match(stopwatch, /class="source-note"/);
  const color = readFileSync(new URL('wqv10-ja.html', root), 'utf8');
  assert.match(color, /含む4画像のサムネール画面になります/);
  assert.match(color, /Cボタンを押します。→ 選択画像が大きく表示されます/);
  assert.match(color, /上記C（白地に青文字）/);
  for (const label of ['A：青地に白文字', 'B：黒地に白文字', 'C：白地に青文字',
    'D：青地に白文字', 'E：黒地に白文字', 'F：白地に青文字']) assert.ok(color.includes(label), label);
});

test('Japanese battery removal precautions remain in the procedure text', () => {
  for (const [id, number] of [['wqv2-ja', 27], ['wqv3-ja', 31], ['wqv10-ja', 30]]) {
    const source = readFileSync(new URL(id + '.html', root), 'utf8');
    const page = source.split(`id="page-${number}"`)[1].split('</section>')[0];
    const removal = page.split('2. 古い電池を取り出す')[1].split('3. 新しい電池を入れる')[0];
    assert.match(removal, /時計本体を逆さにすると電池が出てきます。/);
    assert.match(removal, /パッキンをなくさないようにしてください。/);
    assert.match(removal, /板バネに触れますと、ケガや故障の原因になります/);
  }
});
