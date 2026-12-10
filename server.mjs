// 本地表單系統：零相依的 Node 伺服器，資料存在 data.json
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

const DIR = import.meta.dirname;
const DATA = path.join(DIR, 'data.json');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0'; // 放在通道或反向代理後面時設成 127.0.0.1，只讓代理連得到
const SECURE = process.env.COOKIE_SECURE === '1' ? '; Secure' : ''; // 對外走 HTTPS 時設成 1
const TYPES = ['text', 'paragraph', 'radio', 'checkbox', 'select', 'product'];
const CHOICE = ['radio', 'checkbox', 'select']; // 答案必須是選項之一
const HAS_OPTIONS = [...CHOICE, 'product'];
const IMG_DIR = path.join(DIR, 'uploads');
const IMG_TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }; // 不收 SVG，因為它可以夾帶程式碼
const IMG_NAME = /^[\w-]+\.(png|jpg|gif|webp)$/;
const PAGES = { // 固定白名單，不把網址對應到檔案系統；管理頁本身只是畫面，資料都要登入才拿得到
  '/': ['admin.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
};
const SESSION_MS = 7 * 24 * 3600e3;
const sessions = new Map(); // token -> 到期時間；存在記憶體，伺服器重開要重新登入
const SETUP_CODE = crypto.randomBytes(4).toString('hex'); // 第一次設定密碼要用，只印在伺服器主控台

export function hashPw(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: crypto.scryptSync(pw, salt, 64).toString('hex') };
}
export function checkPw(pw, admin) {
  return !!admin && crypto.timingSafeEqual(crypto.scryptSync(String(pw), admin.salt, 64), Buffer.from(admin.hash, 'hex'));
}
const cookieToken = req => (req.headers.cookie || '').match(/(?:^|;\s*)sid=([a-f0-9]{64})/)?.[1];
function login(res) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_MS / 1000}${SECURE}`);
}

let db = { forms: {}, responses: {} };
const load = () => { if (fs.existsSync(DATA)) db = JSON.parse(fs.readFileSync(DATA, 'utf8')); };
const save = () => { // 先寫暫存檔再改名，避免寫到一半當機毀掉資料
  fs.writeFileSync(DATA + '.tmp', JSON.stringify(db, null, 1));
  fs.renameSync(DATA + '.tmp', DATA);
};

const str = (v, max) => (typeof v === 'string' ? v : '').slice(0, max);

// 清理管理端送來的表單定義；題目 id 一旦產生就保留，答案以 id 對應，編輯題目不會錯位
export function cleanForm(body) {
  const questions = (Array.isArray(body?.questions) ? body.questions : []).slice(0, 200).map(q => {
    const type = TYPES.includes(q?.type) ? q.type : 'text';
    const options = HAS_OPTIONS.includes(type)
      ? [...new Set((Array.isArray(q.options) ? q.options : []).map(o => str(o, 500).trim()).filter(Boolean))].slice(0, 100)
      : [];
    if (HAS_OPTIONS.includes(type) && !options.length) throw new Error(`「${str(q.label, 50) || '未命名題目'}」至少要有一個選項`);
    return { id: str(q.id, 64) || crypto.randomUUID(), type, label: str(q.label, 1000).trim() || '未命名題目', required: !!q.required, options, image: IMG_NAME.test(q.image) ? q.image : '',
      optionImages: Object.fromEntries(Object.entries(q.optionImages || {}).filter(([k, v]) => options.includes(k) && IMG_NAME.test(v))),
      prices: type === 'product' ? Object.fromEntries(options.map(o => [o, Math.min(Math.max(Math.round(Number(q.prices?.[o]) || 0), 0), 1e7)])) : {} };
  });
  return { title: str(body?.title, 200).trim() || '未命名表單', desc: str(body?.desc, 5000), questions };
}

// 驗證填答者送來的答案（信任邊界）
export function validate(form, body) {
  const answers = {};
  for (const q of form.questions) {
    let v = body?.[q.id];
    if (q.type === 'product') { // { 商品名: 數量 }，只留數量 > 0 的
      const src = v && typeof v === 'object' ? v : {};
      v = {};
      for (const o of q.options) {
        const n = Number(src[o] ?? 0);
        if (!Number.isInteger(n) || n < 0 || n > 999) throw new Error(`「${o}」的數量無效`);
        if (n) v[o] = n;
      }
      if (q.required && !Object.keys(v).length) throw new Error(`「${q.label}」請至少選一件商品`);
    } else if (q.type === 'checkbox') {
      v = [...new Set(Array.isArray(v) ? v : [])];
      if (v.some(x => !q.options.includes(x))) throw new Error(`「${q.label}」的選項無效`);
      if (q.required && !v.length) throw new Error(`「${q.label}」為必填`);
    } else {
      v = str(v, 10000).trim();
      if (CHOICE.includes(q.type) && v && !q.options.includes(v)) throw new Error(`「${q.label}」的選項無效`);
      if (q.required && !v) throw new Error(`「${q.label}」為必填`);
    }
    answers[q.id] = v;
  }
  return answers;
}

// 訂單金額一律用伺服器上的價格算，不信任填答端
export const orderTotal = (form, answers) => form.questions.filter(q => q.type === 'product')
  .reduce((sum, q) => sum + Object.entries(answers[q.id] || {}).reduce((s, [o, n]) => s + n * (q.prices[o] || 0), 0), 0);
const fmt = (q, v) => q.type === 'product'
  ? Object.entries(v || {}).map(([o, n]) => `${o} x${n}`).join('; ')
  : [v ?? ''].flat().join('; ');
// 匯出用的表格（第一列是標題）；有商品題才加「金額」欄
function exportTable(form, rows) {
  const shop = form.questions.some(q => q.type === 'product');
  return [['編號', '提交時間', ...form.questions.map(q => q.label), ...(shop ? ['金額'] : [])],
    ...rows.map(r => [r.no ?? '', new Date(r.at).toLocaleString('zh-TW'), ...form.questions.map(q => fmt(q, r.answers[q.id])), ...(shop ? [r.total ?? ''] : [])])];
}

// CSV：加 BOM 讓 Excel 正確顯示中文；開頭是 = + - @ 的儲存格加 ' 防公式注入
export function toCsv(form, rows) {
  const cell = v => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  };
  return '﻿' + exportTable(form, rows).map(r => r.map(cell).join(',')).join('\r\n');
}

// 最小 .xlsx：一個工作表、全部用文字儲存格（不會被當公式），手寫 zip（不壓縮）以免加套件
export function toXlsx(form, rows) {
  const esc = s => String(s).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const col = n => { let s = ''; for (n++; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
  const table = exportTable(form, rows);
  const sheet = table.map((row, i) => `<row r="${i + 1}">` + row.map((v, j) =>
    `<c r="${col(j)}${i + 1}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`).join('') + '</row>').join('');
  const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zip({
    '[Content_Types].xml': X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    '_rels/.rels': X + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': X + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets><sheet name="回覆" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': X + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml': X + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`,
  });
}

