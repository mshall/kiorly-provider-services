// OB-14 self-service applicant portal (kiorly.provider_applicant_portal): the applicant's one application on the OB-09 provider-application engine.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "@/api/client";

type R<D> = Promise<{ data?: D; error?: unknown; response: Response }>;
type O = { body?: unknown; headers?: Record<string, string> };
const raw = api as unknown as { GET<D>(p: string, o?: O): R<D>; POST<D>(p: string, o?: O): R<D>; PUT<D>(p: string, o?: O): R<D>; DELETE<D>(p: string, o?: O): R<D> };

export type Mode = "A" | "B" | "C" | "D";
export type Vertical = "CLINIC" | "NURSE" | "PHYSIO" | "PHARMACY" | "LAB" | "RADIOLOGY" | "DENTAL";
export interface Setup { market?: string; providerType?: "PROFESSIONAL" | "ORGANISATION"; organizationType?: string; verticals?: Vertical[]; mode?: Mode }
export interface Question { key: string; section: "ORGANISATION" | "CREDENTIALS"; type: "text" | "number" | "date" | "select"; required: boolean; label: string; pattern?: string; maxLength?: number; min?: number; max?: number; options?: string[]; future?: boolean; forDocuments: string[] }
export type StepKey = "ACCOUNT" | "SETUP" | "ORGANISATION" | "CREDENTIALS" | "DOCUMENTS" | "REVIEW";
export type DocState = "MISSING" | "UPLOADED" | "IN_REVIEW" | "ACCEPTED" | "NEEDS_REPLACEMENT" | "EXPIRED";
/** D-67: the public-safe rejection explanation the applicant sees (reason code + mandatory requirements still not accepted). */
export type RejectionReason = "MISSING_DOCUMENTS" | "DOCUMENTS_NOT_ACCEPTED" | "INFORMATION_MISMATCH" | "REQUIREMENTS_NOT_MET" | "VERIFICATION_NOT_CONFIRMED" | "NOT_APPROVED";
export interface MissingRequirement { key: string; kind: "DOCUMENT" | "CREDENTIAL"; state: DocState | "IN_REVIEW" | "WAITING" | "CHECKING" | "NOT_CONFIRMED" | "LAPSED" }
export interface Rejection { reasonCode: RejectionReason; messageKey: string; missingRequirements: MissingRequirement[] }
export interface Draft {
  draftId: string; version: number; role: "OWNER" | "ASSISTANT"; assistantName?: string;
  setup: Setup; answers: Record<string, string | number>; plan: { questions: Question[]; documents: string[]; policyVersion: string };
  application: { applicationId: string; status: string; verificationMode: string; createdAt: string; updatedAt: string; expiresAt: string } | null;
  editable: boolean;
  documents: { key: string; kind: string; required: boolean; evidenceOnly: boolean; state: DocState; canUpload: boolean; file: { id: string; name: string; sizeBytes: number; uploadedAt: string; byAssistant: boolean } | null }[];
  credentials: { key: string; state: "WAITING" | "CHECKING" | "CONFIRMED" | "NOT_CONFIRMED" | "LAPSED"; dependsOn: string[] }[];
  progress: { steps: { key: StepKey; done: boolean }[]; remaining: StepKey[]; percent: number; next: StepKey | null };
  needsFromYou: string[]; correctionReason: string | null; rejection: Rejection | null; timeline: { at: string; status: string }[];
  assistants: { assistId: string; name: string | null; until: string }[]; maxDocumentBytes: number;
}
export interface Me { account: { verified: boolean; email: string | null; hasPhone: boolean; name: string | null }; draft: Draft | null }

const enc = encodeURIComponent;
const hdr = (assistId?: string) => (assistId ? { headers: { "X-Kiorly-Assist": assistId } } : {});
export const MAX_BYTES = 5 * 1024 * 1024;

