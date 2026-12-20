/* ============================================================
   云音乐曲库 — Frontend application (vanilla ES module, no build step)
   ============================================================ */

const LEVELS = {
  standard: '标准音质',
  higher: '较高音质',
  exhigh: '极高音质',
  lossless: '无损音质',
  hires: 'Hi-Res音质',
  sky: '沉浸环绕声',
  jyeffect: '高清环绕声',
  jymaster: '超清母带'
};

const TAB_NAMES = ['search', 'song', 'playlist', 'library'];
const SUGGESTIONS = ['周杰伦', '林俊杰', '邓紫棋', '五月天', '陈奕迅', '毛不易'];

const SEARCH_PAGE_SIZE = 20;
const PLAYLIST_PAGE_SIZE = 20;
const BATCH_CONCURRENCY = 2;
const POLL_INTERVAL_MS = 900;
const TASK_POLL_TIMEOUT_MS = 10 * 60 * 1000;
const TASK_MAX_TRANSIENT_ERRORS = 8;
const LIBRARY_FRESH_MS = 8000;

const STORAGE_KEYS = {
  level: 'ym_library_level',
  volume: 'ym_library_volume'
};

const APP_TITLE = '云音乐曲库 · 服务器本地音乐库';

let dom = null;
let libraryMap = new Map();
let libraryLoading = false;
let libraryReloadQueued = false;
let libraryLastFetchedAt = 0;
let libraryRefreshTimer = null;
let lastAudioErrorKey = '';
let progressTicker = null;

function createBatchState() {
  return {
    visible: false,
    running: false,
    done: false,
    total: 0,
    processed: 0,
    succeeded: 0,
    failed: 0,
    skipped: 0,
    failures: [],
    note: '',
    startedAt: 0,
    finishedAt: 0
  };
}

const state = {
  activeTab: 'search',
  level: 'standard',
  search: {
    keyword: '',
    page: 1,
    size: SEARCH_PAGE_SIZE,
    total: 0,
    totalPages: 1,
    items: [],
    loading: false,
    searched: false,
    error: ''
  },
  song: {
    loading: false,
    data: null,
    error: ''
  },
  playlist: {
    loading: false,
    data: null,
    page: 1,
    size: PLAYLIST_PAGE_SIZE,
    error: '',
    batch: createBatchState()
  },
  library: {
    items: [],
    loaded: false,
    loading: false,
    error: ''
  },
  saves: new Map(),
  waiters: new Map(),
  player: {
    queue: [],
    currentIndex: -1,
    currentId: '',
    playing: false,
    loading: false,
    duration: 0,
    currentTime: 0,
    volume: 0.8,
    muted: false,
    seeking: false,
    seekPreview: null
  },
  lyric: {
    open: false,
    seq: 0,
    item: null,
    lastFocus: null
  },
  confirm: {
    open: false,
    resolve: null,
    lastFocus: null
  }
};

/* ============================================================
   Small utilities
   ============================================================ */

class ApiError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'ApiError';
    this.code = code || 0;
    this.status = status || 0;
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, n));
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return '';
}

function readPref(key) {
  try {
    return window.localStorage.getItem(key);
  } catch (err) {
    return null;
  }
}

function writePref(key, value) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch (err) {
    /* storage may be unavailable in private mode — ignore */
  }
}

function formatClock(seconds) {
  const s = Number(seconds);
  if (!Number.isFinite(s) || s < 0) return '00:00';
  const total = Math.floor(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return h > 0 ? h + ':' + pad2(m) + ':' + pad2(sec) : pad2(m) + ':' + pad2(sec);
}

function parseDurationSeconds(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value > 10000 ? value / 1000 : value;
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return null;
    const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
    if (clock) {
      if (clock[3] !== undefined) {
        return Number(clock[1]) * 3600 + Number(clock[2]) * 60 + Number(clock[3]);
      }
      return Number(clock[1]) * 60 + Number(clock[2]);
    }
    if (/^\d+(\.\d+)?$/.test(s)) return parseDurationSeconds(Number(s));
    return null;
  }
  return null;
}

function formatDuration(value) {
  const seconds = parseDurationSeconds(value);
  if (seconds === null) return '--:--';
  return formatClock(seconds);
}

function formatFileSize(bytes) {
  const n = Number(bytes);
  if (bytes === null || bytes === undefined || !Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return Math.round(n) + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return (value >= 100 ? value.toFixed(0) : value.toFixed(1)) + ' ' + units[index];
}

function formatCount(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '0';
  try {
    return num.toLocaleString('zh-CN');
  } catch (err) {
    return String(num);
  }
}

function toTimestamp(value) {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) {
    const num = Number(value.trim());
    return num < 1e12 ? num * 1000 : num;
  }
  const parsed = Date.parse(String(value));
  return Number.isFinite(parsed) ? parsed : 0;
}

function formatDateTime(value) {
  const ts = toTimestamp(value);
  if (!ts) return value ? String(value) : '未知时间';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return String(value);
  return (
    d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
    ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes())
  );
}

function pickText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const parts = [];
    const seen = new Set();
    for (const item of value) {
      const text = pickText(item);
      if (text && !seen.has(text)) {
        seen.add(text);
        parts.push(text);
      }
    }
    return parts.join(' / ');
  }
  if (typeof value === 'object') {
    return pickText(firstDefined(
      value.name, value.nickname, value.title, value.artistName,
      value.singerName, value.nick, ''
    ));
  }
  return '';
}

function normalizeId(value) {
  if (value === undefined || value === null) return '';
  const s = String(value).trim();
  if (!/^\d{1,20}$/.test(s)) return '';
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n <= 0) return '';
  return s;
}

function extractId(input) {
  const s = String(input === undefined || input === null ? '' : input);
  const param = /[?&#]id=(\d+)/i.exec(s) || /(?:^|[^\w])id=(\d+)/i.exec(s);
  if (param) return param[1];
  const nums = s.match(/\d+/g) || [];
  if (!nums.length) return '';
  let best = nums[0];
  for (const n of nums) {
    if (n.length > best.length) best = n;
  }
  return best;
}

function safeUrl(value) {
  if (typeof value !== 'string') return '';
  const s = value.trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('//') || s.startsWith('/')) return s;
  return '';
}

function withCacheBust(url, version) {
  if (!url) return '';
  if (version === undefined || version === null || version === '') return url;
  return url + (url.includes('?') ? '&' : '?') + 'v=' + encodeURIComponent(String(version));
}

/* ============================================================
   DOM helpers — all dynamic text goes through textContent
   ============================================================ */

function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
      continue;
    }
    if (child instanceof Node) {
      parent.appendChild(child);
      continue;
    }
    parent.appendChild(document.createTextNode(String(child)));
  }
}

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (value === undefined || value === null || value === false) continue;
      if (key === 'class' || key === 'className') {
        node.className = String(value);
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'on') {
        for (const evt of Object.keys(value)) node.addEventListener(evt, value[evt]);
      } else if (key === 'dataset') {
        for (const dataKey of Object.keys(value)) node.dataset[dataKey] = String(value[dataKey]);
      } else if (key in node) {
        try {
          node[key] = value;
        } catch (err) {
          node.setAttribute(key, value === true ? '' : String(value));
        }
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(name, extraClass) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon' + (extraClass ? ' ' + extraClass : ''));
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

function setIcon(useNode, name) {
  if (useNode) useNode.setAttribute('href', '#i-' + name);
}

/* ============================================================
   Normalizers
   ============================================================ */

function normalizeSong(raw, fallbackId) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const artistsRaw = firstDefined(raw.artists, raw.artist, raw.ar, raw.singers, raw.singer, raw.author, '');
  const albumRaw = firstDefined(raw.album, raw.al, raw.albumName, raw.albumTitle, '');
  let coverRaw = firstDefined(raw.picUrl, raw.coverUrl, raw.cover, raw.pic, raw.imgUrl, raw.image, '');
  if (!coverRaw && albumRaw && typeof albumRaw === 'object') {
    coverRaw = firstDefined(albumRaw.picUrl, albumRaw.coverUrl, albumRaw.pic, albumRaw.pic_url, '');
  }
  let coverValue = '';
  if (typeof coverRaw === 'string') coverValue = coverRaw;
  else if (coverRaw && typeof coverRaw === 'object') {
    coverValue = firstDefined(coverRaw.url, coverRaw.picUrl, coverRaw.src, '');
  }
  const idRaw = firstDefined(raw.id, raw.songId, raw.songMid, raw.mid, raw.rid, fallbackId, '');
  const durationRaw = firstDefined(raw.duration, raw.dt, raw.durationMs, raw.interval, raw.durationTime, '');
  const name = pickText(firstDefined(raw.name, raw.title, raw.songName, raw.songname, '')) || '未知歌曲';
  return {
    id: normalizeId(idRaw),
    name,
    artists: pickText(artistsRaw) || '未知歌手',
    album: pickText(albumRaw) || '未知专辑',
    cover: safeUrl(coverValue),
    durationSec: parseDurationSeconds(durationRaw),
    duration: formatDuration(durationRaw)
  };
}

function normalizeLibraryItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = normalizeId(raw.id);
  if (!id) return null;
  const name = pickText(firstDefined(raw.name, raw.title, '')) || '未知歌曲';
  const artists = pickText(firstDefined(raw.artists, raw.artist, raw.ar, '')) || '未知歌手';
  const album = pickText(firstDefined(raw.album, raw.al, '')) || '未知专辑';
  const durationSec = parseDurationSeconds(raw.duration);
  const duration = durationSec === null ? '--:--' : formatClock(durationSec);
  const levelKey = typeof raw.level === 'string' && LEVELS[raw.level] ? raw.level : 'standard';
  const levelLabel = typeof raw.level === 'string' && raw.level
    ? (LEVELS[raw.level] || raw.level)
    : '标准音质';
  const downloadedAt = raw.downloadedAt !== undefined && raw.downloadedAt !== null ? raw.downloadedAt : '';
  const downloadedTs = toTimestamp(downloadedAt);
  const sizeNum = Number(raw.audioSize);
  const audioSize = raw.audioSize !== undefined && raw.audioSize !== null && Number.isFinite(sizeNum) && sizeNum >= 0
    ? sizeNum : null;
  const audioExt = typeof raw.audioExt === 'string'
    ? raw.audioExt.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const coverFile = typeof raw.coverFile === 'string' && raw.coverFile ? raw.coverFile : '';
  const lyricFile = typeof raw.lyricFile === 'string' && raw.lyricFile ? raw.lyricFile : '';
  const hasCover = !!coverFile || !!raw.coverMime || !!safeUrl(raw.coverUrl);
  const hasLyric = !!lyricFile || !!safeUrl(raw.lyricUrl);
  const version = downloadedTs || audioSize || raw.updatedAt || 1;
  const base = '/api/library/';
  return {
    id,
    name,
    artists,
    album,
    durationSec,
    duration,
    level: levelKey,
    levelLabel,
    levelClass: LEVELS[raw.level] ? 'level-' + raw.level : '',
    downloadedAt,
    downloadedTs,
    audioSize,
    audioSizeLabel: formatFileSize(audioSize),
    audioExt,
    audioMime: typeof raw.audioMime === 'string' ? raw.audioMime : '',
    coverFile,
    coverMime: typeof raw.coverMime === 'string' ? raw.coverMime : '',
    lyricFile,
    hasCover,
    hasLyric,
    audioUrl: withCacheBust(base + 'audio/' + id, version),
    lyricUrl: hasLyric ? withCacheBust(base + 'lyric/' + id, version) : '',
    coverUrl: hasCover ? withCacheBust(base + 'cover/' + id, version) : '',
    folder: typeof raw.folder === 'string' && raw.folder ? raw.folder : id
  };
}

function normalizePlaylist(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const nested = raw.playlist && typeof raw.playlist === 'object' && !Array.isArray(raw.playlist)
    ? raw.playlist : null;
  let tracksRaw = firstDefined(
    raw.tracks, raw.songs, raw.list, raw.trackList,
    nested ? firstDefined(nested.tracks, nested.songs, nested.list, '') : '',
    ''
  );
  if (!Array.isArray(tracksRaw)) {
    if (tracksRaw && typeof tracksRaw === 'object') {
      const alt = firstDefined(tracksRaw.songs, tracksRaw.list, tracksRaw.tracks, tracksRaw.data, []);
      tracksRaw = Array.isArray(alt) ? alt : [];
    } else {
      tracksRaw = [];
    }
  }
  const tracks = tracksRaw.map((item) => normalizeSong(item)).filter(Boolean);
  const idRaw = firstDefined(raw.id, raw.playlistId, nested ? nested.id : '', '');
  const name = pickText(firstDefined(
    raw.name, raw.title, raw.playlistName,
    nested ? nested.name : '', ''
  )) || '未命名歌单';
  const coverRaw = firstDefined(
    raw.coverImgUrl, raw.cover, raw.picUrl, raw.coverUrl,
    nested ? firstDefined(nested.coverImgUrl, nested.cover, nested.picUrl, '') : '',
    ''
  );
  const creator = pickText(firstDefined(
    raw.creator, raw.user, raw.creatorName, raw.owner, raw.author,
    nested ? firstDefined(nested.creator, nested.user, nested.creatorName, nested.nickname, '') : '',
    ''
  )) || '未知创建者';
  const countNum = Number(firstDefined(
    raw.trackCount, raw.songCount, raw.total, raw.count,
    nested ? firstDefined(nested.trackCount, nested.songCount, '') : '',
    tracks.length
  ));
  const trackCount = Number.isFinite(countNum) && countNum > 0 ? countNum : tracks.length;
  const descRaw = firstDefined(raw.description, raw.desc, nested ? nested.description : '', '');
  const description = typeof descRaw === 'string' ? descRaw.trim() : pickText(descRaw);
  return {
    id: normalizeId(idRaw),
    name,
    cover: safeUrl(typeof coverRaw === 'string' ? coverRaw : ''),
    creator,
    trackCount,
    description,
    tracks
  };
}

