/**
 * brand.ts — every name, word and price shown on the landing page lives here.
 *
 * Why this file exists:
 *   - The product name is Docredi (chosen by the owner on Dec 15, 2026 ET;
 *     "Compliance Passport" was only a working name). Changing `name` below
 *     renames the whole site.
 *   - The plan is one brand per industry. Each industry gets its own `Brand`
 *     object (Michigan adult foster care first, Philadelphia food trucks next).
 *     The page code never mentions an industry; it only reads from here.
 *     That follows house rule 3 ("rules are data") for marketing copy too.
 *
 * To pick which brand the site shows, set the environment variable
 * NEXT_PUBLIC_BRAND to one of the keys in `BRANDS` (for example "afc" or
 * "foodtruck"). If it is missing, the site shows "afc".
 *
 * Nothing here is a compliance rule. Real rules live in the rule packs
 * (`rule-packs/` at the top of the repository). The examples below are only
 * marketing examples drawn from those packs.
 */

/** One step in the "How it works" section. */
export type Step = { title: string; body: string };

/** One feature card. `icon` is the name of an icon in components/icons.tsx. */
export type Feature = {
  icon: 'upload' | 'sparkles' | 'bell' | 'folder' | 'share' | 'users';
  title: string;
  body: string;
};

/** One price plan. `price` is a display string so "Coming soon" also works. */
export type Plan = {
  name: string;
  price: string;
  unit: string;
  blurb: string;
  perks: string[];
  highlight?: boolean; // true = draw this card larger and brighter
};

/** One row in the floating "passport" preview card in the hero. */
export type PreviewItem = {
  label: string;
  person: string;
  status: 'met' | 'expiring_soon' | 'expired' | 'upcoming';
  note: string;
};

/** Everything one industry brand needs to fill the landing page. */
export type Brand = {
  /** Product name, shown in the logo, page titles and footer. */
  name: string;
  /** One short line under the name in the footer and browser tab. */
  tagline: string;
  /** Tiny label above the big headline, e.g. who it is for. */
  eyebrow: string;
  /** The big headline. Words between * stars * get the gradient color. */
  headline: string;
  /** The paragraph under the headline. */
  subhead: string;
  /** Who we are talking to, used in a few sentences ("operators", "trucks"). */
  audience: string;
  /** Small reassurance line under the hero buttons. */
  ctaNote: string;
  /** Example credentials floating in the hero preview card. */
  preview: { title: string; subtitle: string; items: PreviewItem[] };
  /** Short phrases scrolling in the "what we track" strip. */
  tracks: string[];
  steps: Step[];
  features: Feature[];
  plans: Plan[];
  /** Shown under the price cards. */
  pricingNote: string;
  faqs: { q: string; a: string }[];
  /** Other industries, shown as "coming next". */
  comingNext: string[];
  /** Settings for the signed-in dashboard (/app). See AppSettings below. */
  app: AppSettings;
};

/**
 * One section of the dashboard's menu, e.g. "Homes" or "Staff". Each
 * section lists one subject kind from the rule pack (house rule 3: the
 * rule pack says what kinds exist; this only says what to call them).
 */
export type AppSection = {
  /** The subject kind from the rule pack, e.g. "home" or "person". */
  kind: string;
  /** The address part, e.g. "homes" gives /app/homes. */
  path: string;
  /** Menu label, plural, e.g. "Homes". */
  label: string;
  /** One of them, e.g. "Home" or "Staff member". */
  singular: string;
  /** Hint shown in the "name" box when adding one. */
  namePlaceholder: string;
};

/** Dashboard settings for one brand. */
export type AppSettings = {
  /** The rule pack a new company turns on, e.g. us-mi-afc. */
  rulePackId: string;
  /** Menu sections, in order. The first one is the "places" list. */
  sections: AppSection[];
  /** The subject kind whose records people can be invited to (the workers). */
  inviteKind: string;
  /**
   * The first sign-in question "Do you also work in your homes?" (owner's
   * ask, Dec 16, 2026 ET). A yes adds the person who set up the company as
   * one of the inviteKind records (e.g. a staff member), linked to their
   * own login, so their own trainings are tracked too. Leave it out for a
   * brand where that question makes no sense (e.g. food trucks, where the
   * records people sign in to are businesses, not workers).
   * Only the words live here; which answers are pre-ticked comes from the
   * rule pack's "suggested_for_owner" (house rule 3).
   */
  selfAsStaff?: {
    /** The yes/no question, e.g. "Do you also work in your homes?". */
    question: string;
    /** One or two sentences under it saying why we ask. */
    why: string;
  };
};

