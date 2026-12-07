import { apiClient, unwrapApiEnvelope } from './client';

export interface CenterRankingItem {
  unitName: string;
  center?: string;
  managers?: string;
  revenuePackage: number;
  confirmedValuePackage: number;
  pendingLinkageValuePackage: number;
  inTransitValuePackage?: number;
  incomeValuePackage?: number;
  inTransitIncomePackage?: number;
  salaryPackage?: number;
  bonusPayout?: number;
  costPackage?: number;
  totalCostOffset?: number;
  aCost?: number;
  b1Cost?: number;
  b2Cost?: number;
  cCost?: number;
  dCost?: number;
  totalCost: number;
  directCost: number;
  // 服务端口径：monthlyProfit / yearlyProfit 为已确权轨；monthlyPnL / yearlyPnL 为含待确权联动轨
  monthlyProfit?: number;
  yearlyProfit?: number;
  monthlyPnL?: number;
  yearlyPnL?: number;
  inTransitMonthlyProfit?: number;
  inTransitYearlyProfit?: number;
  row1ValuePackage?: number;
  row1IncomeValuePackage?: number;
  row1MonthlyProfit?: number;
  row1YearlyProfit?: number;
  row2ValuePackage?: number;
  row2IncomeValuePackage?: number;
  row2MonthlyProfit?: number;
  row2YearlyProfit?: number;
  rank?: number | string;
  isNoActivity?: boolean;
}

export type CenterRankingResponse = CenterRankingItem;

const toFiniteNumber = (val: unknown, fallback = 0): number => {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
};

const normalizeCenterRankingItem = (raw: any): CenterRankingItem => {
  const revenuePackage = toFiniteNumber(raw?.revenuePackage ?? raw?.revPackage, 0);
  const confirmedValuePackage = toFiniteNumber(
    raw?.confirmedValuePackage ?? raw?.row1ValuePackage ?? raw?.valuePackage,
    0,
  );
  const pendingLinkageValuePackage = toFiniteNumber(
    raw?.pendingLinkageValuePackage ?? raw?.inTransitValuePackage,
    0,
  );
  const inTransitValuePackage = toFiniteNumber(
    raw?.inTransitValuePackage ?? raw?.pendingLinkageValuePackage,
    pendingLinkageValuePackage,
  );
  const incomeValuePackage = toFiniteNumber(
    raw?.incomeValuePackage ?? raw?.row1IncomeValuePackage,
    revenuePackage + confirmedValuePackage,
  );
  const inTransitIncomePackage = toFiniteNumber(
    raw?.inTransitIncomePackage ?? raw?.row2IncomeValuePackage,
    incomeValuePackage + inTransitValuePackage,
  );
  const costPackage = toFiniteNumber(
    raw?.costPackage ?? raw?.totalCost ?? raw?.totalCostOffset,
    0,
  );
  const totalCost = toFiniteNumber(raw?.totalCost ?? raw?.costPackage, costPackage);
  const directCost = toFiniteNumber(raw?.directCost, 0);

  // 已确权轨（行 1）
  const monthlyProfit = toFiniteNumber(
    raw?.monthlyProfit ?? raw?.row1MonthlyProfit,
    incomeValuePackage - costPackage,
  );
  const yearlyProfit = toFiniteNumber(
    raw?.yearlyProfit ?? raw?.row1YearlyProfit,
    0,
  );

  // 含待确权联动轨（行 2）
  const monthlyPnL = toFiniteNumber(
    raw?.monthlyPnL ?? raw?.inTransitMonthlyProfit ?? raw?.row2MonthlyProfit,
    monthlyProfit + pendingLinkageValuePackage,
  );
  const yearlyPnL = toFiniteNumber(
    raw?.yearlyPnL ?? raw?.inTransitYearlyProfit ?? raw?.row2YearlyProfit,
    yearlyProfit,
  );

  return {
    unitName: String(raw?.unitName ?? raw?.center ?? raw?.name ?? '').trim(),
    center: raw?.center ? String(raw.center).trim() : undefined,
    managers: raw?.managers !== undefined && raw?.managers !== null ? String(raw.managers) : undefined,
    revenuePackage,
    confirmedValuePackage,
    pendingLinkageValuePackage,
    inTransitValuePackage,
    incomeValuePackage,
    inTransitIncomePackage,
    salaryPackage: toFiniteNumber(raw?.salaryPackage, 0),
    bonusPayout: toFiniteNumber(raw?.bonusPayout, 0),
    costPackage,
    totalCostOffset: toFiniteNumber(raw?.totalCostOffset, costPackage),
    aCost: toFiniteNumber(raw?.aCost, 0),
    b1Cost: toFiniteNumber(raw?.b1Cost, 0),
    b2Cost: toFiniteNumber(raw?.b2Cost, 0),
    cCost: toFiniteNumber(raw?.cCost, 0),
    dCost: toFiniteNumber(raw?.dCost, 0),
    totalCost,
    directCost,
    monthlyProfit,
    yearlyProfit,
    monthlyPnL,
    yearlyPnL,
    inTransitMonthlyProfit: monthlyPnL,
    inTransitYearlyProfit: yearlyPnL,
    row1ValuePackage: confirmedValuePackage,
    row1IncomeValuePackage: incomeValuePackage,
    row1MonthlyProfit: monthlyProfit,
    row1YearlyProfit: yearlyProfit,
    row2ValuePackage: confirmedValuePackage + inTransitValuePackage,
    row2IncomeValuePackage: inTransitIncomePackage,
    row2MonthlyProfit: monthlyPnL,
    row2YearlyProfit: yearlyPnL,
    rank: raw?.rank,
    isNoActivity: Boolean(raw?.isNoActivity),
  };
};

export const fetchCenterRanking = async (month: string): Promise<CenterRankingItem[]> => {
  const res = await apiClient.get<any>(`/api/center-ranking?month=${encodeURIComponent(month)}`);
  const unwrapped = unwrapApiEnvelope<any>(res);

  if (Array.isArray(unwrapped)) {
    return unwrapped.map(normalizeCenterRankingItem);
  }

  const candidateList =
    unwrapped?.ranking ??
    unwrapped?.rows ??
    unwrapped?.units ??
    unwrapped?.centers ??
    unwrapped?.items ??
    unwrapped?.list;

  if (Array.isArray(candidateList)) {
    return candidateList.map(normalizeCenterRankingItem);
  }

  if (unwrapped && typeof unwrapped === 'object' && (unwrapped.unitName || unwrapped.center)) {
    return [normalizeCenterRankingItem(unwrapped)];
  }

  return [];
};
