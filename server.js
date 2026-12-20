import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dns from 'node:dns/promises';
import net from 'node:net';
import { pipeline } from 'node:stream';
import { randomUUID } from 'node:crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const REQUEST_TIMEOUT = 20000;
const STREAM_IDLE_TIMEOUT = 60000;
const MAX_REDIRECTS = 5;

const DEFAULT_UPSTREAM_API = 'https://blog.ilingku.com/tool/163music/api/';
const UPSTREAM_REFERER = 'https://blog.ilingku.com/tool/163music/';
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const VIP_ERROR = '该歌曲可能为 VIP 或版权受限，当前接口无法解析（接口可能已过期）';

const LEVELS = new Set(['standard', 'higher', 'exhigh', 'lossless', 'hires', 'sky', 'jyeffect', 'jymaster']);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8'
};

const MIME_ALIASES = {
  'audio/mp3': 'audio/mpeg',
  'audio/mpeg3': 'audio/mpeg',
  'audio/x-mp3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/x-flac': 'audio/flac',
  'audio/x-m4a': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'application/ogg': 'audio/ogg',
  'audio/x-aac': 'audio/aac'
};
const KNOWN_AUDIO_MIMES = new Set(['audio/mpeg', 'audio/flac', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/aac']);
const AUDIO_MIME_BY_EXT = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav'
};
const AUDIO_EXTS = new Set(['mp3', 'flac', 'm4a', 'ogg', 'wav']);
const AUDIO_EXT_BY_MIME = {
  'audio/mpeg': 'mp3',
  'audio/flac': 'flac',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/aac': 'm4a'
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}

function resolvePort() {
  const raw = process.env.PORT;
  if (!raw) return 3000;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0 && n <= 65535) return n;
  console.warn('[music-downloader] invalid PORT, falling back to 3000');
  return 3000;
}
const PORT = resolvePort();

function resolveUpstreamBase() {
  const raw = String(process.env.UPSTREAM_API || DEFAULT_UPSTREAM_API).trim();
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('unsupported protocol');
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    u.search = '';
    u.hash = '';
    return u;
  } catch (err) {
    console.warn('[music-downloader] invalid UPSTREAM_API, falling back to default:', err && err.message ? err.message : err);
    return new URL(DEFAULT_UPSTREAM_API);
  }
}
const UPSTREAM_BASE = resolveUpstreamBase();

const DEFAULT_DOWNLOADS_DIR = path.resolve(__dirname, 'downloads');

function resolveDownloadsDir() {
  const raw = String(process.env.DOWNLOADS_DIR || '').trim();
  if (raw) return path.resolve(raw);
  return DEFAULT_DOWNLOADS_DIR;
}
const DOWNLOADS_DIR = resolveDownloadsDir();
const MAX_CONCURRENT_TASKS = 2;
const MAX_TASKS = 100;
const IMAGE_EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
const IMAGE_MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function assertAssetUrl(raw, message) {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(502, message);
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new HttpError(502, message);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(502, message);
  return u.toString();
}

function normalizeLevel(raw) {
  if (typeof raw === 'string') {
    const l = raw.trim().toLowerCase();
    if (LEVELS.has(l)) return l;
  }
  return 'standard';
}

function parseId(raw, label) {
  if (typeof raw !== 'string' || !raw.trim()) throw new HttpError(400, label + '不能为空');
  const s = raw.trim();
  if (!/^\d{1,20}$/.test(s)) throw new HttpError(400, label + '必须为纯数字');
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) throw new HttpError(400, label + '必须为有效的正整数');
  return s;
}

function parseBoundedInt(raw, name, min, max, defaultValue) {
  if (raw === null || raw === undefined) return defaultValue;
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) throw new HttpError(400, '参数 ' + name + ' 必须为正整数');
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw new HttpError(400, '参数 ' + name + ' 需在 ' + min + '-' + max + ' 之间');
  }
  return n;
}

function decodeBuffer(buf, contentType) {
  let charset = 'utf-8';
  const m = /charset\s*=\s*["']?([^;"'\s]+)/i.exec(String(contentType || ''));
  if (m) charset = m[1].trim().toLowerCase();
  try {
    return new TextDecoder(charset, { fatal: false }).decode(buf);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(buf);
  }
}

function parseJsonLenient(text) {
  if (typeof text !== 'string') return null;
  const s = text.replace(/^\uFEFF/, '').trim();
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {}
  const startObj = s.indexOf('{');
  const startArr = s.indexOf('[');
  let start = -1;
  if (startObj !== -1 && startArr !== -1) start = Math.min(startObj, startArr);
  else start = Math.max(startObj, startArr);
  if (start > 0) {
    try {
      return JSON.parse(s.slice(start));
    } catch {}
    const endObj = s.lastIndexOf('}');
    const endArr = s.lastIndexOf(']');
    const end = Math.max(endObj, endArr);
    if (end > start) {
      try {
        return JSON.parse(s.slice(start, end + 1));
      } catch {}
    }
  }
  return null;
}

function makeAbortError(signal) {
  if (signal && signal.reason) {
    const reason = signal.reason;
    if (reason instanceof Error) return reason;
    const err = new Error(reason.message || '上游请求超时');
    err.name = reason.name || 'AbortError';
    err.code = 'ABORT_ERR';
    return err;
  }
  const err = new Error('上游请求已中止');
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

function normalizeNetworkError(err) {
  if (err instanceof HttpError) return err;
  const code = err && err.code;
  const name = err && err.name;
  const msg = err && err.message ? String(err.message) : '';
  if (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code === 'ETIMEDOUT' ||
    code === 'ABORT_ERR' ||
    /timeout|timed out|超时/i.test(msg)
  ) {
    return new HttpError(504, '上游请求超时，请稍后重试');
  }
  return new HttpError(502, '上游服务请求失败，请稍后重试');
}

function buildUpstreamUrl(miss, params) {
  const u = new URL(UPSTREAM_BASE.href);
  if (params && typeof params === 'object') {
    for (const key of Object.keys(params)) {
      const value = params[key];
      if (value !== undefined && value !== null) u.searchParams.set(key, String(value));
    }
  }
  u.searchParams.set('miss', miss);
  return u.toString();
}

function upstreamHeaders(accept) {
  return {
    Referer: UPSTREAM_REFERER,
    'User-Agent': BROWSER_UA,
    Accept: accept || 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'identity'
  };
}

function isPrivateAddress(address) {
  const addr = String(address || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIPv4(addr)) {
    const parts = addr.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(addr)) {
    if (addr === '::' || addr === '::1') return true;
    const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    if (addr.startsWith('fc') || addr.startsWith('fd') || addr.startsWith('fe80:')) return true;
    return false;
  }
  return false;
}

async function assertSafeTarget(parsed) {
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === UPSTREAM_BASE.hostname.toLowerCase()) return;
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new HttpError(502, '上游地址不允许访问内网资源');
    return;
  }
  let records = [];
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    return;
  }
  if (records.some((r) => isPrivateAddress(r.address))) {
    throw new HttpError(502, '上游地址不允许访问内网资源');
  }
}

