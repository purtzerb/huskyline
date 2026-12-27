/**
 * Which approvals still need the owner's word in the chat, whatever is tapped. The lead marks them with `"confirm": "chat"`:
 * spending, deleting data or unsaved work, messages to people outside, passwords, and releases of a project whose settings say
 * `"releases": "chat"`. The plain words below are a net for what it forgot to mark. They look only at what the yes would cover,
 * and would rather ask once too often.
 */

const RELEASE = /\b(?:releas\w*|deploy\w*|go(?:es)? live|production|staging)\b/i;
const NET = [
  // Spending
  /\b(?:pay|pays|buy|buys|purchase|spend|refund|subscribe)\b|[$€£] ?\d/i,
  // Deleting data or work that is nowhere else
  /\b(?:delete|deletes|erase|wipe|discard|throw away)\b|\b(?:unsaved|uncommitted|unmerged)\b/i,
  /\b(?:remove|removes|drop|drops)\b.{0,40}\b(?:data|database|table|records?|accounts?|users?|backups?|branch|branches|files?|photos?)\b/i,
  // Messages to people outside
  /\b(?:send|sends|e-?mail|write to|reply to|notify|invite)\b.{0,60}\b(?:customers?|clients?|users?|members?|people|everybody|everyone|vets?|clinics?|shelters?|partners?|him|her|them)\b/i,
  /\b(?:send|post|publish)\b.{0,40}\b(?:e-?mails?|messages?|newsletter|invitations?|letters?)\b/i,
  // Passwords and keys
  /\b(?:passwords?|passcodes?|credentials?|secrets?|(?:api|private) keys?|access tokens?)\b/i,
];

/** `project` is what the settings say of its project, if anything. */
export const asksInChat = ({question, covers = {}}, project) => {
  const words = [question, covers.changes, covers.command].filter(Boolean).join('\n');
  if (project?.releases === 'chat' && (covers.commit || covers.command || covers.target || RELEASE.test(words))) return true;
  return NET.some(n => n.test(words));
};
