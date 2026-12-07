
import { ValueCreationLog, MiningResource, RefineCategory, AuditStatus, User } from '../../types';
import { isCreationMiningLog } from './purification';
import { isDynamicCostLog } from './costCategory';

/**
 * 仅读取落库库存净值 netValue（缺省 0），严禁在浏览器端用 amount/rawAmount 或系数重算。
 */
export const resolveLogPackageNet = (
  log: ValueCreationLog,
  _resources?: MiningResource[],
  _users?: User[],
): number => {
  if (!log) return 0;
  const stored = Number(log.netValue);
  return Number.isFinite(stored) ? stored : 0;
};

const isRevenueCategory = (cat: any) =>
  cat === RefineCategory.Revenue || cat === '收款' || cat === 'Revenue' || cat === 'revenue';

const isValueCategory = (cat: any) =>
  cat === RefineCategory.Value || cat === '产值' || cat === 'Value' || cat === 'value';

/**
 * 附录 I 口径：仅「已确权」(Confirmed)，严禁把「入库」(Approved) 混入收款包或产兑包。
 */
const isConfirmedOnly = (status: any) => {
  const normalized = String(status ?? '').trim();
  const lower = normalized.toLowerCase();
  return (
    status === AuditStatus.Confirmed ||
    normalized === '已确权' ||
    lower === 'confirmed'
  );
};

const isPendingStatus = (status: any) => {
  const normalized = String(status ?? '').trim();
  const lower = normalized.toLowerCase();
  return (
    status === AuditStatus.Pending ||
    normalized === '待确权' ||
    lower === 'pending'
  );
};

const isLinkageType = (confType: any, logObj: any) =>
  confType === '联动确权' ||
  confType === '联动' ||
  confType === 'Linkage' ||
  logObj?.isLinkage === true;

/**
 * 附录 I 排除项：动态消耗、统筹补足、系统兜底不进包。
 */
const isPackageEligibleLog = (l: ValueCreationLog | null | undefined): boolean => {
  if (!l) return false;
  if (!isCreationMiningLog(l)) return false;
  if (isDynamicCostLog(l)) return false;
  const confType = String((l as any).confirmationType ?? '').trim();
  const logType = String((l as any).type ?? '').trim();
  if (
    confType === '系统兜底确权' ||
    confType === '统筹补足' ||
    logType === '统筹补足' ||
    logType === '系统兜底' ||
    l.miningId === 'RESERVOIR'
  ) {
    return false;
  }
  return true;
};

export const sumConfirmedRevenuePackage = (
  logs: ValueCreationLog[],
  resources?: MiningResource[],
  users?: User[],
): number => {
  return (logs || [])
    .filter(l => isPackageEligibleLog(l) && isRevenueCategory(l.category) && isConfirmedOnly(l.status))
    .reduce((sum, l) => sum + resolveLogPackageNet(l, resources, users), 0);
};

export const sumValueConversionPackage = (
  logs: ValueCreationLog[],
  resources?: MiningResource[],
  users?: User[],
): number => {
  return (logs || [])
    .filter(l =>
      isPackageEligibleLog(l) &&
      isValueCategory(l.category) &&
      (isConfirmedOnly(l.status) || (isPendingStatus(l.status) && isLinkageType(l.confirmationType, l)))
    )
    .reduce((sum, l) => sum + resolveLogPackageNet(l, resources, users), 0);
};

export const sumIncomeProductionPackage = (
  logs: ValueCreationLog[],
  resources?: MiningResource[],
  users?: User[],
): number => {
  return sumConfirmedRevenuePackage(logs, resources, users) + sumValueConversionPackage(logs, resources, users);
};

/**
 * @deprecated 已废弃：严禁在浏览器端基于本地流水推算联动可转额度（actualAmountToConvert / capacityRemaining）。
 * F.1 联动可转额度与状态变更唯一权威为服务端（POST /api/minerals/:id/linkage 及 workspace/audit 响应 meta）。
 * 本函数已降级为空实现，生产链路及 UI 严禁依赖其驱动联动额度判断。
 */
export const reconcileMiningLogs = (
  _logs?: ValueCreationLog[],
  _resources?: MiningResource[],
): never[] => {
  return [];
};