async function requestRaw(targetUrl, options = {}) {
  const { headers = {}, signal = null, timeout = REQUEST_TIMEOUT } = options;
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new HttpError(502, '上游地址无效');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new HttpError(502, '上游地址协议不受支持');
  }
  await assertSafeTarget(parsed);
  if (signal && signal.aborted) {
    throw makeAbortError(signal);
  }
  return new Promise((resolve, reject) => {

    const lib = parsed.protocol === 'https:' ? https : http;
    let settled = false;
    let timer = null;
    let resRef = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    const req = lib.request(parsed, { method: 'GET', headers }, (res) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      resRef = res;
      res.on('error', () => {});
      res.on('close', cleanup);
      if (settled) {
        res.resume();
        return;
      }
      settled = true;
      resolve({ req, res });
    });

    function onAbort() {
      const err = makeAbortError(signal);
      if (resRef) {
        try {
          resRef.destroy(err);
        } catch {}
      }
      try {
        req.destroy(err);
      } catch {}
    }

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    if (timeout > 0) {
      timer = setTimeout(() => {
        const err = new Error('上游请求超时');
        err.code = 'ETIMEDOUT';
        if (resRef) {
          try {
            resRef.destroy(err);
          } catch {}
        }
        try {
          req.destroy(err);
        } catch {}
      }, timeout);
      if (typeof timer.unref === 'function') timer.unref();
    }

    req.on('error', (err) => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal) signal.removeEventListener('abort', onAbort);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    req.end();
  });
}

function collectBody(res, maxBytes) {
  const limit = maxBytes || 16 * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    res.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        try {
          res.destroy();
        } catch {}
        finish(reject, new Error('上游响应数据过大'));
        return;
      }
      chunks.push(chunk);
    });
    res.on('end', () => finish(resolve, Buffer.concat(chunks)));
    res.on('error', (err) => finish(reject, err));
    res.on('aborted', () => finish(reject, new Error('上游连接中断')));
    res.on('close', () => {
      if (!res.complete) finish(reject, new Error('上游连接中断'));
    });
  });
}

async function requestBuffer(startUrl, options = {}) {
  const { headers = {}, maxRedirects = MAX_REDIRECTS, maxBytes = 16 * 1024 * 1024, timeout = REQUEST_TIMEOUT } = options;
  const signal = AbortSignal.timeout(timeout);
  let current = startUrl;
  try {
    for (let i = 0; i <= maxRedirects; i++) {
      if (!isHttpUrl(current)) throw new HttpError(502, '上游地址协议不受支持');
      const { res } = await requestRaw(current, { headers, signal, timeout: 0 });
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        const loc = res.headers.location;
        res.resume();
        if (!loc) throw new HttpError(502, '上游响应缺少重定向地址');
        let next;
        try {
          next = new URL(loc, current);
        } catch {
          throw new HttpError(502, '上游重定向地址无效');
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new HttpError(502, '上游重定向地址协议不受支持');
        }
        current = next.toString();
        continue;
      }
      const body = await collectBody(res, maxBytes);
      return { status, headers: res.headers, body, url: current };
    }
    throw new HttpError(502, '上游重定向次数过多');
  } catch (err) {
    console.error('[upstream] request failed:', err && err.message ? err.message : err);
    throw normalizeNetworkError(err);
  }
}

async function callUpstream(miss, params) {
  let url;
  try {
    url = buildUpstreamUrl(miss, params);
  } catch {
    throw new HttpError(500, '上游接口配置无效');
  }
  const result = await requestBuffer(url, {
    headers: upstreamHeaders('application/json, text/plain, */*'),
    timeout: REQUEST_TIMEOUT,
    maxBytes: 8 * 1024 * 1024
  });
  if (result.status < 200 || result.status >= 300) {
    throw new HttpError(502, '上游接口返回异常状态（HTTP ' + result.status + '）');
  }
  const contentType = String(result.headers['content-type'] || '');
  const text = decodeBuffer(result.body, contentType);
  const json = parseJsonLenient(text);
  if (!json || typeof json !== 'object') {
    throw new HttpError(502, '上游接口返回数据格式异常');
  }
  if (json.status === 'error' || json.status === 'fail' || json.success === false) {
    const detail = json.message || json.msg || json.error;
    throw new HttpError(502, '上游接口返回错误' + (detail ? '：' + String(detail).slice(0, 200) : ''));
  }
  if (json.code !== undefined && json.code !== null) {
    const num = Number(json.code);
    if (!Number.isNaN(num) && num !== 200 && num !== 0 && json.status !== 'success' && json.status !== 'ok') {
      const detail = json.message || json.msg;
      throw new HttpError(502, '上游接口返回错误（code ' + num + '）' + (detail ? '：' + String(detail).slice(0, 200) : ''));
    }
  }
  return json;
}

function artistText(artists) {
  if (typeof artists === 'string') return artists.replace(/\s+/g, ' ').trim();
  if (Array.isArray(artists)) {
    const names = [];
    for (const item of artists) {
      if (typeof item === 'string') {
        const n = item.replace(/\s+/g, ' ').trim();
        if (n) names.push(n);
      } else if (item && typeof item === 'object' && typeof item.name === 'string') {
        const n = item.name.replace(/\s+/g, ' ').trim();
        if (n) names.push(n);
      }
    }
    return names.join(', ');
  }
  return '';
}

function extractArtist(data) {
  if (!data || typeof data !== 'object') return '';
  if (data.artists !== undefined) return artistText(data.artists);
  if (data.artist !== undefined) return artistText(data.artist);
  if (data.ar !== undefined) return artistText(data.ar);
  return '';
}

