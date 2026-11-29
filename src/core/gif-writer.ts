/** Minimal, fast GIF89a writer with LZW compression, frame offsets, transparency and looping. */

export class ByteSink {
  private chunks: Uint8Array[] = [];
  private buf = new Uint8Array(1 << 16);
  private pos = 0;
  private flushed = 0;

  byte(v: number) {
    if (this.pos === this.buf.length) this.flushChunk();
    this.buf[this.pos++] = v;
  }
  u16(v: number) { this.byte(v & 255); this.byte((v >> 8) & 255); }
  bytes(a: ArrayLike<number>) { for (let i = 0; i < a.length; i++) this.byte(a[i]); }
  str(s: string) { for (let i = 0; i < s.length; i++) this.byte(s.charCodeAt(i)); }
  private flushChunk() {
    this.chunks.push(this.buf);
    this.flushed += this.buf.length;
    this.buf = new Uint8Array(1 << 16);
    this.pos = 0;
  }
  get length() { return this.flushed + this.pos; }
  parts(): Uint8Array<ArrayBuffer>[] {
    return [...this.chunks, this.buf.slice(0, this.pos)] as Uint8Array<ArrayBuffer>[];
  }
}

const HSIZE = 5003;
const BITS = 12;
const MAXMAXCODE = 1 << BITS;

/** LZW-compresses palette indices into GIF image data sub-blocks. */
export class LzwEncoder {
  private htab = new Int32Array(HSIZE);
  private codetab = new Int32Array(HSIZE);
  private accum = new Uint8Array(256);

  encode(pixels: Uint8Array, initCodeSize: number, out: ByteSink) {
    const htab = this.htab, codetab = this.codetab, accum = this.accum;
    let aCount = 0;
    let curAccum = 0, curBits = 0;
    const gInitBits = initCodeSize + 1;
    let nBits = gInitBits;
    let maxcode = (1 << nBits) - 1;
    const clearCode = 1 << initCodeSize;
    const eofCode = clearCode + 1;
    let freeEnt = clearCode + 2;
    let clearFlg = false;

    const flushAccum = () => {
      if (aCount > 0) {
        out.byte(aCount);
        for (let i = 0; i < aCount; i++) out.byte(accum[i]);
        aCount = 0;
      }
    };
    const charOut = (c: number) => {
      accum[aCount++] = c;
      if (aCount >= 254) flushAccum();
    };
    const output = (code: number) => {
      curAccum &= (1 << curBits) - 1;
      if (curBits > 0) curAccum |= code << curBits;
      else curAccum = code;
      curBits += nBits;
      while (curBits >= 8) {
        charOut(curAccum & 0xff);
        curAccum >>>= 8;
        curBits -= 8;
      }
      if (freeEnt > maxcode || clearFlg) {
        if (clearFlg) {
          nBits = gInitBits;
          maxcode = (1 << nBits) - 1;
          clearFlg = false;
        } else {
          ++nBits;
          maxcode = nBits === BITS ? MAXMAXCODE : (1 << nBits) - 1;
        }
      }
      if (code === eofCode) {
        while (curBits > 0) {
          charOut(curAccum & 0xff);
          curAccum >>>= 8;
          curBits -= 8;
        }
        flushAccum();
      }
    };

    out.byte(initCodeSize);
    let hshift = 0;
    for (let fcode = HSIZE; fcode < 65536; fcode *= 2) ++hshift;
    hshift = 8 - hshift;
    htab.fill(-1);
    output(clearCode);

    const len = pixels.length;
    let ent = len > 0 ? pixels[0] : 0;
    outer: for (let p = 1; p < len; p++) {
      const c = pixels[p];
      const fcode = (c << BITS) + ent;
      let i = (c << hshift) ^ ent;
      if (htab[i] === fcode) { ent = codetab[i]; continue; }
      if (htab[i] >= 0) {
        let disp = HSIZE - i;
        if (i === 0) disp = 1;
        do {
          if ((i -= disp) < 0) i += HSIZE;
          if (htab[i] === fcode) { ent = codetab[i]; continue outer; }
        } while (htab[i] >= 0);
      }
      output(ent);
      ent = c;
      if (freeEnt < MAXMAXCODE) {
        codetab[i] = freeEnt++;
        htab[i] = fcode;
      } else {
        htab.fill(-1);
        freeEnt = clearCode + 2;
        clearFlg = true;
        output(clearCode);
      }
    }
    output(ent);
    output(eofCode);
    out.byte(0); // block terminator
  }
}

export interface GifFrame {
  indices: Uint8Array;
  x: number;
  y: number;
  width: number;
  height: number;
  /** centiseconds */
  delay: number;
  transparentIndex: number;
  /** 1 = keep, 2 = restore to background */
  disposal: number;
}

export class GifWriter {
  readonly sink = new ByteSink();
  private lzw = new LzwEncoder();
  private readonly codeSize: number;

  constructor(width: number, height: number, paletteRgba: Uint8Array, paletteCount: number, loop: boolean) {
    let bits = 1;
    while (1 << bits < paletteCount) bits++;
    this.codeSize = Math.max(2, bits);
    const s = this.sink;
    s.str('GIF89a');
    s.u16(width);
    s.u16(height);
    s.byte(0x80 | 0x70 | (bits - 1)); // global colour table, 8-bit colour resolution
    s.byte(0); // background colour index
    s.byte(0); // pixel aspect ratio
    const n = 1 << bits;
    for (let i = 0; i < n; i++) {
      if (i < paletteCount) { s.byte(paletteRgba[i * 4]); s.byte(paletteRgba[i * 4 + 1]); s.byte(paletteRgba[i * 4 + 2]); }
      else { s.byte(0); s.byte(0); s.byte(0); }
    }
    if (loop) {
      s.byte(0x21); s.byte(0xff); s.byte(11); s.str('NETSCAPE2.0');
      s.byte(3); s.byte(1); s.u16(0); s.byte(0);
    }
  }

  addFrame(f: GifFrame) {
    const s = this.sink;
    // Graphic Control Extension
    s.byte(0x21); s.byte(0xf9); s.byte(4);
    const hasT = f.transparentIndex >= 0;
    s.byte(((f.disposal & 7) << 2) | (hasT ? 1 : 0));
    s.u16(Math.max(0, Math.min(65535, Math.round(f.delay))));
    s.byte(hasT ? f.transparentIndex : 0);
    s.byte(0);
    // Image Descriptor
    s.byte(0x2c);
    s.u16(f.x); s.u16(f.y); s.u16(f.width); s.u16(f.height);
    s.byte(0);
    this.lzw.encode(f.indices, this.codeSize, s);
  }

  get length() { return this.sink.length + 1; }

  finish(): Blob {
    this.sink.byte(0x3b);
    return new Blob(this.sink.parts(), { type: 'image/gif' });
  }
}
