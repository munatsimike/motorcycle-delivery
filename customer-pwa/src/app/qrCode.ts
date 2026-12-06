const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

for (let value = 1, exponent = 0; exponent < 255; exponent += 1) {
  GF_EXP[exponent] = value;
  GF_LOG[value] = exponent;
  value <<= 1;
  if (value & 0x100) value ^= 0x11d;
}
for (let exponent = 255; exponent < 512; exponent += 1) GF_EXP[exponent] = GF_EXP[exponent - 255];

function gfMultiply(left: number, right: number): number {
  if (left === 0 || right === 0) return 0;
  return GF_EXP[(GF_LOG[left] ?? 0) + (GF_LOG[right] ?? 0)] ?? 0;
}

/** Byte-mode QR, error correction M, for a short HTTPS address. Generated locally. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length < 1 || bytes.length > 26) throw new Error('QR text must fit one version 2 block.');
  const data = dataCodewords(bytes);
  const polynomial = reedSolomon(data, 16);
  const bits = bitsFromCodewords([...data, ...polynomial]);
  const size = 25;
  const dark = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array<boolean>(size).fill(false));
  drawFunctionPatterns(dark, reserved);
  drawData(dark, reserved, bits);
  return applyBestMask(dark, reserved);
}

function dataCodewords(bytes: Uint8Array): number[] {
  const bits: number[] = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, 8);
  for (const byte of bytes) pushBits(bits, byte, 8);
  const capacity = 28 * 8;
  const terminator = Math.min(4, capacity - bits.length);
  pushBits(bits, 0, terminator);
  while (bits.length % 8 !== 0) bits.push(0);
  const words: number[] = [];
  for (let index = 0; index < bits.length; index += 8) {
    words.push(bits.slice(index, index + 8).reduce((value, bit) => (value << 1) | bit, 0));
  }
  for (let pad = 0; words.length < 28; pad += 1) words.push(pad % 2 === 0 ? 0xec : 0x11);
  return words;
}

function pushBits(bits: number[], value: number, count: number): void {
  for (let shift = count - 1; shift >= 0; shift -= 1) bits.push((value >>> shift) & 1);
}

function reedSolomon(data: readonly number[], parityCount: number): number[] {
  let generator = [1];
  for (let index = 0; index < parityCount; index += 1) generator = multiplyPolynomials(generator, [1, GF_EXP[index] ?? 0]);
  const remainder = new Array<number>(parityCount).fill(0);
  for (const word of data) {
    const factor = word ^ (remainder[0] ?? 0);
    remainder.shift();
    remainder.push(0);
    for (let index = 0; index < remainder.length; index += 1) {
      remainder[index] = (remainder[index] ?? 0) ^ gfMultiply(generator[index + 1] ?? 0, factor);
    }
  }
  return remainder;
}

function multiplyPolynomials(left: readonly number[], right: readonly number[]): number[] {
  const product = new Array<number>(left.length + right.length - 1).fill(0);
  for (let leftIndex = 0; leftIndex < left.length; leftIndex += 1) {
    for (let rightIndex = 0; rightIndex < right.length; rightIndex += 1) {
      product[leftIndex + rightIndex] = (product[leftIndex + rightIndex] ?? 0) ^ gfMultiply(left[leftIndex] ?? 0, right[rightIndex] ?? 0);
    }
  }
  return product;
}

function bitsFromCodewords(words: readonly number[]): number[] {
  const bits: number[] = [];
  for (const word of words) pushBits(bits, word, 8);
  for (let index = 0; index < 7; index += 1) bits.push(0);
  return bits;
}

function drawFunctionPatterns(dark: boolean[][], reserved: boolean[][]): void {
  const size = dark.length;
  drawFinder(dark, reserved, 0, 0);
  drawFinder(dark, reserved, size - 7, 0);
  drawFinder(dark, reserved, 0, size - 7);
  for (let index = 0; index < size; index += 1) {
    if (!reserved[6]?.[index]) paint(dark, reserved, 6, index, index % 2 === 0);
    if (!reserved[index]?.[6]) paint(dark, reserved, index, 6, index % 2 === 0);
  }
  drawAlignment(dark, reserved, 18, 18);
  paint(dark, reserved, size - 8, 8, true);
  for (let index = 0; index < 9; index += 1) {
    reserve(reserved, 8, index);
    reserve(reserved, index, 8);
  }
  for (let index = 0; index < 8; index += 1) {
    reserve(reserved, 8, size - 1 - index);
    reserve(reserved, size - 1 - index, 8);
  }
}

function drawFinder(dark: boolean[][], reserved: boolean[][], row: number, column: number): void {
  for (let y = -1; y <= 7; y += 1) {
    for (let x = -1; x <= 7; x += 1) {
      const moduleRow = row + y;
      const moduleColumn = column + x;
      if (moduleRow < 0 || moduleColumn < 0 || moduleRow >= dark.length || moduleColumn >= dark.length) continue;
      const edge = x === 0 || x === 6 || y === 0 || y === 6;
      const core = x >= 2 && x <= 4 && y >= 2 && y <= 4;
      const inside = x >= 0 && x <= 6 && y >= 0 && y <= 6;
      paint(dark, reserved, moduleRow, moduleColumn, inside && (edge || core));
    }
  }
}

function drawAlignment(dark: boolean[][], reserved: boolean[][], row: number, column: number): void {
  for (let y = -2; y <= 2; y += 1) {
    for (let x = -2; x <= 2; x += 1) {
      const edge = Math.max(Math.abs(x), Math.abs(y)) === 2 || (x === 0 && y === 0);
      paint(dark, reserved, row + y, column + x, edge);
    }
  }
}

function paint(dark: boolean[][], reserved: boolean[][], row: number, column: number, filled: boolean): void {
  const line = dark[row];
  const hold = reserved[row];
  if (!line || !hold) return;
  line[column] = filled;
  hold[column] = true;
}

function reserve(reserved: boolean[][], row: number, column: number): void {
  const hold = reserved[row];
  if (hold) hold[column] = true;
}

function drawData(dark: boolean[][], reserved: boolean[][], bits: readonly number[]): void {
  const size = dark.length;
  let bit = 0;
  let upward = true;
  for (let column = size - 1; column > 0; column -= 2) {
    if (column === 6) column = 5;
    for (let offset = 0; offset < size; offset += 1) {
      const row = upward ? size - 1 - offset : offset;
      for (const shift of [0, 1]) {
        const moduleColumn = column - shift;
        if (reserved[row]?.[moduleColumn]) continue;
        const filled = bits[bit] === 1;
        bit += 1;
        const line = dark[row];
        if (line) line[moduleColumn] = filled;
      }
    }
    upward = !upward;
  }
}

function applyBestMask(dark: boolean[][], reserved: boolean[][]): boolean[][] {
  let best = dark;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = dark.map((row) => [...row]);
    for (let row = 0; row < candidate.length; row += 1) {
      for (let column = 0; column < candidate.length; column += 1) {
        if (reserved[row]?.[column]) continue;
        if (maskFlips(mask, row, column)) {
          const line = candidate[row];
          if (line) line[column] = !line[column];
        }
      }
    }
    placeFormat(candidate, mask);
    const score = penalty(candidate);
    if (score < bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

function maskFlips(mask: number, row: number, column: number): boolean {
  switch (mask) {
    case 0: return (row + column) % 2 === 0;
    case 1: return row % 2 === 0;
    case 2: return column % 3 === 0;
    case 3: return (row + column) % 3 === 0;
    case 4: return (Math.floor(row / 2) + Math.floor(column / 3)) % 2 === 0;
    case 5: return ((row * column) % 2) + ((row * column) % 3) === 0;
    case 6: return (((row * column) % 2) + ((row * column) % 3)) % 2 === 0;
    default: return (((row + column) % 2) + ((row * column) % 3)) % 2 === 0;
  }
}

function placeFormat(dark: boolean[][], mask: number): void {
  const format = formatBits(mask);
  const size = dark.length;
  const positions: ReadonlyArray<readonly [number, number]> = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const copies: ReadonlyArray<readonly [number, number]> = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  for (let bit = 0; bit < 15; bit += 1) {
    const filled = ((format >>> (14 - bit)) & 1) === 1;
    const primary = positions[bit];
    const copy = copies[bit];
    if (primary) {
      const line = dark[primary[0]];
      if (line) line[primary[1]] = filled;
    }
    if (copy) {
      const line = dark[copy[0]];
      if (line) line[copy[1]] = filled;
    }
  }
}

function formatBits(mask: number): number {
  const data = mask;
  let value = data << 10;
  const generator = 0b10100110111;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if (((value >>> bit) & 1) !== 0) value ^= generator << (bit - 10);
  }
  return ((data << 10) | value) ^ 0b101010000010010;
}

function penalty(dark: readonly boolean[][]): number {
  return runPenalty(dark) + blockPenalty(dark) + finderPenalty(dark) + balancePenalty(dark);
}

function runPenalty(dark: readonly boolean[][]): number {
  let score = 0;
  const size = dark.length;
  for (let row = 0; row < size; row += 1) {
    score += lineRuns(dark[row] ?? []);
    const column = [];
    for (let index = 0; index < size; index += 1) column.push(dark[index]?.[row] === true);
    score += lineRuns(column);
  }
  return score;
}

function lineRuns(line: readonly boolean[]): number {
  let score = 0;
  let run = 1;
  for (let index = 1; index < line.length; index += 1) {
    if (line[index] === line[index - 1]) {
      run += 1;
      if (run === 5) score += 3;
      else if (run > 5) score += 1;
    } else {
      run = 1;
    }
  }
  return score;
}

function blockPenalty(dark: readonly boolean[][]): number {
  let score = 0;
  for (let row = 0; row < dark.length - 1; row += 1) {
    for (let column = 0; column < dark.length - 1; column += 1) {
      const value = dark[row]?.[column];
      if (value === dark[row]?.[column + 1] && value === dark[row + 1]?.[column] && value === dark[row + 1]?.[column + 1]) score += 3;
    }
  }
  return score;
}

function finderPenalty(dark: readonly boolean[][]): number {
  let score = 0;
  const size = dark.length;
  for (let row = 0; row < size; row += 1) {
    score += patternHits(dark[row] ?? []);
    const column = [];
    for (let index = 0; index < size; index += 1) column.push(dark[index]?.[row] === true);
    score += patternHits(column);
  }
  return score;
}

function patternHits(line: readonly boolean[]): number {
  let score = 0;
  const pattern = [true, false, true, true, true, false, true];
  for (let start = 0; start <= line.length - 7; start += 1) {
    const matched = pattern.every((value, index) => line[start + index] === value);
    if (!matched) continue;
    const before = line.slice(Math.max(0, start - 4), start);
    const after = line.slice(start + 7, start + 11);
    if (before.length === 4 && before.every((value) => !value)) score += 40;
    if (after.length === 4 && after.every((value) => !value)) score += 40;
  }
  return score;
}

function balancePenalty(dark: readonly boolean[][]): number {
  const total = dark.length * dark.length;
  const filled = dark.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
  return Math.floor(Math.abs(filled * 100 / total - 50) / 5) * 10;
}