function sanitizeFilenamePart(value, fallback) {
  let s = typeof value === 'string' ? value : '';
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  s = s.replace(/[\\/:*?"<>|]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').replace(/[. ]+$/g, '');
  if (s.length > 120) s = s.slice(0, 120).trim();
  return s || fallback;
}

function buildBaseName(data) {
  const name = sanitizeFilenamePart(typeof data.name === 'string' ? data.name : '', '未知歌曲');
  const artist = sanitizeFilenamePart(extractArtist(data), '未知歌手');
  let base = name + ' - ' + artist;
  if (base.length > 160) base = base.slice(0, 160).trim();
  return base;
}

function buildContentDisposition(filename, fallbackName) {
  const asciiFallback = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || fallbackName || 'download';
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return 'attachment; filename="' + asciiFallback + '"; filename*=UTF-8\'\'' + encoded;
}

function inferAudioExt(finalUrl, mappedMime) {
  try {
    const p = new URL(finalUrl).pathname.toLowerCase();
    const m = /\.([a-z0-9]{2,5})$/.exec(p);
    if (m && AUDIO_EXTS.has(m[1])) return m[1];
  } catch {}
  return AUDIO_EXT_BY_MIME[mappedMime] || 'mp3';
}

function sendJson(res, status, payload) {
  if (res.headersSent || res.writableEnded) {
    try {
      if (!res.writableEnded) res.end();
    } catch {}
    return;
  }
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function sendError(res, status, message) {
  if (res.headersSent || res.writableEnded) {
    try {
      if (!res.destroyed) res.destroy();
    } catch {}
    return;
  }
  sendJson(res, status, {
    status: 'error',
    code: status,
    message: String(message || '请求失败')
  });
}

function sendText(res, status, text, extraHeaders) {
  if (res.headersSent || res.writableEnded) {
    try {
      if (!res.writableEnded) res.end();
    } catch {}
    return;
  }
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, Object.assign({
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }, extraHeaders || {}));
  res.end(body);
}

async function resolveAudioLocation(audioUrl) {
  const headers = upstreamHeaders('*/*');
  const { res } = await requestRaw(audioUrl, { headers, timeout: REQUEST_TIMEOUT });
  const status = res.statusCode || 0;
  const location = typeof res.headers.location === 'string' ? res.headers.location.trim() : '';
  res.resume();
  if (status >= 300 && status < 400 && location) {
    let next;
    try {
      next = new URL(location, audioUrl);
    } catch {
      throw new HttpError(502, VIP_ERROR);
    }
    if (next.protocol !== 'http:' && next.protocol !== 'https:') {
      throw new HttpError(502, VIP_ERROR);
    }
    return next.toString();
  }
  throw new HttpError(502, VIP_ERROR);
}

async function openAssetStream(startUrl, headers, failureMessage) {
  let current = startUrl;
  try {
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      if (!isHttpUrl(current)) throw new HttpError(502, failureMessage);
      const { req, res } = await requestRaw(current, { headers, timeout: REQUEST_TIMEOUT });
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400) {
        const location = typeof res.headers.location === 'string' ? res.headers.location.trim() : '';
        res.resume();
        if (!location) throw new HttpError(502, failureMessage);
        let next;
        try {
          next = new URL(location, current);
        } catch {
          throw new HttpError(502, failureMessage);
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          throw new HttpError(502, failureMessage);
        }
        current = next.toString();
        continue;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        throw new HttpError(502, failureMessage);
      }
      return { req, res, finalUrl: current };
    }
    throw new HttpError(502, failureMessage);
  } catch (err) {
    const ne = normalizeNetworkError(err);
    if (ne.status === 504) throw ne;
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, failureMessage);
  }
}

function pipeToClient(sourceReq, sourceRes, clientRes) {
  return new Promise((resolve) => {
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      try {
        if (typeof sourceReq.setTimeout === 'function') sourceReq.setTimeout(0);
      } catch {}
      resolve();
    };
    if (typeof sourceReq.setTimeout === 'function') {
      sourceReq.setTimeout(STREAM_IDLE_TIMEOUT, () => {
        try { sourceRes.destroy(); } catch {}
        try { sourceReq.destroy(); } catch {}
        try { if (!clientRes.destroyed) clientRes.destroy(); } catch {}
      });
    }
    const onClientClose = () => {
      if (!clientRes.writableEnded) {
        try {
          sourceRes.destroy();
        } catch {}
        try {
          sourceReq.destroy();
        } catch {}
      }
    };
    clientRes.on('close', onClientClose);
    pipeline(sourceRes, clientRes, (err) => {
      clientRes.removeListener('close', onClientClose);
      if (err) {
        try {
          sourceReq.destroy();
        } catch {}
        try {
          if (!clientRes.destroyed) clientRes.destroy();
        } catch {}
      }
      done();
    });
  });
}

function toSearchData(data) {
  if (Array.isArray(data)) {
    return { songs: data, total: data.length };
  }
  if (!data || typeof data !== 'object') return null;
  const songs = Array.isArray(data.songs)
    ? data.songs
    : Array.isArray(data.list)
      ? data.list
      : Array.isArray(data.data)
        ? data.data
        : [];
  const totalNum = Number(data.total);
  const total = Number.isFinite(totalNum) ? totalNum : songs.length;
  return Object.assign({}, data, { songs, total });
}

async function handleSearch(res, query) {
  const keywordRaw = query.get('keyword');
  const keyword = typeof keywordRaw === 'string' ? keywordRaw.trim() : '';
  if (!keyword) throw new HttpError(400, '搜索关键词不能为空');
  if (keyword.length > 100) throw new HttpError(400, '搜索关键词过长（最多 100 个字符）');
  const page = parseBoundedInt(query.get('page'), 'page', 1, 10000, 1);
  const size = parseBoundedInt(query.get('size'), 'size', 1, 50, 20);
  const level = normalizeLevel(query.get('level'));
  const body = await callUpstream('searchAll', {
    keywords: keyword,
    pageNum: page,
    pageSize: size,
    level,
    withLyric: 'false'
  });
  const data = toSearchData(body.data);
  if (!data) throw new HttpError(502, '上游未返回搜索结果');
  return sendJson(res, 200, { status: 'success', code: 200, data });
}

async function handleSong(res, query) {
  const id = parseId(query.get('id'), '歌曲 ID ');
  const level = normalizeLevel(query.get('level'));
  const body = await callUpstream('songAll', { id, level, withLyric: 'true' });
  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(502, '上游未返回歌曲信息');
  }
  return sendJson(res, 200, { status: 'success', code: 200, data });
}

async function handlePlaylist(res, query) {
  const id = parseId(query.get('id'), '歌单 ID ');
  const level = normalizeLevel(query.get('level'));
  const body = await callUpstream('playlistFull', { id, level, withLyric: 'false' });
  const data = body.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new HttpError(502, '上游未返回歌单信息');
  }
  return sendJson(res, 200, { status: 'success', code: 200, data });
}

