// The native worker handles one synchronous request at a time. Its BE u32
// length can be split over reads, as can a single UTF-8 character in the body.
// Fill a dedicated transferable buffer once, without growing a prefix on
// every pipe read or transferring unrelated bytes from the Node buffer pool.
export function storageReply() {
  const header = Buffer.alloc(4);
  let prefix = 0, offset = 0, body;
  return chunk => {
    let start = 0;
    if (!body) {
      start = chunk.copy(header, prefix, 0, 4 - prefix);
      prefix += start;
      if (prefix < 4) return;
      const size = header.readUInt32BE(0);
      if (!size) throw Error('工程存储回执为空');
      body = new Uint8Array(size);
    }
    if (chunk.length - start > body.length - offset) throw Error('工程存储回执超出声明长度');
    body.set(chunk.subarray(start), offset);
    offset += chunk.length - start;
    if (offset === body.length) return body.buffer;
  };
}
