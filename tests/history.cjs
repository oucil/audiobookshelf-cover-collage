// Exercise the large-account path using standard ABS response shapes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

(async () => {
  const source = fs.readFileSync(path.join(__dirname, '../cover-collage/history.js'));
  const {rangeHistory} = await import('data:text/javascript;base64,' + source.toString('base64'));
  const from = '2024-01-01', through = '2024-12-31', size = 5;
  const rows = [];
  function add(item, date, seconds = 0, mediaType = 'book', updatedAt = Date.parse(date)) {
    rows.push({id:String(rows.length), libraryItemId:item, date, timeListening:seconds, mediaType, updatedAt});
  }
  for (const year of ['2022','2023','2024','2025','2026']) {
    for (let i = 0; i < 21; i++) add('sync',year + '-05-01');
  }
  add('prior','2023-12-21',20);
  add('prior','2024-01-01',80);
  add('pod','2024-04-03',3,'podcast');
  add('done','2024-12-31',30,'book',Date.parse('2025-01-01'));
  add('old','2022-01-01',10);
  add('outside','2026-01-01',90);
  rows.sort((a,b)=>b.updatedAt-a.updatedAt);
  const days = {}, items = {};
  for (const row of rows) {
    if (row.timeListening) days[row.date]=(days[row.date]||0)+row.timeListening;
    (items[row.libraryItemId]??={timeListening:0}).timeListening+=row.timeListening;
  }
  const pageOf = (records, n, page) => ({total:records.length, numPages:Math.ceil(records.length/n),
    sessions:records.slice(n*page,n*(page+1))});
  const first=pageOf(rows,size,0);
  let transferred = size, scoped = [];
  const api = async resource => {
    const u = new URL(resource,'https://example.invalid/api/');
    let data;
    if (u.pathname.endsWith('/listening-stats')) data={days,items};
    else {
      let records = rows;
      if (u.pathname.includes('/item/listening-sessions/')) {
        const id = u.pathname.split('/').pop(); scoped.push(id);
        records = rows.filter(r=>r.libraryItemId===id);
      }
      data=pageOf(records,Number(u.searchParams.get('itemsPerPage')),Number(u.searchParams.get('page')));
      transferred+=data.sessions.length;
    }
    return {ok:true,json:async()=>data};
  };
  const run = () => rangeHistory(api,first,size,from,through,[{libraryItemId:'old',isFinished:true,
    finishedAt:Date.parse('2024-05-01')}],n=>n?new Date(n).toISOString().slice(0,10):'',null,()=>{});
  const result=await run();
  assert(result);
  const found=[...result.sessions];
  assert.deepEqual(found.map(s=>s.libraryItemId).sort(), ['done','old','pod','prior','prior']);
  assert.deepEqual(scoped.sort(),['old','prior']);
  assert(transferred<rows.length);
  days['2024-06-01']=10; // An old listening day with an update timestamp outside the search window.
  assert.equal(await run(),null);
  console.log('PASS: bounded pagination, inclusive dates, older per-book coverage and incomplete-range fallback');
})().catch(e=>{console.error(e);process.exitCode=1;});
