const fs=require('fs'),path=require('path');
process.env.MONITOR='0'; process.env.STATE_DIR=require('os').tmpdir()+'/sgrep'+Date.now();
const cfgp=path.join(__dirname,'sources.json'); const cfg=JSON.parse(fs.readFileSync(cfgp,'utf8'));
const m=require('./monitor');
const bad=new Set(process.argv.slice(2));
(async()=>{
 const fixes={};
 for(const s of cfg.official){ if(!bad.has(s.id)) continue;
  const u=new URL(s.url); const alt=[u.origin+'/', u.origin.replace('://www.','://')+'/', u.origin.replace('://','://www.')+'/'];
  for(const c of [...new Set(alt)]){ if(c===s.url) continue;
   try{ const r=await m.__get(c); const n=(r.match(/<a\b[^>]*href/gi)||[]).length; if(n>15){ fixes[s.id]=c+' ('+n+')'; s.url=c; break;} }catch(e){} } }
 console.log(JSON.stringify(fixes,null,1)); fs.writeFileSync(cfgp,JSON.stringify(cfg,null,1));
})();
