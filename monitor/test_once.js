process.env.STATE_DIR = require('path').join(require('os').tmpdir(), 'sgtest'+Date.now());
const m = require('./monitor');
(async () => { const t=Date.now(); await m.cycle(); console.log('done in', Math.round((Date.now()-t)/1000),'s ok', m.RT.ok,'/',m.RT.total);
 const errs={}; for (const [id,e] of Object.entries(m.RT.errors)) (errs[e]=errs[e]||[]).push(id);
 for (const [e,ids] of Object.entries(errs)) console.log(e, ids.length, ids.join(','));
 const fs=require('fs'); const out={}; for (const [id,v] of Object.entries(m.S.src)) out[id]=v.n; fs.writeFileSync(require('path').join(__dirname,'..','..','agents','alerts','js_counts.json'), JSON.stringify(out)); })();
