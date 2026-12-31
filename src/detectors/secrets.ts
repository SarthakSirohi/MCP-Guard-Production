// MCP Guard: is a password or key leaking out?
//
//   findSecret  is there a secret anywhere in this value?
//   redact      replace secrets in a text, so the log is safe
//   hideSecrets replace them in what a server sends, so the AI never sees them

import { collectStrings } from "./strings.js";

// What well-known keys look like.
// (?<![A-Za-z0-9]) = not in the middle of a longer word.
// g = find all of them, not only the first one (redact needs this).
const SECRETS = [
  { name: "AWS key", pattern: /(?<![A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}/gu },
  { name: "GitHub token", pattern: /(?<![A-Za-z0-9])(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/gu },
  { name: "GitLab token", pattern: /(?<![A-Za-z0-9])gl(?:pat|rt|dt|ptt)-[A-Za-z0-9_\-]{20,}/gu },
  { name: "npm token", pattern: /(?<![A-Za-z0-9])npm_[A-Za-z0-9]{36}/gu },
  { name: "PyPI token", pattern: /(?<![A-Za-z0-9])pypi-AgE[\w\-]{50,}/gu },
  { name: "Docker token", pattern: /(?<![A-Za-z0-9])dckr_(?:pat|oat)_[\w\-]{27,}/gu },
  { name: "Slack token", pattern: /(?<![A-Za-z0-9])(?:xox[abeprs]-[A-Za-z0-9\-]{10,}|xapp-\d-[A-Za-z0-9\-]{20,})/gu },
  { name: "Slack webhook", pattern: /hooks\.slack\.com\/services\/T\w+\/B\w+\/\w{16,}/gu },
  { name: "Discord webhook", pattern: /discord(?:app)?\.com\/api\/webhooks\/\d{17,20}\/[\w\-]{60,}/gu },
  { name: "Telegram bot token", pattern: /(?<![A-Za-z0-9])\d{8,10}:AA[\w\-]{33}(?![\w\-])/gu },
  { name: "SendGrid key", pattern: /(?<![A-Za-z0-9])SG\.[\w\-]{16,}\.[\w\-]{32,}/gu },
  { name: "Google key", pattern: /(?<![A-Za-z0-9])(?:AIza[\w\-]{35}|GOCSPX-[\w\-]{28}|ya29\.[\w\-]{30,})/gu },
  { name: "Stripe key", pattern: /(?<![A-Za-z0-9])(?:[rs]k_live_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9+\/]{32,})/gu },
  { name: "Hugging Face token", pattern: /(?<![A-Za-z0-9])hf_[A-Za-z0-9]{34,}/gu },
  { name: "Groq key", pattern: /(?<![A-Za-z0-9])gsk_[A-Za-z0-9]{40,}/gu },
  { name: "xAI key", pattern: /(?<![A-Za-z0-9])xai-[A-Za-z0-9]{60,}/gu },
  { name: "Supabase key", pattern: /(?<![A-Za-z0-9])(?:sbp_[a-f0-9]{40}|sb_secret_[\w\-]{20,})/gu },
  { name: "DigitalOcean token", pattern: /(?<![A-Za-z0-9])do[opr]_v1_[a-f0-9]{64}/gu },
  { name: "Databricks token", pattern: /(?<![A-Za-z0-9])dapi[a-f0-9]{32}(?![A-Za-z0-9])/gu },
  { name: "Shopify token", pattern: /(?<![A-Za-z0-9])shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32}/gu },
  { name: "Notion token", pattern: /(?<![A-Za-z0-9])ntn_[A-Za-z0-9]{40,}/gu },
  { name: "Linear key", pattern: /(?<![A-Za-z0-9])lin_api_[A-Za-z0-9]{40}/gu },
  { name: "Atlassian token", pattern: /(?<![A-Za-z0-9])ATATT3[\w=\-]{50,}/gu },
  { name: "Vault token", pattern: /(?<![A-Za-z0-9])hv[sb]\.[\w\-]{24,}/gu },
  { name: "Azure storage key", pattern: /(?<=AccountKey=)[A-Za-z0-9+\/]{86}==/gu },
  // This one has no special start, so look at the name in front of it.
  { name: "AWS secret key", pattern: /(?<=aws_secret_access_key[\\"']{0,2}\s{0,3}[=:]\s{0,3}[\\"']{0,2})(?!x{10})[A-Za-z0-9+\/]{40}(?![A-Za-z0-9+\/=])/giu },
  // (?!...) = but not a placeholder from example code, which is never a real key:
  // one character repeated to the end ("sk-xxxxxxxx"), or words like "your".
  {
    name: "sk- key",
    pattern: /(?<![A-Za-z0-9])sk-(?!([A-Za-z0-9])\1+(?![A-Za-z0-9_\-]))(?![A-Za-z0-9_\-]*(?:your|example|placeholder|api-key))[A-Za-z0-9_\-]{20,}/gu,
  },
  // A database address with a password in it: postgres://user:PASSWORD@host
  // Not on your own computer (localhost), and not a placeholder.
  {
    name: "database password",
    pattern: /(?<![A-Za-z0-9])(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql):\/\/[^\s:@/]*:(?!(?:pass(?:word)?|your[-_]?password|[x*]+|<[^>@]*>|\$\{[^}@]*\})@)[^\s@/]+@(?!localhost\b|127\.0\.0\.1\b)/giu,
  },
  // Up to its END line. Is there none, because the text was cut off? Then
  // everything after it that can be a part of the key.
  {
    name: "private key",
    pattern: /-----BEGIN [A-Z ]*PRIVATE KEY(?:[\s\S]{0,15000}?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|[\w+\/=\s\\:,\-]*)/gu,
  },
];

// Returns the NAME of the secret, never the secret itself.
export function findSecret(value: unknown): string | undefined {
  for (const text of collectStrings(value)) {
    // search gives the position of the match, or -1 for "not found".
    const found = SECRETS.find((secret) => text.search(secret.pattern) !== -1);
    if (found) return found.name;
  }
  return undefined;
}

export function redact(text: string): string {
  for (const secret of SECRETS) {
    text = text.replace(secret.pattern, "[REDACTED]");
  }
  return text;
}

// What the AI sees in place of a secret. Guard also looks for this text in tool
// calls: if the AI writes it into a file, the real secret there would be lost.
const HIDDEN = "[SECRET HIDDEN BY MCP GUARD";
export const hasHiddenSecret = (text: string) => text.includes(HIDDEN);

// Make a copy of this value without the secrets, however deep they are.
// "found" has the names of the kinds that were hidden.
export function hideSecrets<T>(value: T): { value: T; found: string[] } {
  const found = new Set<string>();
  const hideText = (text: string) => {
    for (const { name, pattern } of SECRETS) {
      text = text.replace(pattern, () => {
        found.add(name);
        return `${HIDDEN}: ${name}]`;
      });
    }
    return text;
  };
  const hide = (part: unknown): unknown => {
    if (typeof part === "string") return hideText(part);
    if (Array.isArray(part)) return part.map(hide);
    if (typeof part !== "object" || part === null) return part;
    return Object.fromEntries(Object.entries(part).map(([key, inner]) => [hideText(key), hide(inner)]));
  };
  const copy = hide(value) as T;
  return { value: copy, found: [...found] };
}
