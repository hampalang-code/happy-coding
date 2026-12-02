const replacements = [
  /gho_[A-Za-z0-9_]+/g,
  /ghp_[A-Za-z0-9_]+/g,
  /github_pat_[A-Za-z0-9_]+/g,
  /sk-[A-Za-z0-9_-]+/g,
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /[A-Za-z]:\\Users\\[^\\\s]+/g,
  /\/Users\/[^\/\s]+/g,
];

/** @param {string} value */
export function redactText(value) {
  let result = value;
  for (const pattern of replacements) result = result.replace(pattern, "<redacted>");
  return result;
}

/** @param {string[]} values */
export function redactList(values) {
  return values.map(redactText);
}
