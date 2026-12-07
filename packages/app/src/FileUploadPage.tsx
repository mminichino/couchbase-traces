import { useState } from 'react';
import Head from 'next/head';
import type {
  AnalysisResult,
  UploadMapping,
} from '@couchbase-traces/common-utils/dist/fileUpload';
import { Alert, Container, Stack, Stepper } from '@mantine/core';

import { usePageTitle } from '@/brand';
import { AnalyzePreviewStep } from '@/components/FileUpload/AnalyzePreviewStep';
import { ImportStatusStep } from '@/components/FileUpload/ImportStatusStep';
import { RecentUploadJobsCard } from '@/components/FileUpload/RecentUploadJobsCard';
import { SelectFileStep } from '@/components/FileUpload/SelectFileStep';
import { TargetSourceStep } from '@/components/FileUpload/TargetSourceStep';
import { PageHeader } from '@/components/PageHeader';
import {
  type UploadJobSummary,
  type UploadSessionMeta,
  useUploadConfig,
  useUploadJobs,
} from '@/fileUploadApi';
import { withAppNav } from '@/layout';
import { usePrivileges } from '@/usePrivileges';

const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;

export function FileUploadPage() {
  const title = usePageTitle('Upload file');
  const { can } = usePrivileges();
  const canReadUploads = can('fileUpload', 'read');
  const canUpload = can('fileUpload', 'all');

  const { data: configData } = useUploadConfig(canReadUploads);
  const { data: jobsData } = useUploadJobs(canReadUploads);
  const maxBytes = configData?.maxBytes ?? DEFAULT_MAX_BYTES;

  const [step, setStep] = useState(0);
  const [session, setSession] = useState<UploadSessionMeta | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [mapping, setMapping] = useState<UploadMapping | null>(null);
  const [activeJob, setActiveJob] = useState<UploadJobSummary | null>(null);

  const resetWizard = () => {
    setStep(0);
    setSession(null);
    setAnalysis(null);
    setMapping(null);
    setActiveJob(null);
  };

  return (
    <div
      data-testid="file-upload-page"
      style={{ display: 'flex', flexDirection: 'column', minHeight: '100%' }}
    >
      <Head>
        <title>{title}</title>
      </Head>
      <PageHeader title="Upload file" />
      <Container maw={1200} w="100%" py="md">
        {!canReadUploads ? (
          <Alert
            variant="danger"
            title="Access denied"
            data-testid="upload-access-denied"
          >
            You do not have permission to upload files in this team.
          </Alert>
        ) : (
          <Stack gap="lg">
            <Stepper
              active={step}
              size="xs"
              allowNextStepsSelect={false}
              data-testid="upload-wizard-stepper"
            >
              <Stepper.Step
                label="Select file"
                description="CSV, NDJSON, JSON, or logs"
              />
              <Stepper.Step
                label="Preview and map"
                description="Fields, types, and timestamps"
              />
              <Stepper.Step
                label="Choose target"
                description="Existing or new source"
              />
              <Stepper.Step label="Import" description="Background ingestion" />
            </Stepper>

            {step === 0 && (
              <SelectFileStep
                maxBytes={maxBytes}
                canUpload={canUpload}
                onAnalyzed={({
                  session: nextSession,
                  analysis: nextAnalysis,
                }) => {
                  setSession(nextSession);
                  setAnalysis(nextAnalysis);
                  setMapping(nextAnalysis.suggestedMapping);
                  setStep(1);
                }}
              />
            )}

            {step === 1 && session && analysis && mapping && (
              <AnalyzePreviewStep
                sessionId={session.sessionId}
                fileName={session.fileName}
                analysis={analysis}
                mapping={mapping}
                onChangeMapping={setMapping}
                onReanalyzed={(nextAnalysis, nextMapping) => {
                  setAnalysis(nextAnalysis);
                  setMapping(nextMapping);
                }}
                onBack={() => setStep(0)}
                onNext={() => setStep(2)}
              />
            )}

            {step === 2 && session && analysis && mapping && (
              <TargetSourceStep
                sessionId={session.sessionId}
                fileName={session.fileName}
                fields={analysis.fields}
                mapping={mapping}
                onChangeMapping={setMapping}
                canProvisionSources={configData?.canProvisionSources !== false}
                onBack={() => setStep(1)}
                onStarted={job => {
                  setActiveJob(job);
                  setStep(3);
                }}
              />
            )}

            {step === 3 && activeJob && (
              <ImportStatusStep
                initialJob={activeJob}
                canCancel={canUpload}
                onReset={resetWizard}
              />
            )}

            <RecentUploadJobsCard
              jobs={jobsData?.jobs ?? []}
              onInspectJob={job => {
                setActiveJob(job);
                setStep(3);
              }}
            />
          </Stack>
        )}
      </Container>
    </div>
  );
}

FileUploadPage.getLayout = withAppNav;

export default FileUploadPage;
