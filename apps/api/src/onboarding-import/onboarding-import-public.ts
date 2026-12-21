/** File type sniffing by magic bytes and the malware scanner port, shared with OB-14 + CMS DAM (R11-03). */
export { sniff, MockMalwareScanner, MALWARE_SCANNER } from './lib/file-scan';
export type { MalwareScanner, MalwareScanOutcome } from './lib/file-scan';
export { readTabularUpload } from './lib/tabular-upload';
export type { TabularUpload } from './lib/tabular-upload';
export type { ParsedTable } from './lib/csv';
export { OnboardingImportModule } from './onboarding-import.module';
export { OnboardingImportService } from './onboarding-import.service';