async function handleAudioDownload(res, query) {
  const id = parseId(query.get('id'), '歌曲 ID ');
  const level = normalizeLevel(query.get('level'));
  const body = await callUpstream('songAll', { id, level, withLyric: 'false' });
  const data = body.data;
  if (!data || typeof data !== 'object') throw new HttpError(502, VIP_ERROR);
  if (typeof data.audioUrl !== 'string' || !data.audioUrl.trim()) throw new HttpError(502, VIP_ERROR);
  const audioUrl = assertAssetUrl(data.audioUrl, VIP_ERROR);

  let finalUrl;
  try {
    finalUrl = await resolveAudioLocation(audioUrl);
  } catch (err) {
    const ne = normalizeNetworkError(err);
    if (ne.status === 504) throw ne;
    throw new HttpError(502, VIP_ERROR);
  }

  const headers = upstreamHeaders('audio/*,*/*;q=0.8');
  const opened = await openAssetStream(finalUrl, headers, VIP_ERROR);
  const upstreamRes = opened.res;
  if (res.destroyed || res.writableEnded) {
    try {
      opened.req.destroy();
    } catch {}
    try {
      upstreamRes.destroy();
    } catch {}
    return;
  }

  const rawCt = String(upstreamRes.headers['content-type'] || '');
  const baseCt = rawCt.split(';')[0].trim().toLowerCase();
  const mappedCt = MIME_ALIASES[baseCt] || baseCt;
  const ext = inferAudioExt(opened.finalUrl, mappedCt);
  const mime = KNOWN_AUDIO_MIMES.has(mappedCt)
    ? mappedCt
    : (AUDIO_MIME_BY_EXT[ext] || 'audio/mpeg');
  const filename = buildBaseName(data) + '.' + ext;

  const outHeaders = {
    'Content-Type': mime,
    'Content-Disposition': buildContentDisposition(filename, 'audio.' + ext),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  const cl = upstreamRes.headers['content-length'];
  if (typeof cl === 'string' && /^\d+$/.test(cl.trim())) outHeaders['Content-Length'] = cl.trim();
  const ar = upstreamRes.headers['accept-ranges'];
  if (typeof ar === 'string' && ar) outHeaders['Accept-Ranges'] = ar;

  res.writeHead(200, outHeaders);
  await pipeToClient(opened.req, upstreamRes, res);
}

async function handleLyricDownload(res, query) {
  const id = parseId(query.get('id'), '歌曲 ID ');
  const body = await callUpstream('songAll', { id, level: 'standard', withLyric: 'true' });
  const data = body.data;
  if (!data || typeof data !== 'object') throw new HttpError(502, '上游未返回歌曲信息');
  if (typeof data.lyric !== 'string' || !data.lyric.trim()) throw new HttpError(404, '该歌曲暂无歌词');
  const lyricUrl = assertAssetUrl(data.lyric, '歌词地址无效');

  let result;
  try {
    result = await requestBuffer(lyricUrl, {
      headers: upstreamHeaders('text/plain, */*;q=0.8'),
      maxBytes: 4 * 1024 * 1024,
      timeout: REQUEST_TIMEOUT
    });
  } catch (err) {
    throw normalizeNetworkError(err);
  }
  if (result.status < 200 || result.status >= 300) {
    throw new HttpError(502, '歌词获取失败（上游返回 HTTP ' + result.status + '）');
  }
  const text = decodeBuffer(result.body, result.headers['content-type']);
  if (!text.trim()) throw new HttpError(404, '该歌曲暂无歌词');

  const filename = buildBaseName(data) + '.lrc';
  const buf = Buffer.from(text, 'utf8');
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Disposition': buildContentDisposition(filename, 'lyric.lrc'),
    'Content-Length': buf.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(buf);
}

function sniffImageMime(buf) {
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.slice(0, 4).toString('ascii') === 'GIF8') return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return '';
}

function peekUpstream(res, maxBytes) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        const head = res.read(maxBytes);
        if (head && head.length) res.unshift(head);
        resolve(head || null);
      } catch {
        resolve(null);
      }
    };
    res.once('readable', finish);
    res.once('end', finish);
    res.once('error', () => { if (!settled) { settled = true; resolve(null); } });
  });
}

async function handleCoverDownload(res, query) {
  const id = parseId(query.get('id'), '歌曲 ID ');
  const body = await callUpstream('songAll', { id, level: 'standard', withLyric: 'false' });
  const data = body.data;
  if (!data || typeof data !== 'object') throw new HttpError(502, '上游未返回歌曲信息');
  if (typeof data.picUrl !== 'string' || !data.picUrl.trim()) throw new HttpError(404, '该歌曲暂无封面');
  const coverUrl = assertAssetUrl(data.picUrl, '封面地址无效');

  const headers = upstreamHeaders('image/*,*/*;q=0.8');
  const opened = await openAssetStream(coverUrl, headers, '封面获取失败，请稍后重试');
  const upstreamRes = opened.res;
  if (res.destroyed || res.writableEnded) {
    try {
      opened.req.destroy();
    } catch {}
    try {
      upstreamRes.destroy();
    } catch {}
    return;
  }

  const head = await peekUpstream(upstreamRes, 16);
  if (res.destroyed || res.writableEnded) {
    try { opened.req.destroy(); } catch {}
    try { upstreamRes.destroy(); } catch {}
    return;
  }
  const rawCt = String(upstreamRes.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const headerMime = rawCt === 'image/jpg' ? 'image/jpeg' : (rawCt.startsWith('image/') ? rawCt : '');
  const mime = sniffImageMime(head) || headerMime || 'image/jpeg';
  const IMAGE_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
  const ext = IMAGE_EXT[mime] || 'jpg';
  const filename = buildBaseName(data) + '.' + ext;
  const outHeaders = {
    'Content-Type': mime,
    'Content-Disposition': buildContentDisposition(filename, 'cover.' + ext),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  };
  const cl = upstreamRes.headers['content-length'];
  if (typeof cl === 'string' && /^\d+$/.test(cl.trim())) outHeaders['Content-Length'] = cl.trim();

  res.writeHead(200, outHeaders);
  await pipeToClient(opened.req, upstreamRes, res);
}

function pickSongName(data) {
  if (data && typeof data.name === 'string' && data.name.trim()) return data.name.trim();
  if (data && typeof data.songName === 'string' && data.songName.trim()) return data.songName.trim();
  return '未知歌曲';
}

function extractAlbum(data) {
  if (!data || typeof data !== 'object') return '';
  const a = data.album !== undefined ? data.album : data.al;
  if (typeof a === 'string') return a.trim();
  if (a && typeof a === 'object' && typeof a.name === 'string') return a.name.trim();
  return '';
}

function extractDuration(data) {
  if (!data || typeof data !== 'object') return null;
  for (const key of ['duration', 'dt', 'interval']) {
    const raw = data[key];
    if (raw === undefined || raw === null || raw === '') continue;
    if (typeof raw === 'string') {
      const s = raw.trim();
      if (/^\d+:\d{1,2}(?::\d{1,2})?$/.test(s)) return s;
    }
    const n = Number(raw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  return null;
}

function buildLibraryItem(meta, id) {
  return Object.assign({}, meta, {
    id,
    audioUrl: '/api/library/audio/' + id,
    lyricUrl: meta && meta.lyricFile ? '/api/library/lyric/' + id : null,
    coverUrl: meta && meta.coverFile ? '/api/library/cover/' + id : null,
    folder: path.join(DOWNLOADS_DIR, id)
  });
}

const tasks = new Map();
const taskQueue = [];
const taskOptions = new Map();
let runningTaskCount = 0;

function updateTask(task, patch) {
  Object.assign(task, patch);
  task.updatedAt = new Date().toISOString();
}

function pruneTasks() {
  if (tasks.size <= MAX_TASKS) return;
  const removable = [];
  for (const t of tasks.values()) {
    if (t.state === 'done' || t.state === 'error') removable.push(t);
  }
  removable.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const t of removable) {
    if (tasks.size <= MAX_TASKS) break;
    tasks.delete(t.taskId);
    taskOptions.delete(t.taskId);
  }
}

function scheduleTasks() {
  while (runningTaskCount < MAX_CONCURRENT_TASKS && taskQueue.length > 0) {
    const taskId = taskQueue.shift();
    const task = tasks.get(taskId);
    if (!task || task.state !== 'pending') continue;
    runningTaskCount++;
    runLibraryTask(task)
      .catch((err) => {
        console.error('[library] unexpected task failure:', err && err.message ? err.message : err);
      })
      .finally(() => {
        runningTaskCount--;
        scheduleTasks();
      });
  }
}

function describeTaskError(err) {
  if (err instanceof HttpError && err.message) return err.message;
  const code = err && err.code;
  const msg = err && err.message ? String(err.message) : '';
  if (code === 'ETIMEDOUT' || /timeout|timed out|超时/i.test(msg)) return '下载超时，请稍后重试';
  if (code === 'ENOSPC') return '服务器磁盘空间不足，下载失败';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return '服务器写入文件失败（权限不足）';
  return '下载失败，请稍后重试';
}

function parseTaskId(raw) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(raw)) {
    throw new HttpError(400, '任务 ID 格式不合法');
  }
  return raw;
}

