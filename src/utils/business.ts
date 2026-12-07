import { User, Role, ValueCreationLog, MiningResource, RefineCategory, AuditStatus } from '../../types';
import { isSystemAdmin } from './accessControl';
import { TIER_COEFFICIENTS } from '../constants/coefficients';
import { roundMoney } from './formatMoney';
import { normalizeRefineTier } from './consumptionHedge';
 
export interface DualTrackMiningContext {
  miningId: string;
  originalRevenueLimit: number;
  npcRevenueStatus: '100%' | '据实';
  npcRevenueOverrideValue: number;
  totalConfirmedRevenue: number;
  cRevenuePointsList: number[];
  
  originalValueLimit: number;
  npcValueStatus: '100%' | '据实';
  npcValueOverrideValue: number;
  totalConfirmedValue: number;
  cValuePointsList: number[];
}

export function calculateDualTrackCoreMatrices(mining: DualTrackMiningContext) {
  const updatedRevenueLimit = Math.max(
    mining.npcRevenueStatus === '据实' ? mining.npcRevenueOverrideValue : mining.originalRevenueLimit,
    mining.totalConfirmedRevenue
  );

  const updatedValueLimit = Math.max(
    mining.npcValueStatus === '据实' ? mining.npcValueOverrideValue : mining.originalValueLimit,
    mining.totalConfirmedValue
  );

  // N = round(款初) (款初已是净值)
  const N = Math.round(updatedRevenueLimit);

  const sumCRevenuePoints = mining.cRevenuePointsList.reduce((sum, p) => sum + p, 0);
  const sumCValuePoints = mining.cValuePointsList.reduce((sum, p) => sum + p, 0);

  // C权 = (N − ΣC) / N (N=0 时 C权=1)
  const cRevenueWeight = N > 0 ? Math.max(0, (N - sumCRevenuePoints) / N) : 1;
  const cValueWeight = N > 0 ? Math.max(0, (N - sumCValuePoints) / N) : 1;

  return {
    updatedRevenueLimit: roundMoney(updatedRevenueLimit),
    updatedValueLimit: roundMoney(updatedValueLimit),
    cRevenueWeight: Number(cRevenueWeight.toFixed(6)),
    cValueWeight: Number(cValueWeight.toFixed(6))
  };
}

interface KFactorValueTrackContext {
  miningId: string;
  updatedValueLimit: number;
  b2PointsList: number[];
  experts: Array<{
    expertId: string;
    rank: 'Junior' | 'Mid' | 'High';
    initialValue: number;
  }>;
}

export function calculateT1PlusRevenue(amount: number, isHighExpert: boolean, tierInput: string, cWeight: number) {
  const coeffs = isHighExpert ? TIER_COEFFICIENTS.REVENUE_HIGH : TIER_COEFFICIENTS.REVENUE_MID_INITIAL;
  const tier = normalizeRefineTier(tierInput);
  const rates = { T1: coeffs.Enterprise, T2: coeffs.Bidding, T3: coeffs.SafetyEval };
  const rate = rates[tier] || coeffs.SafetyEval;
  // REMOVED: TIER_COEFFICIENTS.BASE_LOSS
  return roundMoney(amount * rate * cWeight);
}

export function calculateT1PlusValue(amount: number, isHighExpert: boolean, tierInput: string, cWeight: number, b2Weight: number) {
  const coeffs = isHighExpert ? TIER_COEFFICIENTS.VALUE_MANAGER : TIER_COEFFICIENTS.VALUE_CHAN;
  const tier = normalizeRefineTier(tierInput);
  const rates = { T1: coeffs.Enterprise, T2: coeffs.Bidding, T3: coeffs.SafetyEval };
  const rate = rates[tier] || coeffs.SafetyEval;
  // REMOVED: TIER_COEFFICIENTS.BASE_LOSS
  return roundMoney(amount * rate * cWeight * b2Weight);
}

/**
 * 生产账本已在服务端：前端禁止再按职级系数或 0.933 重算净值，
 * 若仍有旧调用点调用本函数，仅返回库存 netValue（缺省 0）。
 */
export const calculateHistoricalNetValue = (
  log: ValueCreationLog,
  _resources?: MiningResource[],
  _managedUsers?: User[],
): number => {
  if (!log) return 0;
  const stored = Number(log.netValue);
  return Number.isFinite(stored) ? stored : 0;
};


export const getPurityInfo = (revenue: number, value: number, pendingValue: number, valueLimit: number) => {
  if (revenue === 0 && (pendingValue + value) > 0) {
    return { label: '重点监控', color: 'text-rose-600', color500: 'text-rose-500', bg: 'bg-rose-100', icon: '🔴', isRed: true };
  }
  if (revenue > 0 && value === valueLimit && value > 0 && (revenue / value) > 0 && (revenue / value) < 1) {
    return { label: '尾款清收', color: 'text-orange-600', color500: 'text-orange-500', bg: 'bg-orange-100', icon: '🟡', isRed: false };
  }
  if (revenue > 0 && (value + pendingValue) === 0) {
    return { label: '优质预付', color: 'text-emerald-600', color500: 'text-emerald-500', bg: 'bg-emerald-100', icon: '🟢', isRed: false };
  }
  if (value === 0 && revenue === 0 && pendingValue === 0) {
    return { label: '无产值', color: 'text-slate-400', color500: 'text-slate-400', bg: 'bg-slate-100', icon: '⚪', isRed: false };
  }
  return { label: '平稳运营', color: 'text-blue-600', color500: 'text-blue-500', bg: 'bg-blue-100', icon: '🔵', isRed: false };
};

