import { customerHealth, fiRoi } from '@kiorly/engines';

/**
 * V5 Part 13 adoption seam (@kiorly/engines 0.23.0): provider value (ROI) and customer health, next to the OB-36 activation rules in provider-success-core.
 * Pure pass-through to the shared engines: no controller, no persistence, no flag. Callers supply benefits, costs and usage they already hold.
 * Verified-only ROI, one improvement counts once, working capital is not profit, unmeasured is not zero.
 */
export const providerRoi = (benefits: fiRoi.Benefit[], costs: fiRoi.Cost[], opts: fiRoi.RoiOptions): fiRoi.RoiReport => fiRoi.roiReport(benefits, costs, opts);
export const providerHealth = (inputs: customerHealth.HealthInputs): customerHealth.HealthScore => customerHealth.customerHealth(inputs);
