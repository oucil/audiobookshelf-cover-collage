// Run with Node and Playwright Chromium. Network traffic is served by the fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({timezoneId:'America/Toronto'});
    const page = await context.newPage();
    // March 31 in Toronto, already April 1 in UTC.
    await page.clock.setFixedTime(new Date('2024-04-01T03:30:00Z'));
    const diagnostics = [];
    page.on('console', message => {
      const text = message.text();
      if (text.startsWith('[Cover Collage ')) {
        diagnostics.push({level:message.type(), ...JSON.parse(text.slice(text.indexOf('] ') + 2))});
      }
    });
    const jsErrors = [];
    page.on('pageerror', error => jsErrors.push(error.message));
    const deployed = process.argv.includes('--deployed');
    const origin = deployed ? process.env.COLLAGE_TEST_ORIGIN : 'https://collage.test';
    const site = origin + (process.env.COLLAGE_TEST_BASE || (deployed ? '/audiobookshelf/' : '/'));
    const mount = new URL(site).pathname;
    const assets = path.resolve(__dirname, '../cover-collage');
    const make = (id, date, extra = {}) => ({ libraryItemId: id, bookId: id, displayTitle: id,
      startedAt: Date.parse(date), date, mediaType: 'book', timeListening: 1, ...extra });
    const repeat = make('red', '2025-06-01', {id:'repeat', timeListening:7200, duration:7200,
      mediaMetadata:{genres:['Mystery', ' mystery ', 'Thriller', 'AudioBook', ' AUDIO BOOK ']}});
    const sessions = [[make('green', '2025-12-31', {timeListening:1800}), make('podcast', '2025-10-01', {mediaType:'podcast'}),
      repeat, make('excluded', '2026-01-01')],
      [repeat, make('red', '2025-01-01', {timeListening:7200, duration:7200, mediaMetadata:{genres:['Obsolete']}}),
        make('zero', '2025-04-01', {timeListening:0}), make('old', '2024-12-31'),
        make('archived-podcast', '1992-01-01', {mediaType:'podcast'}), make('idle', '1991-01-01', {timeListening:0})]];
    let requests = 0, refreshes = 0, failCover = false;
    const historyGates = new Map();
    const historyPages = [];
    let historyTotalAvailable = true, statsRequests = 0;
    let mediaProgress = [];
    const catalog = new Map();
    const detailRequests = [];
    const colors = {};
    for (const [id, color] of Object.entries({ red: '#ff0000', green: '#00ff00' })) {
      const base64 = await page.evaluate(({id, color}) => {
        const c = document.createElement('canvas');
        c.width = id === 'red' ? 60 : 20; c.height = id === 'red' ? 20 : 60;
        const ctx = c.getContext('2d');
        ctx.fillStyle = id === 'red' ? 'blue' : '#dcab34';
        ctx.fillRect(0, 0, c.width, c.height);
        if (id === 'red') {
          // Each blue shade on its own covers less area than the central red band.
          ctx.fillStyle = '#0000f9';
          ctx.fillRect(0, 0, c.width / 2, c.height);
        } else {
          ctx.clearRect(0, 0, c.width, 12);
        }
        ctx.fillStyle = color; ctx.fillRect((c.width-22)/2, (c.height-22)/2, 22, 22);
        return c.toDataURL('image/png').split(',')[1];
      }, {id, color});
      colors[id] = Buffer.from(base64, 'base64');
    }
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin);
      assert(!url.search.includes('token'));
      if (url.pathname.startsWith(mount + 'cover-collage/')) {
        const file = url.pathname.split('/').pop() || 'index.html';
        assert(['index.html', 'collage.css', 'collage.js', 'history.js', 'stats.js', 'png.js', 'capture.js'].includes(file));
        if (deployed) {
          assert.equal(route.request().method(), 'GET');
          assert.equal(route.request().headers().authorization, undefined);
          return route.continue();
        }
        return route.fulfill({ body: await fs.readFile(path.join(assets, file)), contentType:
          file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
      }
      assert(url.pathname.startsWith(mount + 'api/') || url.pathname === mount + 'auth/refresh');
      if (url.pathname.endsWith('/auth/refresh')) {
        refreshes++;
        return route.fulfill({json:{user:{accessToken:'fixture-current'}}});
      }
      requests++;
      if (route.request().headers().authorization !== 'Bearer fixture-current') return route.fulfill({status:401});
      if (url.pathname.endsWith('/api/me')) return route.fulfill({json:{mediaProgress}});
      if (url.pathname.endsWith('/me/listening-stats')) { statsRequests++; return route.fulfill({status:404}); }
      if (url.pathname.endsWith('/me/listening-sessions')) {
        const pageIndex = Number(url.searchParams.get('page'));
        historyPages.push(pageIndex);
        const gate = historyGates.get(pageIndex);
        if (gate) await gate;
        return route.fulfill({json:{numPages:sessions.length, total:historyTotalAvailable ? sessions.flat().length : undefined, sessions:sessions[pageIndex]}});
      }
      if (url.pathname.endsWith('/items/batch/get')) {
        assert.equal(route.request().method(),'POST');
        const ids = route.request().postDataJSON().libraryItemIds;
        return route.fulfill({json:{libraryItems:ids.filter(id => catalog.has(id)).map(id => ({
          id,media:{duration:100,metadata:{title:id,genres:catalog.get(id)}}
        }))}});
      }
      if (url.searchParams.has('expanded')) detailRequests.push(url.pathname.split('/').pop());
      if (url.pathname.endsWith('/items/green')) {
        assert.equal(url.searchParams.get('expanded'), '1');
        return route.fulfill({json:{media:{duration:3600,metadata:{genres:['Mystery']}}}});
      }
      const item = catalog.get(url.pathname.split('/').at(-1));
      if (item) return route.fulfill({json:{media:{duration:100,metadata:{title:url.pathname.split('/').at(-1),genres:item}}}});
      if (!url.pathname.endsWith('/cover')) return route.fulfill({status:404});
      const id = url.pathname.split('/').at(-2);
      if (failCover) return route.fulfill({status:503});
      return colors[id] ? route.fulfill({body:colors[id],contentType:'image/png'}) : route.fulfill({status:404});
    });
    await page.goto(site + 'cover-collage/');
    await page.locator('#login:visible').waitFor();
    assert.equal(requests, 0);
    assert.equal(await page.locator('#start').inputValue(), '2024-01-01');
    assert.equal(await page.locator('#date-range').inputValue(), 'this-year');
    assert.equal(await page.locator('#date-match').inputValue(), 'finished');
    assert.equal(await page.locator('#collage-content').inputValue(), 'covers');
    await page.selectOption('#collage-content','stats');
    await page.selectOption('#date-match', 'activity');
    await page.evaluate(() => localStorage.setItem('token','fixture-expired'));
    await page.fill('#start','2025-01-01'); await page.fill('#end','2025-12-31'); await page.fill('#columns','2');
    const submit = () => page.locator('button[type=submit]').click();
    const releasePage = [];
    sessions.push(sessions[1].splice(3));
    for (const index of [0, 1, 2]) {
      historyGates.set(index, new Promise(resolve => { releasePage[index] = resolve; }));
    }
    const loading = page.locator('#status.loading');
    const firstHistoryPage = page.waitForRequest(request => request.url().includes('/me/listening-sessions?'));
    await submit();
    await page.getByText('Loading listening history… 0 sessions fetched', {exact:true}).waitFor();
    await firstHistoryPage;
    // Advance only the monotonic clock so the ETA is deterministic without a real delay.
    await page.evaluate(() => {
      const now = performance.now.bind(performance);
      performance.now = () => now() + 80000;
    });
    releasePage[0]();
    await page.getByText('Loading listening history… 4 of 10 sessions fetched · about 2 min left to fetch history', {exact:true}).waitFor();
    const pause = page.getByRole('button', {name:'Pause', exact:true});
    const resume = page.getByRole('button', {name:'Resume', exact:true});
    await pause.click();
    const pendingResponse = page.waitForResponse(r => r.url().includes('listening-sessions?') && r.url().endsWith('page=1'));
    releasePage[1]();
    await pendingResponse;
    await page.evaluate(() => {
      const now = performance.now.bind(performance);
      performance.now = () => now() + 300000;
    });
    assert(await page.locator('#paused').isVisible());
    assert.deepEqual(historyPages,[0,1]);
    await resume.click();
    await page.getByText(/7 of 10 sessions fetched · about \d+ sec left to fetch history/).waitFor();
    const animation = () => loading.evaluate(el => getComputedStyle(el, '::before').animationName);
    assert.equal(await animation(), 'loading-spin');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await animation(), 'none');
    await page.emulateMedia({reducedMotion:'no-preference'});
    assert.match(await loading.textContent(), /about [34]\d sec/);
    await pause.click();
    // Replace a paused build and exercise servers that omit the total.
    sessions[1].push(...sessions.pop());
    let releaseReplacement;
    historyGates.set(1, new Promise(resolve => { releaseReplacement = resolve; }));
    historyTotalAvailable = false;
    await submit();
    await page.getByText('Loading listening history… 4 sessions fetched', {exact:true}).waitFor();
    releasePage[2]();
    assert.equal(await animation(), 'loading-spin');
    releaseReplacement();
    historyGates.clear();
    await page.locator('#download:visible').waitFor();
    assert.equal(await loading.count(), 0);
    assert.equal(refreshes, 1);
    assert.equal(await page.locator('#status').textContent(), '2 books');
    const report = page.locator('#preview');
    const metrics = () => report.locator('dd').allTextContents();
    const genreCounts = () => report.locator('.genre-label').allTextContents();
    assert.deepEqual(await metrics(), ['0','3','4h 30m']);
    assert.deepEqual(await genreCounts(), ['Mystery2','Thriller1']);
    assert.equal(await report.locator('.genres p').count(), 0);
    assert.equal(await report.locator('.calendar .days').count(),1);
    assert.deepEqual(await report.locator('.weekday').allTextContents(), ['Mon', 'Wed', 'Fri']);
    const footer = page.getByRole('contentinfo');
    assert(await footer.getByRole('link', {name:'GitHub repository'}).isVisible());
    assert.equal(await footer.locator('.repo-link').getAttribute('href'), 'https://github.com/oucil/audiobookshelf-cover-collage');
    assert.equal(await footer.locator('svg').count(), 1);
    assert(await footer.locator('a[href="./LICENSE.txt"]').isVisible());
    assert.equal(await report.locator('footer').count(), 0);
    const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
    const visibleTicks = report.locator('.calendar-tick:visible');
    assert.deepEqual(await report.locator('.ticks span:visible').allTextContents(), months);
    assert.deepEqual(await visibleTicks.allTextContents(), 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' '));
    const dayPosition = iso => report.locator('.day[title^="' + iso + '"]').evaluate(cell =>
      [cell.style.gridColumn, cell.style.gridRow]);
    assert.deepEqual(await dayPosition('2025-01-01'), ['2', '4']);
    assert.deepEqual(await dayPosition('2025-01-06'), ['3', '2']);
    await report.evaluate(el => el.style.width = '230px');
    await page.waitForFunction(() => document.querySelector('.days').columns < document.querySelector('.days').weeks);
    const sparse = await visibleTicks.allTextContents();
    assert(sparse.length >= 1 && sparse.length <= 12);
    assert.deepEqual(await report.locator('.ticks span:visible').allTextContents(), months);
    const calendarWidth = await report.locator('.calendar').boundingBox();
    let previousTop, previousRight = calendarWidth.x;
    for (const tick of await visibleTicks.all()) {
      const bounds = await tick.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().toJSON();
      });
      if (bounds.top !== previousTop) previousRight = calendarWidth.x;
      previousTop = bounds.top;
      assert(bounds.left >= previousRight && bounds.right <= calendarWidth.x + calendarWidth.width + .5);
      previousRight = bounds.right;
    }
    await report.evaluate(el => el.style.removeProperty('width'));
    assert.equal(await report.locator('.calendar .days > .day').count(),365);
    assert.equal(await report.locator('.day:not(.level-0)').count(),3);
    assert.equal(await report.locator('.bar-column').count(),12);
    assert.equal(await report.locator('canvas').count(),0);
    assert.equal(await report.locator('.period').evaluate(p => getComputedStyle(p).fontSize === getComputedStyle(document.querySelector('.metric dt')).fontSize),true);
    const synthetic = await page.evaluate(async () => {
      const { renderSummary } = await import('./stats.js' + new URL(document.querySelector('script[type="module"]').src).search);
      const report = renderSummary([
        { days:new Map([['2024-02-29', 2 * 86400], ['2024-03-01', 5 * 3600]]), genres:['Audiobook Fiction'] },
        { days:new Map([['2024-03-01', 31 * 60]]), genres:['aUdIo BoOk'] },
        { days:new Map(), genres:[] }
      ], 1, '2024-02-29', '2024-03-02');
      const brief = renderSummary([{ days:new Map([['2024-03-01', 8]]), genres:[] }], 0, '2024-03-01', '2024-03-01');
      return { brief:brief.querySelectorAll('dd')[2].textContent, metrics:[...report.querySelectorAll('dd')].map(n=>n.textContent),
        genres:[...report.querySelectorAll('.genre')].map(row =>
          [row.textContent, row.querySelector('.genre-bar').style.width]),
        onlyGenre:brief.querySelector('.genre').textContent,
        days:[...report.querySelectorAll('.day')].map(n=>n.title),
        bars:[...report.querySelectorAll('.bar-column')].map(n=>n.title) };
    });
    assert.equal(synthetic.brief,'<1m');
    assert.deepEqual(synthetic.metrics,['1','2','2d 5h 31m']);
    assert.deepEqual(synthetic.days,['2024-02-29 · 2d','2024-03-01 · 5h 31m','2024-03-02 · 0m']);
    assert.equal(synthetic.bars.length,3);
    assert.deepEqual(synthetic.genres, [['Audiobook Fiction1','50%'], ['No Genre2','100%']]);
    assert.equal(synthetic.onlyGenre, 'No Genre1');
    for (const [from, through, count] of [['2025-01-01','2025-01-01',1], ['2023-12-31','2025-01-01',368], ['2022-01-01','2024-12-31',1096]]) {
      const range = await page.evaluate(async ([from, through]) => {
        const { renderSummary } = await import('./stats.js' + new URL(document.querySelector('script[type="module"]').src).search);
        const calendar = renderSummary([], 0, from, through).querySelector('.calendar');
        document.querySelector('#preview').append(calendar);
        const cells = calendar.querySelectorAll('.days > .day');
        const result = { gridCount:calendar.querySelectorAll('.days').length, count:cells.length,
          first:cells[0].title.slice(0,10), last:cells[cells.length - 1].title.slice(0,10),
          ticks:[...calendar.querySelectorAll('.calendar-tick:not([hidden])')].map(tick => tick.textContent) };
        calendar.remove();
        return result;
      }, [from, through]);
      assert.deepEqual([range.gridCount, range.count, range.first, range.last], [1, count, from, through]);
      assert(range.ticks.length > 0 && range.ticks.every(tick => months.includes(tick)));
    }
    // Measure rendered cells, labels and bars for the rolling year and quarter views.
    for (const [from, through, expectedMonths] of [
      ['2025-12-01','2026-11-30',['Dec', ...months.slice(0,11)]],
      ['2026-09-01','2026-11-30',['Sep','Oct','Nov']]
    ]) {
      const measured = await page.evaluate(async ([from, through]) => {
        const { renderSummary } = await import('./stats.js' + new URL(document.querySelector('script[type="module"]').src).search);
        const summary = renderSummary([], 0, from, through);
        document.querySelector('#preview').append(summary);
        const rect = el => el.getBoundingClientRect();
        const cells = summary.querySelectorAll('.day');
        const first = rect(cells[0]), later = rect(cells[7]), next = rect(cells[1]);
        const labels = [...summary.querySelectorAll('.calendar-tick')].filter(el => el.offsetWidth);
        const aligned = labels.every(el => el.title.endsWith('-01') &&
          Math.abs(rect(el).left - rect(summary.querySelector('.day[title^="' + el.title + '"]')).left) < .1);
        const barTicks = [...summary.querySelectorAll('.ticks span')];
        const bars = summary.querySelectorAll('.bar-column');
        const barCenters = barTicks.every(el => {
          const tick = rect(el), bar = rect(bars[Number(el.style.gridColumn) - 1]);
          return Math.abs((tick.left + tick.right - bar.left - bar.right) / 2) < .1;
        });
        const result = {labels:labels.map(el=>el.textContent), aligned, barCenters,
          square:Math.abs(first.width - first.height) < .1,
          gaps:[later.left - first.right, next.top - first.bottom]};
        summary.remove();
        return result;
      }, [from, through]);
      assert.deepEqual(measured.labels, expectedMonths);
      assert(measured.aligned && measured.square && measured.barCenters, JSON.stringify(measured));
      assert(measured.gaps.every(gap => Math.abs(gap - 2) < .1), JSON.stringify(measured));
    }
    await page.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes'; }; });
    await page.locator('#print-report').click();
    assert.equal(await page.locator('body').getAttribute('data-printed'),'yes');
    const summaryBackground = () => report.locator('.summary').evaluate(el => getComputedStyle(el).backgroundColor);
    assert.equal(await page.locator('#theme').inputValue(), 'light');
    const beforeTheme = requests;
    await page.selectOption('#theme', 'dark');
    assert.equal(await summaryBackground(), 'rgb(23, 28, 25)');
    assert.equal(requests, beforeTheme);
    await page.emulateMedia({media:'print'});
    assert.equal(await summaryBackground(), 'rgb(255, 255, 255)');
    assert(await page.locator('#filters').isHidden());
    assert(await page.locator('#download').isHidden());
    assert(await page.locator('footer').isHidden());
    assert(await report.locator('.calendar').isVisible());
    assert(await report.locator('.genres').isVisible());
    assert.equal(await report.locator('.cover-row').first().evaluate(el => getComputedStyle(el).breakInside),'avoid');
    const pdf = await page.pdf({ format:'A4' });
    assert.equal(pdf.subarray(0,4).toString(),'%PDF');
    await page.emulateMedia({media:'screen'});
    assert.equal(await summaryBackground(), 'rgb(23, 28, 25)');
    const downloadEvent = page.waitForEvent('download');
    await page.locator('#download').click();
    const exported = await downloadEvent;
    assert.equal(await exported.failure(), null);
    assert.equal(exported.suggestedFilename(), "cover-collage-2025-01-01_2025-12-31.png");
    const png = await fs.readFile(await exported.path());
    assert.equal(png.toString('ascii', 1, 4), 'PNG');
    assert.equal(png.readUInt32BE(16), 1024);
    assert(png.readUInt32BE(20) > 512);
    const pixels = await page.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const png = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
      const c = document.createElement('canvas');
      c.width = png.width; c.height = png.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(png, 0, 0);
      png.close();
      const pixel = (x, y = 200) => [...ctx.getImageData(x, y, 1, 1).data];
      // Both genre bars cover the first quarter. Only the two-book bar reaches the third quarter.
      const barRows = x => {
        let bands = 0, inside = false;
        for (let y = 512; y < c.height; y++) {
          const filled = pixel(x, y).join(',') === '138,198,156,255';
          if (filled && !inside) bands++;
          inside = filled;
        }
        return bands;
      };
      return {background:pixel(3,515), left:pixel(3), seam:[pixel(511),pixel(512)], right:pixel(1020), bars:[barRows(256),barRows(768)]};
    }, png.toString('base64'));
    assert.deepEqual(pixels,{background:[23,28,25,255],left:[255,0,0,255],seam:[[255,0,0,255],[0,255,0,255]],right:[0,255,0,255],bars:[2,1]});
    await page.selectOption('#cover-fit', 'letterbox');
    await page.fill('#columns', '3');
    await page.selectOption('#cover-size', '256');
    await submit();
    await page.waitForFunction(() => document.querySelector('#preview').offsetWidth === 768);
    const screenshot = await report.locator('.cover-row').screenshot();
    const fittedPixels = bytes => page.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
      const c = document.createElement('canvas'); c.width = bitmap.width; c.height = bitmap.height;
      const ctx = c.getContext('2d'); ctx.drawImage(bitmap,0,0); bitmap.close();
      return [[2,2],[2,128],[128,128],[255,128],[256,128],[384,2],[384,128],[384,253],[767,255]]
        .map(([x,y]) => [...ctx.getImageData(x,y,1,1).data]);
    }, bytes.toString('base64'));
    const blue = [0,0,255], gold = [220,171,52];
    const expectedTiles = [[0,0,252], [0,0,249], [255,0,0], blue, gold, gold, [0,255,0], gold, [23,28,25]]
      .map(rgb => [...rgb, 255]);
    assert.deepEqual(await fittedPixels(screenshot),expectedTiles);
    const save = () => page.locator('#save-preferences').click();
    assert.equal(await page.locator('#collage-content').inputValue(), 'stats');
    assert.match(await page.locator('#stats-note').innerText(), /several minutes or more/);
    detailRequests.length = 0;
    const pagesBeforeCovers = historyPages.length;
    await page.selectOption('#collage-content', 'covers');
    await page.locator('#download:visible').waitFor();
    assert.deepEqual(await report.locator('img').evaluateAll(images => images.map(image => image.alt)), ['red','green']);
    assert.equal(await report.locator('.summary').count(), 0);
    assert.deepEqual(detailRequests, []);
    const coversDownload = page.waitForEvent('download');
    await page.locator('#download').click();
    const coversPng = await fs.readFile(await (await coversDownload).path());
    assert.deepEqual([coversPng.readUInt32BE(16), coversPng.readUInt32BE(20)], [768,256]);
    assert.deepEqual(await fittedPixels(coversPng), expectedTiles);
    await page.emulateMedia({media:'print'});
    assert(await report.locator('.covers').isVisible());
    assert.deepEqual(await report.locator('.tile').evaluateAll(tiles =>
      tiles.map(tile => getComputedStyle(tile).backgroundColor)), ['rgb(0, 0, 252)','rgb(220, 171, 52)']);
    assert(await page.locator('#stats-note').isHidden());
    await page.emulateMedia({media:'screen'});
    await save();
    await page.reload();
    await page.locator('#download:visible').waitFor();
    assert.equal(await page.locator('#collage-content').inputValue(), 'covers');
    assert.equal(await report.locator('.summary').count(), 0);
    assert.deepEqual(detailRequests, []);
    assert(historyPages.length > pagesBeforeCovers);
    await page.selectOption('#collage-content', 'stats');
    await report.locator('.summary:visible').waitFor();
    assert.deepEqual(await metrics(), ['0','3','4h 30m']);
    assert.deepEqual(await genreCounts(), ['Mystery2','Thriller1']);

    await save();
    assert.equal(await page.locator('#preference-status').textContent(), 'Preferences saved in this browser.');
    await page.fill('#columns','9');
    await page.reload();
    assert.equal(await page.locator('#columns').inputValue(), '3');
    assert.equal(await page.locator('#date-range').inputValue(), 'custom');
    assert.equal(await page.locator('#end').inputValue(), '2025-12-31');
    assert.equal(await page.locator('#cover-size').inputValue(), '256');
    assert.equal(await page.locator('#cover-fit').inputValue(), 'letterbox');
    assert.equal(await page.locator('#theme').inputValue(), 'dark');
    await page.selectOption('#theme', 'light');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.fill('#start','2025-12-31'); await page.fill('#end','2025-12-31'); await page.fill('#columns','1');
    await submit();
    await page.waitForFunction(() => document.querySelector('#preview').offsetWidth === 256);
    assert.deepEqual(await metrics(), ['0','1','30m']);
    assert.deepEqual(await visibleTicks.allTextContents(), ['Dec 31']);
    await page.setViewportSize({width:360, height:760});
    assert(await page.locator('#filters').evaluate(form => form.scrollWidth <= form.clientWidth));
    for (const size of [128, 512, 1024]) {
      await page.selectOption('#cover-size', String(size));
      await page.waitForFunction(size => document.querySelector('#preview').offsetWidth === size, size);
      assert.equal(await page.locator('#preview').evaluate(c => c.getBoundingClientRect().width), size);
      assert(await page.locator('.report-viewport').evaluate(el => el.scrollWidth >= el.clientWidth &&
        el.scrollWidth >= el.firstElementChild.offsetWidth && document.documentElement.scrollWidth === document.documentElement.clientWidth));
    }
    await page.fill('#columns','128'); await page.selectOption('#cover-size','1024'); await submit();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('16,384 px wide'));
    assert(await page.locator('#download').isHidden());
    await page.selectOption('#cover-size','auto'); await page.selectOption('#cover-fit','cover');
    await page.fill('#columns','2'); await page.fill('#start','2025-01-01');
    sessions[1].push(make('removed','2025-07-01'));
    await submit();
    await page.waitForFunction(() => document.querySelector('#status').textContent.includes('1 unavailable cover'));
    assert.equal((await genreCounts()).at(-1), 'No Genre1');
    await page.fill('#columns','1'); await submit();
    await page.waitForFunction(() => document.querySelectorAll('#preview .cover-row').length === 3);
    failCover = true; await submit();
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('A cover could not'));
    assert(await page.locator('#download').isHidden());
    assert(await report.isHidden());
    assert.equal(await loading.count(), 0);
    await page.fill('#start','2024-01-01'); await page.fill('#end','2024-01-01'); await submit();
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('No books'));
    await page.fill('#start','2025-01-01'); await submit();
    assert.equal(await page.locator('#end').evaluate(el => el.validity.valid), false);
    assert.equal(await page.locator('#date-range').inputValue(), 'custom');
    assert.deepEqual(await page.locator('#listening-years option').allTextContents(), ['2026', '2025', '2024']);
    failCover = false;
    for (const [preset, from] of [['1','2024-02-01'], ['3','2023-12-01'], ['6','2023-09-01'], ['12','2023-03-01']]) {
      await page.selectOption('#date-range',preset);
      assert.equal(await page.locator('#start').inputValue(), from);
      assert.equal(await page.locator('#end').inputValue(), '2024-02-29');
      await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('No books'));
    }
    await page.selectOption('#date-range','year-2025');
    await page.locator('#download:visible').waitFor();
    assert.equal(await report.locator('.period').textContent(), '2025-01-01 – 2025-12-31');
    assert.equal(await page.locator('#date-range').inputValue(), 'year-2025');
    await page.selectOption('#date-range','custom');
    assert.equal(await page.locator('#start').inputValue(),'2025-01-01');
    await page.selectOption('#date-range','this-year');
    await page.locator('#download:visible').waitFor();
    assert.equal(await report.locator('.period').textContent(), '2024-01-01 – 2024-12-31');
    await page.fill('#end','2024-12-30');
    assert.equal(await page.locator('#date-range').inputValue(), 'custom');
    await page.clock.setFixedTime(new Date('2025-01-01T12:00:00Z'));
    await page.selectOption('#date-range','1');
    assert.equal(await page.locator('#start').inputValue(),'2024-12-01');
    assert.equal(await page.locator('#end').inputValue(),'2024-12-31');
    await page.locator('#download:visible').waitFor();
    await save();
    await page.clock.setFixedTime(new Date('2025-02-01T12:00:00Z'));
    await page.reload();
    assert.equal(await page.locator('#date-range').inputValue(),'1');
    assert.equal(await page.locator('#start').inputValue(),'2025-01-01');
    assert.equal(await page.locator('#end').inputValue(),'2025-01-31');
    const play = (id, day, startTime, currentTime) => make(id, day, {
      startTime, currentTime, timeListening:currentTime-startTime, duration:100, mediaMetadata:{genres:[id]}
    });
    sessions.splice(0, sessions.length, [
      play('crossed','2025-02-28',0,50), play('crossed','2025-03-01',50,98),
      play('startOnly','2025-03-01',0,50), play('startOnly','2025-04-01',50,100),
      play('exact95','2025-03-01',0,95), play('both','2025-03-02',0,100),
      play('spans','2025-02-01',0,40), play('spans','2025-03-01',0,40), play('spans','2025-04-01',40,100)
    ]);
    mediaProgress = [['crossed','2025-02-28','2025-03-02'],['startOnly','2025-03-01','2025-04-01'],
      ['spans','2025-02-01','2025-04-01']].map(([id, start, finish]) => ({
        mediaItemId:id, mediaItemType:'book', isFinished:true,
        startedAt:Date.parse(start+'T10:00:00Z'), finishedAt:Date.parse(finish+'T10:00:00Z')
      }));
    await page.fill('#start','2025-03-01'); await page.fill('#end','2025-03-31'); await submit();
    async function expectBooks(names) {
      await page.locator('#download:visible').waitFor();
      assert.deepEqual((await genreCounts()).sort(),names.map(name => name+'1').sort());
      assert.equal(await report.locator('.tile').count(),names.length);
    }
    await expectBooks(['crossed','startOnly','exact95','both','spans']);
    for (const [rule, names] of [
      ['started',['startOnly','exact95','both']], ['finished',['crossed','both']],
      ['either',['crossed','startOnly','exact95','both']], ['both',['both']]
    ]) {
      await page.selectOption('#date-match',rule);
      await expectBooks(names);
    }
    await page.selectOption('#date-match','activity');
    await page.selectOption('#listening-progress','half');
    await expectBooks(['crossed','startOnly','exact95','both']);
    await page.selectOption('#listening-progress','finished');
    await expectBooks(['crossed','both']);
    await page.selectOption('#date-match','finished');
    await page.fill('#start','2025-03-02'); await page.fill('#end','2025-03-02'); await submit();
    await expectBooks(['crossed','both']);
    assert.deepEqual(await metrics(), ['2','1','2m']);
    // Covers-only filtering still infers a finish and obtains missing durations when necessary.
    catalog.set('both', ['both']);
    delete sessions[0].find(session => session.libraryItemId === 'both').duration;
    detailRequests.length = 0;
    await page.selectOption('#collage-content','history-covers');
    await page.locator('#download:visible').waitFor();
    assert.equal(await report.locator('.summary').count(), 0);
    assert.deepEqual((await report.locator('.tile').allTextContents()).sort(), ['both','crossed']);
    assert.deepEqual(detailRequests, ['both']);
    await page.selectOption('#collage-content','stats');
    await expectBooks(['crossed','both']);
    await page.selectOption('#date-range','year-2025');
    await save();
    await page.reload();
    assert.equal(await page.locator('#date-match').inputValue(),'finished');
    assert.equal(await page.locator('#listening-progress').inputValue(),'finished');
    assert.equal(await page.locator('#date-range').inputValue(),'year-2025');
    await page.locator('#download:visible').waitFor();
    // Catalog genres supersede stale session tags; archived books retain useful snapshots.
    sessions.splice(0, sessions.length, Array.from({length:24}, (_, i) => {
      const id = 'genre-' + i;
      const genres = i === 0 ? ['Archived'] : i % 2 ? ['Audio Book'] : [];
      if (i > 0) catalog.set(id, i < 10 ? ['Genre ' + i] : i < 22 ? ['Mystery',' mystery '] : i === 22 ? ['Audiobook'] : []);
      return {...play(id,'2025-03-10',0,100), mediaMetadata:{genres:i === 23 ? [] : genres}};
    }));
    sessions[0].push({...play('genre-0','2025-03-11',0,100), mediaMetadata:{genres:['Audiobook']}});
    await submit();
    await page.locator('#download:visible').waitFor();
    assert.equal(await report.locator('.tile').count(),24);
    assert.deepEqual(await genreCounts(), ['Mystery12', 'Archived1',
      ...Array.from({length:9}, (_, i) => 'Genre ' + (i + 1) + '1'), 'No Genre2']);
    // Exercise both the old area cap and the old 16,384 px height cap.
    await page.setViewportSize({width:3840, height:2160});
    sessions.splice(0, sessions.length, Array.from({length:171}, (_, i) => ({
      ...play('book-' + i,'2025-03-10',0,100), libraryItemId: i % 2 ? 'green' : 'red',
      startedAt: Date.parse('2025-03-10') + i, mediaMetadata:{genres:['Mystery']}
    })));
    await page.fill('#columns','5');
    await page.selectOption('#cover-size','512');
    await page.locator('#download:visible').waitFor();
    assert.equal(await page.locator('#status').textContent(), '171 books');
    assert.equal(await report.locator('.cover-row').count(),35);
    assert.equal(await report.locator('.tile').first().evaluate(el=>el.offsetWidth),512);
    assert(await page.locator('.report-viewport').evaluate(el => el.clientWidth >= 2560));
    const largeDownload = page.waitForEvent('download');
    await page.locator('#download').click();
    const largePng = await fs.readFile(await (await largeDownload).path());
    assert.equal(largePng.readUInt32BE(16), 2560);
    const tallHeight = largePng.readUInt32BE(20);
    assert(tallHeight > 35 * 512);
    assert.equal(tallHeight, await report.evaluate(el => Math.floor(el.getBoundingClientRect().height)));
    const samples = await page.evaluate(async ({encoded, height, boundary}) => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/png'}));
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      const sample = (x,y) => {
        ctx.clearRect(0,0,1,1);
        ctx.drawImage(bitmap,x,y,1,1,0,0,1,1);
        return [...ctx.getImageData(0,0,1,1).data];
      };
      const pixels = [[511,0],[512,0],[0,boundary-1],[0,boundary],[0,34*512],[512,34*512],[0,height-1]].map(([x,y]) => sample(x,y));
      bitmap.close();
      return pixels;
    }, {encoded:largePng.toString('base64'), height:tallHeight, boundary:1536});
    const red = [255,0,0,255], green = [0,255,0,255];
    const nextRow = 3;
    const lightBackground = [247,245,239,255];
    assert.deepEqual(samples,[red,green,nextRow % 2 ? red : green,nextRow % 2 ? green : red,red,lightBackground,lightBackground]);
    // A shorter collage can cross the area limit on the strength of its footer alone.
    sessions[0].length = 56;
    await submit();
    await page.locator('#download:visible').waitFor();
    assert.equal(await page.locator('#status').textContent(), '56 books');
    assert.equal(await report.locator('.tile').count(),56);
    const stamp = day => Date.parse(day + 'T12:00:00Z');
    const finishedRecord = (id, day) => ({mediaItemId:id,libraryItemId:id,mediaItemType:'book',duration:100,
      startedAt:stamp('2023-05-10'), isFinished:true,finishedAt:stamp(day),progress:1,lastUpdate:stamp(day)});
    mediaProgress = [finishedRecord('marked','2024-07-15'),finishedRecord('later','2025-01-02'),
      {...finishedRecord('ebook','2024-07-15'),duration:0},
      {...finishedRecord('partial','2024-07-15'),isFinished:false,finishedAt:null,progress:.60},
      {...finishedRecord('future','2025-01-02'),isFinished:false,finishedAt:null,progress:.97}];
    for (const id of ['marked','later','partial','future']) catalog.set(id,[id]);
    sessions.splice(0,sessions.length,['partial','future','later'].map(id => make(id,'2024-07-01',{duration:100})));
    await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
    await page.fill('#start','2024-01-01'); await page.fill('#end','2024-12-31');
    await page.selectOption('#date-match','finished');
    await page.selectOption('#listening-progress','finished'); await submit();
    await expectBooks(['marked']);
    assert.deepEqual(await metrics(), ['1','0','0m']);
    await page.selectOption('#date-match','activity');
    await page.selectOption('#listening-progress','half');
    await expectBooks(['partial']);
    await page.selectOption('#date-match','finished');
    await page.selectOption('#date-range','all');
    await expectBooks(['marked','later']);
    assert.equal(await page.locator('#start').inputValue(),'2023-05-10');
    assert.equal(await page.locator('#end').inputValue(),'2026-12-05');
    assert.equal(await report.locator('.period').textContent(),'2023-05-10 – 2026-12-05');
    await save(); await page.reload();
    await expectBooks(['marked','later']);
    assert.equal(await page.locator('#date-range').inputValue(),'all');
    mediaProgress.push({...finishedRecord('manual','2024-10-01'),duration:0});
    catalog.set('manual', ['manual']);
    await submit();
    await expectBooks(['marked','later','manual']);
    // An unverified large range cannot silently fall back to paging the entire account.
    await page.selectOption('#date-range','year-2024');
    await expectBooks(['marked','manual']);
    sessions.push([],[],[]);
    const beforeFallback = historyPages.length;
    await page.selectOption('#collage-content','history-covers');
    await page.locator('#full-history:visible').waitFor();
    assert.deepEqual(historyPages.slice(beforeFallback),[0]);
    assert(await page.locator('#download').isHidden());
    await page.click('#full-history');
    await page.locator('#download:visible').waitFor();
    assert.deepEqual(historyPages.slice(beforeFallback),[0,0,1,2,3]);
    assert.equal(await report.locator('.tile').count(),2);

    const beforeRecorded = historyPages.length, beforeStats = statsRequests;
    await page.selectOption('#collage-content','covers');
    await page.locator('#download:visible').waitFor();
    assert.equal(await page.locator('#date-match').inputValue(),'finished');
    assert.deepEqual((await report.locator('.tile').allTextContents()).sort(),['manual','marked']);
    await save(); await page.reload();
    await page.locator('#download:visible').waitFor();
    assert.equal(await page.locator('#date-match').inputValue(),'finished');
    assert.equal(historyPages.length,beforeRecorded);
    assert.equal(statsRequests,beforeStats);
    const stored = await page.evaluate(() => localStorage.getItem('cover-collage.preferences.v1'));
    await page.goto(site + 'cover-collage/?finished-covers=2025');
    await page.locator('#download:visible').waitFor();
    assert.equal(await page.locator('#date-range').inputValue(),'year-2025');
    assert.deepEqual(await report.locator('.tile').allTextContents(),['later']);
    assert.equal(historyPages.length,beforeRecorded);
    assert.equal(statsRequests,beforeStats);
    assert.equal(await page.evaluate(() => localStorage.getItem('cover-collage.preferences.v1')),stored);
    const otherTab = await page.context().newPage();
    try {
      await otherTab.route('**/*', route => route.fulfill({contentType:'text/html', body:'<!doctype html><title>Session fixture</title>'}));
      await otherTab.goto(site + 'cover-collage/');
      await otherTab.evaluate(() => localStorage.removeItem('token'));
      await page.waitForFunction(() => !document.querySelector('#listening-years').children.length);
      assert(await page.locator('#download').isHidden());
      assert.equal(await report.locator('img').count(), 0);
    } finally { await otherTab.close(); }
    const failure = diagnostics.find(entry => entry.event === 'build failed' && entry.httpStatus === 503);
    assert(failure && failure.level === 'error' && failure.previousStage === 'loading covers');
    assert(diagnostics.some(entry => entry.event === 'date range unverified' && entry.level === 'warning'));
    assert(diagnostics.some(entry => entry.event === 'history read' && entry.sessionRowsFetched === 0));
    assert(diagnostics.some(entry => entry.event === 'PNG exported' && entry.bytes > 0));
    assert(diagnostics.every(entry => Number.isInteger(entry.build) && Number.isFinite(entry.elapsedMs)));
    assert.doesNotMatch(JSON.stringify(diagnostics), /Bearer|fixture-expired|fixture-current|https?:|Audiobook Fiction|\/api\/|2025-01-01/);
    assert.deepEqual(jsErrors, []);
    console.log('PASS: HTML report, filtered metrics, heatmap, charts, print layout, preferences and full-resolution PNG capture with 171 books on a 4K viewport');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
