import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { toFtsPrefixQuery } from "../../packages/core/src/fts_query";

describe("toFtsPrefixQuery", () => {
  test("quotes each term as a prefix phrase joined by the operator", () => {
    expect(toFtsPrefixQuery("Student OAuth", "OR")).toBe('"student"* OR "oauth"*');
    expect(toFtsPrefixQuery("student oauth", "AND")).toBe('"student"* AND "oauth"*');
  });

  test("keeps path-like terms whole for AND and splits them for OR", () => {
    expect(toFtsPrefixQuery("app/jobs/tenant_job.rb", "AND")).toBe('"app/jobs/tenant_job.rb"*');
    expect(toFtsPrefixQuery("rate-limit", "OR")).toBe('"rate"* OR "limit"*');
  });

  test("drops punctuation-only terms and returns an empty phrase for no terms", () => {
    expect(toFtsPrefixQuery("- / :", "AND")).toBe('""');
    expect(toFtsPrefixQuery("", "OR")).toBe('""');
    expect(toFtsPrefixQuery('say "hi" -- now', "AND")).toBe('"say"* AND "hi"* AND "now"*');
  });

  test("produces expressions FTS5 accepts for paths, hyphens, and colons", () => {
    const database = new Database(":memory:");
    database.run("CREATE VIRTUAL TABLE docs USING fts5(body)");
    database.run("INSERT INTO docs VALUES ('uses app/jobs/tenant_job.rb for rate-limit handling')");
    const count = (text: string) =>
      (database.query("SELECT count(*) AS count FROM docs WHERE docs MATCH ?").get(toFtsPrefixQuery(text, "AND")) as { count: number }).count;

    expect(count("app/jobs/tenant_job.rb")).toBe(1);
    expect(count("rate-limit")).toBe(1);
    expect(count("files:absent")).toBe(0);
    database.close();
  });
});