function readJsonBody(req, maxBytes) {
  const limit = maxBytes || 64 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    const finish = (fn, value) => {
      if (done) return;
      done = true;
      fn(value);
    };
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > limit) {
        finish(reject, new HttpError(413, '请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '').trim();
      if (!text) {
        finish(reject, new HttpError(400, '请求体不能为空'));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        finish(reject, new HttpError(400, '请求体格式错误（需为合法 JSON）'));
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        finish(reject, new HttpError(400, '请求体必须为 JSON 对象'));
        return;
      }
      finish(resolve, parsed);
    });
    req.on('error', () => finish(reject, new HttpError(400, '请求体读取失败')));
    req.on('aborted', () => finish(reject, new HttpError(400, '请求已中止')));
  });
}

function resolveInsideDir(dir, name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return null;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return null;
  const base = path.resolve(dir);
  const full = path.resolve(base, trimmed);
  if (full !== path.join(base, trimmed)) return null;
  if (!full.startsWith(base + path.sep)) return null;
  return full;
}

async function loadMeta(id) {
  const dir = path.join(DOWNLOADS_DIR, id);
  let raw;
  try {
    raw = await fsp.readFile(path.join(dir, 'meta.json'), 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
  let meta;
  try {
    meta = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  return { meta, dir };
}

function parseByteRange(header, size) {
  const h = String(header).trim();
  if (!/^bytes=/i.test(h)) return 'invalid';
  const spec = h.slice(6).trim();
  if (!spec || spec.includes(',')) return 'invalid';
  const m = /^(\d*)-(\d*)$/.exec(spec);
  if (!m) return 'invalid';
  const startStr = m[1];
  const endStr = m[2];
  if (!startStr && !endStr) return 'invalid';
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid';
    if (size <= 0) return 'unsatisfiable';
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const start = Number(startStr);
  if (!Number.isSafeInteger(start)) return 'invalid';
  let end = endStr === '' ? size - 1 : Number(endStr);
  if (!Number.isSafeInteger(end)) return 'invalid';
  if (start >= size) return 'unsatisfiable';
  if (end < start) return 'unsatisfiable';
  if (end >= size) end = size - 1;
  return { start, end };
}

async function saveStreamToFile(sourceReq, sourceRes, filePath) {
  const partPath = filePath + '.part';
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const ws = fs.createWriteStream(partPath, { flags: 'w' });
  let onReqError = null;
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };
      onReqError = (err) => {
        try {
          sourceRes.destroy(err);
        } catch {}
        finish(err);
      };
      sourceReq.on('error', onReqError);
      if (typeof sourceReq.setTimeout === 'function') {
        sourceReq.setTimeout(STREAM_IDLE_TIMEOUT, () => {
          const err = new Error('下载超时');
          err.code = 'ETIMEDOUT';
          try {
            sourceRes.destroy(err);
          } catch {}
          try {
            sourceReq.destroy(err);
          } catch {}
          finish(err);
        });
      }
      sourceRes.on('aborted', () => finish(new Error('上游连接中断')));
      pipeline(sourceRes, ws, (err) => finish(err || null));
    });
    await fsp.rename(partPath, filePath);
  } catch (err) {
    try {
      ws.destroy();
    } catch {}
    try {
      if (!sourceRes.destroyed) sourceRes.destroy();
    } catch {}
    await fsp.rm(partPath, { force: true }).catch(() => {});
    throw err;
  } finally {
    if (onReqError) {
      try {
        sourceReq.removeListener('error', onReqError);
      } catch {}
    }
    try {
      sourceReq.destroy();
    } catch {}
  }
}

async function commitLibraryDir(tmpDir, targetDir) {
  const backupDir = path.join(DOWNLOADS_DIR, '.old-' + path.basename(targetDir) + '-' + randomUUID());
  let movedOld = false;
  try {
    await fsp.rename(targetDir, backupDir);
    movedOld = true;
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
  }
  try {
    await fsp.rename(tmpDir, targetDir);
  } catch (err) {
    if (movedOld) {
      try {
        await fsp.rename(backupDir, targetDir);
      } catch {}
    }
    throw err;
  }
  if (movedOld) {
    try {
      await fsp.rm(backupDir, { recursive: true, force: true });
    } catch {}
  }
}

