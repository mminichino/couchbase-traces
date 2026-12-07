import {
  buildFeaturesMap,
  type CreateRoleBody,
  type RoleApiResponse,
} from '@couchbase-traces/common-utils/dist/rbac';
import {
  SourceKind,
  type TSource,
} from '@couchbase-traces/common-utils/dist/types';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import {
  draftToSourceGrant,
  parsePrincipalAttributesText,
  sourceGrantToDraft,
  validateGrantDraft,
  validateRowFilterTemplates,
} from '@/components/TeamSettings/SecuritySection/grantDraft';
import { RoleEditorModal } from '@/components/TeamSettings/SecuritySection/RoleEditorModal';

const mockPreviewMutate = jest.fn();
const mockPreviewReset = jest.fn();
let mockPreviewData: { data: Record<string, unknown> } | undefined;

const MOCK_SOURCES: TSource[] = [
  {
    id: 'src-logs-1',
    name: 'Logs Prod',
    kind: SourceKind.Log,
    connection: 'conn-1',
    from: {
      databaseName: 'otel',
      scopeName: 'default',
      tableName: 'otel_logs',
    },
    timestampValueExpression: 'Timestamp',
    defaultTableSelectExpression: 'Timestamp, Body',
  },
];

jest.mock('@/source', () => ({
  useSources: () => ({ data: MOCK_SOURCES, isLoading: false }),
}));

jest.mock('@/hooks/useMetadata', () => ({
  useAllFields: () => ({
    data: [
      { path: ['ServiceName'], type: 'string', jsType: 'string' },
      {
        path: ['LogAttributes', 'http.method'],
        type: 'string',
        jsType: 'string',
      },
    ],
    isLoading: false,
  }),
}));

jest.mock('@/usePrivileges', () => ({
  usePreviewRole: () => ({
    mutate: mockPreviewMutate,
    reset: mockPreviewReset,
    isPending: false,
    data: mockPreviewData,
  }),
}));