export enum PermissionCluster {
  Collection = 'Collection',
  Value = 'Value',
  Management = 'Management',
  System = 'System'
}

export const RANK_CONFIG: Record<string, { cluster: PermissionCluster; salaryType: string; defaultPermissions: string[] }> = {
  '初款专': { 
    cluster: PermissionCluster.Collection, 
    salaryType: '收款工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '中款专': { 
    cluster: PermissionCluster.Collection, 
    salaryType: '收款工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '高款专': { 
    cluster: PermissionCluster.Collection, 
    salaryType: '收款工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '初产专': { 
    cluster: PermissionCluster.Value, 
    salaryType: '产值工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '中产专': { 
    cluster: PermissionCluster.Value, 
    salaryType: '产值工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '高产专': { 
    cluster: PermissionCluster.Value, 
    salaryType: '产值工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '经管员高款专': { 
    cluster: PermissionCluster.Collection, 
    salaryType: '经管员工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  '经管员高产专': { 
    cluster: PermissionCluster.Value, 
    salaryType: '经管员工资包',
    defaultPermissions: ['kanban', 'consumption', 'creation', 'transactions', 'distribution', 'evaluation', 'account']
  },
  'NPC': { 
    cluster: PermissionCluster.Management, 
    salaryType: 'NPC工资包',
    defaultPermissions: ['kanban', 'resources', 'audit', 'collectors', 'personnel', 'evaluation', 'distribution', 'reservoir', 'account']
  },
  '系统管理员': { 
    cluster: PermissionCluster.System, 
    salaryType: 'NPC工资包',
    defaultPermissions: ['kanban', 'resources', 'audit', 'transactions', 'collectors', 'personnel', 'distribution', 'evaluation', 'consumption', 'creation', 'account']
  },
  'VP': { 
    cluster: PermissionCluster.Management, 
    salaryType: 'VP工资包',
    defaultPermissions: ['kanban', 'resources', 'audit', 'transactions', 'collectors', 'personnel', 'distribution', 'evaluation', 'consumption', 'creation', 'reservoir', 'account']
  },
  '经管员NPC': { 
    cluster: PermissionCluster.Management, 
    salaryType: 'NPC工资包',
    defaultPermissions: ['kanban', 'resources', 'audit', 'transactions', 'collectors', 'personnel', 'distribution', 'evaluation', 'reservoir', 'account']
  }
};

export const checkUserPermission = (user: User, menuId: string): boolean => {
  if (!user) return false;

  // 0. 特判 npchr 运维账号：侧栏严格仅开「采集主体」
  const userIdStr = String(user.id ?? '').trim().toLowerCase();
  const loginStr = String(user.userId ?? '').trim().toLowerCase();
  if (userIdStr === 'npchr' || loginStr === 'npchr') {
    return menuId === 'collectors';
  }

  // 1. 系统管理员默认全开菜单
  const isAdmin = isSystemAdmin(user);
  if (isAdmin) return true;

  // 2. 仅当 permissions 数组存在且长度 > 0 时，才视为手动自定义配置
  // 空 permissions 数组（[]）视为未自定义，按职级/角色默认权限，禁止把 [] 当成「一项都不开」
  if (user.permissions && Array.isArray(user.permissions) && user.permissions.length > 0) {
    return user.permissions.includes(menuId);
  }

  // 3. 未自定义 permissions 时（包括 [] 或 undefined），回退至系统角色与职级默认权限规则
  const isNpcxie = user.role === Role.npcxie || user.category === 'NPC';
  if (isNpcxie && (menuId === 'personnel' || menuId === 'collectors' || menuId === 'transactions')) return false;

  const rank = user.category;
  if (rank && RANK_CONFIG[rank]) {
    return RANK_CONFIG[rank].defaultPermissions.includes(menuId);
  }

  if (menuId === 'kanban' || menuId === 'instructions') return true;

  return false;
};

/**
 * @businessRule 根据历史履历获取指定月份的刚性工资包
 * @description 优先匹配 effectiveMonth <= month 的最晚一条记录；若无记录则返回当前 salaryPackage
 */
export function getUserSalaryByMonth(user: User, month: string): number {
  if (!user.salaryHistory || user.salaryHistory.length === 0) {
    return user.salaryPackage || 0;
  }
  
  // 按照生效月份降序排列
  const sortedHistory = [...user.salaryHistory].sort((a, b) => b.effectiveMonth.localeCompare(a.effectiveMonth));
  
  // 查找生效月小于等于目标月的第一条记录
  const record = sortedHistory.find(h => h.effectiveMonth <= month);
  
  if (record) return record.salary;
  
  // 如果目标月早于所有记录，返回最早的一条记录（或者 0，取决于业务理解，这里返回最早记录以保证历史追溯）
  return sortedHistory[sortedHistory.length - 1].salary;
}

