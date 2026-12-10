/**
 * Lightweight, zero-dependency pure-JS baseline & extended-sequential Huffman JPEG decoder
 * (`SOF0` / `SOF1`, 8-bit grayscale & YCbCr subsampling 4:4:4 / 4:2:2 / 4:2:0 / 4:4:0) designed
 * to run safely in both Cloudflare Workers and Node.js without native addons.
 *
 * Returns `{ width, height, rgba: Uint8Array }` (downsampled proportionally when the source
 * image exceeds `maxDim`), or `null` for unsupported (e.g. progressive/CMYK) or invalid data.
 */

const ZIGZAG_TO_NATURAL = new Uint8Array([
  0, 1, 8, 16, 9, 2, 3, 10,
  17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34,
  27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36,
  29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46,
  53, 60, 61, 54, 47, 55, 62, 63
]);

// Precompute scaled cosine matrix C[u * 8 + x] = alpha(u) * cos(((2x + 1) * u * pi) / 16) / 2
const IDCT_COS = new Float32Array(64);
for (let u = 0; u < 8; u += 1) {
  const alpha = u === 0 ? Math.SQRT1_2 : 1;
  for (let x = 0; x < 8; x += 1) {
    IDCT_COS[u * 8 + x] = 0.5 * alpha * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
  }
}

