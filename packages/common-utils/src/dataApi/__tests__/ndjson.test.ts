import { DataApiError } from '@/dataApi/errors';
import { parseBulkNdjsonBuffer, parseBulkNdjsonStream } from '@/dataApi/ndjson';

describe('parseBulkNdjsonStream', () => {
  it('parses index, create, update, and delete across arbitrary chunk boundaries', async () => {
    const raw =
      [
        JSON.stringify({ index: { _index: 'logs', _id: '1' } }),
        JSON.stringify({ Body: 'hello', ServiceName: 'web' }),
        JSON.stringify({ create: { _id: '2' } }),
        JSON.stringify({ Body: 'created' }),
        JSON.stringify({
          update: { _id: '1', if_seq_no: 5, if_primary_term: 1 },
        }),
        JSON.stringify({ doc: { SeverityText: 'WARN' }, doc_as_upsert: true }),
        JSON.stringify({ delete: { _id: '3' } }),
      ].join('\r\n') + '\r\n';

    async function* tinyChunks(s: string) {
      for (let i = 0; i < s.length; i += 7) {
        yield Buffer.from(s.slice(i, i + 7), 'utf8');
      }
    }

    const ops = await parseBulkNdjsonStream(tinyChunks(raw), {
      defaultIndex: 'default-logs',
    });
    expect(ops).toHaveLength(4);
    expect(ops[0]).toMatchObject({
      action: 'index',
      meta: { _index: 'logs', _id: '1' },
      doc: { Body: 'hello', ServiceName: 'web' },
    });
    expect(ops[1]).toMatchObject({
      action: 'create',
      meta: { _index: 'default-logs', _id: '2' },
      doc: { Body: 'created' },
    });
    expect(ops[2]).toMatchObject({
      action: 'update',
      meta: {
        _index: 'default-logs',
        _id: '1',
        if_seq_no: 5,
        if_primary_term: 1,
      },
      payload: { doc: { SeverityText: 'WARN' }, doc_as_upsert: true },
    });
    expect(ops[3]).toEqual({
      action: 'delete',
      meta: { _index: 'default-logs', _id: '3' },
    });
  });

  it('captures per-item payload JSON errors and per-doc byte cap violations without aborting batch', async () => {
    const raw =
      [
        JSON.stringify({ index: { _index: 'logs', _id: '1' } }),
        '{invalid-json',
        JSON.stringify({ index: { _index: 'logs', _id: '2' } }),
        JSON.stringify({ Body: 'x'.repeat(200) }),
        JSON.stringify({ index: { _index: 'logs', _id: '3' } }),
        JSON.stringify({ Body: 'ok' }),
      ].join('\n') + '\n';

    const ops = await parseBulkNdjsonBuffer(raw, { maxDocBytes: 100 });
    expect(ops).toHaveLength(3);
    expect(ops[0]?.error?.type).toBe('mapper_parsing_exception');
    expect(ops[1]?.error?.status).toBe(413);
    expect(ops[2]?.error).toBeUndefined();
  });

  it('rejects missing trailing newline, truncated pairs, missing index, and oversized request', async () => {
    await expect(
      parseBulkNdjsonBuffer(
        `${JSON.stringify({ index: { _index: 'a' } })}\n${JSON.stringify({ x: 1 })}`,
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      parseBulkNdjsonBuffer(`${JSON.stringify({ index: { _index: 'a' } })}\n`),
    ).rejects.toMatchObject({ status: 400 });

    await expect(
      parseBulkNdjsonBuffer(
        `${JSON.stringify({ index: {} })}\n${JSON.stringify({ x: 1 })}\n`,
      ),
    ).rejects.toMatchObject({
      status: 400,
      type: 'action_request_validation_exception',
    });

    await expect(
      parseBulkNdjsonBuffer(
        `${JSON.stringify({ index: { _index: 'a' } })}\n${JSON.stringify({ x: 'a'.repeat(500) })}\n`,
        { maxRequestBytes: 100 },
      ),
    ).rejects.toThrow(DataApiError);
  });
});