describe('grantDraft helpers & RoleEditorModal RLS/FLS support', () => {
  beforeEach(() => {
    mockPreviewMutate.mockClear();
    mockPreviewReset.mockClear();
    mockPreviewData = undefined;
  });

  it('validates row filter templates and round-trips restricted SourceGrant drafts', () => {
    expect(validateRowFilterTemplates('ServiceName:{{user.email}}')).toBeNull();
    expect(
      validateRowFilterTemplates('ServiceName:{{user.attributes.dept}}'),
    ).toBeNull();
    expect(validateRowFilterTemplates('ServiceName:{{user.email')).toMatch(
      /Unbalanced/i,
    );
    expect(validateRowFilterTemplates('ServiceName:{{system.secret}}')).toMatch(
      /Unsupported/i,
    );

    const draft = sourceGrantToDraft(
      {
        sourcePatterns: ['Logs Prod'],
        privileges: ['read', 'createDoc'],
        rowFilter: {
          language: 'lucene',
          expression: 'ServiceName:{{user.attributes.service}}',
        },
        fieldGrant: {
          allow: ['ServiceName', 'LogAttributes.http.*'],
          except: ['LogAttributes.http.token'],
        },
      },
      'g-0',
    );
    expect(validateGrantDraft(draft)).toBeNull();
    expect(draftToSourceGrant(draft)).toEqual({
      sourcePatterns: ['Logs Prod'],
      privileges: ['read', 'createDoc'],
      rowFilter: {
        language: 'lucene',
        expression: 'ServiceName:{{user.attributes.service}}',
      },
      fieldGrant: {
        allow: ['ServiceName', 'LogAttributes.http.*'],
        except: ['LogAttributes.http.token'],
      },
    });

    expect(
      parsePrincipalAttributesText(
        'dept = checkout\nregions = us-east, eu-west',
      ),
    ).toEqual({
      dept: 'checkout',
      regions: ['us-east', 'eu-west'],
    });
  });

  it('edits row filters, field grants, blocks invalid templates, and previews effective role access', async () => {
    const onSave = jest.fn<void, [CreateRoleBody, string | undefined]>();
    const existingRole: RoleApiResponse = {
      id: 'role-checkout',
      name: 'Checkout Scoped',
      description: 'Scoped reader',
      builtIn: false,
      superuser: false,
      features: buildFeaturesMap('read'),
      subFeatures: {
        searchExportData: false,
        dashboardsExportData: false,
        dashboardsExportPdf: false,
      },
      teamAdmin: { manageTeam: false, manageSecurity: false },
      sourceGrants: [
        {
          sourcePatterns: ['Logs Prod'],
          privileges: ['read'],
          rowFilter: {
            language: 'lucene',
            expression: 'ServiceName:"checkout"',
          },
          fieldGrant: {
            allow: ['ServiceName', 'SeverityText'],
            except: ['LogAttributes.secret'],
          },
        },
      ],
      systemKeyspaces: false,
    };

    mockPreviewData = {
      data: {
        valid: true,
        unrestrictedRows: false,
        unrestrictedFields: false,
        visibleColumns: ['Timestamp', 'ServiceName', 'SeverityText'],
        alwaysAllowedFields: ['Timestamp', 'TraceId'],
        renderedSql:
          'SELECT `d`.`ServiceName` FROM `otel`.`default`.`otel_logs` AS `d`',
        sampleRows: [
          { Timestamp: '2026-01-01T00:00:00Z', ServiceName: 'checkout' },
        ],
      },
    };

    renderWithMantine(
      <RoleEditorModal
        state={{ mode: 'edit', role: existingRole }}
        isSaving={false}
        onClose={jest.fn()}
        onSave={onSave}
      />,
    );

    const exprInput = screen.getByTestId('row-filter-expression-grant-0');
    expect(exprInput).toHaveValue('ServiceName:"checkout"');

    // Unbalanced placeholder disables Save role
    fireEvent.change(exprInput, {
      target: { value: 'ServiceName:{{user.email' },
    });
    expect(screen.getByTestId('role-save-button')).toBeDisabled();

    // Valid templated placeholder re-enables Save role
    fireEvent.change(exprInput, {
      target: { value: 'ServiceName:{{user.attributes.dept}}' },
    });
    expect(screen.getByTestId('role-save-button')).not.toBeDisabled();

    // M10: team placeholders are ids only, and `{{user.teams}}` is flagged.
    expect(screen.getByTestId('row-filter-team-help')).toHaveTextContent(
      /team ids, not names/i,
    );
    expect(
      screen.queryByTestId('row-filter-user-teams-warning'),
    ).not.toBeInTheDocument();
    fireEvent.change(exprInput, {
      target: { value: 'TeamId:{{user.teams}}' },
    });
    expect(
      screen.getByTestId('row-filter-user-teams-warning'),
    ).toBeInTheDocument();
    fireEvent.change(exprInput, {
      target: { value: 'ServiceName:{{user.attributes.dept}}' },
    });
    // Open preview drawer and trigger preview mutation
    fireEvent.click(screen.getByTestId('preview-grant-grant-0'));
    const runBtn = await screen.findByTestId('run-role-preview-button');
    fireEvent.click(runBtn);
    expect(mockPreviewMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceId: 'src-logs-1',
        dryRun: false,
      }),
      expect.any(Object),
    );
    expect(screen.getByTestId('role-preview-results')).toBeInTheDocument();

    // Save role and verify rowFilter + fieldGrant round-trip
    fireEvent.click(screen.getByTestId('role-save-button'));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const [savedBody, savedId] = onSave.mock.calls[0]!;
    expect(savedId).toBe('role-checkout');
    expect(savedBody.sourceGrants).toEqual([
      {
        sourcePatterns: ['Logs Prod'],
        privileges: ['read'],
        rowFilter: {
          language: 'lucene',
          expression: 'ServiceName:{{user.attributes.dept}}',
        },
        fieldGrant: {
          allow: ['ServiceName', 'SeverityText'],
          except: ['LogAttributes.secret'],
        },
      },
    ]);
  });
});
