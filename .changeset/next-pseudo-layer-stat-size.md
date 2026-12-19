---
'@vercel/next': patch
---

Avoid reading traced file contents and computing unused crc32 hashes in `createPseudoLayer` by reading sizes from `fs.stat` for `FileFsRef` and `Buffer.byteLength` for `FileBlob`.
