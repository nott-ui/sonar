/* Lê título, artista, álbum e capa direto do arquivo (ID3, MP4/M4A, FLAC). */
const Meta = (() => {
  const u32 = (b, o) => ((b[o] << 24) | (b[o+1] << 16) | (b[o+2] << 8) | b[o+3]) >>> 0;
  const syncsafe = (b, o) => (b[o] << 21) | (b[o+1] << 14) | (b[o+2] << 7) | b[o+3];
  const ascii = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
  const read = async (file, start, len) => new Uint8Array(await file.slice(start, start + len).arrayBuffer());
  const clean = s => (s || '').replace(/\0+$/g, '').split('\0')[0].trim();
  const MAX = 30 * 1024 * 1024;

  function decode(bytes, enc) {
    let label = 'windows-1252';
    if (enc === 1) label = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-16le';
    else if (enc === 2) label = 'utf-16be';
    else if (enc === 3) label = 'utf-8';
    else { // muitos arquivos gravam UTF-8 marcado como Latin-1
      try { return clean(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch (e) {}
    }
    return clean(new TextDecoder(label).decode(bytes));
  }
  const unsync = d => {
    const out = [];
    for (let i = 0; i < d.length; i++) { out.push(d[i]); if (d[i] === 0xff && d[i+1] === 0) i++; }
    return new Uint8Array(out);
  };

  function picture(d, v2) {
    const enc = d[0];
    let p = 1, mime;
    if (v2) { mime = ascii(d, 1, 3).toUpperCase() === 'PNG' ? 'image/png' : 'image/jpeg'; p = 4; }
    else { let e = d.indexOf(0, p); mime = ascii(d, p, e - p) || 'image/jpeg'; p = e + 1; }
    const type = d[p++];
    if (enc === 1 || enc === 2) { while (p + 1 < d.length && (d[p] || d[p+1])) p += 2; p += 2; }
    else { while (p < d.length && d[p]) p++; p++; }
    if (!mime.includes('/')) mime = 'image/' + mime.toLowerCase();
    return { type, blob: new Blob([d.slice(p)], { type: mime }) };
  }

  async function id3v2(file, head, out) {
    const ver = head[3], flags = head[5], size = syncsafe(head, 6);
    let body = await read(file, 10, Math.min(size, MAX));
    if ((flags & 0x80) && ver < 4) body = unsync(body);
    let p = 0;
    if ((flags & 0x40) && ver > 2) p = ver === 4 ? syncsafe(body, 0) : u32(body, 0) + 4;
    const v2 = ver === 2, hl = v2 ? 6 : 10;
    const names = { TIT2: 'title', TT2: 'title', TPE1: 'artist', TP1: 'artist', TALB: 'album', TAL: 'album',
      TRCK: 'track', TRK: 'track', TPE2: 'albumArtist', TP2: 'albumArtist' };
    let front = false;
    while (p + hl <= body.length) {
      const id = ascii(body, p, v2 ? 3 : 4);
      if (!/^[A-Z0-9]+$/.test(id)) break;
      let len = v2 ? (body[p+3] << 16) | (body[p+4] << 8) | body[p+5] : ver === 4 ? syncsafe(body, p+4) : u32(body, p+4);
      const f2 = v2 ? 0 : body[p+9];
      p += hl;
      if (len <= 0 || p + len > body.length) break;
      let d = body.subarray(p, p + len);
      p += len;
      if (ver === 4) { if (f2 & 1) d = d.subarray(4); if (f2 & 2) d = unsync(d); }
      if (names[id]) out[names[id]] = decode(d.subarray(1), d[0]);
      else if ((id === 'APIC' || id === 'PIC') && !front) {
        const pic = picture(d, v2);
        out.cover = pic.blob; front = pic.type === 3;
      }
    }
  }

  async function id3v1(file, out) {
    if (file.size < 128) return;
    const t = await read(file, file.size - 128, 128);
    if (ascii(t, 0, 3) !== 'TAG') return;
    const s = (o, n) => decode(t.subarray(o, o + n), 0);
    out.title ||= s(3, 30); out.artist ||= s(33, 30); out.album ||= s(63, 30);
  }

  async function mp4(file, out) {
    let pos = 0, moov = null;
    while (pos + 8 <= file.size) {
      const h = await read(file, pos, 16);
      let len = u32(h, 0); const type = ascii(h, 4, 4); let hl = 8;
      if (len === 1) { len = u32(h, 8) * 2 ** 32 + u32(h, 12); hl = 16; }
      if (len === 0) len = file.size - pos;
      if (len < hl) break;
      if (type === 'moov') { moov = await read(file, pos + hl, Math.min(len - hl, MAX)); break; }
      pos += len;
    }
    if (!moov) return;
    const map = { '\u00a9nam': 'title', '\u00a9ART': 'artist', '\u00a9alb': 'album', 'aART': 'albumArtist' };
    const walk = (b) => {
      let p = 0;
      while (p + 8 <= b.length) {
        const len = u32(b, p), type = ascii(b, p + 4, 4);
        if (len < 8 || p + len > b.length) break;
        const inner = b.subarray(p + 8, p + len);
        if (type === 'udta' || type === 'ilst') walk(inner);
        else if (type === 'meta') walk(inner.subarray(4));
        else if (inner.length > 16 && ascii(inner, 4, 4) === 'data') {
          const kind = u32(inner, 8), val = inner.subarray(16, u32(inner, 0));
          if (map[type]) out[map[type]] = decode(val, 3);
          else if (type === 'trkn') out.track = String((val[2] << 8) | val[3]);
          else if (type === 'covr') out.cover = new Blob([val.slice()], { type: kind === 14 ? 'image/png' : 'image/jpeg' });
        }
        p += len;
      }
    };
    walk(moov);
  }

  async function flac(file, start, out) {
    let p = start + 4, last = false;
    while (!last && p + 4 <= file.size) {
      const h = await read(file, p, 4);
      last = !!(h[0] & 0x80);
      const type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
      p += 4;
      if (type === 4) {
        const d = await read(file, p, len), dv = new DataView(d.buffer);
        let q = 4 + dv.getUint32(0, true);
        const n = dv.getUint32(q, true); q += 4;
        const map = { TITLE: 'title', ARTIST: 'artist', ALBUM: 'album', ALBUMARTIST: 'albumArtist', TRACKNUMBER: 'track' };
        for (let i = 0; i < n && q + 4 <= d.length; i++) {
          const l = dv.getUint32(q, true); q += 4;
          const s = new TextDecoder().decode(d.subarray(q, q + l)); q += l;
          const eq = s.indexOf('='), k = map[s.slice(0, eq).toUpperCase()];
          if (k) out[k] = s.slice(eq + 1).trim();
        }
      } else if (type === 6) {
        const d = await read(file, p, len);
        let q = 4; const ml = u32(d, q); q += 4;
        const mime = ascii(d, q, ml); q += ml;
        q += 4 + u32(d, q) + 16;
        const dl = u32(d, q); q += 4;
        out.cover = new Blob([d.slice(q, q + dl)], { type: mime });
      }
      p += len;
    }
  }

  // "Artista - Título.mp3" quando o arquivo não tem informações
  function fromName(name) {
    let base = name.replace(/\.[^.]+$/, '').replace(/_/g, ' ')
      .replace(/\s*[\(\[][^\)\]]*(official|oficial|video|vídeo|lyric|letra|audio|áudio|clipe|hd|4k|kbps)[^\)\]]*[\)\]]/gi, '')
      .replace(/^\d{1,3}\s*[.\-)]\s+/, '').trim();
    const m = base.split(/\s+[-–—]\s+/);
    return m.length > 1 ? { artist: m[0], title: m.slice(1).join(' - ') } : { title: base };
  }

  async function parse(file) {
    const out = {};
    try {
      let head = await read(file, 0, 12), start = 0;
      if (ascii(head, 0, 3) === 'ID3') {
        await id3v2(file, head, out);
        start = 10 + syncsafe(head, 6);
        head = await read(file, start, 12);
      }
      if (ascii(head, 0, 4) === 'fLaC') await flac(file, start, out);
      else if (ascii(head, 4, 4) === 'ftyp') await mp4(file, out);
      else await id3v1(file, out);
    } catch (e) { console.warn('Metadados ilegíveis', file.name, e); }
    const n = fromName(file.name);
    return {
      title: out.title || n.title || file.name,
      artist: out.artist || n.artist || 'Artista desconhecido',
      album: out.album || '',
      albumArtist: out.albumArtist || '',
      track: parseInt(out.track, 10) || 0,
      cover: out.cover && out.cover.size > 100 ? out.cover : null,
    };
  }
  return { parse, fromName };
})();
