const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');
const fs = require('fs');
const crypto = require('crypto');

const PASSWORD = process.env.CHAT_PASS || '';
const HOST_PASS = process.env.HOST_PASS || '';

const server = http.createServer((req, res) => {
  fs.readFile(path.join(__dirname, 'index.html'), (err, data) => {
    if (err) { res.writeHead(404); res.end('index.html yok'); return; }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
});
const wss = new WebSocketServer({ server });
server.listen(process.env.PORT || 8080);

const colors = ['#ff5555','#50fa7b','#f1fa8c','#bd93f9','#ff79c6','#8be9fd','#ffb86c'];
let n = 0;

let bans = { ips: {}, names: {} };
try { bans = JSON.parse(fs.readFileSync('bans.json', 'utf8')); } catch {}
const saveBans = () => { try { fs.writeFileSync('bans.json', JSON.stringify(bans)); } catch {} };
const mutes = {};
const sessions = {};
const history = [];
let lastId = 0;

const nextId = () => (lastId = Math.max(Date.now(), lastId + 1));
const active = u => u === 0 || u > Date.now();
const send = (ws, o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
const sys = (ws, text, end) => send(ws, { type: 'sys', text, end: !!end });
const all = o => wss.clients.forEach(c => c.name && send(c, o));
const time = () => new Date().toLocaleTimeString('tr-TR',
  { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Istanbul' });
const find = name => [...wss.clients].find(c => c.name && c.name.toLowerCase() === name.toLowerCase());
const can = ws => ws.role === 'host' || ws.role === 'admin';
const setRole = (ws, r) => {
  ws.role = r;
  if (ws.token && sessions[ws.token]) sessions[ws.token].role = r;
};
const tagOf = ws => ws.role === 'host' ? '[H] ' : ws.role === 'admin' ? '[Y] ' : '';

function parseDur(s) {
  if (s === '0') return 0;
  const m = /^(\d+)([smhd])$/.exec(s || '');
  if (!m) return null;
  const mult = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2]];
  return Date.now() + Number(m[1]) * mult;
}
function fmt(u) {
  if (u === 0) return 'sonsuz';
  const s = Math.max(1, Math.ceil((u - Date.now()) / 1000));
  if (s < 60) return s + ' sn';
  if (s < 3600) return Math.ceil(s / 60) + ' dk';
  if (s < 86400) return Math.ceil(s / 3600) + ' sa';
  return Math.ceil(s / 86400) + ' gün';
}

function muted(ws) {
  const k = ws.name.toLowerCase();
  if (mutes[k] === undefined) return false;
  if (active(mutes[k])) { sys(ws, `Susturulmuşsun (${fmt(mutes[k])})`); return true; }
  delete mutes[k];
  return false;
}

function spam(ws) {
  if (can(ws)) return false;
  const now = Date.now();
  ws.times = (ws.times || []).filter(t => now - t < 5000);
  ws.times.push(now);
  if (ws.times.length > 5) {
    mutes[ws.name.toLowerCase()] = now + 60000;
    ws.times = [];
    all({ type: 'sys', text: `${ws.name} spam yaptığı için 1 dk susturuldu` });
    return true;
  }
  return false;
}

function command(ws, text) {
  const parts = text.replace(/^\//, '').trim().split(/\s+/);
  const c = parts[0].toLowerCase();
  const target = parts[1];

  if (c === 'help' && parts.length === 1) {
    sys(ws, 'help : bu liste');
    sys(ws, 'users : çevrimiçi olanları listeler');
    sys(ws, 'msg <isim> <yazı> : özel mesaj');
    sys(ws, 'clear : ekranı temizler');
    sys(ws, '* <yazı> : alt başlık boyutunda yazar');
    sys(ws, '** <yazı> : başlık boyutunda yazar');
    sys(ws, '/quit : çıkış');
    sys(ws, 'hostol <şifre> : host ol');
    if (can(ws)) {
      sys(ws, 'ban <isim> <süre> : sunucudan atar (0 = sonsuz, 30s 1m 2h 1d)');
      sys(ws, 'unban <isim> : banı kaldırır');
      sys(ws, 'mute <isim> <süre> : susturur, okuyabilir yazamaz');
      sys(ws, 'unmute <isim> : susturmayı kaldırır');
    }
    if (ws.role === 'host') {
      sys(ws, 'yetkili <isim> : yetkili yapar');
      sys(ws, 'yetkisiz <isim> : yetkiyi alır');
    }
    return true;
  }

  if (c === 'users' && parts.length === 1) {
    const list = [...wss.clients].filter(x => x.name).map(x => tagOf(x) + x.name);
    sys(ws, `Çevrimiçi (${list.length}): ${list.join(', ')}`);
    return true;
  }

  if (c === 'msg') {
    const body = parts.slice(2).join(' ').slice(0, 500);
    if (!target || !body) { sys(ws, 'Kullanım: msg <isim> <yazı>'); return true; }
    const t = find(target);
    if (!t) { sys(ws, 'Kullanıcı bulunamadı'); return true; }
    if (t === ws) { sys(ws, 'Kendine mesaj atamazsın'); return true; }
    if (muted(ws) || spam(ws)) return true;
    const tm = time();
    send(t, { type: 'pm', time: tm, dir: 'from', name: ws.name, text: body });
    send(ws, { type: 'pm', time: tm, dir: 'to', name: t.name, text: body });
    return true;
  }

  if (c === 'hostol') {
    if (!HOST_PASS || target !== HOST_PASS) { sys(ws, 'Yanlış şifre'); return true; }
    setRole(ws, 'host');
    sys(ws, 'Artık hostsun');
    return true;
  }

  if (c === 'yetkili' || c === 'yetkisiz') {
    if (ws.role !== 'host') { sys(ws, 'Sadece host kullanabilir'); return true; }
    const t = target && find(target);
    if (!t) { sys(ws, 'Kullanıcı bulunamadı'); return true; }
    if (t.role === 'host') { sys(ws, 'Bu kişi zaten host'); return true; }
    setRole(t, c === 'yetkili' ? 'admin' : 'user');
    all({ type: 'sys', text: `${t.name} ${c === 'yetkili' ? 'yetkili yapıldı' : 'yetkisi alındı'}` });
    return true;
  }

  if (['ban', 'unban', 'mute', 'unmute'].includes(c)) {
    if (!can(ws)) { sys(ws, 'Bu komutu sadece yetkili ve hostlar kullanabilir'); return true; }
    const needsTime = c === 'ban' || c === 'mute';
    const until = needsTime ? parseDur(parts[2]) : 0;
    if (!target || (needsTime && until === null)) {
      sys(ws, needsTime ? `Kullanım: ${c} <isim> <süre> (0 = sonsuz, 30s 1m 2h 1d)` : `Kullanım: ${c} <isim>`);
      return true;
    }
    const t = find(target);
    if (needsTime && t && (t.role === 'host' || (t.role === 'admin' && ws.role !== 'host'))) {
      sys(ws, 'Bu kişiye işlem yapamazsın');
      return true;
    }
    const key = target.toLowerCase();

    if (c === 'ban') {
      bans.names[key] = { until, ip: t ? t.ip : null };
      if (t) bans.ips[t.ip] = until;
      saveBans();
      all({ type: 'sys', text: `${target} banlandı (${fmt(until)})` });
      if (t) { sys(t, 'Banlandın', true); t.close(); }
    } else if (c === 'unban') {
      const b = bans.names[key];
      if (b && b.ip) delete bans.ips[b.ip];
      delete bans.names[key];
      saveBans();
      sys(ws, `${target} banı kaldırıldı`);
    } else if (c === 'mute') {
      mutes[key] = until;
      all({ type: 'sys', text: `${target} susturuldu (${fmt(until)})` });
    } else {
      delete mutes[key];
      all({ type: 'sys', text: `${target} susturması kaldırıldı` });
    }
    return true;
  }
  return false;
}

wss.on('connection', (ws, req) => {
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
  ws.role = 'user';
  if (bans.ips[ws.ip] !== undefined && active(bans.ips[ws.ip])) {
    sys(ws, 'Banlısın', true); ws.close(); return;
  }
  ws.auth = !PASSWORD;
  send(ws, { type: PASSWORD ? 'need_pass' : 'ask_name' });

  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }

    if (!ws.auth) {
      if (m.type === 'pass' && m.v === PASSWORD) {
        ws.auth = true; send(ws, { type: 'ask_name' });
      } else { sys(ws, 'Yanlış şifre', true); ws.close(); }
      return;
    }

    if (!ws.name) {
      const name = String(m.v || '').trim().replace(/\s+/g, '_').slice(0, 16);
      if (!name) return;
      const b = bans.names[name.toLowerCase()];
      if (b && active(b.until)) { sys(ws, 'Banlısın', true); ws.close(); return; }

      const s = m.token && sessions[m.token];
      const mine = !!s && s.name.toLowerCase() === name.toLowerCase();
      const old = find(name);
      if (old) {
        if (mine) { old.name = null; old.terminate(); }
        else { sys(ws, 'Bu isim kullanımda'); send(ws, { type: 'ask_name' }); return; }
      }

      ws.name = name;
      if (mine) {
        ws.token = m.token; ws.role = s.role; ws.color = s.color;
      } else {
        ws.token = crypto.randomBytes(8).toString('hex');
        ws.color = colors[n++ % colors.length];
        sessions[ws.token] = { name, role: 'user', color: ws.color };
      }
      send(ws, { type: 'ready', name, token: ws.token });
      history.forEach(h => send(ws, Object.assign({}, h, { hist: true })));
      all({ type: 'sys', text: `${name} katıldı` });
      if (!mine) sys(ws, 'Komutlar için help yaz');
      return;
    }

    if (m.type !== 'msg') return;
    let text = String(m.v || '').slice(0, 500).trim();
    if (!text) return;

    let size = 0;
    if (/^\*\* /.test(text)) { size = 2; text = text.slice(3).trim(); }
    else if (/^\* /.test(text)) { size = 1; text = text.slice(2).trim(); }
    else if (command(ws, text)) return;
    if (!text) return;

    if (muted(ws) || spam(ws)) return;

    const msg = {
      type: 'chat', id: nextId(), time: time(),
      name: tagOf(ws) + ws.name, uname: ws.name,
      color: ws.color, text, size
    };
    history.push(msg);
    if (history.length > 50) history.shift();
    all(msg);
  });

  ws.on('close', () => ws.name && all({ type: 'sys', text: `${ws.name} ayrıldı` }));
});

setInterval(() => {
  wss.clients.forEach(c => {
    if (!c.alive) return c.terminate();
    c.alive = false;
    c.ping();
  });
}, 30000);