function firstArray(...values) {
  for (const value of values) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function parseSearchResult(data) {
  let songsRaw = [];
  if (Array.isArray(data)) {
    songsRaw = data;
  } else if (data && typeof data === 'object') {
    const inner = data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : null;
    songsRaw = firstArray(
      data.songs, data.list, data.results, data.items,
      inner ? firstArray(inner.songs, inner.list, inner.results, inner.items) : []
    );
  }
  const songs = songsRaw.map((item) => normalizeSong(item)).filter(Boolean);
  let total = songs.length;
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const inner = data.data && typeof data.data === 'object' ? data.data : null;
    const t = Number(firstDefined(data.total, data.totalCount, data.songCount, data.count, inner ? inner.total : '', NaN));
    if (Number.isFinite(t) && t >= 0) total = Math.max(t, songs.length);
  }
  return { songs, total };
}

/* ============================================================
   API layer
   ============================================================ */

async function apiRequest(url, options = {}) {
  const method = options.method || 'GET';
  const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
  const init = { method, headers };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  let res;
  try {
    res = await fetch(url, init);
  } catch (err) {
    throw new ApiError('网络请求失败，请检查网络连接后重试', 0, 0);
  }
  let raw = '';
  try {
    raw = await res.text();
  } catch (err) {
    throw new ApiError('读取服务返回失败，请稍后重试', 0, res.status);
  }
  let json = null;
  if (raw) {
    try {
      json = JSON.parse(raw);
    } catch (err) {
      json = null;
    }
  }
  if (json === null) {
    throw new ApiError(
      res.ok ? '服务返回内容无法解析，请稍后重试' : '请求失败（HTTP ' + res.status + '）',
      res.status,
      res.status
    );
  }
  const failure = json && typeof json === 'object' && (
    !res.ok || json.status === 'error' || json.status === 'fail' || json.status === 'failed' || json.success === false
  );
  if (failure) {
    const message = (typeof json.message === 'string' && json.message.trim()) ||
      (typeof json.msg === 'string' && json.msg.trim()) ||
      (typeof json.error === 'string' && json.error.trim()) ||
      '请求失败（HTTP ' + res.status + '）';
    throw new ApiError(message, json.code !== undefined ? json.code : res.status, res.status);
  }
  return json;
}

function readNestedError(data) {
  if (data && typeof data === 'object') {
    const message = (typeof data.message === 'string' && data.message.trim()) ||
      (typeof data.msg === 'string' && data.msg.trim()) || '';
    if (data.success === false) return message || '接口返回失败';
    if (data.code !== undefined && data.code !== null && data.code !== '') {
      const num = Number(data.code);
      if (Number.isFinite(num) && num !== 200 && num !== 0 && data.status !== 'success' && data.status !== 'ok') {
        return message || '接口返回错误（code ' + data.code + '）';
      }
    }
    if (typeof data.status === 'string' && ['error', 'fail', 'failed'].includes(data.status.toLowerCase())) {
      return message || '接口返回错误';
    }
  }
  return '';
}

function unwrapData(json) {
  let data = json && typeof json === 'object' && json.data !== undefined ? json.data : json;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (err) {
      /* keep the string */
    }
  }
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const nestedError = readNestedError(data);
    if (nestedError) throw new ApiError(nestedError, 502, 502);
    if (
      data.data !== undefined &&
      data.songs === undefined &&
      data.tracks === undefined &&
      data.id === undefined &&
      data.name === undefined &&
      data.playlist === undefined &&
      data.song === undefined
    ) {
      data = data.data;
    }
  }
  return data;
}

async function apiGetData(url) {
  const json = await apiRequest(url);
  return unwrapData(json);
}

function normalizeTaskId(value) {
  if (value === undefined || value === null) return '';
  const s = String(value).trim();
  return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : '';
}

function extractTask(json) {
  let data = json && typeof json === 'object' && json.data !== undefined ? json.data : json;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (err) {
      return {};
    }
  }
  if (data && typeof data === 'object' && data.task && typeof data.task === 'object') {
    data = data.task;
  }
  if (!data || typeof data !== 'object') return {};
  if (!data.state && !data.taskState) {
    const rawStatus = String(data.status || '').toLowerCase();
    if (['pending', 'running', 'done', 'error'].includes(rawStatus)) {
      data = Object.assign({}, data, { state: rawStatus });
    }
  }
  return data;
}

async function fetchLibrary() {
  const json = await apiRequest('/api/library');
  let data = json && typeof json === 'object' && json.data !== undefined ? json.data : json;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch (err) {
      data = null;
    }
  }
  if (!data || typeof data !== 'object') {
    throw new ApiError('曲库返回数据格式异常', 502, 502);
  }
  let rawItems = [];
  if (Array.isArray(data)) rawItems = data;
  else rawItems = firstArray(data.items, data.list, data.songs, data.data && data.data.items);
  const seen = new Set();
  const items = [];
  for (const raw of rawItems) {
    const item = normalizeLibraryItem(raw);
    if (item && !seen.has(item.id)) {
      seen.add(item.id);
      items.push(item);
    }
  }
  return items;
}

async function fetchLyricText(url) {
  let res;
  try {
    res = await fetch(url, { headers: { Accept: 'text/plain, */*;q=0.8' } });
  } catch (err) {
    throw new ApiError('歌词加载失败，请检查网络连接后重试', 0, 0);
  }
  let text = '';
  try {
    text = await res.text();
  } catch (err) {
    throw new ApiError('读取歌词内容失败，请稍后重试', 0, res.status);
  }
  if (!res.ok) {
    let message = '';
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.message === 'string') message = parsed.message;
    } catch (err) {
      /* not JSON */
    }
    throw new ApiError(message || '歌词加载失败（HTTP ' + res.status + '）', res.status, res.status);
  }
  return text;
}

/* ============================================================
   Toast notifications
   ============================================================ */

