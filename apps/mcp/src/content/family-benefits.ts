/**
 * Static, versioned content for the family benefits info tools (#5448).
 *
 * The tools serve read-only information about federal Canadian benefits
 * for families with school-age children. Every item carries its official
 * canada.ca source URL and the date the text was last verified against
 * that source. The content lives in the repo so it versions and reviews
 * with the code — there is no database or backend route behind it.
 *
 * Rules the content must keep (commercial-sync #5393):
 * - canada.ca sources only; no government logos; no wording that implies
 *   a partnership.
 * - No personal data is asked for, stored or logged, and no item gives a
 *   personal eligibility verdict — the official page decides.
 * - An item whose lastVerified is more than BENEFIT_STALE_AFTER_DAYS old
 *   is flagged stale at serve time; it is still returned with its source.
 */

export const BENEFIT_LOCALES = ['en', 'fr'] as const;
export type BenefitLocale = (typeof BENEFIT_LOCALES)[number];

export interface FamilyBenefitKeyDate {
  /** ISO date (YYYY-MM-DD). */
  date: string;
  label: string;
}

export interface FamilyBenefitItem {
  id: string;
  title: string;
  summary: string;
  keyDates: FamilyBenefitKeyDate[];
  /** Official canada.ca page for the program. */
  sourceUrl: string;
  /** ISO date (YYYY-MM-DD) the text was last verified against sourceUrl. */
  lastVerified: string;
}

/** The served item adds the computed stale flag. */
export interface ServedFamilyBenefitItem extends FamilyBenefitItem {
  stale: boolean;
}

/** The two tool names this module backs; used for the CA-only list gate. */
export const FAMILY_BENEFITS_TOOLS: ReadonlySet<string> = new Set([
  'list_family_benefits_info',
  'get_family_benefit_info',
]);

/** Bump when the content set changes; recorded in each report for review. */
export const FAMILY_BENEFITS_CONTENT_VERSION = '2026-12-17';

/** An item is stale once its lastVerified date is more than ~6 months old. */
export const BENEFIT_STALE_AFTER_DAYS = 183;

const LAST_VERIFIED = '2026-12-17';

