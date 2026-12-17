/**
 * index.ts — the engine's front door. Other code (the web app, the reminder
 * job, tests) imports from here instead of reaching into individual files,
 * so the inside can be reorganized without breaking callers.
 */
export * from './dates.js';
export * from './types.js';
export { rulePackSchema, companyPolicySchema, VERIFICATION_LEVELS } from './rule-pack/schema.js';
export type { RulePack, Requirement, Condition, Source, Period, CompanyPolicy, DocumentRetention } from './rule-pack/schema.js';
export { documentRetentionFor, retainUntil, DEFAULT_RETENTION } from './rule-pack/retention.js';
export {
  loadRulePack,
  loadRulePackFile,
  loadCompanyPolicy,
  loadCompanyPolicyYaml,
  RulePackError,
  type LoadedPack,
} from './rule-pack/loader.js';
export { evaluate, STATUS_SEVERITY } from './evaluator/evaluate.js';
export { evaluateCondition, resolveFact } from './evaluator/conditions.js';
export { effectiveTimeZone, type ZoneSubject, type ZoneLink } from './subject-zone.js';
