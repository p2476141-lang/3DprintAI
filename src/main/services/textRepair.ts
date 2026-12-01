/**
 * Some early builds wrote Cyrillic strings through a cp1251/UTF-8 mismatch.
 * Detect that shape and recover the original text when it is unambiguous.
 */
const BYTE_BY_CHAR = (() => {
  const map = new Map<string, number>()
  const decoder = new TextDecoder('windows-1251')
  const chars = decoder.decode(Uint8Array.from({ length: 256 }, (_, index) => index))
  for (let byte = 0; byte < 256; byte++) map.set(chars[byte], byte)
  map.set('\x98', 0x98)
  return map
})()

export function repairMojibake(value: string): string {
  if (!value || !/[\u0400-\u04ff]/.test(value)) return value
  // Common double-encoded fragments look like "РџСЂРё..." or "СЂР°Р·...".
  if (!/(?:Р[РЎСЃСЂРµРѕРёР№Р»Р±]|С[ЂЃ‚ѓ„…†‡€‰Љ‹ЊЌЋЏђ‘’“”•–—™љ›њќћџ])/.test(value)) return value
  const bytes: number[] = []
  for (const char of value) {
    const byte = BYTE_BY_CHAR.get(char) ?? (char === '\x98' ? 0x98 : null)
    if (byte == null) return value
    bytes.push(byte)
  }
  try {
    const decoded = Buffer.from(bytes).toString('utf8')
    if (!decoded.includes('\ufffd') && /[А-Яа-яЁё]/.test(decoded)) return decoded
  } catch {
    // Keep the original if it is not valid UTF-8 after the byte recovery.
  }
  return value
}