function showToast(message, type = 'info', duration) {
  if (!dom || !dom.toasts) return;
  const kind = ['info', 'success', 'error', 'warning'].includes(type) ? type : 'info';
  const ttl = duration === undefined ? (kind === 'error' ? 6800 : kind === 'warning' ? 5600 : 4200) : duration;
  while (dom.toasts.children.length >= 4) {
    dom.toasts.firstElementChild.remove();
  }
  const toast = el('div', {
    class: 'toast toast-' + kind,
    role: kind === 'error' ? 'alert' : 'status'
  });
  const iconName = kind === 'success' ? 'check' : (kind === 'info' ? 'spark' : 'alert');
  toast.appendChild(icon(iconName, 'toast-icon'));
  toast.appendChild(el('span', { class: 'toast-msg', text: String(message === null || message === undefined ? '' : message) }));
  const closeBtn = el('button', { class: 'toast-close', type: 'button', 'aria-label': '关闭提示' }, icon('close'));
  let closed = false;
  let timer = null;
  const dismiss = () => {
    if (closed) return;
    closed = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    toast.classList.add('is-leaving');
    setTimeout(() => toast.remove(), 240);
  };
  closeBtn.addEventListener('click', dismiss);
  toast.addEventListener('mouseenter', () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
  toast.addEventListener('mouseleave', () => {
    if (!closed) timer = setTimeout(dismiss, 1800);
  });
  toast.appendChild(closeBtn);
  dom.toasts.appendChild(toast);
  timer = setTimeout(dismiss, ttl);
}

/* ============================================================
   Cover helper (CSS fallback when image fails / is absent)
   ============================================================ */

function createCover(src, alt, extraClass) {
  const box = el('div', { class: 'cover-box' + (extraClass ? ' ' + extraClass : '') });
  box.appendChild(el('span', { class: 'cover-fallback', 'aria-hidden': 'true' }));
  const safe = safeUrl(src);
  if (safe) {
    const img = el('img', { src: safe, alt: alt || '歌曲封面', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => img.classList.add('is-broken'));
    img.addEventListener('load', () => img.classList.remove('is-broken'));
    box.appendChild(img);
  }
  return box;
}

/* ============================================================
   Generic UI builders
   ============================================================ */

function buildStateCard(options) {
  const card = el('div', {
    class: 'state-card' + (options.compact ? ' is-compact' : '') + (options.error ? ' is-error' : '')
  });
  card.appendChild(el('div', { class: 'state-icon', 'aria-hidden': 'true' }, icon(options.iconName || 'music')));
  card.appendChild(el('h3', { class: 'state-title', text: options.title || '' }));
  if (options.desc) card.appendChild(el('p', { class: 'state-desc', text: options.desc }));
  if (options.extra) card.appendChild(options.extra);
  if (options.actions && options.actions.length) {
    card.appendChild(el('div', { class: 'state-actions' }, options.actions));
  }
  return card;
}

function buildListSkeleton(noteText, count = 6) {
  const wrap = el('div', { class: 'skeleton-list', 'aria-hidden': 'true' });
  if (noteText) {
    wrap.appendChild(el('div', { class: 'skeleton-note' },
      el('span', { class: 'spinner', 'aria-hidden': 'true' }),
      el('span', { text: noteText })
    ));
  }
  for (let i = 0; i < count; i += 1) {
    wrap.appendChild(el('div', { class: 'skeleton-row' },
      el('div', { class: 'skeleton-cover skeleton' }),
      el('div', { class: 'skeleton-lines' },
        el('div', { class: 'skeleton-line is-title skeleton' }),
        el('div', { class: 'skeleton-line is-half skeleton' }),
        el('div', { class: 'skeleton-line is-short skeleton' })
      ),
      el('div', { class: 'skeleton-btn skeleton' })
    ));
  }
  return wrap;
}

function buildDetailSkeleton() {
  return el('div', { class: 'skeleton-detail', 'aria-hidden': 'true' },
    el('div', { class: 'skeleton-cover skeleton' }),
    el('div', { class: 'skeleton-lines' },
      el('div', { class: 'skeleton-line is-half skeleton' }),
      el('div', { class: 'skeleton-line is-big skeleton' }),
      el('div', { class: 'skeleton-line is-half skeleton' }),
      el('div', { class: 'skeleton-grid' },
        el('div', { class: 'skeleton-block skeleton' }),
        el('div', { class: 'skeleton-block skeleton' }),
        el('div', { class: 'skeleton-block skeleton' }),
        el('div', { class: 'skeleton-block skeleton' })
      )
    )
  );
}

function buildPagination(currentPage, totalPages, onChange, label) {
  const prev = el('button', {
    class: 'btn btn-ghost', type: 'button', disabled: currentPage <= 1, 'aria-label': '上一页'
  }, icon('chevron-left'), el('span', { text: '上一页' }));
  const next = el('button', {
    class: 'btn btn-ghost', type: 'button', disabled: currentPage >= totalPages, 'aria-label': '下一页'
  }, el('span', { text: '下一页' }), icon('chevron-right'));
  prev.addEventListener('click', () => {
    if (currentPage > 1) onChange(currentPage - 1);
  });
  next.addEventListener('click', () => {
    if (currentPage < totalPages) onChange(currentPage + 1);
  });
  return el('nav', { class: 'pagination', 'aria-label': label || '分页' },
    prev,
    el('span', { class: 'page-info', text: '第 ' + currentPage + ' / ' + totalPages + ' 页' }),
    next
  );
}

function showStatus(container, message, type) {
  if (!container) return;
  container.hidden = false;
  container.className = 'status status-' + (type || 'info');
  container.replaceChildren();
  if (type === 'loading') container.appendChild(el('span', { class: 'spinner', 'aria-hidden': 'true' }));
  container.appendChild(el('span', { class: 'status-text', text: message }));
}

function hideStatus(container) {
  if (!container) return;
  container.hidden = true;
  container.className = 'status';
  container.replaceChildren();
}

function setSubmitLoading(btn, loading, loadingText, idleText) {
  if (!btn) return;
  btn.disabled = loading;
  btn.classList.toggle('is-spinning', loading);
  btn.setAttribute('aria-busy', String(loading));
  const label = btn.querySelector('.btn-text');
  if (label) label.textContent = loading ? loadingText : idleText;
}

/* ============================================================
   Save tasks — per-song state, independent polling, queue aware
   ============================================================ */

function isActiveSave(record) {
  return !!record && (record.state === 'submitting' || record.state === 'pending' || record.state === 'running');
}

function isInLibrary(id) {
  if (!id) return false;
  if (libraryMap.has(id)) return true;
  const rec = state.saves.get(id);
  return !!rec && rec.state === 'done';
}

function addWaiter(id, resolve) {
  let set = state.waiters.get(id);
  if (!set) {
    set = new Set();
    state.waiters.set(id, set);
  }
  set.add(resolve);
}

function notifyWaiters(id, outcome) {
  const set = state.waiters.get(id);
  if (!set) return;
  state.waiters.delete(id);
  for (const resolve of set) {
    try {
      resolve(outcome);
    } catch (err) {
      console.error(err);
    }
  }
}

function updateSaveRecord(id, patch) {
  const prev = state.saves.get(id) || { songId: id };
  const next = Object.assign({}, prev, patch, { updatedAt: Date.now() });
  state.saves.set(id, next);
  return next;
}

function computeSaveView(song) {
  const id = normalizeId(song && song.id);
  if (!id) {
    return {
      state: 'invalid', label: '缺少歌曲 ID', note: '', disabled: true,
      icon: 'alert', cls: '', title: '缺少有效的歌曲 ID，无法保存'
    };
  }
  const rec = state.saves.get(id);
  if (isActiveSave(rec)) {
    const label = rec.state === 'submitting' ? '提交中…' : rec.state === 'pending' ? '排队中…' : '正在下载…';
    const note = rec.state === 'submitting'
      ? '正在创建保存任务…'
      : rec.state === 'pending'
        ? '任务已进入队列，等待空闲下载槽…'
        : '正在下载音频、歌词与封面到服务器…';
    return { state: rec.state, label, note, disabled: true, icon: 'download', cls: 'is-busy', title: note };
  }
  if (rec && rec.state === 'error') {
    const note = rec.error || '保存失败，请稍后重试';
    return {
      state: 'error', label: '保存失败 · 重试', note, disabled: false,
      icon: 'refresh', cls: 'is-error', title: note, isError: true
    };
  }
  if (isInLibrary(id)) {
    return {
      state: 'saved', label: '已入库 ✓', note: '', disabled: false,
      icon: 'check', cls: 'is-saved', saved: true,
      title: '已在曲库中，点击可重新保存并覆盖旧文件'
    };
  }
  return {
    state: 'idle', label: '保存到服务器', note: '', disabled: false,
    icon: 'download', cls: '', title: '保存到服务器本地曲库'
  };
}

function applySaveView(btn, view) {
  const labelEl = btn.querySelector('.btn-text');
  if (labelEl) labelEl.textContent = view.label;
  const use = btn.querySelector('use');
  if (use) setIcon(use, view.icon);
  btn.classList.remove('is-busy', 'is-error', 'is-saved');
  if (view.cls) btn.classList.add(view.cls);
  btn.disabled = !!view.disabled;
  btn.setAttribute('aria-busy', String(!!view.disabled && view.state !== 'invalid'));
  if (view.title) btn.title = view.title;
  else btn.removeAttribute('title');
  btn.dataset.saveState = view.state;
  return view;
}

function syncSaveUI(id) {
  const safeId = normalizeId(id);
  if (!safeId) return;
  const view = computeSaveView({ id: safeId });
  const buttons = document.querySelectorAll('.js-save-btn[data-save-id="' + safeId + '"]');
  buttons.forEach((btn) => {
    applySaveView(btn, view);
    const wrap = btn.closest('.save-control');
    const note = wrap ? wrap.querySelector('.save-note') : null;
    if (note) {
      note.textContent = view.note || '';
      note.classList.toggle('is-error', !!view.isError);
    }
  });
}

function syncAllSaveControls() {
  const ids = new Set();
  document.querySelectorAll('.js-save-btn[data-save-id]').forEach((btn) => {
    const id = normalizeId(btn.getAttribute('data-save-id'));
    if (id) ids.add(id);
  });
  ids.forEach((id) => syncSaveUI(id));
}

function createSaveControl(song, options = {}) {
  const id = normalizeId(song && song.id);
  const view = computeSaveView(song);
  const wrap = el('div', { class: 'save-control' + (options.left ? ' is-left' : '') });
  const btn = el('button', {
    class: 'btn btn-primary btn-sm js-save-btn',
    type: 'button',
    'data-save-id': id || ''
  }, icon(view.icon), el('span', { class: 'btn-text', text: view.label }));
  applySaveView(btn, view);
  const note = el('div', {
    class: 'save-note js-save-note' + (view.isError ? ' is-error' : ''),
    'data-save-note': id || '',
    role: 'status'
  });
  note.textContent = view.note || '';
  btn.addEventListener('click', () => handleSaveClick(song));
  wrap.appendChild(btn);
  wrap.appendChild(note);
  return wrap;
}

function handleSaveClick(song) {
  const id = normalizeId(song && song.id);
  if (!id) {
    showToast('该歌曲缺少有效的歌曲 ID，无法保存', 'error');
    return;
  }
  const rec = state.saves.get(id);
  if (isActiveSave(rec)) return;
  const overwriting = isInLibrary(id);
  saveSong(song, { quiet: false, overwrite: overwriting });
}

function saveSong(song, options = {}) {
  const id = normalizeId(song && song.id);
  if (!id) return Promise.resolve({ ok: false, error: '该歌曲缺少有效的数字 ID，无法保存' });

  const existing = state.saves.get(id);
  if (isActiveSave(existing)) {
    return new Promise((resolve) => addWaiter(id, resolve));
  }
  const canRetry = !!existing && existing.state === 'error';
  if (isInLibrary(id) && !canRetry && !options.overwrite) {
    return Promise.resolve({ ok: true, skipped: true, songId: id });
  }

  const level = LEVELS[options.level] ? options.level : state.level;
  const quiet = !!options.quiet;
  const songName = (song && song.name) || (existing && existing.name) || '未知歌曲';
  const overwrite = !!options.overwrite || !!(existing && existing.overwrite);

  updateSaveRecord(id, {
    songId: id,
    taskId: '',
    state: 'submitting',
    message: '正在创建保存任务…',
    error: '',
    name: songName,
    level,
    overwrite,
    quiet
  });
  syncSaveUI(id);

  const promise = new Promise((resolve) => addWaiter(id, resolve));

  (async () => {
    let taskId = '';
    try {
      const json = await apiRequest('/api/library/download', {
        method: 'POST',
        body: { id, level, withLyric: true, withCover: true }
      });
      const data = unwrapData(json);
      taskId = normalizeTaskId(data && (data.taskId !== undefined ? data.taskId : data.task_id));
      if (!taskId) throw new ApiError('服务未返回有效的任务编号，请稍后重试', 502, 502);
      const cur = state.saves.get(id);
      if (!cur || cur.state !== 'submitting') return;
      updateSaveRecord(id, { taskId, state: 'pending', message: '排队中…', error: '' });
      syncSaveUI(id);
      if (!quiet) {
        showToast(
          overwrite ? '已加入队列，将重新保存并覆盖：' + songName : '已加入下载队列：' + songName,
          'info',
          2800
        );
      }
      await pollTask(id, taskId, { quiet, name: songName });
    } catch (err) {
      finishSaveError(id, taskId, err && err.message ? err.message : '创建保存任务失败，请稍后重试', { quiet });
    }
  })();

  return promise;
}

async function pollTask(songId, taskId, request) {
  const startedAt = Date.now();
  let transientErrors = 0;

  while (true) {
    await delay(POLL_INTERVAL_MS);
    const rec = state.saves.get(songId);
    if (!rec || rec.taskId !== taskId || rec.state === 'done' || rec.state === 'error') return;

    if (Date.now() - startedAt > TASK_POLL_TIMEOUT_MS) {
      finishSaveError(songId, taskId, '下载任务等待超时，请稍后重试或检查服务器状态', request);
      return;
    }

    let task;
    try {
      const json = await apiRequest('/api/tasks/' + encodeURIComponent(taskId));
      task = extractTask(json);
      transientErrors = 0;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 404 || Number(err.code) === 404)) {
        finishSaveError(songId, taskId, '下载任务不存在或已过期，请重新保存', request);
        return;
      }
      transientErrors += 1;
      if (transientErrors >= TASK_MAX_TRANSIENT_ERRORS) {
        finishSaveError(
          songId, taskId,
          '无法获取任务状态：' + (err && err.message ? err.message : '网络异常'),
          request
        );
        return;
      }
      continue;
    }

    const taskState = String(task.state || task.taskState || '').toLowerCase();
    if (taskState === 'done' || taskState === 'success' || taskState === 'completed') {
      finishSaveDone(songId, taskId, task.result || null, request);
      return;
    }
    if (taskState === 'error' || taskState === 'failed' || taskState === 'fail') {
      const message = pickText(task.error) || pickText(task.message) || '保存失败，请稍后重试';
      finishSaveError(songId, taskId, message, request);
      return;
    }

    let nextState = 'pending';
    if (taskState === 'running' || taskState === 'processing' || taskState === 'downloading') nextState = 'running';
    else if (taskState === 'pending' || taskState === 'queued' || taskState === 'waiting') nextState = 'pending';
    else nextState = rec.state === 'running' ? 'running' : 'pending';

    if (nextState !== rec.state) {
      updateSaveRecord(songId, {
        state: nextState,
        message: nextState === 'running' ? '正在下载…' : '排队中…',
        error: ''
      });
      syncSaveUI(songId);
    }
  }
}

function finishSaveDone(songId, taskId, result, request) {
  const rec = state.saves.get(songId);
  if (!rec || (taskId && rec.taskId !== taskId) || rec.state === 'done' || rec.state === 'error') return;
  updateSaveRecord(songId, { state: 'done', message: '已保存 ✓', error: '', result: result || null });
  syncSaveUI(songId);
  syncLibraryMarkers();
  scheduleLibraryRefresh();
  if (!request.quiet) {
    showToast('已保存 ✓ ' + rec.name + ' 已存入服务器曲库', 'success', 4200);
  }
  notifyWaiters(songId, { ok: true, songId, saved: true });
}

function finishSaveError(songId, taskId, message, request) {
  const rec = state.saves.get(songId);
  if (!rec) return;
  if (taskId && rec.taskId && rec.taskId !== taskId) return;
  if (rec.state === 'done' || rec.state === 'error') return;
  const text = String(message || '保存失败，请稍后重试').trim() || '保存失败，请稍后重试';
  updateSaveRecord(songId, { state: 'error', message: text, error: text });
  syncSaveUI(songId);
  if (!request || !request.quiet) {
    showToast('保存失败：' + text, 'error', 7200);
  }
  notifyWaiters(songId, { ok: false, songId, error: text });
}

function scheduleLibraryRefresh() {
  if (libraryRefreshTimer) clearTimeout(libraryRefreshTimer);
  libraryRefreshTimer = setTimeout(() => {
    libraryRefreshTimer = null;
    refreshLibrary({ silent: true });
  }, 180);
}

/* ============================================================
   Library state, rendering, deletion
   ============================================================ */

function syncHeaderCount() {
  if (!dom || !dom.headerCount) return;
  const st = state.library;
  const pill = dom.storagePill;
  if (!st.loaded) {
    dom.headerCount.textContent = st.error && !st.loading ? '曲库未连接' : '曲库读取中…';
    if (pill) pill.classList.toggle('is-error', !!(st.error && !st.loading));
    return;
  }
  dom.headerCount.textContent = '曲库 ' + formatCount(st.items.length) + ' 首';
  if (pill) pill.classList.remove('is-error');
}

function updateRefreshButton() {
  if (!dom || !dom.libraryRefreshBtn) return;
  const loading = !!state.library.loading;
  dom.libraryRefreshBtn.disabled = loading;
  dom.libraryRefreshBtn.classList.toggle('is-spinning', loading);
  dom.libraryRefreshBtn.setAttribute('aria-busy', String(loading));
  const label = dom.libraryRefreshBtn.querySelector('.btn-text');
  if (label) label.textContent = loading ? '刷新中…' : '刷新曲库';
}

