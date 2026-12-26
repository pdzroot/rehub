// Stands in for iconv-lite, which crashes when bundled for Workers. Express only
// needs it to decode request bodies.
module.exports = {
  encodingExists: (name) => /^utf-?8$/i.test(name),
  getDecoder() {
    const decoder = new TextDecoder();
    return { write: (chunk) => decoder.decode(chunk, { stream: true }), end: () => decoder.decode() };
  },
};