export const useApplicantMe = () => useQuery({ queryKey: ["applicant", "me"], retry: 0, queryFn: () => unwrap(raw.GET<Me>("/api/v1/applicant/me")) });
export const useAssistedDraft = (draftId: string, assistId: string) => useQuery({ queryKey: ["applicant", "assist", draftId], retry: 0, enabled: !!draftId && !!assistId, queryFn: () => unwrap(raw.GET<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}`, hdr(assistId))) });

/** All writes refresh the cached view with the server's answer (the server is the source of truth for progress and states). */
function useWrite<A>(fn: (a: A) => Promise<Draft>, assist?: { draftId: string; assistId: string }) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: (d) => {
    if (assist) qc.setQueryData(["applicant", "assist", assist.draftId], d);
    else qc.setQueryData<Me>(["applicant", "me"], (m) => (m ? { ...m, draft: d } : m));
  } });
}
export const useStart = () => { const qc = useQueryClient(); return useMutation({ mutationFn: (locale: "ar" | "en") => unwrap(raw.POST<Draft>("/api/v1/applicant/drafts", { body: { locale } })), onSuccess: (d) => qc.setQueryData<Me>(["applicant", "me"], (m) => (m ? { ...m, draft: d } : m)) }); };
export const useSave = (draftId: string, assistId?: string) => useWrite((b: { version: number; setup?: Setup; answers?: Record<string, string | number> }) => unwrap(raw.PUT<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}`, { body: b, ...hdr(assistId) })), assistId ? { draftId, assistId } : undefined);
export const useCreateApplication = (draftId: string) => useWrite(() => unwrap(raw.POST<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}/application`)));
export const useUpload = (draftId: string, assistId?: string) => useWrite((b: { taskKey: string; fileName: string; mimeType: string; contentBase64: string }) => unwrap(raw.POST<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}/documents`, { body: b, ...hdr(assistId) })), assistId ? { draftId, assistId } : undefined);
export const useSubmit = (draftId: string) => useWrite(() => unwrap(raw.POST<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}/submit`, { body: { declaration: true } })));
export const useResubmit = (draftId: string) => useWrite(() => unwrap(raw.POST<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}/resubmit`)));
export const useWithdraw = (draftId: string) => { const qc = useQueryClient(); return useMutation({ mutationFn: () => unwrap(raw.POST<{ withdrawn: boolean }>(`/api/v1/applicant/drafts/${enc(draftId)}/withdraw`, { body: { confirm: true } })), onSuccess: () => qc.invalidateQueries({ queryKey: ["applicant", "me"] }) }); };
export const useAssistCode = (draftId: string) => useMutation({ mutationFn: () => unwrap(raw.POST<{ assistId: string; code: string; codeExpiresAt: string }>(`/api/v1/applicant/drafts/${enc(draftId)}/assist-codes`)) });
export const useRevokeAssist = (draftId: string) => useWrite((assistId: string) => unwrap(raw.DELETE<Draft>(`/api/v1/applicant/drafts/${enc(draftId)}/assists/${enc(assistId)}`)));
export const useRedeem = () => useMutation({ mutationFn: (code: string) => unwrap(raw.POST<{ assistId: string; draftId: string; expiresAt: string }>("/api/v1/applicant/assist/redeem", { body: { code } })) });
export const useMyAssists = () => useQuery({ queryKey: ["applicant", "assists"], queryFn: () => unwrap(raw.GET<{ assistId: string; draftId: string; expiresAt: string }[]>("/api/v1/applicant/assist")) });
export const documentUrl = (draftId: string, docId: string) => `/api/v1/applicant/drafts/${enc(draftId)}/documents/${enc(docId)}`;

/** File to base64 in the browser (FileReader; no data URL prefix). */
export const fileToBase64 = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = () => rej(r.error); r.readAsDataURL(f); });

export const VERTICALS: Vertical[] = ["CLINIC", "DENTAL", "PHYSIO", "NURSE", "PHARMACY", "LAB", "RADIOLOGY"];
export const ORG_TYPES = { PROFESSIONAL: ["INDEPENDENT_PROFESSIONAL"], ORGANISATION: ["SINGLE_BRANCH", "MULTI_BRANCH", "MULTI_VERTICAL", "ENTERPRISE_GROUP", "HOSPITAL", "FRANCHISE", "DEPARTMENT"] } as const;
export const ENTERPRISE = ["MULTI_VERTICAL", "ENTERPRISE_GROUP", "HOSPITAL", "FRANCHISE", "MULTI_BRANCH"];

// OB-35: the next steps (deterministic checklist with the flag OFF; a non-clinical consultant that only proposes with it ON)
export type ChecklistItem = { kind: "VERIFY_ACCOUNT" | "CHOOSE_SETUP" | "SUBMIT" | "RESUBMIT" } | { kind: "ANSWER" | "FIX_ANSWER"; key: string; step: "ORGANISATION" | "CREDENTIALS"; code?: string } | { kind: "UPLOAD" | "REPLACE"; key: string } | { kind: "WAIT"; status: string };
export interface ConsultantAnswer { source: "CHECKLIST" | "AI"; checklist: ChecklistItem[]; proposals: { proposalId: string; kind: "ANSWER"; key: string; value: string }[]; reply?: { key: string; params?: Record<string, string | number> }; refused?: string }
export const useConsultant = (draftId: string, version: number, assistId?: string) => {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["applicant", "consultant", draftId, version], queryFn: () => unwrap(raw.POST<ConsultantAnswer>(`/api/v1/applicant/drafts/${enc(draftId)}/consultant`, { body: {}, ...hdr(assistId) })) });
  const ask = useMutation({ mutationFn: (message: string) => unwrap(raw.POST<ConsultantAnswer>(`/api/v1/applicant/drafts/${enc(draftId)}/consultant`, { body: { message }, ...hdr(assistId) })), onSuccess: (a) => qc.setQueryData(["applicant", "consultant", draftId, version], a) });
  return { q, ask };
};
export const useDecideProposal = (draftId: string) => {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (b: { proposalId: string; apply: boolean }) => unwrap(raw.POST<Draft | { discarded: boolean }>(`/api/v1/applicant/drafts/${enc(draftId)}/consultant/proposals/${enc(b.proposalId)}/${b.apply ? "apply" : "discard"}`)),
    onSuccess: (r) => { if ("draftId" in r) qc.setQueryData<Me>(["applicant", "me"], (m) => (m ? { ...m, draft: r } : m)); void qc.invalidateQueries({ queryKey: ["applicant", "consultant", draftId] }); } });
};