async function refreshLibrary(options = {}) {
  const silent = !!options.silent;
  if (libraryLoading) {
    libraryReloadQueued = true;
    return;
  }
  libraryLoading = true;
  state.library.loading = true;
  const showFullLoading = !state.library.loaded;
  if (showFullLoading) {
    state.library.error = '';
    renderLibrary();
  }
  updateRefreshButton();
  syncHeaderCount();
  try {
    const items = await fetchLibrary();
    applyLibraryItems(items);
    state.library.loaded = true;
    state.library.error = '';
    libraryLastFetchedAt = Date.now();
  } catch (err) {
    const message = err && err.message ? err.message : '曲库加载失败，请稍后重试';
    state.library.error = message;
    if (state.library.loaded || !silent) {
      showToast('曲库加载失败：' + message, 'error', 5600);
    }
  } finally {
    libraryLoading = false;
    state.library.loading = false;
    updateRefreshButton();
    syncHeaderCount();
    renderLibrary();
    syncLibraryMarkers();
    syncAllSaveControls();
    if (libraryReloadQueued) {
      libraryReloadQueued = false;
      setTimeout(() => refreshLibrary({ silent: true }), 120);
    }
  }
}

function applyLibraryItems(items) {
  const sorted = items.slice().sort((a, b) => (b.downloadedTs || 0) - (a.downloadedTs || 0));
  state.library.items = sorted;
  libraryMap = new Map(sorted.map((item) => [item.id, item]));
  for (const [id, rec] of Array.from(state.saves.entries())) {
    if (rec.state === 'done' && !libraryMap.has(id)) {
      state.saves.delete(id);
    }
  }
  syncPlayerQueue();
}

function syncLibraryMarkers() {
  document.querySelectorAll('[data-song-row]').forEach((row) => {
    const id = row.getAttribute('data-song-row') || '';
    const saved = isInLibrary(id);
    row.classList.toggle('is-in-library', saved);
    const chip = row.querySelector('.js-lib-chip');
    if (chip) chip.hidden = !saved;
    const play = row.querySelector('.js-row-play');
    if (play) {
      play.hidden = !saved;
      play.disabled = !saved;
      play.setAttribute('aria-label', saved ? '播放 ' + (row.getAttribute('data-song-name') || '歌曲') : '保存到曲库后可播放');
    }
  });
  document.querySelectorAll('.js-detail-play').forEach((btn) => {
    const saved = isInLibrary(btn.getAttribute('data-song-id') || '');
    btn.hidden = !saved;
    btn.disabled = !saved;
  });
}

function buildLibrarySkeleton() {
  const wrap = el('div', { class: 'skeleton-list', 'aria-hidden': 'true' });
  for (let i = 0; i < 4; i += 1) {
    wrap.appendChild(el('div', { class: 'skeleton-row' },
      el('div', { class: 'skeleton-cover skeleton' }),
      el('div', { class: 'skeleton-lines' },
        el('div', { class: 'skeleton-line is-title skeleton' }),
        el('div', { class: 'skeleton-line is-half skeleton' })
      ),
      el('div', { class: 'skeleton-btn skeleton' })
    ));
  }
  return wrap;
}

function createLibraryRow(item) {
  const row = el('article', {
    class: 'library-row',
    'data-lib-row': item.id,
    'data-song-name': item.name
  });
  const coverWrap = el('div', { class: 'song-cover-wrap' },
    createCover(item.coverUrl, item.name + ' 封面'),
    el('button', {
      class: 'cover-play', type: 'button', 'data-lib-play': item.id,
      'aria-label': '播放 ' + item.name
    }, icon('play'))
  );
  const levelBadge = el('span', {
    class: 'badge badge-level ' + (item.levelClass || ''),
    text: item.levelLabel
  });
  const titleLine = el('div', { class: 'song-title-line' },
    el('h3', { class: 'song-title', text: item.name, title: item.name }),
    levelBadge,
    item.audioExt ? el('span', { class: 'badge badge-ext', text: item.audioExt }) : null
  );
  const main = el('div', { class: 'lib-main' },
    titleLine,
    el('p', { class: 'song-artist', text: item.artists, title: item.artists }),
    el('p', { class: 'lib-album', text: '专辑：' + item.album, title: '专辑：' + item.album })
  );
  const stats = el('div', { class: 'lib-stats' },
    el('span', { class: 'lib-stat', title: '歌曲时长' }, icon('clock'), el('span', { text: '时长 ' + item.duration })),
    el('span', { class: 'lib-stat', title: '音频文件大小' }, icon('disc'), el('span', { text: '大小 ' + item.audioSizeLabel })),
    el('span', { class: 'lib-stat', title: '保存到服务器的时间' }, icon('download'), el('span', { text: '保存于 ' + formatDateTime(item.downloadedAt) }))
  );
  const playBtn = el('button', {
    class: 'btn btn-primary btn-sm js-lib-play', type: 'button', 'data-lib-play': item.id,
    'aria-label': '播放 ' + item.name
  }, icon('play'), el('span', { class: 'btn-text', text: '播放' }));
  const lyricBtn = el('button', {
    class: 'btn btn-ghost btn-sm js-lib-lyric', type: 'button',
    disabled: !item.hasLyric, title: item.hasLyric ? '查看歌词' : '该歌曲暂无歌词'
  }, icon('lyrics'), el('span', { class: 'btn-text', text: '歌词' }));
  const deleteBtn = el('button', {
    class: 'btn btn-danger-ghost btn-sm js-lib-delete', type: 'button', title: '从服务器曲库删除'
  }, icon('trash'), el('span', { class: 'btn-text', text: '删除' }));
  const actions = el('div', { class: 'lib-actions' }, playBtn, lyricBtn, deleteBtn);
  row.append(coverWrap, main, stats, actions);
  return row;
}

function renderLibrary() {
  if (!dom) return;
  updateRefreshButton();
  const st = state.library;

  if (st.loading && !st.loaded) {
    dom.librarySummary.hidden = true;
    dom.librarySummary.replaceChildren();
    dom.libraryContent.replaceChildren(buildLibrarySkeleton());
    return;
  }
  if (!st.loaded) {
    dom.librarySummary.hidden = true;
    dom.librarySummary.replaceChildren();
    if (st.error) {
      const retry = el('button', { class: 'btn btn-ghost', type: 'button' }, icon('refresh'), el('span', { text: '重新加载' }));
      retry.addEventListener('click', () => refreshLibrary());
      dom.libraryContent.replaceChildren(buildStateCard({
        iconName: 'alert',
        title: '曲库加载失败',
        desc: st.error,
        actions: [retry],
        error: true
      }));
    } else {
      dom.libraryContent.replaceChildren(buildLibrarySkeleton());
    }
    return;
  }

  const items = st.items;
  if (!items.length) {
    dom.librarySummary.hidden = true;
    dom.librarySummary.replaceChildren();
    const goSearch = el('button', { class: 'btn btn-primary', type: 'button' }, icon('search'), el('span', { text: '去搜索歌曲' }));
    goSearch.addEventListener('click', () => {
      switchTab('search');
      dom.searchInput.focus();
    });
    const goParse = el('button', { class: 'btn btn-ghost', type: 'button' }, icon('link'), el('span', { text: '去解析单曲 / 歌单' }));
    goParse.addEventListener('click', () => {
      switchTab('song');
      dom.songInput.focus();
    });
    dom.libraryContent.replaceChildren(buildStateCard({
      iconName: 'disc',
      title: '曲库还是空的',
      desc: '搜索一首喜欢的歌，或粘贴链接解析单曲、歌单。保存成功后，音频、歌词与封面会保存在服务器本地磁盘，并出现在这里。',
      actions: [goSearch, goParse]
    }));
    return;
  }

  const totalBytes = items.reduce((sum, it) => sum + (Number.isFinite(it.audioSize) ? it.audioSize : 0), 0);
  const summaryLeft = el('span', null,
    '共 ', el('strong', { text: formatCount(items.length) }), ' 首歌曲 · 占用约 ',
    el('strong', { text: formatFileSize(totalBytes) })
  );
  const summaryRight = el('span', { class: 'summary-note' },
    icon('server'), el('span', { text: '保存在服务器本地曲库' })
  );
  dom.librarySummary.replaceChildren(summaryLeft, summaryRight);
  dom.librarySummary.hidden = false;

  const list = el('div', { class: 'library-list' });
  items.forEach((item) => list.appendChild(createLibraryRow(item)));
  dom.libraryContent.replaceChildren(list);
  syncLibraryPlayingState();
}

async function deleteLibraryItem(item) {
  const id = normalizeId(item && item.id);
  if (!id) return;
  const confirmed = await askConfirm({
    title: '从曲库删除这首歌？',
    message: '将删除服务器本地曲库中的「' + item.name + '」及其音频、歌词与封面文件，此操作无法撤销。',
    confirmText: '确认删除',
    cancelText: '取消'
  });
  if (!confirmed) return;

  try {
    await apiRequest('/api/library/' + encodeURIComponent(id), { method: 'DELETE' });
  } catch (err) {
    showToast('删除失败：' + (err && err.message ? err.message : '请稍后重试'), 'error', 6500);
    return;
  }

  const wasCurrent = state.player.currentId === id;
  if (wasCurrent) stopPlayback();

  const rec = state.saves.get(id);
  if (rec && !isActiveSave(rec)) state.saves.delete(id);
  libraryMap.delete(id);
  state.library.items = state.library.items.filter((it) => it.id !== id);

  syncPlayerQueue();
  renderLibrary();
  syncHeaderCount();
  syncLibraryMarkers();
  syncAllSaveControls();
  syncLibraryPlayingState();

  showToast(wasCurrent ? '已删除并停止播放：' + item.name : '已从曲库删除：' + item.name, 'success', 3600);
  refreshLibrary({ silent: true });
}

/* ============================================================
   Search tab
   ============================================================ */

function setSearchButtonLoading(loading) {
  setSubmitLoading(dom.searchBtn, loading, '搜索中…', '搜索');
}

function renderSearchIdle() {
  const suggestions = el('div', { class: 'suggestions' });
  for (const term of SUGGESTIONS) {
    const chip = el('button', { class: 'chip-btn', type: 'button' }, icon('search'), el('span', { text: term }));
    chip.addEventListener('click', () => {
      if (state.search.loading) return;
      dom.searchInput.value = term;
      runSearch(1);
    });
    suggestions.appendChild(chip);
  }
  dom.searchResults.replaceChildren(buildStateCard({
    iconName: 'search',
    title: '搜索并收藏你喜欢的音乐',
    desc: '输入歌名、歌手或专辑关键词开始搜索。找到歌曲后点击「保存到服务器」，音频、歌词与封面会一起存入服务器本地曲库。',
    extra: suggestions
  }));
}

function renderSearchSkeleton(keyword) {
  dom.searchResults.replaceChildren(buildListSkeleton('正在搜索「' + keyword + '」…', 6));
}

function renderSearchError() {
  const retry = el('button', { class: 'btn btn-ghost', type: 'button' }, icon('refresh'), el('span', { text: '重试搜索' }));
  retry.addEventListener('click', () => runSearch(state.search.page || 1));
  dom.searchResults.replaceChildren(buildStateCard({
    iconName: 'alert',
    title: '搜索失败',
    desc: state.search.error || '搜索失败，请稍后重试',
    actions: [retry],
    error: true
  }));
}

function renderSearchEmpty() {
  const editBtn = el('button', { class: 'btn btn-ghost', type: 'button' }, icon('search'), el('span', { text: '换个关键词' }));
  editBtn.addEventListener('click', () => {
    dom.searchInput.focus();
    dom.searchInput.select();
  });
  dom.searchResults.replaceChildren(buildStateCard({
    iconName: 'music',
    title: '没有找到相关歌曲',
    desc: '没有找到与「' + state.search.keyword + '」匹配的歌曲。试试更简短的关键词、检查是否有错别字，或切换音质后重试。',
    actions: [editBtn]
  }));
}

function createSongRow(song) {
  const id = normalizeId(song.id);
  const row = el('article', {
    class: 'song-row',
    'data-song-row': id || '',
    'data-song-name': song.name
  });
  const coverWrap = el('div', { class: 'song-cover-wrap' },
    createCover(song.cover, song.name + ' 封面')
  );
  if (id) {
    coverWrap.appendChild(el('button', {
      class: 'cover-play js-row-play', type: 'button', 'data-lib-play': id,
      hidden: true, 'aria-label': '播放 ' + song.name
    }, icon('play')));
  }
  const chip = el('span', { class: 'lib-chip js-lib-chip', hidden: true, text: '已入库' });
  const titleLine = el('div', { class: 'song-title-line' },
    el('h3', { class: 'song-title', text: song.name, title: song.name }),
    chip
  );
  const main = el('div', { class: 'song-main' },
    titleLine,
    el('p', { class: 'song-artist', text: song.artists, title: song.artists }),
    el('p', { class: 'song-sub-mobile', text: '专辑：' + song.album + ' · ' + song.duration })
  );
  const album = el('div', { class: 'song-album', text: song.album, title: '专辑：' + song.album });
  const duration = el('div', { class: 'song-duration', text: song.duration });
  const actions = el('div', { class: 'song-actions' }, createSaveControl(song));
  row.append(coverWrap, main, album, duration, actions);
  return row;
}