/**
 * Michigan adult foster care. This is the first market.
 * Pricing for AFC is NOT decided yet, so the cards say so honestly.
 */
const afc: Brand = {
  name: 'Docredi', // The product name. Change it here to rename the site.
  tagline: 'Staff and home compliance for adult foster care',
  eyebrow: 'Built for Michigan adult foster care',
  headline: 'Never be caught off guard by an *expired credential* again.',
  subhead:
    'Upload a certificate, and we read the dates, track every renewal for every staff member and home, remind the right person before anything lapses, and build your audit packet in one click.',
  audience: 'AFC operators',
  ctaNote: 'No card needed. Set up your first home in minutes.',
  preview: {
    title: 'Maple Street Home',
    subtitle: '12 staff · 1 license',
    items: [
      { label: 'CPR with hands-on demo', person: 'J. Rivera', status: 'met', note: 'Good through Aug 2027' },
      { label: 'Medication administration', person: 'A. Chen', status: 'expiring_soon', note: 'Renew in 21 days' },
      { label: 'Fire drill, 11 p.m. shift', person: 'Home', status: 'upcoming', note: 'Due this quarter' },
      { label: "Driver's license", person: 'D. Okafor', status: 'expired', note: 'Lapsed 3 days ago' },
    ],
  },
  tracks: [
    'First aid',
    'CPR',
    'Medication administration',
    'Resident rights',
    'Annual 16 training hours',
    'Health screenings',
    'Background checks',
    "Driver's licenses",
    'Fire and emergency drills',
    'AFC home license',
  ],
  steps: [
    {
      title: 'Snap or upload',
      body: 'Take a photo of a certificate or drop in a PDF. Staff can send their own from a phone.',
    },
    {
      title: 'We read the dates',
      body: 'AI pulls out the issue and expiration dates. A person checks anything unclear before it counts.',
    },
    {
      title: 'Reminders go out',
      body: 'The right staff member and manager get email or text reminders well before anything lapses.',
    },
    {
      title: 'Audit ready',
      body: 'When licensing visits, export a clean packet for any home or staff member in one click.',
    },
  ],
  features: [
    {
      icon: 'sparkles',
      title: 'Reads documents for you',
      body: 'No typing dates by hand. Uploads are checked for safety, then read, then confirmed.',
    },
    {
      icon: 'bell',
      title: 'Reminders that escalate',
      body: 'Early nudges to staff, then a heads-up to managers if nothing changes.',
    },
    {
      icon: 'users',
      title: 'Every staff member, every home',
      body: 'See who is good, who is close, and who is overdue across all your homes at a glance.',
    },
    {
      icon: 'folder',
      title: 'One-click audit packets',
      body: 'Organized, dated proof for each requirement, ready to print or send.',
    },
    {
      icon: 'share',
      title: 'A shareable passport',
      body: 'Staff carry a verified record of their credentials that they can show to any employer.',
    },
    {
      icon: 'upload',
      title: 'Rules kept current',
      body: 'State rules live in a reviewed rule pack, so when the rules change, your checklist does too.',
    },
  ],
  plans: [
    {
      name: 'Founding homes',
      price: 'Coming soon',
      unit: '',
      blurb: 'Our first Michigan homes get founding pricing, locked in for life.',
      perks: ['All staff credentials', 'Home license and drills', 'Email and text reminders', 'Audit packets'],
      highlight: true,
    },
    {
      name: 'Multi-home operators',
      price: 'Talk to us',
      unit: '',
      blurb: 'Running several homes? We will set you up across all of them.',
      perks: ['Everything in Founding', 'Dashboard across homes', 'Manager roles', 'Priority help'],
    },
  ],
  pricingNote: 'Join the early list and you will hear about founding pricing first. No card needed to sign up.',
  faqs: [
    {
      q: 'Do you store Social Security numbers or background-check reports?',
      a: 'No. We deliberately hold as little as possible. We never store Social Security numbers, bank or card numbers, full license numbers, or background-check reports, and we delete document originals after they are reviewed.',
    },
    {
      q: 'Where do the rules come from?',
      a: 'From Michigan adult foster care licensing rules, written into a reviewed rule pack. Each requirement links back to its source so you can check it yourself.',
    },
    {
      q: 'Can my staff use it on their phones?',
      a: 'Yes. Staff can upload a photo of a certificate from any phone, and they get reminders by text or email.',
    },
    {
      q: 'Is this legal advice?',
      a: 'No. We help you track and prove what the rules ask for. Your licensing consultant has the final word.',
    },
  ],
  comingNext: ['Philadelphia food trucks', 'More states for adult foster care'],
  app: {
    rulePackId: 'us-mi-afc',
    sections: [
      { kind: 'home', path: 'homes', label: 'Homes', singular: 'Home', namePlaceholder: 'e.g. Maple Street home' },
      { kind: 'person', path: 'staff', label: 'Staff', singular: 'Staff member', namePlaceholder: 'e.g. Jane D.' },
    ],
    inviteKind: 'person',
    selfAsStaff: {
      question: 'Do you also work in your homes?',
      why:
        'Many owners are also the licensee or administrator, and Michigan has training requirements for that role too. Say yes and we will track yours alongside your staff, and remind you before anything runs out.',
    },
  },
};

