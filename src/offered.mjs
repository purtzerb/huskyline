/**
 * Every button that only the owner may press, by its address. The server tells them, so that a test can press each one once
 * against the real code, and fails when there is a new one it does not know.
 */
const OFFERED = new Set();

export const offered = (prefix, taps) => {
  for (const name of Object.keys(taps)) OFFERED.add(prefix + name);
  return taps;
};
export const allOffered = () => [...OFFERED].sort();