function buildSearchResultBar() {
  const st = state.search;
  const left = el('div', { class: 'result-bar-main' },
    el('span', null, '共 ', el('strong', { text: formatCount(st.total) }), ' 首歌曲 · 第 ', el('strong', { text: String(st.page) }), ' / ', el('strong', { text: String(st.totalPages) }), ' 页')
  );
  const right = el('span', { class: 'result-bar-note' },
    icon('spark'),
    el('span', { 'data-level-note': '', text: '当前音质：' + LEVELS[state.level] })
  );
  return el('div', { class: 'result-bar' }, left, right);
}

function renderSearchResults() {
  if (!dom) return;
  const st = state.search;
  if (st.loading) {
    renderSearchSkeleton(st.keyword);
    return;
  }
  if (st.error) {
    renderSearchError();
    return;
  }
  if (!st.searched) {
    renderSearchIdle();
    return;
  }
  if (!st.items.length) {
    renderSearchEmpty();
    return;
  }
  const frag = document.createDocumentFragment();
  frag.appendChild(buildSearchResultBar());
  const list = el('div', { class: 'song-list' });
  st.items.forEach((song) => list.appendChild(createSongRow(song)));
  frag.appendChild(list);
  if (st.totalPages > 1) {
    frag.appendChild(buildPagination(st.page, st.totalPages, (page) => goSearchPage(page), '搜索结果分页'));
  }
  dom.searchResults.replaceChildren(frag);
  syncLibraryMarkers();
}

async function runSearch(page = 1) {
  const st = state.search;
  if (st.loading) return;
  const keyword = dom.searchInput.value.trim();
  if (!keyword) {
    showToast('请输入搜索关键词', 'error');
    dom.searchInput.focus();
    return;
  }
  if (keyword.length > 100) {
    showToast('搜索关键词过长（最多 100 个字符）', 'error');
    return;
  }
  const requestedPage = Math.max(1, Math.floor(Number(page) || 1));
  st.keyword = keyword;
  st.page = requestedPage;
  st.error = '';
  st.searched = true;
  st.loading = true;
  setSearchButtonLoading(true);
  renderSearchSkeleton(keyword);

  const url = '/api/search?keyword=' + encodeURIComponent(keyword) +
    '&page=' + encodeURIComponent(requestedPage) +
    '&size=' + st.size +
    '&level=' + encodeURIComponent(state.level);

  let ok = false;
  try {
    const data = await apiGetData(url);
    const parsed = parseSearchResult(data);
    st.items = parsed.songs;
    st.total = Math.max(parsed.total, parsed.songs.length);
    st.totalPages = Math.max(1, Math.ceil(st.total / st.size));
    if (parsed.songs.length && requestedPage > st.totalPages) st.totalPages = requestedPage;
    st.error = '';
    ok = true;
  } catch (err) {
    st.error = err && err.message ? err.message : '搜索失败，请稍后重试';
    st.items = [];
    st.total = 0;
    st.totalPages = 1;
  } finally {
    st.loading = false;
    setSearchButtonLoading(false);
  }
  renderSearchResults();
  if (!ok) showToast(st.error, 'error', 6200);
}