/**
 * Philadelphia food trucks. Next market. Prices come from project-goals.
 * Not shown unless NEXT_PUBLIC_BRAND=foodtruck.
 */
const foodtruck: Brand = {
  // The food truck brand uses the same name for now. The plan is one brand
  // per industry, so this may get its own name before that market opens.
  name: 'Docredi',
  tagline: 'Permits and licenses for food trucks, handled',
  eyebrow: 'Built for Philadelphia food trucks',
  headline: 'Keep every permit current and *roll up to any event* ready.',
  subhead:
    'Upload your licenses once. We track every renewal, remind you before anything lapses, and give organizers a passport that proves you are good to go.',
  audience: 'food truck owners',
  ctaNote: 'No card needed. Add your truck in minutes.',
  preview: {
    title: 'Taco Norte',
    subtitle: '1 truck · Philadelphia',
    items: [
      { label: 'Commercial Activity License', person: 'Business', status: 'met', note: 'Active' },
      { label: 'Retail Food, Non-Permanent', person: 'Truck', status: 'expiring_soon', note: 'Renew in 30 days' },
      { label: 'Special vending district', person: 'Truck', status: 'upcoming', note: 'Apply by March' },
      { label: 'Plan review', person: 'Truck', status: 'met', note: 'Approved' },
    ],
  },
  tracks: ['Commercial Activity License', 'Food license', 'Plan review', 'Vending district', 'Fire safety', 'Insurance'],
  steps: afc.steps,
  features: afc.features,
  plans: [
    {
      name: 'Truck',
      price: '$29',
      unit: '/truck/mo',
      blurb: 'First 25 founding trucks pay $19 for life.',
      perks: ['All permits and licenses', 'Reminders', 'Shareable passport'],
      highlight: true,
    },
    {
      name: 'Organizer',
      price: '$99',
      unit: '/mo',
      blurb: 'For breweries and markets that host trucks.',
      perks: ['See every truck’s status', 'Event check-in', 'First 10 free for a season'],
    },
  ],
  pricingNote: 'Festivals from $99 per event.',
  faqs: afc.faqs.slice(0, 1).concat(afc.faqs.slice(2)),
  comingNext: ['Los Angeles County', 'More cities'],
  app: {
    rulePackId: 'us-pa-food-truck',
    sections: [
      { kind: 'business', path: 'businesses', label: 'Businesses', singular: 'Business', namePlaceholder: 'e.g. Sunny Tacos LLC' },
      { kind: 'vehicle', path: 'trucks', label: 'Trucks', singular: 'Truck', namePlaceholder: 'e.g. Truck 1' },
    ],
    inviteKind: 'business',
  },
};

/** All brands, keyed by the value of NEXT_PUBLIC_BRAND. */
export const BRANDS = { afc, foodtruck } as const;

/**
 * getBrand — picks the brand to show.
 * Takes nothing (reads NEXT_PUBLIC_BRAND). Returns a Brand.
 * Falls back to "afc" for a missing or unknown value so the site never breaks.
 */
export function getBrand(): Brand {
  const key = process.env.NEXT_PUBLIC_BRAND as keyof typeof BRANDS | undefined;
  return (key && BRANDS[key]) || BRANDS.afc;
}
