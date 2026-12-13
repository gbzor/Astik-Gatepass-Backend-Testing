// Works out a file's real type from its first bytes ("magic numbers"), not from its name or the
// Content-Type the browser claims. Both of those are chosen by the uploader and can lie: an HTML
// page renamed to "receipt.pdf" is still HTML. Only the types the API accepts are recognised.
const SIGNATURES = [
  { mime: 'application/pdf', bytes: [0x25, 0x50, 0x44, 0x46, 0x2d] }, // "%PDF-"
  { mime: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', bytes: [0xff, 0xd8, 0xff] },
];

// Returns 'application/pdf', 'image/png', 'image/jpeg', or null for anything else.
export function sniffMimeType(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  const match = SIGNATURES.find(({ bytes }) => buffer.length >= bytes.length
    && bytes.every((byte, i) => buffer[i] === byte));
  return match?.mime ?? null;
}
