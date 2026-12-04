import { formatDialect, n1ql } from 'sql-formatter';
import { SQLConfig, SQLDialect } from '@codemirror/lang-sql';
import { sql } from '@codemirror/lang-sql';

import { sqlKeywordsForCouchbase } from '@/couchbase/dialect';

const sqlppDialect = SQLDialect.define({
  keywords: sqlKeywordsForCouchbase().join(' ').toLowerCase(),
  backslashEscapes: true,
  doubleDollarQuotedStrings: true,
  operatorChars: '*+-%<>!=&|~^/?:',
  identifierQuotes: '`"',
});

export const sqlppSql = (config?: SQLConfig) =>
  sql({ ...config, dialect: sqlppDialect });

export function formatSqlForDialect(
  text: string,
  _dialect: 'n1ql' = 'n1ql',
): string {
  try {
    return formatDialect(text, {
      dialect: n1ql,
    });
  } catch {
    return text;
  }
}