function clampByte(v) {
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

function buildHuffmanTable(codeCounts, values) {
  const maxCode = new Int32Array(17);
  const minCode = new Int32Array(17);
  const valPtr = new Int32Array(17);
  // Fast 8-bit lookup table: low 8 bits = symbol, bits 8..15 = bit length (0 = slow path)
  const fast = new Int32Array(256);

  let code = 0;
  let k = 0;
  for (let bits = 1; bits <= 16; bits += 1) {
    const count = codeCounts[bits - 1];
    if (count === 0) {
      maxCode[bits] = -1;
      minCode[bits] = 0;
      valPtr[bits] = k;
    } else {
      valPtr[bits] = k;
      minCode[bits] = code;
      for (let j = 0; j < count; j += 1) {
        const sym = values[k + j];
        if (bits <= 8) {
          const shift = 8 - bits;
          const base = code << shift;
          const span = 1 << shift;
          const packed = (bits << 8) | sym;
          for (let fill = 0; fill < span; fill += 1) {
            fast[base + fill] = packed;
          }
        }
        code += 1;
      }
      maxCode[bits] = code - 1;
      k += count;
    }
    code <<= 1;
  }

  return { maxCode, minCode, valPtr, values, fast };
}

function idct8x8(zzCoeffs, quant, tmp, out) {
  // Fast flat-DC block shortcut (extremely common across smooth dark OG backdrops)
  let allAcZero = true;
  for (let i = 1; i < 64; i += 1) {
    if (zzCoeffs[i] !== 0) {
      allAcZero = false;
      break;
    }
  }
  if (allAcZero) {
    const dcVal = clampByte(Math.round(zzCoeffs[0] * quant[0] * 0.125 + 128));
    out.fill(dcVal);
    return;
  }

  // Row pass (dequantize into natural order implicitly via tmp)
  const block = new Float32Array(64);
  for (let i = 0; i < 64; i += 1) {
    const c = zzCoeffs[i];
    if (c !== 0) {
      block[ZIGZAG_TO_NATURAL[i]] = c * quant[i];
    }
  }

  for (let r = 0; r < 8; r += 1) {
    const rOff = r * 8;
    const b0 = block[rOff];
    const b1 = block[rOff + 1];
    const b2 = block[rOff + 2];
    const b3 = block[rOff + 3];
    const b4 = block[rOff + 4];
    const b5 = block[rOff + 5];
    const b6 = block[rOff + 6];
    const b7 = block[rOff + 7];
    if (b1 === 0 && b2 === 0 && b3 === 0 && b4 === 0 && b5 === 0 && b6 === 0 && b7 === 0) {
      const val = b0 * IDCT_COS[0];
      tmp[rOff] = val;
      tmp[rOff + 1] = val;
      tmp[rOff + 2] = val;
      tmp[rOff + 3] = val;
      tmp[rOff + 4] = val;
      tmp[rOff + 5] = val;
      tmp[rOff + 6] = val;
      tmp[rOff + 7] = val;
      continue;
    }
    for (let x = 0; x < 8; x += 1) {
      tmp[rOff + x] =
        b0 * IDCT_COS[x] +
        b1 * IDCT_COS[8 + x] +
        b2 * IDCT_COS[16 + x] +
        b3 * IDCT_COS[24 + x] +
        b4 * IDCT_COS[32 + x] +
        b5 * IDCT_COS[40 + x] +
        b6 * IDCT_COS[48 + x] +
        b7 * IDCT_COS[56 + x];
    }
  }

  // Column pass
  for (let x = 0; x < 8; x += 1) {
    const t0 = tmp[x];
    const t1 = tmp[8 + x];
    const t2 = tmp[16 + x];
    const t3 = tmp[24 + x];
    const t4 = tmp[32 + x];
    const t5 = tmp[40 + x];
    const t6 = tmp[48 + x];
    const t7 = tmp[56 + x];
    for (let y = 0; y < 8; y += 1) {
      const sum =
        t0 * IDCT_COS[y] +
        t1 * IDCT_COS[8 + y] +
        t2 * IDCT_COS[16 + y] +
        t3 * IDCT_COS[24 + y] +
        t4 * IDCT_COS[32 + y] +
        t5 * IDCT_COS[40 + y] +
        t6 * IDCT_COS[48 + y] +
        t7 * IDCT_COS[56 + y];
      out[y * 8 + x] = clampByte(Math.round(sum + 128));
    }
  }
}

export function isJpegBytes(bytes) {
  return Boolean(
    bytes &&
      bytes.byteLength >= 4 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff
  );
}

/**
 * Decodes a baseline/extended-sequential JPEG buffer into an RGBA bitmap `{ width, height, rgba }`.
 * Returns `null` cleanly for progressive JPEGs, unsupported color spaces, oversized images, or bad streams.
 */
export function decodeJpegToRgba(
  inputBytes,
  { maxDim = 280, maxBytes = 1.6 * 1024 * 1024, maxSourceDim = 2400, maxPixels = 4_000_000 } = {}
) {
  try {
    const buf = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes || 0);
    if (buf.byteLength < 16 || buf.byteLength > maxBytes || !isJpegBytes(buf)) {
      return null;
    }

    const quantTables = [null, null, null, null];
    const dcTables = [null, null, null, null];
    const acTables = [null, null, null, null];
    let width = 0;
    let height = 0;
    let components = null;
    let maxH = 1;
    let maxV = 1;
    let restartInterval = 0;
    let offset = 2;
    const len = buf.byteLength;

    const readU16 = (pos) => (buf[pos] << 8) | buf[pos + 1];

    while (offset + 1 < len) {
      if (buf[offset] !== 0xff) {
        offset += 1;
        continue;
      }
      while (offset < len && buf[offset] === 0xff) offset += 1;
      if (offset >= len) break;
      const marker = buf[offset];
      offset += 1;

      if (marker === 0xd9) break; // EOI
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
        continue;
      }
      if (offset + 2 > len) return null;
      const segLen = readU16(offset);
      const segEnd = offset + segLen;
      if (segLen < 2 || segEnd > len) return null;
      let p = offset + 2;

      if (marker === 0xdb) {
        // DQT — Quantization Table(s)
        while (p < segEnd) {
          const pqTq = buf[p];
          p += 1;
          const precision = pqTq >> 4;
          const tableId = pqTq & 0x0f;
          if (tableId > 3 || (precision !== 0 && precision !== 1)) return null;
          const elemBytes = precision === 0 ? 1 : 2;
          if (p + 64 * elemBytes > segEnd) return null;
          const qt = new Int32Array(64);
          for (let i = 0; i < 64; i += 1) {
            qt[i] = precision === 0 ? buf[p + i] : readU16(p + i * 2);
          }
          quantTables[tableId] = qt;
          p += 64 * elemBytes;
        }
      } else if (marker === 0xc4) {
        // DHT — Huffman Table(s)
        while (p < segEnd) {
          if (p + 17 > segEnd) return null;
          const tcTh = buf[p];
          p += 1;
          const tableClass = tcTh >> 4; // 0 = DC, 1 = AC
          const tableId = tcTh & 0x0f;
          if (tableId > 3 || (tableClass !== 0 && tableClass !== 1)) return null;
          const counts = buf.subarray(p, p + 16);
          p += 16;
          let totalSyms = 0;
          for (let i = 0; i < 16; i += 1) totalSyms += counts[i];
          if (totalSyms > 256 || p + totalSyms > segEnd) return null;
          const vals = buf.subarray(p, p + totalSyms);
          p += totalSyms;
          const hTable = buildHuffmanTable(counts, vals);
          if (tableClass === 0) dcTables[tableId] = hTable;
          else acTables[tableId] = hTable;
        }
      } else if (marker === 0xdd) {
        // DRI — Restart Interval
        if (segLen !== 4) return null;
        restartInterval = readU16(p);
      } else if (marker === 0xc0 || marker === 0xc1) {
        // SOF0 / SOF1 — Baseline / Extended Sequential DCT
        if (segLen < 8) return null;
        const precision = buf[p];
        height = readU16(p + 1);
        width = readU16(p + 3);
        const numComp = buf[p + 5];
        p += 6;
        if (
          precision !== 8 ||
          width < 1 ||
          height < 1 ||
          width > maxSourceDim ||
          height > maxSourceDim ||
          width * height > maxPixels ||
          (numComp !== 1 && numComp !== 3) ||
          p + numComp * 3 > segEnd
        ) {
          return null;
        }
        components = [];
        maxH = 1;
        maxV = 1;
        for (let i = 0; i < numComp; i += 1) {
          const id = buf[p];
          const hv = buf[p + 1];
          const qId = buf[p + 2];
          p += 3;
          const h = hv >> 4;
          const v = hv & 0x0f;
          if (h < 1 || h > 4 || v < 1 || v > 4 || qId > 3) return null;
          if (h > maxH) maxH = h;
          if (v > maxV) maxV = v;
          components.push({
            id,
            h,
            v,
            qId,
            dcId: 0,
            acId: 0,
            pred: 0,
            blocksW: 0,
            blocksH: 0,
            stride: 0,
            plane: null
          });
        }
      } else if (marker >= 0xc2 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        // Progressive / lossless / arithmetic coding unsupported
        return null;
      } else if (marker === 0xda) {
        // SOS — Start of Scan
        if (!components || !width || !height) return null;
        const ns = buf[p];
        p += 1;
        if (ns !== components.length || p + ns * 2 + 3 > segEnd) return null;
        const scanComps = [];
        for (let i = 0; i < ns; i += 1) {
          const cid = buf[p];
          const tdTa = buf[p + 1];
          p += 2;
          const comp = components.find((c) => c.id === cid);
          if (!comp) return null;
          comp.dcId = tdTa >> 4;
          comp.acId = tdTa & 0x0f;
          if (!dcTables[comp.dcId] || !acTables[comp.acId] || !quantTables[comp.qId]) {
            return null;
          }
          scanComps.push(comp);
        }
        const mcuW = maxH * 8;
        const mcuH = maxV * 8;
        const mcusPerRow = Math.ceil(width / mcuW);
        const mcusPerCol = Math.ceil(height / mcuH);
        const totalMcus = mcusPerRow * mcusPerCol;

        for (const comp of components) {
          comp.blocksW = mcusPerRow * comp.h;
          comp.blocksH = mcusPerCol * comp.v;
          comp.stride = comp.blocksW * 8;
          comp.plane = new Uint8Array(comp.stride * comp.blocksH * 8);
          comp.pred = 0;
        }

        // Bitstream reader over entropy-coded scan bytes
        let pos = segEnd;
        let bitBuf = 0;
        let bitLen = 0;
        let hitEof = false;

        const fillBits = (needed) => {
          while (bitLen < needed) {
            if (pos >= len) {
              bitBuf = (bitBuf << 8) | 0;
              bitLen += 8;
              hitEof = true;
              continue;
            }
            const byte = buf[pos];
            pos += 1;
            if (byte === 0xff) {
              while (pos < len && buf[pos] === 0xff) pos += 1;
              if (pos >= len) {
                hitEof = true;
                bitBuf <<= 8;
                bitLen += 8;
                continue;
              }
              const next = buf[pos];
              if (next === 0x00) {
                pos += 1;
                bitBuf = (bitBuf << 8) | 0xff;
                bitLen += 8;
              } else {
                // Step back to marker so restart alignment or EOI sees it cleanly
                pos -= 2;
                bitBuf <<= 8;
                bitLen += 8;
                hitEof = true;
              }
            } else {
              bitBuf = (bitBuf << 8) | byte;
              bitLen += 8;
            }
          }
        };

        const readBits = (n) => {
          if (n === 0) return 0;
          if (bitLen < n) fillBits(n);
          bitLen -= n;
          return (bitBuf >>> bitLen) & ((1 << n) - 1);
        };

        const decodeHuffman = (table) => {
          if (bitLen < 8) fillBits(8);
          const peek8 = (bitBuf >>> (bitLen - 8)) & 0xff;
          const entry = table.fast[peek8];
          if (entry !== 0) {
            bitLen -= entry >> 8;
            return entry & 0xff;
          }
          let code = readBits(8);
          for (let bits = 9; bits <= 16; bits += 1) {
            code = (code << 1) | readBits(1);
            if (code <= table.maxCode[bits]) {
              return table.values[table.valPtr[bits] + (code - table.minCode[bits])];
            }
          }
          return -1;
        };

        const extendSign = (val, nBits) => {
          if (nBits === 0) return 0;
          const half = 1 << (nBits - 1);
          return val < half ? val - ((1 << nBits) - 1) : val;
        };

        const zz = new Int32Array(64);
        const tmp = new Float32Array(64);
        const blockOut = new Uint8Array(64);
        let mcuUntilRestart = restartInterval;

        for (let mcuIdx = 0; mcuIdx < totalMcus; mcuIdx += 1) {
          const mcuY = Math.floor(mcuIdx / mcusPerRow);
          const mcuX = mcuIdx - mcuY * mcusPerRow;

          for (let ci = 0; ci < scanComps.length; ci += 1) {
            const comp = scanComps[ci];
            const dcT = dcTables[comp.dcId];
            const acT = acTables[comp.acId];
            const qt = quantTables[comp.qId];

            for (let bv = 0; bv < comp.v; bv += 1) {
              const dstRowBase = (mcuY * comp.v + bv) * 8 * comp.stride;
              for (let bh = 0; bh < comp.h; bh += 1) {
                zz.fill(0);
                const dcCat = decodeHuffman(dcT);
                if (dcCat < 0 || dcCat > 11) return null;
                const dcDiff = extendSign(readBits(dcCat), dcCat);
                comp.pred += dcDiff;
                zz[0] = comp.pred;

                let k = 1;
                while (k < 64) {
                  const rs = decodeHuffman(acT);
                  if (rs < 0) return null;
                  if (rs === 0x00) break; // EOB
                  const run = rs >> 4;
                  const size = rs & 0x0f;
                  if (rs === 0xf0) {
                    k += 16;
                    continue;
                  }
                  k += run;
                  if (k >= 64 || size > 10) return null;
                  zz[k] = extendSign(readBits(size), size);
                  k += 1;
                }

                idct8x8(zz, qt, tmp, blockOut);
                const dstCol = (mcuX * comp.h + bh) * 8;
                const plane = comp.plane;
                const stride = comp.stride;
                for (let row = 0; row < 8; row += 1) {
                  plane.set(blockOut.subarray(row * 8, row * 8 + 8), dstRowBase + row * stride + dstCol);
                }
              }
            }
          }

          if (restartInterval > 0 && mcuIdx + 1 < totalMcus) {
            mcuUntilRestart -= 1;
            if (mcuUntilRestart === 0) {
              mcuUntilRestart = restartInterval;
              bitBuf = 0;
              bitLen = 0;
              hitEof = false;
              while (pos + 1 < len && buf[pos] !== 0xff) pos += 1;
              while (pos < len && buf[pos] === 0xff) pos += 1;
              if (pos < len && buf[pos] >= 0xd0 && buf[pos] <= 0xd7) {
                pos += 1;
              }
              for (const comp of scanComps) comp.pred = 0;
            }
          }
          if (hitEof && pos >= len - 2 && mcuIdx < totalMcus - 2) {
            break;
          }
        }

        // Convert YCbCr / grayscale planes straight into scaled RGBA output
        const longest = Math.max(width, height);
        const scale = maxDim > 0 && longest > maxDim ? maxDim / longest : 1;
        const outW = Math.max(1, Math.round(width * scale));
        const outH = Math.max(1, Math.round(height * scale));
        const rgba = new Uint8Array(outW * outH * 4);
        const c0 = components[0];
        const c1 = components.length === 3 ? components[1] : null;
        const c2 = components.length === 3 ? components[2] : null;

        for (let oy = 0; oy < outH; oy += 1) {
          const sy = Math.min(height - 1, Math.floor(((oy + 0.5) * height) / outH));
          const yRow = Math.floor((sy * c0.v) / maxV) * c0.stride;
          const cbRow = c1 ? Math.floor((sy * c1.v) / maxV) * c1.stride : 0;
          const crRow = c2 ? Math.floor((sy * c2.v) / maxV) * c2.stride : 0;
          const outRow = oy * outW * 4;
          for (let ox = 0; ox < outW; ox += 1) {
            const sx = Math.min(width - 1, Math.floor(((ox + 0.5) * width) / outW));
            const yVal = c0.plane[yRow + Math.floor((sx * c0.h) / maxH)];
            const idx = outRow + ox * 4;
            if (c1 && c2) {
              const cb = c1.plane[cbRow + Math.floor((sx * c1.h) / maxH)] - 128;
              const cr = c2.plane[crRow + Math.floor((sx * c2.h) / maxH)] - 128;
              rgba[idx] = clampByte(yVal + 1.402 * cr + 0.5);
              rgba[idx + 1] = clampByte(yVal - 0.344136 * cb - 0.714136 * cr + 0.5);
              rgba[idx + 2] = clampByte(yVal + 1.772 * cb + 0.5);
            } else {
              rgba[idx] = yVal;
              rgba[idx + 1] = yVal;
              rgba[idx + 2] = yVal;
            }
            rgba[idx + 3] = 255;
          }
        }

        return { width: outW, height: outH, rgba };
      }

      offset = segEnd;
    }

    return null;
  } catch {
    return null;
  }
}
