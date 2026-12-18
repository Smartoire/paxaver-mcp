/**
 * Family benefits info handlers (#5448): read-only static content for
 * Canadian federal benefits that affect school-age children.
 *
 * Like sign_out these tools have no backend route — the content is
 * versioned in the repo (src/content/family-benefits.ts), so there is
 * nothing to delegate. The handler validates its own arguments (the
 * dispatcher only enforces TOOL_SPECS required args), gates on the
 * caller's region, and returns an ApiCallResult whose data is the tool
 * payload directly.
 *
 * Hard rules: Canada region only (US/MX get empty results), no personal
 * data fields exist in the schemas, and nothing here gives an
 * eligibility verdict — every item links to its canada.ca source.
 */

import type { ApiCallResult } from '../api/client.js';
import type { McpCountry } from '../env.js';
import {
  findFamilyBenefit,
  familyBenefitItems,
  isBenefitLocale,
  presentFamilyBenefit,
  type BenefitLocale,
} from '../content/family-benefits.js';
import { InvalidParamsError } from './shared.js';

function benefitLocale(args: Record<string, unknown>): BenefitLocale {
  const locale = args.locale ?? 'en';
  if (!isBenefitLocale(locale)) {
    throw new InvalidParamsError("locale must be 'en' or 'fr'");
  }
  return locale;
}

export function familyBenefitsResult(
  name: string,
  args: Record<string, unknown>,
  country: McpCountry | undefined,
): ApiCallResult {
  const locale = benefitLocale(args);

  // Region gate: Canada only. US and MX callers get the empty shape —
  // the same "nothing to show" answer an unknown id gets.
  if (country !== 'ca') {
    return { ok: true, status: 200, data: name === 'get_family_benefit_info' ? { item: null } : { items: [] } };
  }

  if (name === 'get_family_benefit_info') {
    const id = args.id;
    if (typeof id !== 'string' || id.length === 0) {
      throw new InvalidParamsError('Missing required parameter(s): id');
    }
    const found = findFamilyBenefit(id, locale);
    return { ok: true, status: 200, data: { item: found ? presentFamilyBenefit(found) : null } };
  }

  return {
    ok: true,
    status: 200,
    data: { items: familyBenefitItems(locale).map((item) => presentFamilyBenefit(item)) },
  };
}
