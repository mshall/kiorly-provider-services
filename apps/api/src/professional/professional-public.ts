/** Public interface of the professional operating system. Other modules reserve practitioner time and report earnings only through these. */
export { ProfessionalModule } from './professional.module';
export { ProfessionalCalendarService, type BookingRequest } from './calendar.service';
export { ProfessionalFinanceService, EARNING_KINDS, type EarningInput } from './finance.service';
export { ProfessionalWorkspaceService, type Task, type TaskSource } from './workspace.service';
export type { FreeBusyStatus, Segment } from './availability';