async function runLibraryTask(task) {
  const opts = taskOptions.get(task.taskId) || { level: 'standard', withLyric: true, withCover: true };
  taskOptions.delete(task.taskId);
  const { level, withLyric, withCover } = opts;
  const id = task.songId;
  let tmpDir = null;

  try {
    updateTask(task, { state: 'running', message: '正在获取歌曲信息...' });
    await fsp.mkdir(DOWNLOADS_DIR, { recursive: true });

    const body = await callUpstream('songAll', { id, level, withLyric: withLyric ? 'true' : 'false' });
    const data = body.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(502, VIP_ERROR);
    const name = pickSongName(data);
    task.name = name;
    task.updatedAt = new Date().toISOString();
    if (typeof data.audioUrl !== 'string' || !data.audioUrl.trim()) throw new HttpError(502, VIP_ERROR);
    const audioUrl = assertAssetUrl(data.audioUrl, VIP_ERROR);

    updateTask(task, { message: '正在解析音频地址...' });
    let finalUrl;
    try {
      finalUrl = await resolveAudioLocation(audioUrl);
    } catch (err) {
      const ne = normalizeNetworkError(err);
      if (ne.status === 504) throw ne;
      throw new HttpError(502, VIP_ERROR);
    }

    updateTask(task, { message: '正在下载音频...' });
    const audioOpened = await openAssetStream(finalUrl, upstreamHeaders('audio/*,*/*;q=0.8'), VIP_ERROR);
    let audioFile = null;
    let audioExt = 'mp3';
    let audioMime = 'audio/mpeg';
    let audioSize = 0;
    try {
      const upstreamRes = audioOpened.res;
      const rawCt = String(upstreamRes.headers['content-type'] || '');
      const baseCt = rawCt.split(';')[0].trim().toLowerCase();
      const mappedCt = MIME_ALIASES[baseCt] || baseCt;
      audioExt = inferAudioExt(audioOpened.finalUrl, mappedCt);
      audioMime = KNOWN_AUDIO_MIMES.has(mappedCt)
        ? mappedCt
        : (AUDIO_MIME_BY_EXT[audioExt] || 'audio/mpeg');
      audioFile = 'audio.' + audioExt;

      tmpDir = path.join(DOWNLOADS_DIR, '.tmp-' + id + '-' + randomUUID());
      await fsp.mkdir(tmpDir, { recursive: true });
      const audioPath = path.join(tmpDir, audioFile);
      await saveStreamToFile(audioOpened.req, upstreamRes, audioPath);
      const st = await fsp.stat(audioPath);
      if (!st.isFile() || st.size <= 0) throw new HttpError(502, '音频文件下载失败或为空');
      audioSize = st.size;
    } finally {
      try {
        audioOpened.req.destroy();
      } catch {}
      try {
        audioOpened.res.destroy();
      } catch {}
    }

    const missing = [];

    let lyricFile = null;
    if (withLyric) {
      updateTask(task, { message: '正在下载歌词...' });
      const rawLyric = typeof data.lyric === 'string' ? data.lyric.trim() : '';
      if (!rawLyric) {
        missing.push('lyric');
      } else {
        try {
          const lyricUrl = assertAssetUrl(rawLyric, '歌词地址无效');
          const lyricRes = await requestBuffer(lyricUrl, {
            headers: upstreamHeaders('text/plain, */*;q=0.8'),
            maxBytes: 4 * 1024 * 1024,
            timeout: REQUEST_TIMEOUT
          });
          if (lyricRes.status < 200 || lyricRes.status >= 300) {
            throw new Error('上游返回 HTTP ' + lyricRes.status);
          }
          const text = decodeBuffer(lyricRes.body, lyricRes.headers['content-type']);
          if (!text.trim()) throw new Error('歌词为空');
          const lyricPart = path.join(tmpDir, 'lyric.lrc.part');
          await fsp.writeFile(lyricPart, Buffer.from(text, 'utf8'));
          await fsp.rename(lyricPart, path.join(tmpDir, 'lyric.lrc'));
          lyricFile = 'lyric.lrc';
        } catch (err) {
          missing.push('lyric');
          await fsp.rm(path.join(tmpDir, 'lyric.lrc.part'), { force: true }).catch(() => {});
          console.warn('[library] lyric skipped for ' + id + ':', err && err.message ? err.message : err);
        }
      }
    }

    let coverFile = null;
    let coverMime = null;
    if (withCover) {
      updateTask(task, { message: '正在下载封面...' });
      const rawPic = typeof data.picUrl === 'string' ? data.picUrl.trim() : '';
      if (!rawPic) {
        missing.push('cover');
      } else {
        let coverOpened = null;
        let coverCandidate = null;
        try {
          const coverUrl = assertAssetUrl(rawPic, '封面地址无效');
          coverOpened = await openAssetStream(coverUrl, upstreamHeaders('image/*,*/*;q=0.8'), '封面获取失败，请稍后重试');
          if (typeof coverOpened.req.setTimeout === 'function') {
            coverOpened.req.setTimeout(STREAM_IDLE_TIMEOUT, () => {
              try {
                coverOpened.res.destroy(new Error('封面下载超时'));
              } catch {}
              try {
                coverOpened.req.destroy();
              } catch {}
            });
          }
          const head = await peekUpstream(coverOpened.res, 16);
          const rawCt = String(coverOpened.res.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
          const headerMime = rawCt === 'image/jpg' ? 'image/jpeg' : (rawCt.startsWith('image/') ? rawCt : '');
          const mime = sniffImageMime(head) || headerMime || 'image/jpeg';
          const ext = IMAGE_EXT_BY_MIME[mime] || 'jpg';
          coverCandidate = 'cover.' + ext;
          const coverPath = path.join(tmpDir, coverCandidate);
          await saveStreamToFile(coverOpened.req, coverOpened.res, coverPath);
          const st = await fsp.stat(coverPath);
          if (!st.isFile() || st.size <= 0) throw new Error('封面为空');
          coverFile = coverCandidate;
          coverMime = mime;
        } catch (err) {
          missing.push('cover');
          if (coverCandidate) {
            await fsp.rm(path.join(tmpDir, coverCandidate), { force: true }).catch(() => {});
            await fsp.rm(path.join(tmpDir, coverCandidate + '.part'), { force: true }).catch(() => {});
          }
          console.warn('[library] cover skipped for ' + id + ':', err && err.message ? err.message : err);
        } finally {
          if (coverOpened) {
            try {
              coverOpened.req.destroy();
            } catch {}
            try {
              coverOpened.res.destroy();
            } catch {}
          }
        }
      }
    }

    updateTask(task, { message: '正在保存曲库信息...' });
    const meta = {
      id,
      name,
      artists: extractArtist(data),
      album: extractAlbum(data),
      duration: extractDuration(data),
      level,
      downloadedAt: new Date().toISOString(),
      audioFile,
      audioExt,
      audioMime,
      audioSize,
      lyricFile,
      coverFile,
      coverMime,
      missing
    };
    const metaPart = path.join(tmpDir, 'meta.json.part');
    await fsp.writeFile(metaPart, JSON.stringify(meta, null, 2), 'utf8');
    await fsp.rename(metaPart, path.join(tmpDir, 'meta.json'));

    const targetDir = path.join(DOWNLOADS_DIR, id);
    const committedTmp = tmpDir;
    await commitLibraryDir(committedTmp, targetDir);
    tmpDir = null;

    updateTask(task, {
      state: 'done',
      message: '下载完成',
      result: buildLibraryItem(meta, id)
    });
  } catch (err) {
    if (tmpDir) {
      try {
        await fsp.rm(tmpDir, { recursive: true, force: true });
      } catch {}
    }
    const message = describeTaskError(err);
    console.error('[library] task failed', task.taskId, id, err && err.message ? err.message : err);
    updateTask(task, { state: 'error', message, error: message });
  }
}

async function handleLibraryDownload(req, res) {
  const body = await readJsonBody(req, 64 * 1024);
  const rawId = body.id;
  let id;
  if (typeof rawId === 'number' && Number.isSafeInteger(rawId) && rawId > 0) id = String(rawId);
  else id = parseId(rawId, '歌曲 ID ');

  let level = 'standard';
  if (body.level !== undefined && body.level !== null && body.level !== '') {
    if (typeof body.level !== 'string' || !LEVELS.has(body.level.trim().toLowerCase())) {
      throw new HttpError(400, 'level 参数不合法，可选值：' + Array.from(LEVELS).join('/'));
    }
    level = body.level.trim().toLowerCase();
  }

  const parseBool = (value, name, fallback) => {
    if (value === undefined || value === null) return fallback;
    if (typeof value !== 'boolean') throw new HttpError(400, name + ' 必须为布尔值');
    return value;
  };
  const withLyric = parseBool(body.withLyric, 'withLyric', true);
  const withCover = parseBool(body.withCover, 'withCover', true);

  const taskId = randomUUID();
  const now = new Date().toISOString();
  const task = {
    taskId,
    songId: id,
    state: 'pending',
    message: '排队中',
    createdAt: now,
    updatedAt: now
  };
  tasks.set(taskId, task);
  taskOptions.set(taskId, { level, withLyric, withCover });
  taskQueue.push(taskId);
  pruneTasks();
  scheduleTasks();

  sendJson(res, 202, { status: 'success', code: 202, data: { taskId, songId: id } });
}

async function handleTaskStatus(res, rawTaskId) {
  const taskId = parseTaskId(rawTaskId);
  const task = tasks.get(taskId);
  if (!task) throw new HttpError(404, '任务不存在');
  sendJson(res, 200, { status: 'success', code: 200, data: task });
}

async function handleLibraryList(res) {
  let entries = [];
  try {
    entries = await fsp.readdir(DOWNLOADS_DIR, { withFileTypes: true });
  } catch (err) {
    if (!err || err.code !== 'ENOENT') throw err;
    entries = [];
  }
  const items = [];
  for (const entry of entries) {
    if (!entry || !entry.isDirectory()) continue;
    const id = entry.name;
    if (!/^\d{1,20}$/.test(id)) continue;
    let found = null;
    try {
      found = await loadMeta(id);
    } catch (err) {
      console.warn('[library] failed to read meta for ' + id + ':', err && err.message ? err.message : err);
    }
    if (!found) continue;
    items.push(buildLibraryItem(found.meta, id));
  }
  items.sort((a, b) => {
    const ta = Date.parse(a.downloadedAt);
    const tb = Date.parse(b.downloadedAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return String(b.downloadedAt || '').localeCompare(String(a.downloadedAt || ''));
  });
  sendJson(res, 200, { status: 'success', code: 200, data: { items, total: items.length } });
}

async function handleLibraryAudio(req, res, rawId) {
  const id = parseId(rawId, '歌曲 ID ');
  const found = await loadMeta(id);
  if (!found) throw new HttpError(404, '曲库中未找到该歌曲');
  const meta = found.meta;
  const audioRel = typeof meta.audioFile === 'string' && meta.audioFile
    ? meta.audioFile
    : ('audio.' + (typeof meta.audioExt === 'string' && meta.audioExt ? meta.audioExt : 'mp3'));
  const file = resolveInsideDir(found.dir, audioRel);
  if (!file) throw new HttpError(404, '音频文件不存在');
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw new HttpError(404, '音频文件不存在');
  }
  if (!stat.isFile()) throw new HttpError(404, '音频文件不存在');
  const metaExt = String(meta.audioExt || '').toLowerCase();
  const mime = typeof meta.audioMime === 'string' && meta.audioMime.trim()
    ? meta.audioMime.trim()
    : (AUDIO_MIME_BY_EXT[metaExt] || 'audio/mpeg');
  const ext = (metaExt || path.extname(file).slice(1) || 'mp3').replace(/[^a-z0-9]/gi, '') || 'mp3';
  const baseHeaders = {
    'Content-Type': mime,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': 'inline; filename="audio.' + ext + '"',
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  };
  const rangeHeader = req.headers && req.headers.range;
  let range = null;
  if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
    range = parseByteRange(rangeHeader, stat.size);
    if (range === 'invalid' || range === 'unsatisfiable') {
      const body = Buffer.from(JSON.stringify({
        status: 'error',
        code: 416,
        message: '请求的 Range 不合法或超出文件范围'
      }), 'utf8');
      res.writeHead(416, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Content-Range': 'bytes */' + stat.size,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      });
      res.end(body);
      return;
    }
  }
  if (range) {
    res.writeHead(206, Object.assign({}, baseHeaders, {
      'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + stat.size,
      'Content-Length': range.end - range.start + 1
    }));
  } else {
    res.writeHead(200, Object.assign({}, baseHeaders, { 'Content-Length': stat.size }));
  }
  if ((req.method || 'GET') === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file, range ? { start: range.start, end: range.end } : undefined);
  stream.on('error', () => {
    if (!res.headersSent) sendError(res, 500, '读取音频文件失败');
    else if (!res.destroyed) res.destroy();
  });
  res.on('close', () => {
    try {
      stream.destroy();
    } catch {}
  });
  stream.pipe(res);
}

async function handleLibraryLyric(req, res, rawId) {
  const id = parseId(rawId, '歌曲 ID ');
  const found = await loadMeta(id);
  if (!found) throw new HttpError(404, '曲库中未找到该歌曲');
  const meta = found.meta;
  const rel = typeof meta.lyricFile === 'string' && meta.lyricFile ? meta.lyricFile : 'lyric.lrc';
  const file = resolveInsideDir(found.dir, rel);
  if (!file) throw new HttpError(404, '该歌曲暂无歌词');
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw new HttpError(404, '该歌曲暂无歌词');
  }
  if (!stat.isFile()) throw new HttpError(404, '该歌曲暂无歌词');
  let buf;
  try {
    buf = await fsp.readFile(file);
  } catch {
    throw new HttpError(500, '读取歌词文件失败');
  }
  res.writeHead(200, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': buf.length,
    'Content-Disposition': 'inline; filename="lyric.lrc"',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  if ((req.method || 'GET') === 'HEAD') res.end();
  else res.end(buf);
}

async function handleLibraryCover(req, res, rawId) {
  const id = parseId(rawId, '歌曲 ID ');
  const found = await loadMeta(id);
  if (!found) throw new HttpError(404, '曲库中未找到该歌曲');
  const meta = found.meta;
  const rel = typeof meta.coverFile === 'string' && meta.coverFile ? meta.coverFile : null;
  if (!rel) throw new HttpError(404, '该歌曲暂无封面');
  const file = resolveInsideDir(found.dir, rel);
  if (!file) throw new HttpError(404, '该歌曲暂无封面');
  let stat;
  try {
    stat = await fsp.stat(file);
  } catch {
    throw new HttpError(404, '该歌曲暂无封面');
  }
  if (!stat.isFile()) throw new HttpError(404, '该歌曲暂无封面');
  const ext = (path.extname(file).slice(1) || 'jpg').toLowerCase();
  const mime = typeof meta.coverMime === 'string' && meta.coverMime.trim()
    ? meta.coverMime.trim()
    : (IMAGE_MIME_BY_EXT[ext] || 'image/jpeg');
  res.writeHead(200, {
    'Content-Type': mime,
    'Content-Length': stat.size,
    'Content-Disposition': 'inline; filename="cover.' + (IMAGE_EXT_BY_MIME[mime] || 'jpg') + '"',
    'Cache-Control': 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff'
  });
  if ((req.method || 'GET') === 'HEAD' || stat.size === 0) {
    res.end();
    return;
  }
  const stream = fs.createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) sendError(res, 500, '读取封面文件失败');
    else if (!res.destroyed) res.destroy();
  });
  res.on('close', () => {
    try {
      stream.destroy();
    } catch {}
  });
  stream.pipe(res);
}

