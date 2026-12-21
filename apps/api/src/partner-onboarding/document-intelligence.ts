/**
 * E09 document-intelligence adapter for partner onboarding.
 * Uses the engines fixture only — never auto-verifies a credential (decisionRequired always true).
 */
import { providerOnboarding } from '@kiorly/engines';

export type DocumentAnalyseInput = {
  documentRef: string;
  mimeType: string;
  byteLength: number;
  /** Fixture hooks: filename/label tags like #blur #mismatch #tamper */
  label?: string;
};

export type DocumentAnalyseResult = providerOnboarding.DocumentIntelligenceResult & {
  advisory: true;
  engine: 'providerOnboarding.analyseDocumentFixture';
  analysedAt: string;
  nextActions: ReturnType<typeof providerOnboarding.documentNextActions>;
};

export function analysePartnerDocument(i: DocumentAnalyseInput): DocumentAnalyseResult {
  const r = providerOnboarding.analyseDocumentFixture({
    documentRef: i.documentRef.slice(0, 120),
    mimeType: i.mimeType.slice(0, 80),
    byteLength: i.byteLength,
    label: i.label?.slice(0, 200),
  }, { mode: 'FIXTURE' }); // engines 0.14.0: the fixture refuses without this explicit mode and in production (N-1)
  return {
    ...r,
    advisory: true,
    engine: 'providerOnboarding.analyseDocumentFixture',
    analysedAt: new Date().toISOString(),
    nextActions: providerOnboarding.documentNextActions(r),
  };
}
