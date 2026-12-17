'use strict';
/**
 * 更新包解析工具（纯 Node，无 electron 依赖，方便单测）
 * 支持：.zip（stored / deflate）里的 index.html，或直接选择 .html
 */
const zlib = require('zlib');

/** 读 zip 中央目录，返回条目列表（不解压） */
function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(buf);

  let eocd = -1;
  const min = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip 文件');

  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new Error('zip 目录损坏');
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    entries.push({ name, method, compSize, localOff });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** 解压单个 zip 条目 */
function readZipEntryData(buf, entry) {
  const lo = entry.localOff;
  if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) throw new Error('zip 条目损坏');
  const lNameLen = buf.readUInt16LE(lo + 26);
  const lExtraLen = buf.readUInt16LE(lo + 28);
  const start = lo + 30 + lNameLen + lExtraLen;
  const comp = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) return comp;
  if (entry.method === 8) return zlib.inflateRawSync(comp);
  throw new Error('不支持的压缩方式：' + entry.method);
}

/** 从更新包（zip 或 html）里取出页面 html 文本 */
function extractHtmlFromUpdate(buf, fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (/\.html?$/.test(lower)) {
    return { html: buf.toString('utf8'), from: fileName };
  }
  if (/\.zip$/.test(lower)) {
    const entries = readZipEntries(buf);
    const htmlEntries = entries.filter(e => /\.html?$/i.test(e.name));
    let hit = htmlEntries.find(e => /renderer[\\/]index\.html$/i.test(e.name))
           || htmlEntries.find(e => /(^|[\\/])index\.html$/i.test(e.name))
           || htmlEntries[0];
    if (!hit) throw new Error('更新包里没有找到 index.html');
    return { html: readZipEntryData(buf, hit).toString('utf8'), from: hit.name };
  }
  throw new Error('请选择 .zip 更新包或 .html 文件');
}

/** 读取页面里的版本号 */
function extractVersion(html) {
  const m = /<meta\s+name=["']app-version["']\s+content=["']([^"']+)["']/i.exec(String(html || ''));
  return m ? m[1] : '';
}

/** 校验页面是否有效；返回 null 表示通过，否则返回原因 */
function validateHtml(html) {
  if (!html || html.length < 20000) return '文件内容不完整';
  if (html.indexOf('啃书标记本') < 0) return '这不是啃书标记本的页面文件';
  if (html.indexOf('id="chapterText"') < 0) return '这不是啃书标记本的页面文件';
  if (html.indexOf('</html>') < 0) return '文件内容不完整';
  return null;
}

/** 比较版本号：a>b 返回 1，相等 0，a<b 返回 -1 */
function compareVersion(a, b) {
  const pa = String(a || '0').split(/[^0-9]+/).filter(Boolean).map(Number);
  const pb = String(b || '0').split(/[^0-9]+/).filter(Boolean).map(Number);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 从多个候选（{name, html}）里挑版本号最高的一个 */
function pickBestHtml(list) {
  let best = null;
  let bestVer = null;
  for (const item of list || []) {
    if (!item || !item.html) continue;
    const v = extractVersion(item.html) || '0';
    if (!best || compareVersion(v, bestVer) > 0) { best = item; bestVer = v; }
  }
  return best;
}

module.exports = { readZipEntries, readZipEntryData, extractHtmlFromUpdate, extractVersion, validateHtml, compareVersion, pickBestHtml };