function zip(files) {
  const local = [], central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = Buffer.from(name), d = Buffer.from(text), crc = zlib.crc32(d);
    const h = Buffer.alloc(30); // local file header, stored (method 0), UTF-8 名稱旗標
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(d.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(d.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42);
    local.push(h, n, d); central.push(c, n);
    offset += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

function readRaw(req, max) {
  return new Promise((resolve, reject) => {
    let size = 0, chunks = [];
    req.on('data', c => { size += c.length; if (size > max) { reject(new Error('資料太大')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}
async function readBody(req) {
  try { return JSON.parse((await readRaw(req, 1e6)).toString('utf8') || '{}'); }
  catch (e) { throw e.message === '資料太大' ? e : new Error('格式錯誤'); }
}

const send = (res, code, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
};

function lanUrls() {
  return Object.values(os.networkInterfaces()).flat()
    .filter(i => i.family === 'IPv4' && !i.internal).map(i => `http://${i.address}:${PORT}`);
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  // 管理功能要登入；SameSite=Strict 的 cookie 不會在別的網站發出的請求裡帶上，可擋 CSRF
  const token = cookieToken(req);
  const isAdmin = !!token && sessions.get(token) > Date.now();
  const deny = () => send(res, 401, { error: '請先登入' });

  if (PAGES[p]) {
    const [file, type] = PAGES[p];
    return send(res, 200, fs.readFileSync(path.join(DIR, file)), type + '; charset=utf-8');
  }

  if (p === '/api/session') return send(res, 200, { admin: isAdmin, setup: !db.admin });
  if (p === '/api/setup' && req.method === 'POST') {
    const { code, password } = await readBody(req);
    if (db.admin) return send(res, 400, { error: '已經設定過密碼' });
    if (code !== SETUP_CODE) return send(res, 403, { error: '設定碼錯誤，請看伺服器視窗印出的設定碼' });
    if (str(password, 200).length < 8) return send(res, 400, { error: '密碼至少 8 個字元' });
    db.admin = hashPw(password); save(); login(res);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/login' && req.method === 'POST') {
    const { password } = await readBody(req);
    if (!checkPw(password, db.admin)) {
      await new Promise(r => setTimeout(r, 1000)); // 拖慢猜密碼
      return send(res, 401, { error: '密碼錯誤' });
    }
    login(res);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/logout' && req.method === 'POST') {
    sessions.delete(token);
    res.setHeader('Set-Cookie', 'sid=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    return send(res, 200, { ok: true });
  }
  if (/^\/f\/[\w-]+$/.test(p)) return send(res, 200, fs.readFileSync(path.join(DIR, 'fill.html')), 'text/html; charset=utf-8');

  const img = p.match(/^\/img\/(.+)$/);
  if (img) { // 填答頁要看得到圖片，所以不用登入；檔名用白名單格式，不會跑出 uploads 資料夾
    const file = path.join(IMG_DIR, img[1]);
    if (!IMG_NAME.test(img[1]) || !fs.existsSync(file)) return send(res, 404, { error: '找不到圖片' });
    return send(res, 200, fs.readFileSync(file), IMG_TYPES[img[1].split('.').pop()]);
  }
  if (p === '/api/images' && req.method === 'POST') {
    if (!isAdmin) return deny();
    const ext = Object.keys(IMG_TYPES).find(k => IMG_TYPES[k] === req.headers['content-type']);
    if (!ext) return send(res, 400, { error: '只支援 PNG、JPG、GIF、WebP 圖片' });
    const buf = await readRaw(req, 5e6).catch(() => { throw new Error('圖片不能超過 5 MB'); });
    const name = `${crypto.randomUUID()}.${ext}`;
    fs.mkdirSync(IMG_DIR, { recursive: true });
    fs.writeFileSync(path.join(IMG_DIR, name), buf); // shortcut: 移除圖片或刪表單時不刪檔，佔空間太多再加清理
    return send(res, 201, { name });
  }

  if (p === '/api/info') return isAdmin ? send(res, 200, { lan: lanUrls(), port: PORT }) : deny();

  if (p === '/api/forms') {
    if (!isAdmin) return deny();
    if (req.method === 'GET') return send(res, 200, Object.values(db.forms)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(f => ({ id: f.id, title: f.title, createdAt: f.createdAt, count: (db.responses[f.id] || []).length })));
    if (req.method === 'POST') {
      const form = { id: crypto.randomUUID(), createdAt: Date.now(), ...cleanForm(await readBody(req)) };
      db.forms[form.id] = form; db.responses[form.id] = []; save();
      return send(res, 201, form);
    }
  }

  const m = p.match(/^\/api\/forms\/([\w-]+)(\/responses|\/csv|\/xlsx)?$/);
  if (m) {
    const [, id, sub] = m;
    const form = db.forms[id];
    if (!form) return send(res, 404, { error: '找不到這份表單' });
    if (!sub && req.method === 'GET') return send(res, 200, form); // 填答頁需要讀表單定義
    if (sub === '/responses' && req.method === 'POST') {
      const answers = validate(form, await readBody(req));
      const list = db.responses[id];
      const r = { no: (list.at(-1)?.no || 0) + 1, at: Date.now(), answers };
      if (form.questions.some(q => q.type === 'product')) r.total = orderTotal(form, answers);
      list.push(r); save();
      return send(res, 201, { ok: true, no: r.no, total: r.total });
    }
    if (!isAdmin) return deny();
    if (!sub && req.method === 'PUT') {
      db.forms[id] = { ...form, ...cleanForm(await readBody(req)) }; save();
      return send(res, 200, db.forms[id]);
    }
    if (!sub && req.method === 'DELETE') { delete db.forms[id]; delete db.responses[id]; save(); return send(res, 200, { ok: true }); }
    if (sub === '/responses' && req.method === 'GET') return send(res, 200, db.responses[id]);
    if (sub === '/csv' && req.method === 'GET') {
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(form.title)}.csv`);
      return send(res, 200, toCsv(form, db.responses[id]), 'text/csv; charset=utf-8');
    }
    if (sub === '/xlsx' && req.method === 'GET') {
      res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(form.title)}.xlsx`);
      return send(res, 200, toXlsx(form, db.responses[id]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    }
  }
  send(res, 404, { error: '找不到' });
}

if (import.meta.main) {
  load();
  if (process.argv.includes('--reset-password')) { delete db.admin; save(); console.log('已清除管理密碼，下次開啟管理頁會要求重新設定。'); process.exit(); }
  http.createServer((req, res) => handle(req, res).catch(e => send(res, 400, { error: e.message })))
    .listen(PORT, HOST, () => {
      console.log(`管理頁面：http://localhost:${PORT}`);
      if (!db.admin) console.log(`第一次設定管理密碼用的設定碼：${SETUP_CODE}`);
      for (const u of lanUrls()) console.log(`區網填答網址前綴：${u}/f/<表單ID>`);
    });
}
