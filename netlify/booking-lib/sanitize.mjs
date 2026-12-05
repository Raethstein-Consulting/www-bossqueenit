// Server-side cleaning and checking of everything a visitor types. The page does the same,
// but only these checks count, because anyone can send requests without using the page.
export class InputError extends Error {}

const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g; // invisible/control characters (keeps newline and tab)
const squash = (s) => s.replace(/[ \t]+/g, ' ').trim();

export function cleanName(v) {
  const s = squash(String(v ?? '').replace(CONTROL, ''));
  if (s.length < 2 || s.length > 100) throw new InputError('Please enter your name (2 to 100 characters).');
  if (!/^[\p{L}\p{M}][\p{L}\p{M} .'’,-]*$/u.test(s)) throw new InputError('Names can use letters, spaces, and . \' , - only.');
  return s;
}

export function cleanEmail(v) {
  const s = String(v ?? '').replace(CONTROL, '').trim().toLowerCase();
  if (s.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(s)) {
    throw new InputError('Please enter a valid email address.');
  }
  return s;
}

/** Phone: only digits, +, -, spaces and parentheses (Ocean's rule). */
export function cleanPhone(v, required) {
  const s = squash(String(v ?? '').replace(CONTROL, ''));
  if (!s) {
    if (required) throw new InputError('Please enter a phone number for in-person meetings.');
    return '';
  }
  if (!/^[0-9+\-() ]+$/.test(s)) throw new InputError('Phone numbers can only use digits, +, -, spaces and parentheses.');
  const digits = s.replace(/\D/g, '').length;
  if (digits < 7 || digits > 15 || s.length > 25) throw new InputError('Please enter a valid phone number.');
  return s;
}

/** Address, landmark or business name. */
export function cleanPlace(v) {
  const s = squash(String(v ?? '').replace(CONTROL, ' ').replace(/\n/g, ' '));
  if (s.length < 3 || s.length > 200) throw new InputError('Enter where we should meet: an address, landmark or business name.');
  if (!/^[\p{L}\p{M}\p{N} .,#&'’()\/-]+$/u.test(s)) throw new InputError('The meeting place can use letters, numbers, spaces and . , # & \' ( ) / - only.');
  return s;
}

export function cleanNotes(v) {
  const s = String(v ?? '').replace(CONTROL, '').replace(/[<>]/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (s.length > 1000) throw new InputError('Please keep the notes under 1,000 characters.');
  return s;
}

export function cleanStart(v) {
  const s = String(v ?? '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(s)) throw new InputError('Pick a time from the list.');
  return Date.parse(s);
}
