import type { ReportJobRepository } from '@/metadata/repos/reportJobs';

export type ChunkedArtifactStats = {
  chunkCount: number;
  sizeBytes: number;
  byteLimitExceeded: boolean;
};

/**
 * Buffers streamed output and writes binary chunks (`<= chunkMaxBytes`, max 10 MiB)
 * to `report_chunks/<jobId>::<seq>`, enforcing `maxTotalBytes`.
 */
export class ChunkedArtifactWriter {
  private readonly chunks: Buffer[] = [];
  private bufferedBytes = 0;
  private seq = 0;
  private totalWrittenBytes = 0;
  private byteLimitExceeded = false;

  constructor(
    private readonly repo: ReportJobRepository,
    private readonly jobId: string,
    private readonly expiresAtIso: string,
    private readonly opts: {
      chunkMaxBytes: number;
      maxTotalBytes: number;
    },
  ) {}

  getTotalBytes(): number {
    return this.totalWrittenBytes + this.bufferedBytes;
  }

  wasTruncatedByBytes(): boolean {
    return this.byteLimitExceeded;
  }

  /**
   * Appends data to the artifact stream. Returns `false` if `maxTotalBytes`
   * has been reached and no further rows should be written.
   */
  async push(data: Buffer | string): Promise<boolean> {
    if (this.byteLimitExceeded) return false;
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    if (buf.length === 0) return true;

    const currentTotal = this.getTotalBytes();
    if (currentTotal + buf.length > this.opts.maxTotalBytes) {
      this.byteLimitExceeded = true;
      return false;
    }

    this.chunks.push(buf);
    this.bufferedBytes += buf.length;

    while (this.bufferedBytes >= this.opts.chunkMaxBytes) {
      await this.flushSingleChunk(this.opts.chunkMaxBytes);
    }

    return true;
  }

  private async flushSingleChunk(maxLen: number): Promise<void> {
    const merged = Buffer.concat(this.chunks, this.bufferedBytes);
    const toWrite = merged.subarray(0, maxLen);
    const remainder = merged.subarray(maxLen);

    await this.repo.writeChunk(
      this.jobId,
      this.seq,
      Buffer.from(toWrite),
      this.expiresAtIso,
    );
    this.seq += 1;
    this.totalWrittenBytes += toWrite.length;

    this.chunks.length = 0;
    if (remainder.length > 0) {
      this.chunks.push(remainder);
      this.bufferedBytes = remainder.length;
    } else {
      this.bufferedBytes = 0;
    }
  }

  async finish(): Promise<ChunkedArtifactStats> {
    while (this.bufferedBytes > 0) {
      const size = Math.min(this.bufferedBytes, this.opts.chunkMaxBytes);
      await this.flushSingleChunk(size);
    }
    return {
      chunkCount: this.seq,
      sizeBytes: this.totalWrittenBytes,
      byteLimitExceeded: this.byteLimitExceeded,
    };
  }
}
