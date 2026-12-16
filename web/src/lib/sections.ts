/**
 * sections.ts — finds a dashboard section (e.g. "Homes", "Staff") by its
 * address or by the subject kind it lists. Sections come from the brand
 * config (config/brand.ts), so no page has "home" or "person" written in it.
 */
import { getBrand, type AppSection } from '@/config/brand';

/** sectionByPath — takes "homes", returns that section or undefined. */
export function sectionByPath(path: string): AppSection | undefined {
  return getBrand().app.sections.find((s) => s.path === path);
}

/** sectionByKind — takes a subject kind ("home"), returns its section or undefined. */
export function sectionByKind(kind: string): AppSection | undefined {
  return getBrand().app.sections.find((s) => s.kind === kind);
}

/** subjectHref — takes a subject's kind and id, returns its page address. */
export function subjectHref(kind: string, id: string): string {
  const s = sectionByKind(kind);
  return s ? `/app/${s.path}/${id}` : '/app';
}
