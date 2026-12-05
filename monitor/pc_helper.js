// Runs on the owner's PC (India IP): monitors only the sources the server cannot reach, sends the same Telegram alerts.
// Usage: node pc_helper.js  (reads TELEGRAM_TOKEN/TELEGRAM_CHAT from env; state in STATE_DIR)
const SERVER = process.env.SITE_URL || 'https://sarkarigati.brandzivio.com';
process.env.MONITOR = '0'; process.env.HELPER = '1';
const m = require('./monitor');
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  for (;;) {
    try {
      const h = await (await fetch(SERVER + '/health', { signal: AbortSignal.timeout(20000) })).json();
      const ids = Object.keys(h.fails || {}).filter(id => h.fails[id] >= 3 && (m.ALL.find(x => x.id === id) || {}).kind !== 'alert');
      if (ids.length) { m.setOnly(ids); await m.cycle(); console.log(new Date().toISOString(), 'helper cycle', ids.length, 'ids, ok', m.RT.ok); }
    } catch (e) { console.log('helper error', e.message); }
    await sleep(120000);
  }
})();
