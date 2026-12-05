import {
  type DataPrivilege,
  type FieldGrant,
  matchSourcePattern,
  resolveTemplateVariable,
  type RowFilterSpec,
  type SourceGrant,
  SourceGrantSchema,
} from '@couchbase-traces/common-utils/dist/rbac';
import type { TSource } from '@couchbase-traces/common-utils/dist/types';

export interface GrantDraft {
  keyId: string;
  patterns: string[];
  privileges: DataPrivilege[];
  rowFilterEnabled: boolean;
  rowFilterLanguage: 'lucene' | 'sqlpp';
  rowFilterExpression: string;
  fieldGrantEnabled: boolean;
  fieldAllow: string[];
  fieldExcept: string[];
}

export const RESTRICTED_ALLOWED_PRIVILEGES: ReadonlySet<DataPrivilege> =
  new Set(['read', 'createDoc']);

export function createEmptyGrantDraft(keyId: string): GrantDraft {
  return {
    keyId,
    patterns: ['*'],
    privileges: ['read'],
    rowFilterEnabled: false,
    rowFilterLanguage: 'lucene',
    rowFilterExpression: '',
    fieldGrantEnabled: false,
    fieldAllow: [],
    fieldExcept: [],
  };
}

export function sourceGrantToDraft(
  grant: SourceGrant,
  keyId: string,
): GrantDraft {
  return {
    keyId,
    patterns: [...grant.sourcePatterns],
    privileges: [...grant.privileges],
    rowFilterEnabled: grant.rowFilter != null,
    rowFilterLanguage: grant.rowFilter?.language ?? 'lucene',
    rowFilterExpression: grant.rowFilter?.expression ?? '',
    fieldGrantEnabled: grant.fieldGrant != null,
    fieldAllow: grant.fieldGrant ? [...grant.fieldGrant.allow] : [],
    fieldExcept: grant.fieldGrant?.except ? [...grant.fieldGrant.except] : [],
  };
}

export function draftToSourceGrant(draft: GrantDraft): SourceGrant | null {
  const sourcePatterns = draft.patterns.map(s => s.trim()).filter(Boolean);
  if (sourcePatterns.length === 0 || draft.privileges.length === 0) {
    return null;
  }

  const rowFilter: RowFilterSpec | null =
    draft.rowFilterEnabled && draft.rowFilterExpression.trim().length > 0
      ? {
          language: draft.rowFilterLanguage,
          expression: draft.rowFilterExpression.trim(),
        }
      : null;

  const allow = draft.fieldAllow.map(s => s.trim()).filter(Boolean);
  const except = draft.fieldExcept.map(s => s.trim()).filter(Boolean);
  const fieldGrant: FieldGrant | null =
    draft.fieldGrantEnabled && allow.length > 0
      ? {
          allow,
          ...(except.length > 0 ? { except } : {}),
        }
      : null;

  return {
    sourcePatterns,
    privileges: draft.privileges,
    ...(rowFilter ? { rowFilter } : {}),
    ...(fieldGrant ? { fieldGrant } : {}),
  };
}

export function validateRowFilterTemplates(expression: string): string | null {
  const openCount = (expression.match(/\{\{/g) ?? []).length;
  const closeCount = (expression.match(/\}\}/g) ?? []).length;
  if (openCount !== closeCount) {
    return 'Unbalanced {{...}} template placeholder in row filter.';
  }
  const matches = expression.matchAll(/\{\{([^{}]*)\}\}/g);
  for (const match of matches) {
    const raw = match[1] ?? '';
    const resolved = resolveTemplateVariable(raw, null);
    if (resolved.status === 'invalid') {
      return resolved.error;
    }
  }
  return null;
}

export function validateGrantDraft(draft: GrantDraft): string | null {
  if (draft.patterns.map(s => s.trim()).filter(Boolean).length === 0) {
    return 'Specify at least one source pattern.';
  }
  if (draft.privileges.length === 0) {
    return 'Select at least one privilege.';
  }
  if (draft.rowFilterEnabled) {
    const expr = draft.rowFilterExpression.trim();
    if (!expr) {
      return 'Enter a row filter expression or turn off row filtering.';
    }
    const tplError = validateRowFilterTemplates(expr);
    if (tplError) return tplError;
  }
  if (draft.fieldGrantEnabled) {
    const allow = draft.fieldAllow.map(s => s.trim()).filter(Boolean);
    if (allow.length === 0) {
      return 'Add at least one allowed field or turn off field restrictions.';
    }
  }
  const grant = draftToSourceGrant(draft);
  if (grant) {
    const parsed = SourceGrantSchema.safeParse(grant);
    if (!parsed.success) {
      return parsed.error.issues.map(i => i.message).join('; ');
    }
  }
  return null;
}

export function findPreviewSourceForGrant(
  draft: GrantDraft,
  sources: readonly TSource[],
): TSource | undefined {
  const patterns = draft.patterns.map(p => p.trim()).filter(Boolean);
  if (patterns.length === 0) return sources[0];
  return sources.find(src =>
    patterns.some(
      pat =>
        matchSourcePattern(pat, src.id) || matchSourcePattern(pat, src.name),
    ),
  );
}

export function parsePrincipalAttributesText(
  raw: string,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const valRaw = trimmed.slice(eqIdx + 1).trim();
    if (!key) continue;
    if (valRaw.includes(',')) {
      const parts = valRaw
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      out[key] = parts;
    } else {
      out[key] = valRaw;
    }
  }
  return out;
}
