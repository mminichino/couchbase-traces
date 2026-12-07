import {
  NdjsonLineTooLongError,
  UploadMappingSchema,
} from '@couchbase-traces/common-utils/dist/fileUpload';

import { IncrementalRecordExtractor } from '@/fileUpload/batchWriter';

describe('IncrementalRecordExtractor line limit', () => {
  const mapping = UploadMappingSchema.parse({ format: 'ndjson' });

  it('aborts an NDJSON import once a pending line passes the document limit', () => {
    const extractor = new IncrementalRecordExtractor(mapping, {
      maxLineBytes: 1024,
    });
    extractor.push('{"a":"');
    expect(() => {
      for (let i = 0; i < 100; i++) extractor.push('x'.repeat(100));
    }).toThrow(NdjsonLineTooLongError);
  });

  it('still reads lines under the limit', () => {
    const extractor = new IncrementalRecordExtractor(mapping, {
      maxLineBytes: 1024,
    });
    const out = extractor.push('{"a":1}\n{"a":2}\n');
    expect(out.items).toHaveLength(2);
  });
});