async function handleLibraryDelete(res, rawId) {
  const id = parseId(rawId, '歌曲 ID ');
  const root = path.resolve(DOWNLOADS_DIR);
  const target = path.resolve(root, id);
  if (path.dirname(target) !== root) throw new HttpError(400, '歌曲 ID 不合法');
  let existed = false;
  try {
    await fsp.lstat(target);
    existed = true;
  } catch {
    existed = false;
  }
  await fsp.rm(target, { recursive: true, force: true });
  sendJson(res, 200, {
    status: 'success',
    code: 200,
    data: { id, deleted: existed },
    message: existed ? '已删除' : '歌曲不存在，已幂等忽略'
  });
}

async function handleApi(req, res, pathname, query, method) {
  const assertMethod = (allowed, message) => {
    if (!allowed.includes(method)) {
      res.setHeader('Allow', allowed.join(', '));
      throw new HttpError(405, message || '不支持的请求方法');
    }
  };
  const onlyGet = () => assertMethod(['GET'], '仅支持 GET 请求');

  if (pathname === '/api/health') {
    onlyGet();
    return sendJson(res, 200, { status: 'ok', code: 200, time: new Date().toISOString(), uptime: Math.round(process.uptime()) });
  }
  if (pathname === '/api/search') {
    onlyGet();
    return handleSearch(res, query);
  }
  if (pathname === '/api/song') {
    onlyGet();
    return handleSong(res, query);
  }
  if (pathname === '/api/playlist') {
    onlyGet();
    return handlePlaylist(res, query);
  }
  if (pathname === '/api/download/audio') {
    onlyGet();
    return handleAudioDownload(res, query);
  }
  if (pathname === '/api/download/lyric') {
    onlyGet();
    return handleLyricDownload(res, query);
  }
  if (pathname === '/api/download/cover') {
    onlyGet();
    return handleCoverDownload(res, query);
  }

  if (pathname === '/api/library/download') {
    assertMethod(['POST'], '仅支持 POST 请求');
    return handleLibraryDownload(req, res);
  }
  if (pathname === '/api/library') {
    onlyGet();
    return handleLibraryList(res);
  }

  let m = /^\/api\/library\/(audio|lyric|cover)\/([^/]+)$/.exec(pathname);
  if (m) {
    assertMethod(['GET', 'HEAD'], '仅支持 GET 或 HEAD 请求');
    if (m[1] === 'audio') return handleLibraryAudio(req, res, m[2]);
    if (m[1] === 'lyric') return handleLibraryLyric(req, res, m[2]);
    return handleLibraryCover(req, res, m[2]);
  }

  m = /^\/api\/library\/([^/]+)$/.exec(pathname);
  if (m) {
    assertMethod(['DELETE'], '仅支持 DELETE 请求');
    return handleLibraryDelete(res, m[1]);
  }

  m = /^\/api\/tasks\/([^/]+)$/.exec(pathname);
  if (m) {
    onlyGet();
    return handleTaskStatus(res, m[1]);
  }

  throw new HttpError(404, '接口不存在');
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, 'Bad Request');
    return;
  }
  if (decoded.includes('\0')) {
    sendText(res, 400, 'Bad Request');
    return;
  }
  let rel = decoded === '/' ? 'index.html' : decoded;
  rel = rel.replace(/^\/+/, '');
  if (!rel || rel.includes('\\')) {
    sendText(res, 404, 'Not Found');
    return;
  }
  const target = path.resolve(PUBLIC_DIR, rel);
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  let stat;
  try {
    stat = await fsp.stat(target);
  } catch {
    sendText(res, 404, 'Not Found');
    return;
  }
  if (!stat.isFile()) {
    sendText(res, 404, 'Not Found');
    return;
  }
  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': stat.size,
    'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    'Last-Modified': stat.mtime.toUTCString(),
    'X-Content-Type-Options': 'nosniff'
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(target);
  stream.on('error', () => {
    if (!res.headersSent) sendText(res, 500, '读取文件失败');
    else res.destroy();
  });
  stream.pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || 'GET';
    let parsed;
    try {
      parsed = new URL(req.url || '/', 'http://localhost');
    } catch {
      sendError(res, 400, '请求地址无效');
      return;
    }
    const pathname = parsed.pathname;
    if (pathname === '/api' || pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname, parsed.searchParams, method);
      return;
    }
    await serveStatic(req, res, pathname);
  } catch (err) {
    if (res.headersSent) {
      try {
        res.destroy();
      } catch {}
      return;
    }
    if (err instanceof HttpError) {
      sendError(res, err.status, err.message);
    } else {
      console.error('[server] unexpected error:', err);
      sendError(res, 500, '服务器内部错误，请稍后重试');
    }
  }
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.on('clientError', (err, socket) => {
  if (socket && !socket.destroyed && socket.writable) {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } catch {}
  }
});

server.on('error', (err) => {
  console.error('[music-downloader] server error:', err && err.message ? err.message : err);
  process.exitCode = 1;
});

try {
  await fsp.mkdir(DOWNLOADS_DIR, { recursive: true });
} catch (err) {
  console.error('[music-downloader] failed to prepare DOWNLOADS_DIR:', err && err.message ? err.message : err);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('[music-downloader] listening on http://0.0.0.0:' + PORT);
  console.log('[music-downloader] downloads dir: ' + DOWNLOADS_DIR);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[music-downloader] received ' + signal + ', shutting down...');
  const force = setTimeout(() => {
    console.error('[music-downloader] forced exit');
    process.exit(1);
  }, 10000);
  if (typeof force.unref === 'function') force.unref();
  server.close((err) => {
    clearTimeout(force);
    if (err) {
      console.error('[music-downloader] shutdown error:', err && err.message ? err.message : err);
      process.exit(1);
      return;
    }
    process.exit(0);
  });
  if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