function goSearchPage(page) {
  if (state.search.loading) return;
  if (page < 1 || page > state.search.totalPages) return;
  if (page === state.search.page) return;
  runSearch(page);
  if (dom.searchResults.scrollIntoView) {
    dom.searchResults.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

/* ============================================================
   Single song tab
   ============================================================ */

function buildDetailMetaItem(label, value, isQuality) {
  const dd = el('dd', { text: value, title: value });
  if (isQuality) dd.setAttribute('data-level-label', '');
  return el('div', { class: 'detail-meta-item' + (isQuality ? ' is-quality' : '') },
    el('dt', { text: label }),
    dd
  );
}

function renderSongIdle() {
  if (!dom) return;
  dom.songResult.replaceChildren(buildStateCard({
    iconName: 'link',
    title: '粘贴歌曲链接或输入歌曲 ID',
    desc: '支持网易云歌曲链接、App 分享文本或纯数字歌曲 ID。解析成功后，即可将音频、歌词与封面一并保存到服务器曲库。',
    compact: true
  }));
}

function renderSongResult(song) {
  const id = normalizeId(song.id);
  const playBtn = el('button', {
    class: 'btn btn-ghost js-detail-play',
    type: 'button',
    'data-lib-play': id || '',
    'data-song-id': id || '',
    hidden: true
  }, icon('play'), el('span', { class: 'btn-text', text: '在曲库中播放' }));
  const card = el('section', { class: 'detail-card' },
    el('div', { class: 'detail-cover' }, createCover(song.cover, song.name + ' 封面')),
    el('div', { class: 'detail-body' },
      el('span', { class: 'detail-eyebrow' }, icon('link'), el('span', { text: '单曲解析' })),
      el('h2', { class: 'detail-title', text: song.name }),
      el('p', { class: 'detail-artist', text: song.artists }),
      el('dl', { class: 'detail-meta-grid' },
        buildDetailMetaItem('歌手', song.artists, false),
        buildDetailMetaItem('专辑', song.album, false),
        buildDetailMetaItem('时长', song.duration, false),
        buildDetailMetaItem('解析音质', LEVELS[state.level], true)
      ),
      el('div', { class: 'detail-actions' },
        createSaveControl(song, { left: true }),
        playBtn
      )
    )
  );
  dom.songResult.replaceChildren(card);
  syncLibraryMarkers();
  syncLibraryPlayingState();
}

async function runSongParse() {
  const st = state.song;
  if (st.loading) return;
  const rawInput = dom.songInput.value.trim();
  if (!rawInput) {
    showToast('请输入歌曲 ID、歌曲链接或分享文本', 'error');
    dom.songInput.focus();
    return;
  }
  const id = normalizeId(extractId(rawInput)) || extractId(rawInput);
  if (!normalizeId(id)) {
    const message = '无法从输入中识别有效的歌曲 ID，请输入纯数字歌曲 ID 或包含 id 的歌曲链接';
    showStatus(dom.songStatus, message, 'error');
    showToast(message, 'error', 5200);
    return;
  }

  st.loading = true;
  st.error = '';
  setSubmitLoading(dom.songBtn, true, '解析中…', '解析歌曲');
  showStatus(dom.songStatus, '正在解析歌曲 ' + id + '（' + LEVELS[state.level] + '），请稍候…', 'loading');
  dom.songResult.replaceChildren(buildDetailSkeleton());

  const url = '/api/song?id=' + encodeURIComponent(id) + '&level=' + encodeURIComponent(state.level);
  let song = null;
  let errorMessage = '';
  try {
    const data = await apiGetData(url);
    let rawSong = data;
    if (rawSong && typeof rawSong === 'object' && rawSong.song && typeof rawSong.song === 'object' &&
      rawSong.id === undefined && rawSong.name === undefined) {
      rawSong = rawSong.song;
    }
    song = normalizeSong(rawSong, id);
    if (!song) throw new ApiError('未获取到歌曲信息，请稍后重试', 502, 502);
    if (!song.id) song.id = id;
  } catch (err) {
    errorMessage = err && err.message ? err.message : '歌曲解析失败，请稍后重试';
  } finally {
    st.loading = false;
    setSubmitLoading(dom.songBtn, false, '解析中…', '解析歌曲');
  }

  if (song) {
    st.data = song;
    st.error = '';
    hideStatus(dom.songStatus);
    renderSongResult(song);
  } else {
    st.data = null;
    st.error = errorMessage;
    hideStatus(dom.songStatus);
    const retry = el('button', { class: 'btn btn-ghost', type: 'button' }, icon('refresh'), el('span', { text: '重新解析' }));
    retry.addEventListener('click', () => runSongParse());
    dom.songResult.replaceChildren(buildStateCard({
      iconName: 'alert',
      title: '歌曲解析失败',
      desc: errorMessage,
      actions: [retry],
      error: true
    }));
    showToast(errorMessage, 'error', 6800);
  }
}

/* ============================================================
   Playlist tab
   ============================================================ */

function renderPlaylistIdle() {
  if (!dom) return;
  dom.playlistResult.replaceChildren(buildStateCard({
    iconName: 'list',
    title: '解析整张歌单，批量收藏',
    desc: '粘贴网易云歌单链接或歌单 ID，解析后可查看完整曲目，并按页批量保存到服务器本地曲库。',
    compact: true
  }));
}

function getPlaylistPageSongs() {
  const pl = state.playlist.data;
  if (!pl) return [];
  const start = (state.playlist.page - 1) * state.playlist.size;
  return pl.tracks.slice(start, start + state.playlist.size);
}

function syncBatchButtons() {
  if (!dom) return;
  const running = !!state.playlist.batch.running;
  document.querySelectorAll('.js-batch-save-btn').forEach((btn) => {
    btn.disabled = running;
    btn.classList.toggle('is-busy', running);
    btn.setAttribute('aria-busy', String(running));
    const label = btn.querySelector('.btn-text');
    if (label) label.textContent = running ? '正在批量保存…' : '保存本页全部到服务器';
    const use = btn.querySelector('use');
    if (use) setIcon(use, 'download');
  });
}

function syncBatchPanel(panel) {
  const b = state.playlist.batch;
  if (!panel) return;
  if (!b.visible) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const titleEl = panel.querySelector('.js-batch-title');
  const pctEl = panel.querySelector('.js-batch-pct');
  const fillEl = panel.querySelector('.js-batch-fill');
  const statsEl = panel.querySelector('.js-batch-stats');
  const failEl = panel.querySelector('.js-batch-failures');
  if (!titleEl || !pctEl || !fillEl || !statsEl || !failEl) return;

  const pct = b.total > 0
    ? Math.round((b.processed / b.total) * 100)
    : (b.running ? 0 : 100);
  if (b.running) {
    titleEl.textContent = '正在保存本页歌曲…';
    pctEl.textContent = b.total > 0 ? b.processed + ' / ' + b.total + ' · ' + pct + '%' : '准备中…';
  } else if (b.total > 0) {
    titleEl.textContent = '本页保存完成';
    pctEl.textContent = '已完成 ' + b.processed + ' / ' + b.total + ' · 100%';
  } else {
    titleEl.textContent = '本页无需保存';
    pctEl.textContent = '0 / 0';
  }
  fillEl.style.width = pct + '%';

  const stats = [];
  if (b.note) {
    stats.push(el('span', { class: 'is-note', text: b.note }));
  } else {
    stats.push(el('span', { class: 'is-ok', text: '成功 ' + b.succeeded + ' 首' }));
    if (b.failed > 0) stats.push(el('span', { class: 'is-bad', text: '失败 ' + b.failed + ' 首' }));
    if (b.skipped > 0) stats.push(el('span', { class: 'is-skip', text: '跳过 ' + b.skipped + ' 首（已入库 / 保存中）' }));
    if (b.running && b.total > 0) {
      stats.push(el('span', { text: '剩余 ' + Math.max(0, b.total - b.processed) + ' 首' }));
    }
  }
  statsEl.replaceChildren(...stats);

  const failures = b.failures.map((failure) =>
    el('div', { class: 'batch-failure' },
      el('strong', { text: failure.name || '未知歌曲' }),
      el('span', { text: '：' + (failure.error || '保存失败') })
    )
  );
  failEl.replaceChildren(...failures);
}

function syncBatchPanels() {
  if (!dom) return;
  document.querySelectorAll('.js-batch-panel').forEach((panel) => syncBatchPanel(panel));
}

function createBatchPanel() {
  const panel = el('div', { class: 'batch-panel js-batch-panel', hidden: true, role: 'status' },
    el('div', { class: 'batch-top' },
      el('div', { class: 'batch-title' }, icon('download'), el('span', { class: 'js-batch-title' })),
      el('span', { class: 'batch-pct js-batch-pct' })
    ),
    el('div', { class: 'batch-progress' }, el('span', { class: 'batch-progress-fill js-batch-fill' })),
    el('div', { class: 'batch-stats js-batch-stats' }),
    el('div', { class: 'batch-failures js-batch-failures' })
  );
  syncBatchPanel(panel);
  return panel;
}

function createPlaylistBatchButton() {
  const btn = el('button', { class: 'btn btn-primary btn-sm js-batch-save-btn', type: 'button' },
    icon('download'),
    el('span', { class: 'btn-text', text: '保存本页全部到服务器' })
  );
  btn.addEventListener('click', () => startBatchSave());
  return btn;
}

function renderPlaylistResult() {
  if (!dom) return;
  const st = state.playlist;
  const pl = st.data;
  if (!pl) {
    renderPlaylistIdle();
    return;
  }
  const tracks = pl.tracks;
  const totalPages = Math.max(1, Math.ceil(tracks.length / st.size));
  if (st.page > totalPages) st.page = totalPages;
  if (st.page < 1) st.page = 1;
  const pageSongs = getPlaylistPageSongs();

  const hero = el('div', { class: 'playlist-hero' },
    el('div', { class: 'playlist-cover' }, createCover(pl.cover, pl.name + ' 封面')),
    el('div', { class: 'playlist-info' },
      el('span', { class: 'playlist-kicker' }, icon('list'), el('span', { text: 'PLAYLIST' })),
      el('h3', { class: 'playlist-name', text: pl.name }),
      el('div', { class: 'playlist-meta' },
        el('span', { class: 'playlist-meta-item' }, icon('music'), el('span', { text: '创建者：' + pl.creator })),
        el('span', { class: 'playlist-meta-item' }, icon('disc'), el('span', { text: formatCount(pl.trackCount) + ' 首歌曲' })),
        el('span', { class: 'playlist-meta-item' }, icon('spark'),
          el('span', null, '解析音质：', el('span', { 'data-level-label': '', text: LEVELS[state.level] }))
        )
      ),
      pl.description ? el('p', { class: 'playlist-desc', text: pl.description, title: pl.description }) : null
    )
  );

  const toolbar = el('div', { class: 'playlist-toolbar' },
    el('div', { class: 'playlist-toolbar-note' },
      '共 ', el('strong', { text: formatCount(tracks.length) }), ' 首 · 第 ',
      el('strong', { text: String(st.page) }), ' / ', el('strong', { text: String(totalPages) }),
      ' 页 · 每页 ' + st.size + ' 首'
    ),
    createPlaylistBatchButton()
  );

  const list = el('div', { class: 'song-list playlist-tracks' });
  if (pageSongs.length) {
    pageSongs.forEach((song) => list.appendChild(createSongRow(song)));
  } else {
    list.appendChild(buildStateCard({
      iconName: 'music',
      title: '这个歌单还没有可显示的歌曲',
      desc: '歌单可能为空，或曲目列表暂时无法获取。可以尝试重新解析歌单。',
      compact: true
    }));
  }

  const children = [hero, toolbar, createBatchPanel(), list];
  if (totalPages > 1) {
    children.push(buildPagination(st.page, totalPages, (page) => goPlaylistPage(page), '歌单曲目分页'));
  }
  dom.playlistResult.replaceChildren(el('div', { class: 'playlist-wrap' }, children));
  syncBatchButtons();
  syncBatchPanels();
  syncLibraryMarkers();
}

function goPlaylistPage(page) {
  const st = state.playlist;
  if (st.loading || !st.data || st.batch.running) {
    if (st.batch.running) showToast('批量保存进行中，请等待本页任务完成后再翻页', 'info', 3200);
    return;
  }
  const totalPages = Math.max(1, Math.ceil(st.data.tracks.length / st.size));
  if (page < 1 || page > totalPages || page === st.page) return;
  st.page = page;
  st.batch = createBatchState();
  renderPlaylistResult();
  if (dom.playlistResult.scrollIntoView) {
    dom.playlistResult.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

async function runPlaylistParse() {
  const st = state.playlist;
  if (st.loading) return;
  if (st.batch.running) {
    showToast('批量保存正在进行中，请等待本页任务完成后再解析新歌单', 'info', 3600);
    return;
  }
  const rawInput = dom.playlistInput.value.trim();
  if (!rawInput) {
    showToast('请输入歌单 ID 或歌单链接', 'error');
    dom.playlistInput.focus();
    return;
  }
  const rawId = extractId(rawInput);
  const id = normalizeId(rawId);
  if (!id) {
    const message = '无法从输入中识别有效的歌单 ID，请输入纯数字歌单 ID 或包含 id 的歌单链接';
    showStatus(dom.playlistStatus, message, 'error');
    showToast(message, 'error', 5200);
    return;
  }

  st.loading = true;
  st.error = '';
  setSubmitLoading(dom.playlistBtn, true, '解析中…', '解析歌单');
  showStatus(dom.playlistStatus, '正在解析歌单 ' + id + '（' + LEVELS[state.level] + '），曲目较多时耗时更长，请稍候…', 'loading');
  dom.playlistResult.replaceChildren(buildListSkeleton('正在解析歌单，请稍候…', 6));

  const url = '/api/playlist?id=' + encodeURIComponent(id) + '&level=' + encodeURIComponent(state.level);
  let playlist = null;
  let errorMessage = '';
  try {
    const data = await apiGetData(url);
    playlist = normalizePlaylist(data);
    if (!playlist) throw new ApiError('未获取到歌单信息，请稍后重试', 502, 502);
  } catch (err) {
    errorMessage = err && err.message ? err.message : '歌单解析失败，请稍后重试';
  } finally {
    st.loading = false;
    setSubmitLoading(dom.playlistBtn, false, '解析中…', '解析歌单');
  }

  if (playlist) {
    st.data = playlist;
    st.page = 1;
    st.error = '';
    st.batch = createBatchState();
    hideStatus(dom.playlistStatus);
    renderPlaylistResult();
  } else {
    st.data = null;
    st.error = errorMessage;
    st.batch = createBatchState();
    hideStatus(dom.playlistStatus);
    const retry = el('button', { class: 'btn btn-ghost', type: 'button' }, icon('refresh'), el('span', { text: '重新解析' }));
    retry.addEventListener('click', () => runPlaylistParse());
    dom.playlistResult.replaceChildren(buildStateCard({
      iconName: 'alert',
      title: '歌单解析失败',
      desc: errorMessage,
      actions: [retry],
      error: true
    }));
    showToast(errorMessage, 'error', 6800);
  }
}

function startBatchSave() {
  const st = state.playlist;
  const pl = st.data;
  if (!pl || st.batch.running) return;
  const pageSongs = getPlaylistPageSongs();
  const candidates = [];
  let skipped = 0;

  for (const song of pageSongs) {
    const id = normalizeId(song && song.id);
    if (!id) {
      skipped += 1;
      continue;
    }
    const rec = state.saves.get(id);
    if (isInLibrary(id) || isActiveSave(rec)) {
      skipped += 1;
      continue;
    }
    candidates.push(song);
  }

  const batch = createBatchState();
  batch.visible = true;
  batch.skipped = skipped;
  batch.total = candidates.length;
  batch.running = candidates.length > 0;
  batch.done = candidates.length === 0;
  batch.startedAt = Date.now();

  if (!candidates.length) {
    batch.note = pageSongs.length
      ? '本页歌曲均已入库或正在保存中，无需重复操作。'
      : '本页没有歌曲。';
    batch.finishedAt = Date.now();
    st.batch = batch;
    syncBatchPanels();
    syncBatchButtons();
    showToast(batch.note, 'info', 3200);
    return;
  }

  st.batch = batch;
  syncBatchPanels();
  syncBatchButtons();
  showToast('开始保存本页 ' + candidates.length + ' 首歌曲' + (skipped ? '，跳过 ' + skipped + ' 首' : ''), 'info', 3200);
  runBatch(batch, candidates).catch((err) => {
    console.error('[batch] unexpected error:', err);
    batch.running = false;
    batch.done = true;
    batch.finishedAt = Date.now();
    batch.note = '批量保存遇到异常，请稍后重试。';
    syncBatchPanels();
    syncBatchButtons();
    showToast('批量保存异常中断，请稍后重试', 'error', 6200);
  });
}

async function runBatch(batch, songs) {
  let cursor = 0;

  async function worker() {
    while (cursor < songs.length) {
      const song = songs[cursor];
      cursor += 1;
      let outcome;
      try {
        outcome = await saveSong(song, { quiet: true });
      } catch (err) {
        outcome = { ok: false, error: err && err.message ? err.message : '保存失败，请稍后重试' };
      }
      if (outcome && outcome.ok) {
        if (outcome.skipped) batch.skipped += 1;
        else batch.succeeded += 1;
      } else {
        batch.failed += 1;
        batch.failures.push({
          id: normalizeId(song && song.id) || '',
          name: (song && song.name) || '未知歌曲',
          error: (outcome && outcome.error) || '保存失败，请稍后重试'
        });
      }
      batch.processed = Math.min(batch.total, batch.processed + 1);
      if (state.playlist.batch === batch) {
        syncBatchPanels();
        syncBatchButtons();
      }
    }
  }

  const workerCount = Math.min(BATCH_CONCURRENCY, songs.length);
  const workers = [];
  for (let i = 0; i < workerCount; i += 1) workers.push(worker());
  await Promise.all(workers);

  batch.running = false;
  batch.done = true;
  batch.finishedAt = Date.now();
  if (state.playlist.batch === batch) {
    syncBatchPanels();
    syncBatchButtons();
  }
  const parts = ['成功 ' + batch.succeeded + ' 首'];
  if (batch.failed) parts.push('失败 ' + batch.failed + ' 首');
  if (batch.skipped) parts.push('跳过 ' + batch.skipped + ' 首');
  showToast('本页批量保存完成：' + parts.join('，'), batch.failed ? 'warning' : 'success', 6800);
  scheduleLibraryRefresh();
}

/* ============================================================
   Mini player
   ============================================================ */

function currentPlayerItem() {
  const p = state.player;
  if (!p.currentId) return null;
  return libraryMap.get(p.currentId) || p.queue[p.currentIndex] || null;
}

function setRangeFill(input, percent) {
  if (!input) return;
  input.style.setProperty('--fill', clamp(percent, 0, 100) + '%');
}

function updatePlayerTrack() {
  if (!dom) return;
  const p = state.player;
  const item = currentPlayerItem();
  if (!p.currentId || !item) {
    dom.playerTitle.textContent = '尚未播放';
    dom.playerTitle.removeAttribute('title');
    dom.playerArtist.textContent = '从曲库中选择一首歌开始播放';
    dom.playerArtist.removeAttribute('title');
    dom.playerCover.classList.add('is-broken');
    dom.playerCover.removeAttribute('src');
    document.title = APP_TITLE;
    updatePlayerControls();
    updateProgressUI();
    return;
  }
  dom.playerTitle.textContent = item.name;
  dom.playerTitle.title = item.name;
  dom.playerArtist.textContent = item.artists;
  dom.playerArtist.title = item.artists;
  const coverSrc = item.coverUrl || '';
  if (!coverSrc) {
    dom.playerCover.classList.add('is-broken');
    dom.playerCover.removeAttribute('src');
  } else if (dom.playerCover.getAttribute('src') !== coverSrc) {
    dom.playerCover.classList.add('is-broken');
    dom.playerCover.src = coverSrc;
  }
  document.title = item.name + ' · 云音乐曲库';
  updatePlayerControls();
  updateProgressUI();
}

function updatePlayerControls() {
  if (!dom) return;
  const p = state.player;
  const hasTrack = !!p.currentId;
  const hasQueue = p.queue.length > 0;
  dom.playerToggle.disabled = !hasTrack;
  dom.playerPrev.disabled = !hasQueue;
  dom.playerNext.disabled = !hasQueue;
  dom.playerSeek.disabled = !(hasTrack && p.duration > 0);
  setIcon(dom.playerToggleUse, p.playing ? 'pause' : 'play');
  dom.playerToggle.setAttribute('aria-label', p.playing ? '暂停' : '播放');
  dom.playerToggle.title = p.playing ? '暂停' : '播放';
  dom.player.classList.toggle('is-playing', p.playing);
  dom.player.classList.toggle('is-loading', p.loading);
}

function updateProgressUI() {
  if (!dom) return;
  const p = state.player;
  const duration = Number.isFinite(p.duration) && p.duration > 0 ? p.duration : 0;
  let shown = Number.isFinite(p.currentTime) && p.currentTime > 0 ? p.currentTime : 0;
  if (p.seeking && Number.isFinite(p.seekPreview)) shown = p.seekPreview;
  if (!duration) shown = 0;
  shown = clamp(shown, 0, duration || Infinity);
  dom.playerCurrent.textContent = formatClock(shown);
  dom.playerDuration.textContent = formatClock(duration);
  const ratio = duration > 0 ? clamp(shown / duration, 0, 1) : 0;
  if (!p.seeking) dom.playerSeek.value = String(Math.round(ratio * 1000));
  dom.playerSeek.disabled = !(p.currentId && duration > 0);
  setRangeFill(dom.playerSeek, ratio * 100);
}

function updateVolumeUI() {
  if (!dom) return;
  const p = state.player;
  const shown = p.muted ? 0 : clamp(p.volume, 0, 1);
  dom.playerVolume.value = String(shown);
  setRangeFill(dom.playerVolume, shown * 100);
  const silent = p.muted || p.volume <= 0.001;
  setIcon(dom.playerMuteUse, silent ? 'mute' : 'volume');
  dom.playerMute.setAttribute('aria-label', p.muted ? '取消静音' : '静音');
  dom.playerMute.title = p.muted ? '取消静音' : '静音';
}

function syncLibraryPlayingState() {
  if (!dom) return;
  const p = state.player;
  document.querySelectorAll('.library-row').forEach((row) => {
    const id = row.getAttribute('data-lib-row') || '';
    const isCurrent = !!id && p.currentId === id;
    const isPlaying = isCurrent && p.playing;
    row.classList.toggle('is-playing', isCurrent);
    row.querySelectorAll('[data-lib-play]').forEach((btn) => {
      const use = btn.querySelector('use');
      if (use) setIcon(use, isPlaying ? 'pause' : 'play');
      const label = btn.querySelector('.btn-text');
      if (label) label.textContent = isPlaying ? '暂停' : '播放';
      if (btn.classList.contains('btn')) {
        btn.classList.toggle('is-active-play', isPlaying);
        btn.title = isPlaying ? '暂停' : '播放';
      }
      btn.setAttribute('aria-label', (isPlaying ? '暂停 ' : '播放 ') + (row.getAttribute('data-song-name') || '歌曲'));
    });
  });
  document.querySelectorAll('.js-detail-play').forEach((btn) => {
    const id = btn.getAttribute('data-song-id') || '';
    const isCurrent = !!id && p.currentId === id;
    const isPlaying = isCurrent && p.playing;
    const use = btn.querySelector('use');
    if (use) setIcon(use, isPlaying ? 'pause' : 'play');
    const label = btn.querySelector('.btn-text');
    if (label) label.textContent = isPlaying ? '暂停播放' : (isCurrent ? '继续播放' : '在曲库中播放');
  });
}

function syncPlayerQueue() {
  const p = state.player;
  const items = state.library.items;
  p.queue = items.slice();
  if (!p.currentId) {
    p.currentIndex = -1;
    updatePlayerControls();
    return;
  }
  const idx = items.findIndex((item) => item.id === p.currentId);
  if (idx === -1) {
    stopPlayback();
    return;
  }
  p.currentIndex = idx;
  updatePlayerTrack();
  syncLibraryPlayingState();
}

function stopProgressTicker() {
  if (progressTicker) {
    clearInterval(progressTicker);
    progressTicker = null;
  }
}

function startProgressTicker() {
  if (progressTicker) return;
  progressTicker = setInterval(() => {
    const p = state.player;
    if (!p.currentId || p.seeking || dom.audio.paused) return;
    const t = Number(dom.audio.currentTime);
    const d = Number(dom.audio.duration);
    if (Number.isFinite(d) && d > 0 && d !== p.duration) p.duration = d;
    if (Number.isFinite(t) && t >= 0) {
      p.currentTime = t;
      updateProgressUI();
    }
  }, 250);
}

function stopPlayback() {
  const p = state.player;
  stopProgressTicker();
  p.currentId = '';
  p.currentIndex = -1;
  p.playing = false;
  p.loading = false;
  p.currentTime = 0;
  p.duration = 0;
  p.seeking = false;
  p.seekPreview = null;
  lastAudioErrorKey = '';
  try {
    dom.audio.pause();
  } catch (err) {
    /* ignore */
  }
  try {
    dom.audio.removeAttribute('src');
    dom.audio.load();
  } catch (err) {
    /* ignore */
  }
  updatePlayerTrack();
  updatePlayerControls();
  updateProgressUI();
  syncLibraryPlayingState();
}

function playById(id) {
  const sid = normalizeId(id);
  if (!sid) return;
  const item = libraryMap.get(sid);
  if (!item) {
    showToast('该歌曲尚未保存到曲库，请先保存到服务器', 'info', 3000);
    return;
  }
  const p = state.player;
  if (p.currentId === sid) {
    togglePlayback();
    return;
  }

  const list = state.library.items.length ? state.library.items.slice() : [item];
  let idx = list.findIndex((entry) => entry.id === sid);
  if (idx < 0) {
    list.unshift(item);
    idx = 0;
  }
  p.queue = list;
  p.currentIndex = idx;
  p.currentId = sid;
  p.playing = false;
  p.loading = true;
  p.currentTime = 0;
  p.duration = 0;
  p.seeking = false;
  p.seekPreview = null;
  lastAudioErrorKey = '';
  stopProgressTicker();

  updatePlayerTrack();
  updatePlayerControls();
  updateProgressUI();
  syncLibraryPlayingState();

  try {
    dom.audio.src = item.audioUrl;
    dom.audio.load();
  } catch (err) {
    p.loading = false;
    p.playing = false;
    updatePlayerControls();
    showToast('无法加载音频地址，请稍后重试', 'error', 5200);
    return;
  }

  let playPromise = null;
  try {
    playPromise = dom.audio.play();
  } catch (err) {
    playPromise = null;
    p.loading = false;
    p.playing = false;
    updatePlayerControls();
    showToast('音频播放失败，请稍后重试', 'error', 5200);
    return;
  }
  if (playPromise && typeof playPromise.catch === 'function') {
    playPromise.catch((err) => {
      if (err && err.name === 'AbortError') return;
      if (p.currentId !== sid) return;
      p.loading = false;
      p.playing = false;
      updatePlayerControls();
      syncLibraryPlayingState();
      showToast(
        err && err.name === 'NotAllowedError'
          ? '浏览器阻止了自动播放，请点击播放按钮重试'
          : '音频播放失败，请检查文件是否存在或格式是否受支持',
        'error',
        6000
      );
    });
  }
}

function togglePlayback() {
  const p = state.player;
  if (!p.currentId) {
    if (p.queue.length) playById(p.queue[0].id);
    else showToast('曲库为空，请先保存歌曲到服务器', 'info', 3000);
    return;
  }
  if (dom.audio.paused || dom.audio.ended) {
    if (dom.audio.ended || (p.duration > 0 && p.currentTime >= p.duration - 0.05)) {
      try {
        dom.audio.currentTime = 0;
      } catch (err) {
        /* ignore */
      }
      p.currentTime = 0;
      updateProgressUI();
    }
    let playPromise = null;
    try {
      playPromise = dom.audio.play();
    } catch (err) {
      showToast('无法播放该歌曲，请稍后重试', 'error', 5000);
      return;
    }
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch((err) => {
        if (err && err.name === 'AbortError') return;
        p.playing = false;
        p.loading = false;
        updatePlayerControls();
        syncLibraryPlayingState();
        showToast(
          err && err.name === 'NotAllowedError'
            ? '浏览器阻止了自动播放，请点击播放按钮重试'
            : '无法播放该歌曲，请稍后重试',
          'error',
          5200
        );
      });
    }
  } else {
    dom.audio.pause();
  }
}

function restartCurrentFromStart() {
  const p = state.player;
  if (!p.currentId) return;
  p.currentTime = 0;
  p.seeking = false;
  p.seekPreview = null;
  try {
    dom.audio.currentTime = 0;
  } catch (err) {
    /* ignore */
  }
  updateProgressUI();
  if (dom.audio.paused || dom.audio.ended) {
    let playPromise = null;
    try {
      playPromise = dom.audio.play();
    } catch (err) {
      playPromise = null;
    }
    if (playPromise && typeof playPromise.catch === 'function') playPromise.catch(() => {});
  }
}

function stepTrack(delta, auto) {
  const p = state.player;
  const n = p.queue.length;
  if (!n) {
    if (!auto) showToast('曲库中还没有可播放的歌曲', 'info', 2600);
    return;
  }
  if (!p.currentId || p.currentIndex < 0) {
    const start = delta < 0 ? n - 1 : 0;
    const target = p.queue[start];
    if (target) playById(target.id);
    return;
  }
  let next = p.currentIndex + delta;
  if (next < 0) next = n - 1;
  if (next >= n) {
    if (auto) {
      try {
        dom.audio.pause();
      } catch (err) {
        /* ignore */
      }
      p.playing = false;
      p.loading = false;
      p.currentTime = p.duration;
      updatePlayerControls();
      updateProgressUI();
      syncLibraryPlayingState();
      return;
    }
    next = 0;
  }
  const target = p.queue[next];
  if (!target) return;
  if (target.id === p.currentId) {
    restartCurrentFromStart();
    return;
  }
  playById(target.id);
}

function commitSeek() {
  const p = state.player;
  if (!p.seeking) return;
  const ratio = clamp(Number(dom.playerSeek.value) / 1000, 0, 1);
  const target = p.duration > 0 ? ratio * p.duration : 0;
  p.seeking = false;
  p.seekPreview = null;
  p.currentTime = target;
  if (p.currentId && Number.isFinite(target)) {
    try {
      dom.audio.currentTime = target;
    } catch (err) {
      /* ignore */
    }
  }
  updateProgressUI();
}

function toggleMute() {
  const p = state.player;
  if (p.muted) {
    p.muted = false;
    dom.audio.muted = false;
  } else if (p.volume <= 0.001) {
    p.volume = 0.6;
    dom.audio.volume = p.volume;
    p.muted = false;
    dom.audio.muted = false;
    writePref(STORAGE_KEYS.volume, String(p.volume));
  } else {
    p.muted = true;
    dom.audio.muted = true;
  }
  updateVolumeUI();
}

function setupPlayer() {
  const p = state.player;
  const savedVol = Number(readPref(STORAGE_KEYS.volume));
  p.volume = Number.isFinite(savedVol) && savedVol >= 0 && savedVol <= 1 ? savedVol : 0.8;
  p.muted = false;
  dom.audio.volume = p.volume;
  dom.audio.muted = false;
  updateVolumeUI();

  dom.playerCover.addEventListener('load', () => {
    dom.playerCover.classList.remove('is-broken');
  });
  dom.playerCover.addEventListener('error', () => {
    if (dom.playerCover.getAttribute('src')) dom.playerCover.classList.add('is-broken');
  });

  dom.playerToggle.addEventListener('click', togglePlayback);
  dom.playerPrev.addEventListener('click', () => stepTrack(-1, false));
  dom.playerNext.addEventListener('click', () => stepTrack(1, false));
  dom.playerMute.addEventListener('click', toggleMute);

  dom.playerVolume.addEventListener('input', () => {
    const value = clamp(Number(dom.playerVolume.value), 0, 1);
    p.volume = value;
    p.muted = false;
    dom.audio.muted = false;
    dom.audio.volume = value;
    updateVolumeUI();
    writePref(STORAGE_KEYS.volume, String(value));
  });

  dom.playerSeek.addEventListener('pointerdown', () => {
    if (!dom.playerSeek.disabled) p.seeking = true;
  });
  dom.playerSeek.addEventListener('input', () => {
    if (!p.currentId || !(p.duration > 0)) return;
    p.seeking = true;
    const ratio = clamp(Number(dom.playerSeek.value) / 1000, 0, 1);
    p.seekPreview = ratio * p.duration;
    updateProgressUI();
  });
  dom.playerSeek.addEventListener('change', commitSeek);
  window.addEventListener('pointerup', () => {
    if (p.seeking) commitSeek();
  });
  window.addEventListener('pointercancel', () => {
    if (p.seeking) commitSeek();
  });

  dom.audio.addEventListener('play', () => {
    if (dom.audio.paused) return;
    p.playing = true;
    p.loading = false;
    startProgressTicker();
    updatePlayerControls();
    syncLibraryPlayingState();
  });
  dom.audio.addEventListener('pause', () => {
    if (!dom.audio.paused) return;
    p.playing = false;
    p.loading = false;
    stopProgressTicker();
    updatePlayerControls();
    syncLibraryPlayingState();
  });
  dom.audio.addEventListener('waiting', () => {
    if (!p.currentId) return;
    p.loading = true;
    updatePlayerControls();
  });
  dom.audio.addEventListener('stalled', () => {
    if (!p.currentId) return;
    p.loading = true;
    updatePlayerControls();
  });
  dom.audio.addEventListener('playing', () => {
    p.playing = true;
    p.loading = false;
    startProgressTicker();
    if (!p.seeking) {
      const t = Number(dom.audio.currentTime);
      if (Number.isFinite(t) && t >= 0) p.currentTime = t;
      updateProgressUI();
    }
    updatePlayerControls();
    syncLibraryPlayingState();
  });
  dom.audio.addEventListener('canplay', () => {
    if (!p.currentId) return;
    p.loading = false;
    updatePlayerControls();
  });
  dom.audio.addEventListener('loadedmetadata', () => {
    const d = Number(dom.audio.duration);
    if (Number.isFinite(d) && d > 0) p.duration = d;
    updateProgressUI();
    updatePlayerControls();
  });
  dom.audio.addEventListener('durationchange', () => {
    const d = Number(dom.audio.duration);
    if (Number.isFinite(d) && d > 0) p.duration = d;
    updateProgressUI();
    updatePlayerControls();
  });
  dom.audio.addEventListener('timeupdate', () => {
    if (p.seeking) return;
    const t = Number(dom.audio.currentTime);
    if (Number.isFinite(t) && t >= 0) {
      p.currentTime = t;
      updateProgressUI();
    }
  });
  dom.audio.addEventListener('ended', () => {
    p.playing = false;
    p.loading = false;
    stopProgressTicker();
    if (Number.isFinite(p.duration) && p.duration > 0) p.currentTime = p.duration;
    updatePlayerControls();
    updateProgressUI();
    syncLibraryPlayingState();
    stepTrack(1, true);
  });
  dom.audio.addEventListener('error', () => {
    if (!p.currentId) return;
    const key = dom.audio.currentSrc || dom.audio.src || '';
    if (key && key === lastAudioErrorKey) return;
    lastAudioErrorKey = key;
    p.playing = false;
    p.loading = false;
    updatePlayerControls();
    syncLibraryPlayingState();
    showToast('音频播放失败：文件可能已损坏、缺失或格式不受支持', 'error', 6200);
  });
}

/* ============================================================
   Modals — lyric viewer and confirm dialog
   ============================================================ */

function focusElement(node) {
  if (!node || typeof node.focus !== 'function') return;
  if (node instanceof Element && !document.contains(node)) return;
  try {
    node.focus({ preventScroll: true });
  } catch (err) {
    try {
      node.focus();
    } catch (e) {
      /* ignore */
    }
  }
}

function trapFocus(event, container) {
  if (!container) return;
  const focusables = Array.from(container.querySelectorAll(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  )).filter((node) => node.getClientRects().length > 0);
  if (!focusables.length) {
    event.preventDefault();
    return;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  if (event.shiftKey) {
    if (active === first || !container.contains(active)) {
      event.preventDefault();
      focusElement(last);
    }
  } else if (active === last || !container.contains(active)) {
    event.preventDefault();
    focusElement(first);
  }
}

function renderLyricLoading() {
  dom.lyricBody.replaceChildren(el('div', { class: 'modal-state', role: 'status' },
    el('span', { class: 'spinner', 'aria-hidden': 'true' }),
    el('span', { text: '正在加载歌词…' })
  ));
}

function renderLyricEmpty(message) {
  dom.lyricBody.replaceChildren(el('div', { class: 'modal-state' },
    icon('lyrics'),
    el('strong', { text: '暂无歌词' }),
    el('span', { text: message || '该歌曲暂无歌词文件' })
  ));
}

function renderLyricError(message, item) {
  const retry = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, icon('refresh'), el('span', { text: '重试' }));
  retry.addEventListener('click', () => loadLyric(item));
  dom.lyricBody.replaceChildren(el('div', { class: 'modal-state is-error' },
    icon('alert'),
    el('strong', { text: '歌词加载失败' }),
    el('span', { text: message || '请稍后重试' }),
    retry
  ));
}

async function loadLyric(item) {
  if (!item) return;
  const seq = state.lyric.seq + 1;
  state.lyric.seq = seq;
  renderLyricLoading();
  if (!item.hasLyric || !item.lyricUrl) {
    renderLyricEmpty('该歌曲暂无歌词文件');
    return;
  }
  try {
    const text = await fetchLyricText(item.lyricUrl);
    if (seq !== state.lyric.seq || !state.lyric.open) return;
    if (!text || !text.trim()) {
      renderLyricEmpty('歌词文件内容为空');
      return;
    }
    const pre = el('pre', { class: 'lyric-text', text: text.replace(/\r\n?/g, '\n') });
    dom.lyricBody.replaceChildren(pre);
    dom.lyricBody.scrollTop = 0;
  } catch (err) {
    if (seq !== state.lyric.seq || !state.lyric.open) return;
    renderLyricError(err && err.message ? err.message : '歌词加载失败，请稍后重试', item);
  }
}

function openLyricModal(item) {
  if (!item) return;
  state.lyric.open = true;
  state.lyric.item = item;
  state.lyric.lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const title = item.name + ' · ' + item.artists;
  dom.lyricTitle.textContent = title;
  dom.lyricTitle.title = title;
  dom.lyricModal.hidden = false;
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => {
    if (state.lyric.open) dom.lyricModal.classList.add('is-open');
  });
  focusElement(dom.lyricClose);
  loadLyric(item);
}

function closeLyricModal() {
  if (!state.lyric.open) return;
  state.lyric.open = false;
  state.lyric.seq += 1;
  state.lyric.item = null;
  dom.lyricModal.classList.remove('is-open');
  dom.lyricModal.hidden = true;
  dom.lyricBody.replaceChildren();
  if (!state.confirm.open) document.body.classList.remove('modal-open');
  const last = state.lyric.lastFocus;
  state.lyric.lastFocus = null;
  focusElement(last);
}

function askConfirm(options) {
  if (state.confirm.open) resolveConfirm(false);
  state.confirm.open = true;
  state.confirm.lastFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  dom.confirmTitle.textContent = options.title || '确认操作';
  dom.confirmDesc.textContent = options.message || '';
  dom.confirmOk.textContent = options.confirmText || '确认';
  dom.confirmCancel.textContent = options.cancelText || '取消';
  dom.confirmModal.hidden = false;
  document.body.classList.add('modal-open');
  requestAnimationFrame(() => {
    if (state.confirm.open) dom.confirmModal.classList.add('is-open');
  });
  focusElement(dom.confirmCancel);
  return new Promise((resolve) => {
    state.confirm.resolve = resolve;
  });
}

function resolveConfirm(value) {
  if (!state.confirm.open) return;
  const resolve = state.confirm.resolve;
  state.confirm.resolve = null;
  state.confirm.open = false;
  dom.confirmModal.classList.remove('is-open');
  dom.confirmModal.hidden = true;
  if (!state.lyric.open) document.body.classList.remove('modal-open');
  const last = state.confirm.lastFocus;
  state.confirm.lastFocus = null;
  focusElement(last);
  if (resolve) resolve(!!value);
}

/* ============================================================
   Tabs & level
   ============================================================ */

function switchTab(name, shouldFocus) {
  const target = TAB_NAMES.includes(name) ? name : 'search';
  state.activeTab = target;
  dom.tabs.forEach((tab) => {
    const on = tab.dataset.tab === target;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    if (on && shouldFocus) tab.focus();
  });
  TAB_NAMES.forEach((key) => {
    const panel = dom.panels[key];
    if (!panel) return;
    const on = key === target;
    panel.classList.toggle('is-active', on);
    panel.hidden = !on;
  });

  if (target === 'library') {
    if (!state.library.loaded) {
      refreshLibrary();
    } else if (!libraryLoading && Date.now() - libraryLastFetchedAt > LIBRARY_FRESH_MS) {
      refreshLibrary({ silent: true });
    }
  }
}

function initTabs() {
  dom.tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => switchTab(tab.dataset.tab, false));
    tab.addEventListener('keydown', (event) => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      let nextIndex = index;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % dom.tabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + dom.tabs.length) % dom.tabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else nextIndex = dom.tabs.length - 1;
      const nextTab = dom.tabs[nextIndex];
      if (nextTab) switchTab(nextTab.dataset.tab, true);
    });
  });
}

