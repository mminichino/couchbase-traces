import { createHash } from 'node:crypto';

import { type Id, isValidId } from '@/metadata/ids';
import { getDoc, parseRows, type RepoDeps } from '@/metadata/repos/docs';
import { iso, toDate } from '@/metadata/schemas/common';
import {
  type IdentityDoc,
  IdentityDocSchema,
} from '@/metadata/schemas/identity';

export type IIdentity = {
  _id: string;
  providerId: Id;
  subject: string;
  userId: Id;
  email?: string;
  name?: string;
  lastGroups: string[];
  lastLoginAt: Date;
  createdAt: Date;
  updatedAt: Date;
};

/**
 * Deterministic <100-byte Couchbase document key for `(providerId, subject)`.
 * Hashes `subject` so arbitrary-length SAML NameIDs / OIDC subjects never
 * exceed Couchbase's 250-byte key limit.
 */
export function identityKey(providerId: Id, subject: string): string {
  const digest = createHash('sha256').update(subject).digest('hex');
  return `ident::${providerId}::${digest}`;
}

function toIdentity(key: string, doc: IdentityDoc): IIdentity {
  return {
    _id: key,
    providerId: doc.providerId,
    subject: doc.subject,
    userId: doc.userId,
    email: doc.email,
    name: doc.name,
    lastGroups: doc.lastGroups,
    lastLoginAt: toDate(doc.lastLoginAt),
    createdAt: toDate(doc.createdAt),
    updatedAt: toDate(doc.updatedAt),
  };
}

export class IdentityRepository {
  private readonly now: () => Date;

  constructor(private readonly deps: RepoDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  private get kv() {
    return this.deps.kv;
  }

  async get(providerId: Id, subject: string): Promise<IIdentity | null> {
    if (!isValidId(providerId) || !subject) return null;
    const key = identityKey(providerId, subject);
    const doc = await getDoc(this.kv, IdentityDocSchema, 'identities', key);
    return doc ? toIdentity(key, doc) : null;
  }

  async upsert(input: {
    providerId: Id;
    subject: string;
    userId: Id;
    email?: string;
    name?: string;
    lastGroups?: string[];
  }): Promise<IIdentity> {
    const key = identityKey(input.providerId, input.subject);
    const at = iso(this.now());
    const existing = await getDoc(
      this.kv,
      IdentityDocSchema,
      'identities',
      key,
    );

    const doc: IdentityDoc = IdentityDocSchema.parse({
      providerId: input.providerId,
      subject: input.subject,
      userId: input.userId,
      email: input.email,
      name: input.name,
      lastGroups: input.lastGroups ?? [],
      lastLoginAt: at,
      createdAt: existing ? existing.createdAt : at,
      updatedAt: at,
    });
    await this.kv.upsert('identities', key, doc);
    return toIdentity(key, doc);
  }

  async listByUser(userId: Id): Promise<IIdentity[]> {
    if (!isValidId(userId)) return [];
    const rows = await this.deps.find.find<unknown>('identities', {
      where: { userId },
      orderBy: [{ field: 'providerId', dir: 'asc' }],
    });
    return parseRows(IdentityDocSchema, 'identities', rows, toIdentity);
  }

  async listByProvider(providerId: Id): Promise<IIdentity[]> {
    if (!isValidId(providerId)) return [];
    const rows = await this.deps.find.find<unknown>('identities', {
      where: { providerId },
      orderBy: [{ field: 'userId', dir: 'asc' }],
    });
    return parseRows(IdentityDocSchema, 'identities', rows, toIdentity);
  }

  async listAll(): Promise<IIdentity[]> {
    const rows = await this.deps.find.find<unknown>('identities', {
      present: ['userId'],
      orderBy: [{ field: 'userId', dir: 'asc' }],
    });
    return parseRows(IdentityDocSchema, 'identities', rows, toIdentity);
  }

  async remove(providerId: Id, subject: string): Promise<boolean> {
    if (!isValidId(providerId) || !subject) return false;
    return this.kv.remove('identities', identityKey(providerId, subject));
  }

  async removeByUser(userId: Id): Promise<number> {
    const items = await this.listByUser(userId);
    let removed = 0;
    for (const item of items) {
      if (await this.kv.remove('identities', item._id)) removed += 1;
    }
    return removed;
  }

  async removeByProvider(providerId: Id): Promise<number> {
    const items = await this.listByProvider(providerId);
    let removed = 0;
    for (const item of items) {
      if (await this.kv.remove('identities', item._id)) removed += 1;
    }
    return removed;
  }
}
