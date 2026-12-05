import { useRef, useState } from 'react';
import type { AnalysisResult } from '@couchbase-traces/common-utils/dist/fileUpload';
import {
  Alert,
  Button,
  Card,
  Group,
  Progress,
  Stack,
  Text,
} from '@mantine/core';
import { Dropzone } from '@mantine/dropzone';
import { IconFileText, IconUpload, IconX } from '@tabler/icons-react';

import {
  analyzeUploadSession,
  extractApiErrorMessage,
  formatByteSize,
  uploadFileInChunks,
  type UploadSessionMeta,
} from '@/fileUploadApi';

const ACCEPTED_EXTENSIONS_HINT =
  '.csv, .tsv, .ndjson, .jsonl, .json, .log, .txt, and .gz';

export interface SelectFileStepProps {
  maxBytes: number;
  canUpload: boolean;
  onAnalyzed: (result: {
    session: UploadSessionMeta;
    analysis: AnalysisResult;
  }) => void;
}

export function SelectFileStep({
  maxBytes,
  canUpload,
  onAnalyzed,
}: SelectFileStepProps) {
  const abortRef = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'analyzing'>(
    'idle',
  );
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [uploadedBytes, setUploadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file || !canUpload) return;
    setErrorMessage(null);

    if (file.size <= 0) {
      setErrorMessage('The selected file is empty.');
      return;
    }
    if (file.size > maxBytes) {
      setErrorMessage(
        `File size (${formatByteSize(file.size)}) exceeds the maximum limit of ${formatByteSize(maxBytes)}.`,
      );
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setSelectedName(file.name);
    setUploadedBytes(0);
    setTotalBytes(file.size);
    setPhase('uploading');

    try {
      const session = await uploadFileInChunks({
        file,
        signal: controller.signal,
        onProgress: (received, total) => {
          setUploadedBytes(received);
          setTotalBytes(total);
        },
      });
      setPhase('analyzing');
      const analysis = await analyzeUploadSession(session.sessionId);
      setPhase('idle');
      onAnalyzed({ session, analysis });
    } catch (err) {
      if (controller.signal.aborted) {
        setPhase('idle');
        return;
      }
      const msg = await extractApiErrorMessage(err);
      setErrorMessage(msg);
      setPhase('idle');
    } finally {
      abortRef.current = null;
    }
  };

  const handleCancelUpload = () => {
    abortRef.current?.abort();
    setPhase('idle');
  };

  const progressPct =
    totalBytes > 0
      ? Math.min(100, Math.round((uploadedBytes / totalBytes) * 100))
      : 0;

  return (
    <Card withBorder p="lg" radius="sm" data-testid="upload-select-step">
      <Stack gap="md">
        {!canUpload && (
          <Alert variant="warning" title="Read-only upload access">
            Your role can view import job status, but uploading new files
            requires full file upload permission.
          </Alert>
        )}

        {errorMessage && (
          <Alert
            variant="danger"
            title="Upload failed"
            data-testid="upload-error-alert"
          >
            {errorMessage}
          </Alert>
        )}

        <Dropzone
          disabled={!canUpload || phase !== 'idle'}
          maxSize={maxBytes}
          multiple={false}
          onDrop={files => {
            void handleFile(files.at(0));
          }}
          onReject={rejections => {
            const firstErr = rejections.at(0)?.errors.at(0)?.message;
            setErrorMessage(
              firstErr ??
                `File rejected. Maximum upload size is ${formatByteSize(maxBytes)}.`,
            );
          }}
          inputProps={{ 'aria-label': 'Upload file input' }}
          data-testid="upload-dropzone"
        >
          <Group
            justify="center"
            gap="md"
            mih={140}
            style={{ pointerEvents: 'none' }}
          >
            <Dropzone.Accept>
              <IconUpload size={36} />
            </Dropzone.Accept>
            <Dropzone.Reject>
              <IconX size={36} />
            </Dropzone.Reject>
            <Dropzone.Idle>
              <IconFileText size={36} />
            </Dropzone.Idle>

            <Stack gap={4}>
              <Text size="md" fw={500}>
                Drag a file here or click to browse
              </Text>
              <Text size="xs" style={{ color: 'var(--color-text-muted)' }}>
                Supports {ACCEPTED_EXTENSIONS_HINT} (up to{' '}
                {formatByteSize(maxBytes)}).
              </Text>
            </Stack>
          </Group>
        </Dropzone>

        {phase !== 'idle' && (
          <Stack gap="xs" data-testid="upload-chunk-progress">
            <Group justify="space-between">
              <Text size="sm">
                {phase === 'uploading'
                  ? `Uploading ${selectedName ?? 'file'} (${formatByteSize(uploadedBytes)} / ${formatByteSize(totalBytes)})`
                  : `Analyzing ${selectedName ?? 'file'}...`}
              </Text>
              {phase === 'uploading' && (
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={handleCancelUpload}
                >
                  Cancel
                </Button>
              )}
            </Group>
            <Progress
              value={phase === 'analyzing' ? 100 : progressPct}
              animated={phase === 'analyzing'}
            />
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
