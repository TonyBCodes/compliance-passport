/**
 * mini-pack.ts — a tiny made-up rule pack used to test engine features one
 * at a time. It belongs to no real industry ("widget makers"), which is the
 * point: the engine must work for any pack written in the format.
 *
 * miniPack() returns plain data; tests change one thing, turn it into YAML
 * with toYaml(), and load it.
 */
import { stringify } from 'yaml';

export function miniPack(): any {
  return {
    format_version: 1,
    pack: {
      id: 'test-widgets',
      name: 'Widget makers (test only)',
      version: '1.0.0',
      status: 'draft',
      jurisdiction: { country: 'US', region: 'ZZ' },
      time_zone: 'America/New_York',
      regulator: 'Imaginary Widget Board',
      last_reviewed: '2026-12-15',
    },
    subject_kinds: {
      maker: {
        description: 'A person who makes widgets.',
        attributes: {
          roles: { type: 'list', description: 'What they do.', values: ['welder', 'painter'] },
          years_experience: { type: 'number', description: 'Years on the job.' },
          licensed_since: { type: 'date', description: 'Date first licensed.' },
        },
      },
      shop: {
        description: 'A widget shop.',
        attributes: { hazardous: { type: 'boolean', description: 'Handles hazardous paint.' } },
      },
    },
    link_types: { works_at: { from: 'maker', to: 'shop', description: 'Works at the shop.' } },
    events: {
      hire: { subject_kind: 'maker', description: 'Hired.' },
      application: { subject_kind: 'maker', description: 'Applied for a permit.' },
    },
    sources: [
      { id: 'upload', description: 'An uploaded card.', held_by: 'subject', public: false, max_verification_level: 3 },
      { id: 'registry', description: 'The board registry.', held_by: 'registry', public: true, max_verification_level: 4 },
    ],
    reminders: { days_before: [30, 7, 0], send_time_local: '09:00' },
    requirements: [
      {
        id: 'w.safety',
        name: 'Safety card',
        subject_kind: 'maker',
        due: { event: 'hire', plus: { days: 10 } },
        validity: { kind: 'fixed_period', period: { years: 1 } },
        evidence: { description: 'Card', sources: ['upload', 'registry'] },
        citation: 'Test rule 1',
      },
    ],
  };
}

/** Turns pack data into YAML text, the way it would be saved in a file. */
export const toYaml = (data: unknown): string => stringify(data);