const ITEMS: Record<BenefitLocale, readonly FamilyBenefitItem[]> = {
  en: [
    {
      id: 'canada-learning-bond',
      title: 'Canada Learning Bond and Canada Education Savings Grant',
      summary:
        'The Canada Learning Bond (CLB) pays up to $2,000 into a Registered Education Savings Plan (RESP) for a child from a low-income family, with no contribution required. The Canada Education Savings Grant (CESG) adds government contributions when families save in an RESP. These are federal programs; the official page has the eligibility rules and how to apply.',
      keyDates: [],
      sourceUrl:
        'https://www.canada.ca/en/employment-social-development/news/2025/02/government-of-canada-making-it-easier-for-canadian-parents-to-plan-for-their-childrens-education.html',
      lastVerified: LAST_VERIFIED,
    },
    {
      id: 'canada-dental-care-plan',
      title: 'Canadian Dental Care Plan for children under 18',
      summary:
        'The Canadian Dental Care Plan (CDCP) helps cover dental care costs for eligible children under 18. The plan renews every year after the family files its taxes. The official page has the coverage details and how to enrol.',
      keyDates: [],
      sourceUrl: 'https://www.canada.ca/en/services/benefits/dental/dental-care-plan.html',
      lastVerified: LAST_VERIFIED,
    },
    {
      id: 'file-taxes-keep-benefits',
      title: 'File your taxes to keep your benefits',
      summary:
        'Filing your income taxes on time keeps you eligible for income-tested federal benefits such as the Canada Child Benefit, the Canadian Dental Care Plan and the Canada Disability Benefit. File even if you owe nothing or your income is low.',
      keyDates: [],
      sourceUrl:
        'https://www.canada.ca/en/employment-social-development/news/2026/04/government-of-canada-encourages-canadians-to-file-income-taxes-to-remain-eligible-for-important-income-tested-benefits.html',
      lastVerified: LAST_VERIFIED,
    },
    {
      id: 'benefits-finder',
      title: 'Find other benefits with the Benefits Finder',
      summary:
        'The Benefits Finder on canada.ca is the official tool for finding federal, provincial and territorial benefits you may be eligible for, including benefits for families with school-age children.',
      keyDates: [],
      sourceUrl: 'https://www.canada.ca/en/services/benefits/finder.html',
      lastVerified: LAST_VERIFIED,
    },
  ],
  fr: [
    {
      id: 'canada-learning-bond',
      title: 'Obligation canadienne pour l’apprentissage et subvention canadienne pour l’épargne-études',
      summary:
        'L’obligation canadienne pour l’apprentissage (OCA) verse jusqu’à 2 000 $ dans un régime enregistré d’épargne-études (REEE) pour un enfant de famille à faible revenu, sans qu’aucune contribution ne soit requise. La subvention canadienne pour l’épargne-études (SCEE) ajoute des cotisations gouvernementales lorsque les familles épargnent dans un REEE. Ce sont des programmes fédéraux; la page officielle donne les critères d’admissibilité et la marche à suivre pour faire une demande.',
      keyDates: [],
      sourceUrl:
        'https://www.canada.ca/en/employment-social-development/news/2025/02/government-of-canada-making-it-easier-for-canadian-parents-to-plan-for-their-childrens-education.html',
      lastVerified: LAST_VERIFIED,
    },
    {
      id: 'canada-dental-care-plan',
      title: 'Régime canadien de soins dentaires pour les enfants de moins de 18 ans',
      summary:
        'Le Régime canadien de soins dentaires (RCSD) aide à payer les soins dentaires des enfants admissibles de moins de 18 ans. Le régime est renouvelé chaque année après la production de la déclaration de revenus de la famille. La page officielle donne les détails sur la couverture et l’inscription.',
      keyDates: [],
      sourceUrl: 'https://www.canada.ca/en/services/benefits/dental/dental-care-plan.html',
      lastVerified: LAST_VERIFIED,
    },
    {
      id: 'file-taxes-keep-benefits',
      title: 'Produisez votre déclaration de revenus pour conserver vos prestations',
      summary:
        'La production de votre déclaration de revenus à temps vous garde admissible aux prestations fédérales fondées sur le revenu, comme l’allocation canadienne pour enfants, le Régime canadien de soins dentaires et la Prestation canadienne pour personnes handicapées. Produisez-la même si vous n’avez rien à payer ou si votre revenu est faible.',
      keyDates: [],
      sourceUrl:
        'https://www.canada.ca/en/employment-social-development/news/2026/04/government-of-canada-encourages-canadians-to-file-income-taxes-to-remain-eligible-for-important-income-tested-benefits.html',
      lastVerified: LAST_VERIFIED,
    },
    {
      id: 'benefits-finder',
      title: 'Trouvez d’autres prestations avec l’outil de recherche de prestations',
      summary:
        'L’outil de recherche de prestations de canada.ca est l’outil officiel pour trouver les prestations fédérales, provinciales et territoriales auxquelles vous pourriez avoir droit, y compris celles pour les familles avec des enfants d’âge scolaire.',
      keyDates: [],
      sourceUrl: 'https://www.canada.ca/en/services/benefits/finder.html',
      lastVerified: LAST_VERIFIED,
    },
  ],
};

export function isBenefitLocale(value: unknown): value is BenefitLocale {
  return value === 'en' || value === 'fr';
}

export function familyBenefitItems(locale: BenefitLocale): readonly FamilyBenefitItem[] {
  return ITEMS[locale];
}

export function findFamilyBenefit(id: string, locale: BenefitLocale): FamilyBenefitItem | undefined {
  return ITEMS[locale].find((item) => item.id === id);
}

/** True when lastVerified is more than ~6 months before `now` (ms). */
export function benefitIsStale(lastVerified: string, now: number = Date.now()): boolean {
  const verified = Date.parse(`${lastVerified}T00:00:00Z`);
  if (Number.isNaN(verified)) return true;
  return now - verified > BENEFIT_STALE_AFTER_DAYS * 86_400_000;
}

/** The wire shape: the stored item plus the computed stale flag. */
export function presentFamilyBenefit(item: FamilyBenefitItem, now: number = Date.now()): ServedFamilyBenefitItem {
  return { ...item, keyDates: item.keyDates.map((d) => ({ ...d })), stale: benefitIsStale(item.lastVerified, now) };
}
