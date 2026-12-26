import { randomInt } from 'crypto';

// No symbols, so a double tap selects the whole password in an email.
// No look-alikes (0/O, 1/l/I), so it can also be typed by hand.
const CHARS = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';

export const generateTempPassword = (length = 10): string =>
  Array.from({ length }, () => CHARS[randomInt(CHARS.length)]).join('');
