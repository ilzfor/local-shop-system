// 自我檢查：node test.mjs
import assert from 'node:assert/strict';
import { cleanForm, validate, toCsv, toXlsx, hashPw, checkPw, orderTotal } from './server.mjs';

const form = cleanForm({ title: '測試', questions: [
  { id: 'a', type: 'text', label: '姓名', required: true },
  { id: 'b', type: 'radio', label: '性別', options: ['男', '女', '男'] },
  { id: 'c', type: 'checkbox', label: '興趣', options: ['書', '球'], required: true },
  { type: 'bogus', label: '' },
] });
assert.deepEqual(form.questions[1].options, ['男', '女']);
assert.equal(form.questions[3].type, 'text');
assert.ok(form.questions[3].id);
assert.throws(() => cleanForm({ questions: [{ type: 'radio', label: 'x', options: [] }] }), /至少要有一個選項/);

assert.throws(() => validate(form, { c: ['書'] }), /姓名」為必填/);
assert.throws(() => validate(form, { a: 'x', b: '其他', c: ['書'] }), /選項無效/);
assert.throws(() => validate(form, { a: 'x', c: ['駭'] }), /選項無效/);
assert.throws(() => validate(form, { a: 'x', c: [] }), /興趣」為必填/);
const ans = validate(form, { a: '  王 ', c: ['書', '書', '球'], extra: 'ignored' });
assert.deepEqual(ans, { a: '王', b: '', c: ['書', '球'], [form.questions[3].id]: '' });

const csv = toCsv(form, [{ at: 0, answers: { a: '=1+1', b: '女', c: ['書', '球'] } }, { at: 0, answers: { a: 'a,"b"\nc' } }]);
assert.ok(csv.startsWith('﻿"編號","提交時間","姓名"'));
assert.ok(csv.includes(`"'=1+1"`));
assert.ok(csv.includes('"書; 球"'));
assert.ok(csv.includes('"a,""b""\nc"'));
const xlsx = toXlsx(form, [{ at: 0, answers: { a: '<b>&"=1+1', c: ['書', '球'] } }]);
assert.equal(xlsx.readUInt32LE(0), 0x04034b50);
const xml = xlsx.toString('utf8');
assert.ok(xml.includes('&lt;b&gt;&amp;&quot;=1+1'));
assert.ok(xml.includes('<c r="E2" t="inlineStr"><is><t xml:space="preserve">書; 球</t>'));
console.log('全部通過');
const pw = hashPw('secret123');
assert.ok(checkPw('secret123', pw) && !checkPw('wrong', pw) && !checkPw('x', undefined));
console.log('密碼檢查通過');
const shop = cleanForm({ questions: [{ type: 'radio', label: '商品', options: ['蘋果', '香蕉'], optionImages: { 蘋果: 'a1.png', 香蕉: '../x.png', 西瓜: 'b.png' } }] });
assert.deepEqual(shop.questions[0].optionImages, { 蘋果: 'a1.png' });
console.log('選項圖片檢查通過');
const store = cleanForm({ questions: [{ id: 'p', type: 'product', label: '商品', required: true, options: ['蘋果', '香蕉'], prices: { 蘋果: '120', 香蕉: -5, 西瓜: 99 } }] });
assert.deepEqual(store.questions[0].prices, { 蘋果: 120, 香蕉: 0 });
assert.throws(() => validate(store, { p: {} }), /請至少選一件商品/);
assert.throws(() => validate(store, { p: { 蘋果: 1.5 } }), /數量無效/);
assert.throws(() => validate(store, { p: { 蘋果: -1 } }), /數量無效/);
const order = validate(store, { p: { 蘋果: 2, 香蕉: 0, 西瓜: 9 } });
assert.deepEqual(order, { p: { 蘋果: 2 } });
assert.equal(orderTotal(store, order), 240);
assert.ok(toCsv(store, [{ no: 7, at: 0, answers: order, total: 240 }]).includes('"7","') && toCsv(store, [{ no: 7, at: 0, answers: order, total: 240 }]).endsWith('"蘋果 x2","240"'));
console.log('商品檢查通過');
