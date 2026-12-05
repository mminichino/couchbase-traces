import { DataApiError } from '@/dataApi/errors';
import { parseScript } from '@/dataApi/scriptCompiler';
import {
  evaluateScriptOnDoc,
  tryCompileScriptToSql,
} from '@/dataApi/scriptEvaluator';

describe('Data API Script Subset compiler & evaluator', () => {
  it('evaluates assignments, +=, remove, and if/else with params', () => {
    const ast = parseScript({
      lang: 'painless',
      source: `
        ctx._source.views += params.inc;
        ctx._source.nested.tag = 'updated';
        ctx._source.remove('obsolete');
        if (ctx._source.views >= params.threshold) {
          ctx._source.hot = true;
        } else {
          ctx._source.hot = false;
        }
      `,
    });

    const res = evaluateScriptOnDoc(
      ast,
      { views: 8, obsolete: 'drop-me', keep: 1 },
      { inc: 5, threshold: 10 },
    );
    expect(res).toEqual({
      op: 'index',
      doc: {
        views: 13,
        nested: { tag: 'updated' },
        keep: 1,
        hot: true,
      },
    });

    // Cover literals (arrays, objects, booleans, negative numbers, comments, brackets, math, logical ops)
    const richAst = parseScript({
      source: `
        // single line comment
        /* block comment */
        ctx._source['arr'] = [1, 'two', false, null];
        ctx._source.meta = { env: 'prod', delta: -3 };
        ctx._source.ratio = (ctx._source.total - 2) * 3 / 2;
        ctx._source.label = 'v:' + params.ver;
        if (!(ctx._source.skip) && (ctx._source.total > 0 || ctx._source.force === true)) {
          ctx._source.ok = true;
        }
      `,
    });
    const richRes = evaluateScriptOnDoc(
      richAst,
      { total: 6, skip: false },
      { ver: 2 },
    );
    expect(richRes.doc).toMatchObject({
      arr: [1, 'two', false, null],
      meta: { env: 'prod', delta: -3 },
      ratio: 6,
      label: 'v:2',
      ok: true,
    });
  });

  it('supports conditional ctx.op = noop and ctx.op = delete', () => {
    const ast = parseScript({
      source: `
        if (ctx._source.status == 'archived') {
          ctx.op = 'delete';
        } else if (ctx._source.locked == true) {
          ctx.op = 'noop';
        } else {
          ctx._source.status = 'processed';
        }
      `,
    });
    expect(ast.usesCtxOp).toBe(true);
    expect(tryCompileScriptToSql(ast).canCompileToSql).toBe(false);

    expect(evaluateScriptOnDoc(ast, { status: 'archived' }).op).toBe('delete');
    expect(evaluateScriptOnDoc(ast, { status: 'new', locked: true }).op).toBe(
      'noop',
    );
    expect(evaluateScriptOnDoc(ast, { status: 'new', locked: false })).toEqual({
      op: 'index',
      doc: { status: 'processed', locked: false },
    });
  });

  it('compiles unconditional SET and UNSET statements to parameterized SQL++', () => {
    const ast = parseScript({
      source: `
        ctx._source.SeverityText = params.sev;
        ctx._source.retryCount = ctx._source.retryCount + 1;
        ctx._source.remove('tempField');
      `,
    });
    const sql = tryCompileScriptToSql(ast, { sev: 'ERROR' }, 'd');
    expect(sql).toEqual({
      canCompileToSql: true,
      setClause:
        '`d`.`SeverityText` = $sp0, `d`.`retryCount` = (`d`.`retryCount` + $sp1)',
      unsetClause: '`d`.`tempField`',
      parameters: { sp0: 'ERROR', sp1: 1 },
    });
  });

  it('deterministically rejects loops, arbitrary method calls, unsupported languages, and invalid syntax', () => {
    const rejected = [
      { source: 'for (int i = 0; i < 10; i++) { ctx._source.x = i; }' },
      { source: 'while (true) {}' },
      { source: 'ctx._source.Body = params.x.toLowerCase();' },
      { source: 'def x = 1; ctx._source.a = x;' },
      { source: "ctx.op = 'create';" },
      { source: 'ctx._source.a = 1;', lang: 'groovy' },
    ];

    for (const spec of rejected) {
      expect(() => parseScript(spec)).toThrow(DataApiError);
    }
  });
});