function applyLevel(level, options = {}) {
  const next = LEVELS[level] ? level : 'standard';
  state.level = next;
  if (dom.levelSelect.value !== next) dom.levelSelect.value = next;
  const label = LEVELS[next];
  if (dom.searchLevelChip) dom.searchLevelChip.textContent = label;
  document.querySelectorAll('[data-level-label]').forEach((node) => {
    node.textContent = label;
  });
  document.querySelectorAll('[data-level-note]').forEach((node) => {
    node.textContent = '当前音质：' + label;
  });
  if (options.persist) writePref(STORAGE_KEYS.level, next);
  if (options.announce) showToast('已切换音质：' + label, 'info', 2000);
}

/* ============================================================
   DOM cache, events and init
   ============================================================ */

function cacheDom() {
  const byId = (id) => document.getElementById(id);
  const tabs = Array.from(document.querySelectorAll('.tab[data-tab]'));
  const panels = {};
  TAB_NAMES.forEach((name) => {
    panels[name] = byId('panel-' + name);
  });
  const headerCount = byId('header-library-count');
  return {
    levelSelect: byId('level-select'),
    headerCount,
    storagePill: headerCount ? headerCount.closest('.storage-pill') : null,
    tabs,
    panels,
    searchForm: byId('search-form'),
    searchInput: byId('search-input'),
    searchBtn: byId('search-btn'),
    searchResults: byId('search-results'),
    searchLevelChip: byId('search-level-chip'),
    songForm: byId('song-form'),
    songInput: byId('song-input'),
    songBtn: byId('song-btn'),
    songStatus: byId('song-status'),
    songResult: byId('song-result'),
    playlistForm: byId('playlist-form'),
    playlistInput: byId('playlist-input'),
    playlistBtn: byId('playlist-btn'),
    playlistStatus: byId('playlist-status'),
    playlistResult: byId('playlist-result'),
    libraryRefreshBtn: byId('library-refresh-btn'),
    librarySummary: byId('library-summary'),
    libraryContent: byId('library-content'),
    player: byId('player'),
    playerCover: byId('player-cover'),
    playerTitle: byId('player-title'),
    playerArtist: byId('player-artist'),
    playerPrev: byId('player-prev'),
    playerToggle: byId('player-toggle'),
    playerToggleUse: byId('player-toggle-use'),
    playerNext: byId('player-next'),
    playerCurrent: byId('player-current'),
    playerSeek: byId('player-seek'),
    playerDuration: byId('player-duration'),
    playerMute: byId('player-mute'),
    playerMuteUse: byId('player-mute-use'),
    playerVolume: byId('player-volume'),
    audio: byId('audio'),
    lyricModal: byId('lyric-modal'),
    lyricTitle: byId('lyric-modal-title'),
    lyricClose: byId('lyric-close'),
    lyricBody: byId('lyric-body'),
    confirmModal: byId('confirm-modal'),
    confirmTitle: byId('confirm-title'),
    confirmDesc: byId('confirm-desc'),
    confirmCancel: byId('confirm-cancel'),
    confirmOk: byId('confirm-ok'),
    toasts: byId('toasts')
  };
}

