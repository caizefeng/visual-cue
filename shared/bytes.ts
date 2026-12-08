// Binary data crossing the webview boundary. VS Code transfers ArrayBuffers
// (and typed arrays) natively, but a Node Buffer is JSON-serialised through
// its toJSON() as {type:'Buffer', data:[...]}; older paths may also turn typed
// arrays into {"0":..,"1":..} objects. Send ArrayBuffers, accept anything.

/** A standalone ArrayBuffer holding exactly these bytes (never a Buffer pool slice). */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

/** Normalise received binary data to a Uint8Array. */
export function toBytes(v: unknown): Uint8Array {
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer as ArrayBuffer, v.byteOffset, v.byteLength);
  if (Array.isArray(v)) return Uint8Array.from(v as number[]);
  if (v && typeof v === 'object') {
    const o = v as { type?: unknown; data?: unknown };
    if (o.type === 'Buffer' && Array.isArray(o.data)) return Uint8Array.from(o.data as number[]);
    const keys = Object.keys(v);
    if (keys.length && keys.every((k) => /^\d+$/.test(k))) {
      const out = new Uint8Array(keys.length);
      const rec = v as Record<string, number>;
      for (const k of keys) out[Number(k)] = rec[k];
      return out;
    }
  }
  throw new Error(`expected binary data, got ${Object.prototype.toString.call(v)}`);
}
