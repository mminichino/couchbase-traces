import { z } from 'zod';

export const ParseSamlIdpMetadataBodySchema = z
  .object({
    metadataXml: z.string().trim().min(1).max(2_000_000).optional(),
    metadataUrl: z.string().trim().url().optional(),
  })
  .refine(val => Boolean(val.metadataXml || val.metadataUrl), {
    message: 'Either metadataXml or metadataUrl is required',
  });
export type ParseSamlIdpMetadataBody = z.infer<
  typeof ParseSamlIdpMetadataBodySchema
>;

export const ParsedSamlIdpMetadataSchema = z.object({
  idpEntityId: z.string(),
  idpSsoUrl: z.string(),
  idpSloUrl: z.string().optional(),
  idpCertificatesPem: z.array(z.string()).min(1),
  nameIdFormat: z.string().optional(),
});
export type ParsedSamlIdpMetadata = z.infer<typeof ParsedSamlIdpMetadataSchema>;

export const GenerateSamlSpKeypairBodySchema = z.object({
  commonName: z.string().trim().min(1).max(128).optional(),
  validityDays: z.number().int().min(1).max(3650).default(1095),
});
export type GenerateSamlSpKeypairBody = z.infer<
  typeof GenerateSamlSpKeypairBodySchema
>;

export const GeneratedSamlSpKeypairSchema = z.object({
  privateKeyPem: z.string().min(1),
  certificatePem: z.string().min(1),
  subject: z.string(),
  notBefore: z.string(),
  notAfter: z.string(),
  fingerprintSha256: z.string(),
});
export type GeneratedSamlSpKeypair = z.infer<
  typeof GeneratedSamlSpKeypairSchema
>;
