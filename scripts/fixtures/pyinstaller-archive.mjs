// A PyInstaller one-file archive (CArchive) holding MEMBERS, a map of name to
// bytes, laid out the way PyInstaller appends it to a frozen program: each
// member (zlib-compressed unless listed in STORED), the table of contents,
// then the cookie. Tests append it to a stand-in program.
import { deflateSync } from "node:zlib";

const MAGIC = Buffer.from([0x4d, 0x45, 0x49, 0x0c, 0x0b, 0x0a, 0x0b, 0x0e]);

export function pyinstallerArchive(members, { stored = [] } = {}) {
  const blobs = [];
  const toc = [];
  let offset = 0;
  for (const [name, content] of Object.entries(members)) {
    const raw = Buffer.from(content);
    const compressed = !stored.includes(name);
    const data = compressed ? deflateSync(raw) : raw;
    const nameBytes = Buffer.from(`${name}\0`);
    const padded = Buffer.alloc(Math.ceil((18 + nameBytes.length) / 16) * 16 - 18);
    nameBytes.copy(padded);
    const header = Buffer.alloc(18);
    header.writeUInt32BE(18 + padded.length, 0);
    header.writeUInt32BE(offset, 4);
    header.writeUInt32BE(data.length, 8);
    header.writeUInt32BE(raw.length, 12);
    header[16] = compressed ? 1 : 0;
    header.write("b", 17, "latin1");
    toc.push(header, padded);
    blobs.push(data);
    offset += data.length;
  }
  const tocBytes = Buffer.concat(toc);
  const cookie = Buffer.alloc(88);
  MAGIC.copy(cookie);
  cookie.writeUInt32BE(offset + tocBytes.length + cookie.length, 8);
  cookie.writeUInt32BE(offset, 12);
  cookie.writeUInt32BE(tocBytes.length, 16);
  cookie.writeInt32BE(314, 20);
  cookie.write("Python", 24, "latin1");
  return Buffer.concat([...blobs, tocBytes, cookie]);
}
