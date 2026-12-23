export type FtsOperator = "AND" | "OR";

/**
 * Builds an FTS5 MATCH expression of quoted prefix terms from free text.
 *
 * Every term is wrapped in double quotes so FTS5 treats it as a phrase rather
 * than syntax. Unquoted terms containing `/`, `-`, `.` or `:` are parsed as
 * operators or column filters (for example `rate-limit` becomes `NOT limit`
 * and `src/foo.ts` is a syntax error).
 *
 * `AND` keeps path-like terms whole so `app/jobs/job.rb` matches as a phrase;
 * `OR` splits on punctuation for broad recall.
 */
export function toFtsPrefixQuery(text: string, operator: FtsOperator = "OR"): string {
  const pattern = operator === "AND" ? /[a-z0-9_./:-]+/g : /[a-z0-9_]+/g;
  const terms = (text.toLowerCase().match(pattern) ?? [])
    .filter((term) => /[a-z0-9]/.test(term))
    .map((term) => `"${term}"*`);

  return terms.length > 0 ? terms.join(` ${operator} `) : '""';
}