function bindEvents() {
  dom.levelSelect.addEventListener('change', () => {
    applyLevel(dom.levelSelect.value, { announce: true, persist: true });
  });

  dom.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runSearch(1);
  });

  dom.songForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runSongParse();
  });

  dom.playlistForm.addEventListener('submit', (event) => {
    event.preventDefault();
    runPlaylistParse();
  });

  dom.libraryRefreshBtn.addEventListener('click', () => refreshLibrary());

  // Lyric & delete actions inside the library list (play buttons are delegated globally below)
  dom.libraryContent.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const lyricBtn = target.closest('.js-lib-lyric');
    if (lyricBtn) {
      const row = lyricBtn.closest('.library-row');
      const item = row ? libraryMap.get(row.getAttribute('data-lib-row') || '') : null;
      if (item) {
        if (!item.hasLyric) showToast('该歌曲暂无歌词文件', 'info', 2600);
        else openLyricModal(item);
      }
      return;
    }
    const deleteBtn = target.closest('.js-lib-delete');
    if (deleteBtn) {
      const row = deleteBtn.closest('.library-row');
      const item = row ? libraryMap.get(row.getAttribute('data-lib-row') || '') : null;
      if (item) deleteLibraryItem(item);
    }
  });

  // Any play control (library rows, search rows, detail card) uses this single delegation.
  document.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const playBtn = target.closest('[data-lib-play]');
    if (playBtn) {
      event.preventDefault();
      playById(playBtn.getAttribute('data-lib-play'));
    }
  });

  // Modals
  dom.lyricClose.addEventListener('click', closeLyricModal);
  const lyricBackdrop = dom.lyricModal.querySelector('[data-lyric-dismiss]');
  if (lyricBackdrop) lyricBackdrop.addEventListener('click', closeLyricModal);

  dom.confirmCancel.addEventListener('click', () => resolveConfirm(false));
  dom.confirmOk.addEventListener('click', () => resolveConfirm(true));
  const confirmBackdrop = dom.confirmModal.querySelector('[data-confirm-dismiss]');
  if (confirmBackdrop) confirmBackdrop.addEventListener('click', () => resolveConfirm(false));

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (state.confirm.open) {
        event.preventDefault();
        resolveConfirm(false);
      } else if (state.lyric.open) {
        event.preventDefault();
        closeLyricModal();
      }
      return;
    }
    if (event.key === 'Tab') {
      if (state.confirm.open) {
        trapFocus(event, dom.confirmModal.querySelector('.modal-dialog'));
      } else if (state.lyric.open) {
        trapFocus(event, dom.lyricModal.querySelector('.modal-dialog'));
      }
    }
  });
}

function init() {
  dom = cacheDom();
  const missing = Object.keys(dom).filter((key) => dom[key] === null);
  if (missing.length) console.warn('[music-ui] missing DOM nodes:', missing.join(', '));

  const savedLevel = readPref(STORAGE_KEYS.level);
  applyLevel(LEVELS[savedLevel] ? savedLevel : 'standard', { announce: false, persist: false });

  initTabs();
  bindEvents();
  setupPlayer();

  renderSearchResults();
  renderSongIdle();
  renderPlaylistIdle();
  renderLibrary();
  syncHeaderCount();
  refreshLibrary({ silent: true });
}

init();
