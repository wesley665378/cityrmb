import { UI_TOKENS } from '../src/constants/uiTokens';
import React, { useState, useEffect, useMemo } from 'react';
import { User, ValueCreationLog, InternalTransaction, MiningResource, AuditStatus, TransactionStatus, RefineCategory, SystemConfig } from '../types';
import { canExportExcel, getExportButtonTitle, EXPORT_DISABLED_TOOLTIP } from '../src/utils/accessControl';
import { Card, Badge } from '../src/components/UI';
import { getLocalMonthString, getLocalDateString, resolveLogBusinessMonth, resolveLogBusinessDate, formatSubmissionDate, formatSubmissionTime, isDateInRange, isLogInFilter } from '../src/utils/dateUtils';
import { getUserSalaryByMonth } from '../src/utils/business';
import { resolveLogPackageNet, sumConfirmedRevenuePackage, sumValueConversionPackage } from '../src/utils/reconcileMiningFromLogs';
import { aggregateUserMonthMetrics, calculateBonusAllocation } from '../src/utils/bonusAllocation';
import { computeCfoKuanMetrics } from '../src/utils/distributionCfoMath';
import { fetchDistributionData } from '../src/api/distribution';
import { fetchEvaluationData } from '../src/api/evaluation';
import { useCostPrivacy } from '../src/hooks/useCostPrivacy';
import { CostPrivacyToggle } from '../src/components/CostPrivacyToggle';
import { formatAmount } from '../src/utils/formatters';
import { BusinessDateFilter } from '../src/components/BusinessDateFilter';
import { InfoTip } from '../src/components/InfoTip';
import { XLSX, exportWorkbook, buildExcelFilename } from '../src/utils/excelIo';
import { toast } from 'sonner';
import { Wallet, TrendingUp, ShieldCheck, ArrowRight, FileSpreadsheet, Search, Filter, Calendar, RefreshCw } from 'lucide-react';
import { UI_LABELS } from '../src/constants/uiLabels';
import {
  DynamicCostCategory,
  DYNAMIC_COST_CATEGORY_META,
  resolveDynamicCostCategory,
  isDynamicCostConfirmedOrApproved,
  getDynamicCostAmount
} from '../src/utils/costCategory';

interface MyAccountProps {
  currentUser: User;
  logs: ValueCreationLog[];
  transactions: InternalTransaction[];
  resources: MiningResource[];
  users: User[];
  systemConfig?: SystemConfig;
}

const MyAccount: React.FC<MyAccountProps> = ({ currentUser, logs, transactions, resources, users, systemConfig }) => {
  const canExport = useMemo(() => canExportExcel(currentUser, systemConfig), [currentUser, systemConfig]);
  const { isCostVisible, toggleCostVisible, maskMoney } = useCostPrivacy();
  
  // 业务月份与自定义起止日
  const [selectedMonth, setSelectedMonth] = useState<string>(() => getLocalMonthString());
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // 流水明细筛选项
  const [filterType, setFilterType] = useState<string>('all'); // all, revenue, value
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterMiningId, setFilterMiningId] = useState<string>('');
  const [filterDirection, setFilterDirection] = useState<string>('all'); // all, income, expense
  const [filterCostCategory, setFilterCostCategory] = useState<string>('all'); // all, A, B1, B2, C, D
  const [searchTerm, setSearchTerm] = useState<string>('');

  // 1. 口径计算：仅限本人 (recordedCollectorId === currentUser.id)
  const myLogs = useMemo(() => {
    return logs.filter(l => l.recordedCollectorId === currentUser.id);
  }, [logs, currentUser.id]);

  // 价值创造表合并流水（仅读取库存 netValue，禁止前端重算或拿 amount 冒充）
  const myUnifiedLogs = useMemo(() => {
    return myLogs.map(l => {
      const bMonth = resolveLogBusinessMonth(l);
      const bDate = resolveLogBusinessDate(l);
      const netVal = resolveLogPackageNet(l);
      const costCat = resolveDynamicCostCategory(l);
      return {
        ...l,
        resolvedMonth: bMonth,
        resolvedDate: bDate,
        calculatedNetValue: netVal,
        resolvedCostCategory: costCat
      };
    }).sort((a, b) => b.resolvedDate.localeCompare(a.resolvedDate) || b.timestamp - a.timestamp);
  }, [myLogs]);

  // 按维度模式过滤的当前活跃日志
  const activeLogs = useMemo(() => {
    return myUnifiedLogs.filter(l => isLogInFilter(l, selectedMonth, startDate, endDate));
  }, [myUnifiedLogs, selectedMonth, startDate, endDate]);

  // 顶部五类动态消耗成本（只统计 activeLogs 范围内本人有效/已确权入库的动态消耗流水）
  const dynamicCostFiveTiers = useMemo(() => {
    const totals: Record<DynamicCostCategory, number> = {
      A: 0,
      B1: 0,
      B2: 0,
      C: 0,
      D: 0
    };

    activeLogs.forEach(l => {
      if (!isDynamicCostConfirmedOrApproved(l.status)) return;
      const cat = l.resolvedCostCategory;
      if (cat && totals[cat] !== undefined) {
        totals[cat] += getDynamicCostAmount(l);
      }
    });

    const totalCost = totals.A + totals.B1 + totals.B2 + totals.C + totals.D;
    return { totals, totalCost };
  }, [activeLogs]);

  // ===== 结余与分配始终按月计算 =====
  const effectiveMonth = useMemo(() => {
    if (selectedMonth) return selectedMonth;
    if (startDate) return startDate.slice(0, 7);
    return getLocalMonthString();
  }, [selectedMonth, startDate]);

  const isSingleMonthView = !startDate && !endDate;

  // 按附录 I 累加库存 netValue（收款仅已确权、不含入库；产值含已确权与待确权联动；排除动态消耗/统筹补足/系统兜底）
  const activeLogsCollectionPackage = useMemo(() => {
    return sumConfirmedRevenuePackage(activeLogs);
  }, [activeLogs]);

  const activeLogsProductionPackage = useMemo(() => {
    return sumValueConversionPackage(activeLogs);
  }, [activeLogs]);

  const effectiveMonthCollectionPackage = useMemo(() => {
    const monthLogs = myUnifiedLogs.filter(l => l.resolvedMonth === effectiveMonth);
    return sumConfirmedRevenuePackage(monthLogs);
  }, [myUnifiedLogs, effectiveMonth]);

  const effectiveMonthProductionPackage = useMemo(() => {
    const monthLogs = myUnifiedLogs.filter(l => l.resolvedMonth === effectiveMonth);
    return sumValueConversionPackage(monthLogs);
  }, [myUnifiedLogs, effectiveMonth]);

  // 经营月度看板指标（始终按 effectiveMonth）
  const monthMetrics = useMemo(() => {
    return aggregateUserMonthMetrics(logs, currentUser, effectiveMonth, resources, users, [AuditStatus.Confirmed, AuditStatus.Approved]);
  }, [logs, currentUser, effectiveMonth, resources, users]);

  // ===== 分配 & 评价 API 请求（服务端账本 SSOT：单月包/成本/结余/额度/历史欠产以 GET /api/distribution 与 GET /api/evaluation 为准） =====
  const [serverDistributionItem, setServerDistributionItem] = useState<any | null>(null);
  const [serverEvaluationItem, setServerEvaluationItem] = useState<any | null>(null);
  const [loadingDistribution, setLoadingDistribution] = useState(false);
  const [errorDistribution, setErrorDistribution] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    if (import.meta.env.VITE_USE_LOCAL_AUTH !== 'true') {
      setLoadingDistribution(true);
      setErrorDistribution(null);
      Promise.allSettled([
        fetchDistributionData(effectiveMonth),
        fetchEvaluationData({ month: effectiveMonth }),
      ])
        .then(([distResult, evalResult]) => {
          if (!isMounted) return;
          const matchSelf = (row: any) =>
            row &&
            (row.userId === currentUser.id ||
              row.id === currentUser.id ||
              (currentUser.userId && (row.userId === currentUser.userId || row.id === currentUser.userId)));

          let distOk = false;
          if (distResult.status === 'fulfilled' && distResult.value) {
            const distList = Array.isArray(distResult.value.distribution)
              ? distResult.value.distribution
              : Array.isArray((distResult.value as any).experts)
              ? (distResult.value as any).experts
              : null;
            if (distList) {
              setServerDistributionItem(distList.find(matchSelf) || null);
              distOk = true;
            }
          }

          if (evalResult.status === 'fulfilled' && evalResult.value) {
            const evalVal: any = evalResult.value;
            const evalList = Array.isArray(evalVal)
              ? evalVal
              : Array.isArray(evalVal.experts)
              ? evalVal.experts
              : Array.isArray(evalVal.data)
              ? evalVal.data
              : [];
            setServerEvaluationItem(evalList.find(matchSelf) || null);
          } else {
            setServerEvaluationItem(null);
          }

          if (!distOk) {
            setServerDistributionItem(null);
            setErrorDistribution("加载失败");
          }
        })
        .finally(() => {
          if (isMounted) setLoadingDistribution(false);
        });
    } else {
      setServerDistributionItem(null);
      setServerEvaluationItem(null);
      setLoadingDistribution(false);
      setErrorDistribution(null);
    }
    return () => { isMounted = false; };
  }, [effectiveMonth, currentUser.id, currentUser.userId]);

  const isLocalOfflineMode = import.meta.env.VITE_USE_LOCAL_AUTH === 'true';
  const isEstimateFallback = isLocalOfflineMode || Boolean(errorDistribution);

  // 单月收款包/产兑包/收产包：优先读取 GET /api/distribution 与 GET /api/evaluation 服务端结果；自定义区间或无服务端行时按附录 I 累加库存 netValue
  const userCat = currentUser.category || '';
  const isUserRevExpert = userCat.includes('款专');
  const isUserProdExpert = userCat.includes('产专') || userCat === '经管员高产专';

  const collectionPackage = useMemo(() => {
    if (isSingleMonthView && !errorDistribution) {
      const distRev = serverDistributionItem?.confirmedGoldConfirmed;
      if (typeof distRev === 'number' && Number.isFinite(distRev)) return Math.round(distRev);
      if (isUserRevExpert) {
        const base =
          serverDistributionItem?.baseValueConfirmed ??
          serverDistributionItem?.confirmed?.baseValue ??
          serverEvaluationItem?.monthlyIncomeLower ??
          serverEvaluationItem?.monthlyIncome;
        if (typeof base === 'number' && Number.isFinite(base)) return Math.round(base);
      }
    }
    return activeLogsCollectionPackage;
  }, [isSingleMonthView, errorDistribution, serverDistributionItem, serverEvaluationItem, isUserRevExpert, activeLogsCollectionPackage]);

  const productionPackage = useMemo(() => {
    if (isSingleMonthView && !errorDistribution) {
      const distVal = serverDistributionItem?.confirmedValueConfirmed;
      if (typeof distVal === 'number' && Number.isFinite(distVal)) return Math.round(distVal);
      if (isUserProdExpert) {
        const base =
          serverDistributionItem?.baseValueConfirmed ??
          serverDistributionItem?.confirmed?.baseValue ??
          serverEvaluationItem?.confirmedValueConfirmed ??
          serverEvaluationItem?.monthlyIncomeLower ??
          serverEvaluationItem?.monthlyIncome;
        if (typeof base === 'number' && Number.isFinite(base)) return Math.round(base);
      }
    }
    return activeLogsProductionPackage;
  }, [isSingleMonthView, errorDistribution, serverDistributionItem, serverEvaluationItem, isUserProdExpert, activeLogsProductionPackage]);

  const combinedPackage = collectionPackage + productionPackage;

  // 本地公式估算（仅接口失败或离线模式下作为「估算」备用，严禁覆盖服务端主数字，严禁写回）
  const localCfoEstimate = useMemo(() => {
    if (!isEstimateFallback) return null;
    return computeCfoKuanMetrics({
      currentUser,
      effectiveMonth,
      collectionPackage: effectiveMonthCollectionPackage,
      productionPackage: effectiveMonthProductionPackage,
      logs,
      resources,
      users,
    });
  }, [isEstimateFallback, currentUser, effectiveMonth, effectiveMonthCollectionPackage, effectiveMonthProductionPackage, logs, resources, users]);

  // 当月结余：以 GET /api/distribution / GET /api/evaluation 为主；仅接口失败时展示标注为「估算」的备用
  const currentBalance: number | null = useMemo(() => {
    if (serverDistributionItem) {
      const val =
        serverDistributionItem.currentSurplusConfirmed ??
        serverDistributionItem.confirmed?.currentSurplus ??
        serverDistributionItem.currentSurplus;
      if (typeof val === 'number' && !Number.isNaN(val)) return Math.round(val);
    }
    if (serverEvaluationItem && typeof serverEvaluationItem.contribution === 'number' && !Number.isNaN(serverEvaluationItem.contribution)) {
      return Math.round(serverEvaluationItem.contribution);
    }
    return isEstimateFallback && localCfoEstimate ? Math.round(localCfoEstimate.rawSurplus) : null;
  }, [serverDistributionItem, serverEvaluationItem, isEstimateFallback, localCfoEstimate]);

  // 奖金额度（分配额度）：以 GET /api/distribution 为主；仅接口失败时展示标注为「估算」的备用
  const bonusQuota: number | null = useMemo(() => {
    if (serverDistributionItem) {
      const val =
        serverDistributionItem.confirmed?.quota ??
        serverDistributionItem.netRedundancyConfirmed ??
        serverDistributionItem.confirmed?.netRedundancy ??
        serverDistributionItem.netRedundancy;
      if (typeof val === 'number' && !Number.isNaN(val)) return Math.round(val);
    }
    return isEstimateFallback && localCfoEstimate ? Math.round(localCfoEstimate.allocQuota) : null;
  }, [serverDistributionItem, isEstimateFallback, localCfoEstimate]);

  // 历史欠产包：以 GET /api/distribution 为主；仅接口失败时展示标注为「估算」的备用
  const historicalDebt: number | null = useMemo(() => {
    if (serverDistributionItem) {
      const val =
        serverDistributionItem.historyDebtConfirmed ??
        serverDistributionItem.confirmed?.historyDebt ??
        serverDistributionItem.historyDebt;
      if (typeof val === 'number' && !Number.isNaN(val)) return Math.round(val);
    }
    return isEstimateFallback && localCfoEstimate ? Math.round(localCfoEstimate.historyDebtSigned) : null;
  }, [serverDistributionItem, isEstimateFallback, localCfoEstimate]);

  // 明细列表过滤（按当前维度过滤后的 activeLogs 进行搜索与筛选）
  const filteredDetailLogs = useMemo(() => {
    return activeLogs.filter(l => {
      // 类型过滤
      if (filterType === 'revenue' && l.category !== RefineCategory.Revenue) return false;
      if (filterType === 'value' && l.category !== RefineCategory.Value) return false;

      // 状态过滤
      if (filterStatus !== 'all' && l.status !== filterStatus) return false;

      // 矿山编号过滤
      if (filterMiningId && !l.miningId.toLowerCase().includes(filterMiningId.toLowerCase())) return false;

      // 收支方向过滤
      if (filterDirection === 'income' && l.calculatedNetValue <= 0) return false;
      if (filterDirection === 'expense' && l.calculatedNetValue >= 0) return false;

      // 成本分类过滤 (all, A, B1, B2, C, D)
      if (filterCostCategory !== 'all' && l.resolvedCostCategory !== filterCostCategory) return false;

      // 关键字搜索 (单号)
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        if (!l.id.toLowerCase().includes(term)) return false;
      }

      return true;
    });
  }, [activeLogs, filterType, filterStatus, filterMiningId, filterDirection, filterCostCategory, searchTerm]);

  // 筛选后汇总计算
  const filteredSummary = useMemo(() => {
    let income = 0;
    let expense = 0;
    let revenuePkg = 0;
    let valuePkg = 0;

    filteredDetailLogs.forEach(l => {
      const val = Math.round(l.calculatedNetValue || 0);
      if (val > 0) income += val;
      else expense += Math.abs(val);

      if (l.category === RefineCategory.Revenue) revenuePkg += val;
      if (l.category === RefineCategory.Value) valuePkg += val;
    });

    return {
      income,
      expense,
      revenuePkg,
      valuePkg,
      combinedPkg: revenuePkg + valuePkg,
      count: filteredDetailLogs.length
    };
  }, [filteredDetailLogs]);

  const handleClearFilters = () => {
    setFilterType('all');
    setFilterStatus('all');
    setFilterMiningId('');
    setFilterDirection('all');
    setFilterCostCategory('all');
    setSearchTerm('');
    setSelectedMonth(getLocalMonthString());
    setStartDate('');
    setEndDate('');
  };

  // 导出表格
  const handleExportExcel = () => {
    if (!canExport) {
      toast.error(EXPORT_DISABLED_TOOLTIP);
      return;
    }
    const exportData = filteredDetailLogs.map((l, index) => ({
      '序号': index + 1,
      '单号': l.id,
      '业务日期': l.resolvedDate,
      '业务月份': l.resolvedMonth,
      '提交日期': formatSubmissionDate(l.timestamp),
      '提交时间': formatSubmissionTime(l.timestamp),
      '类别': l.category,
      '类型/项目': l.type,
      '成本分类': l.resolvedCostCategory ? DYNAMIC_COST_CATEGORY_META[l.resolvedCostCategory].label : '-',
      '项目编号': l.miningId,
      '净额': Math.round(l.calculatedNetValue || 0),
      '状态': l.status
    }));

    // 汇总行
    exportData.push({
      '序号': '汇总' as any,
      '单号': `共 ${filteredSummary.count} 笔` as any,
      '业务日期': '' as any,
      '业务月份': '' as any,
      '提交日期': '' as any,
      '提交时间': '' as any,
      '类别': `总收入: ${filteredSummary.income}` as any,
      '类型/项目': `总支出: ${filteredSummary.expense}` as any,
      '成本分类': '' as any,
      '项目编号': `收产包合计: ${filteredSummary.combinedPkg}` as any,
      '净额': filteredSummary.income - filteredSummary.expense as any,
      '状态': '' as any
    });

    const worksheet = XLSX.utils.json_to_sheet(exportData);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, '我的帐户流水明细');

    // 增加汇总页签
    const summaryData = [
      ['项目', '数值', '说明'],
      ['本期收入合计', filteredSummary.income, '筛选范围内正向流水总和'],
      ['本期支出/成本合计', filteredSummary.expense, '筛选范围内负向流水总和'],
      ['收产包合计', filteredSummary.combinedPkg, '收款包 + 产兑包'],
      ['动态消耗五类支出合计', dynamicCostFiveTiers.totalCost, 'A+B1+B2+C+D已确权/入库消耗总计'],
      ['A类 · 款专类报销', dynamicCostFiveTiers.totals.A, '款专类报销'],
      ['B1类 · 产专类报销', dynamicCostFiveTiers.totals.B1, '产专类报销'],
      ['B2类 · 产专运维消耗', dynamicCostFiveTiers.totals.B2, '产专类项目运维消耗'],
      ['C类 · C类对冲', dynamicCostFiveTiers.totals.C, '跨单元/指定项目对冲消耗'],
      ['D类 · 经营单元公摊', dynamicCostFiveTiers.totals.D, '经营单元公摊'],
      ['交易笔数', filteredSummary.count, '条记录'],
      ['筛选条件', `时间: ${startDate && endDate ? `${startDate}至${endDate}` : (selectedMonth || '全部')} | 类别: ${filterType} | 状态: ${filterStatus} | 方向: ${filterDirection} | 成本分类: ${filterCostCategory}`, '']
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryData);
    XLSX.utils.book_append_sheet(workbook, summarySheet, '汇总报告');

    const modeStr = startDate && endDate ? `${startDate}_至_${endDate}` : (selectedMonth || effectiveMonth);
    exportWorkbook(workbook, buildExcelFilename(`我的帐户流水明细_${currentUser.name}`, modeStr));
    toast.success('已导出流水报告（含汇总页签）');
  };

  return (
    <div className="py-6 w-full max-w-none space-y-8">
      {/* 顶部帐户身份与脱敏控制条 */}
      <div className={`flex flex-wrap items-center justify-between gap-3 bg-white px-5 py-3.5 ${UI_TOKENS.RADIUS_PANEL} border border-slate-200/80 shadow-xs`}>
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-500">当前帐户：</span>
          <Badge className="bg-blue-50 text-blue-700 border-blue-200 text-xs font-mono font-bold">
            {currentUser.name} | {currentUser.category || currentUser.role}
          </Badge>
        </div>

        {/* 月度固定成本隐私开关 */}
        <div className="flex items-center gap-2.5">
          <CostPrivacyToggle />
        </div>
      </div>

      {/* 1. 总览区：价值包汇总与月度财务分配指标 (数值整数展示) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-5">
        {/* 收款包 */}
        <div className="bg-gradient-to-br from-blue-50 to-indigo-50/50 p-5 rounded-3xl border border-blue-100/80 shadow-2xs flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-black text-blue-600 uppercase tracking-widest block mb-1">收款包</span>
            <h3 className="text-2xl font-black text-slate-900 font-mono">
              {formatAmount(collectionPackage)}
            </h3>
          </div>
        </div>

        {/* 产兑包 */}
        <div className="bg-gradient-to-br from-emerald-50 to-teal-50/50 p-5 rounded-3xl border border-emerald-100/80 shadow-2xs flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-black text-emerald-600 uppercase tracking-widest block mb-1">产兑包（现金）</span>
            <h3 className="text-2xl font-black text-slate-900 font-mono">
              {formatAmount(productionPackage)}
            </h3>
          </div>
        </div>

        {/* 收产包 */}
        <div className="bg-gradient-to-br from-purple-50 to-violet-50/50 p-5 rounded-3xl border border-purple-100/80 shadow-2xs flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-black text-purple-600 uppercase tracking-widest block mb-1">收产包</span>
            <h3 className="text-2xl font-black text-slate-900 font-mono">
              {formatAmount(combinedPackage)}
            </h3>
          </div>
        </div>

        {/* 当月结余 (按月，以服务端分配账本为准) */}
        <div className="bg-gradient-to-br from-amber-50 to-orange-50/50 p-5 rounded-3xl border border-amber-100/80 shadow-2xs flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-black text-amber-600 uppercase tracking-widest block mb-1">当月结余 ({effectiveMonth})</span>
            <h3 className={`text-2xl font-black font-mono ${!isCostVisible || currentBalance === null ? 'text-slate-900' : currentBalance >= 0 ? 'text-slate-900' : 'text-rose-600'}`}>
              {!isCostVisible ? (
                '****'
              ) : loadingDistribution ? (
                '…'
              ) : currentBalance === null ? (
                '—'
              ) : (
                `${currentBalance > 0 ? '+' : ''}${formatAmount(currentBalance)}`
              )}
            </h3>
            <div className="text-[10px] text-slate-500 mt-1.5 flex items-center gap-1 truncate" title={isEstimateFallback ? '接口不可用，当前为本地估算值（非入账）' : '服务端分配账本权威口径'}>
              <span className="font-semibold text-amber-700">来源:</span>
              <span className="truncate">{isEstimateFallback ? '估算（接口备用）' : '服务端分配账本'}</span>
            </div>
          </div>
        </div>

        {/* 奖金额度 (按月，以服务端分配账本为准) */}
        <div className="bg-gradient-to-br from-sky-50 to-cyan-50/50 p-5 rounded-3xl border border-sky-100/80 shadow-2xs flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-black text-sky-600 uppercase tracking-widest block mb-1">奖金额度 ({effectiveMonth})</span>
            <h3 className="text-2xl font-black text-slate-900 font-mono">
              {!isCostVisible ? (
                '****'
              ) : loadingDistribution ? (
                '…'
              ) : bonusQuota === null ? (
                '—'
              ) : (
                formatAmount(bonusQuota)
              )}
            </h3>
            <div className="text-[10px] text-slate-500 mt-1.5 flex items-center gap-1 truncate" title={isEstimateFallback ? '接口不可用，当前为本地估算值（非入账）' : '服务端分配账本权威口径'}>
              <span className="font-semibold text-sky-700">来源:</span>
              <span className="truncate">{isEstimateFallback ? '估算（接口备用）' : '服务端分配账本'}</span>
            </div>
          </div>
        </div>

        {/* 历史欠产包 (按月，以服务端分配账本为准) */}
        <div className="bg-gradient-to-br from-rose-50 to-red-50/50 p-5 rounded-3xl border border-rose-100/80 shadow-2xs flex flex-col justify-between">
          <div>
            <span className="text-[10px] font-black text-rose-600 uppercase tracking-widest block mb-1">历史欠产包 ({effectiveMonth})</span>
            <h3 className={`text-2xl font-black font-mono ${!isCostVisible || historicalDebt === null ? 'text-slate-900' : historicalDebt < 0 ? 'text-rose-600' : 'text-slate-900'}`}>
              {!isCostVisible ? (
                '****'
              ) : loadingDistribution ? (
                '…'
              ) : historicalDebt === null ? (
                '—'
              ) : (
                formatAmount(historicalDebt)
              )}
            </h3>
            <div className="text-[10px] text-slate-500 mt-1.5 flex items-center gap-1 truncate" title={isEstimateFallback ? '接口不可用，当前为本地估算值（非入账）' : '服务端分配账本权威口径（当年 1~M-1 累计欠产滚动）'}>
              <span className="font-semibold text-rose-700">来源:</span>
              <span className="truncate">{isEstimateFallback ? '估算（接口备用）' : '服务端分配账本'}</span>
            </div>
          </div>
        </div>
      </div>

      {/* 仅接口失败时提示当前降级为本地估算备用（禁止覆盖服务端主数字，禁止写回） */}
      {isCostVisible && errorDistribution && localCfoEstimate && (
        <div className="px-4 py-2 rounded-2xl bg-amber-50 border border-amber-200/80 text-[11px] text-amber-800 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-bold">估算（接口暂不可用，当前展示本地备用估算，非入账且不回写）</span>
          <span className="font-mono">估算结余：{localCfoEstimate.rawSurplus > 0 ? '+' : ''}{formatAmount(Math.round(localCfoEstimate.rawSurplus))}</span>
          <span className="font-mono">估算额度：{formatAmount(Math.round(localCfoEstimate.allocQuota))}</span>
          <span className="font-mono">估算欠产：{formatAmount(Math.round(localCfoEstimate.historyDebtSigned))}</span>
        </div>
      )}

      {/* 1.1 动态消耗五类支出总览 (A / B1 / B2 / C / D) */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="text-xs font-black text-slate-500 uppercase tracking-wider">动态消耗五类支出拆分</span>
            <span className="text-[11px] text-slate-400 font-normal">
              （当前窗口已确权/入库消耗合计：
              <span className="font-mono font-bold text-slate-700">
                {isCostVisible ? formatAmount(dynamicCostFiveTiers.totalCost) : '****'}
              </span>
              ）
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-5">
          {(['A', 'B1', 'B2', 'C', 'D'] as DynamicCostCategory[]).map((catKey) => {
            const meta = DYNAMIC_COST_CATEGORY_META[catKey];
            const amount = dynamicCostFiveTiers.totals[catKey];
            const isSelected = filterCostCategory === catKey;

            return (
              <div
                key={catKey}
                onClick={() => setFilterCostCategory(prev => prev === catKey ? 'all' : catKey)}
                className={`p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between ${meta.bg} ${meta.border} ${
                  isSelected ? 'ring-2 ring-slate-900 shadow-md' : 'hover:shadow-xs'
                }`}
                title={`点击以${isSelected ? '取消' : '仅查看'}${meta.label}`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className={`text-[11px] font-black uppercase tracking-wider ${meta.text}`}>
                    {meta.label}
                  </span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-white/80 text-slate-700 border border-slate-200">
                    {catKey}
                  </span>
                </div>
                <div>
                  <div className="text-xl font-black font-mono text-slate-900">
                    {isCostVisible ? formatAmount(amount) : '****'}
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1 truncate" title={meta.desc}>
                    {meta.desc}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. 流水明细区 */}
      <Card
        title="本人流水明细"
        className={`p-8 ${UI_TOKENS.RADIUS_PANEL} bg-white shadow-sm border border-slate-100 overflow-hidden`}
      >
        {/* 高级筛选工具栏 - 银行式布局 */}
        <div className="space-y-4 mb-8">
          <div className="flex flex-wrap items-end gap-4 p-4 bg-slate-50/50 rounded-2xl border border-slate-100">
            {/* 1. 业务时间筛选 - 核心引擎 */}
            {/* 1. 业务日期筛选 */}
            <div className="space-y-1.5 min-w-fit">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center gap-1">
                <Calendar className="w-3 h-3 text-slate-400" />
                业务日期窗口
              </label>
              <BusinessDateFilter
                month={startDate || endDate ? '' : selectedMonth}
                onMonthChange={(m) => {
                  setSelectedMonth(m);
                  setStartDate('');
                  setEndDate('');
                }}
                startDate={startDate}
                endDate={endDate}
                onDateRangeChange={(s, e) => {
                  setStartDate(s);
                  setEndDate(e);
                  setSelectedMonth('');
                }}
                onClear={() => {
                  setSelectedMonth(getLocalMonthString());
                  setStartDate('');
                  setEndDate('');
                }}
              />
            </div>

            {/* 分隔符 */}
            <div className="hidden lg:block h-10 w-px bg-slate-200 self-end mb-0 mx-2"></div>

            {/* 2. 业务类别筛选 */}
            <div className="space-y-1.5 flex-1 min-w-[120px]">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">业务类别</label>
              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
                className="w-full bg-white border border-slate-200 text-[13px] text-slate-800 font-bold rounded-md px-3 py-2 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 cursor-pointer h-10 transition-all"
              >
                <option value="all">全部类别</option>
                <option value="revenue">收款</option>
                <option value="value">产值</option>
              </select>
            </div>

            {/* 3. 确权状态筛选 */}
            <div className="space-y-1.5 flex-1 min-w-[120px]">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">确权状态</label>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="w-full bg-white border border-slate-200 text-[13px] text-slate-800 font-bold rounded-md px-3 py-2 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 cursor-pointer h-10 transition-all"
              >
                <option value="all">全部状态</option>
                <option value={AuditStatus.Confirmed}>{AuditStatus.Confirmed}</option>
                <option value={AuditStatus.Approved}>{AuditStatus.Approved}</option>
                <option value={AuditStatus.Pending}>{AuditStatus.Pending}</option>
                <option value={AuditStatus.Rejected}>{AuditStatus.Rejected}</option>
              </select>
            </div>

            {/* 4. 矿山搜索 */}
            <div className="space-y-1.5 flex-1 min-w-[140px]">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">项目筛选</label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="ID / 名称..."
                  value={filterMiningId}
                  onChange={(e) => setFilterMiningId(e.target.value)}
                  className="w-full bg-white border border-slate-200 text-[13px] font-bold rounded-md pl-8 pr-3 py-2 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 text-slate-800 h-10 transition-all placeholder:text-[#94a3b8]"
                />
              </div>
            </div>

            {/* 5. 收支方向 */}
            <div className="space-y-1.5 flex-1 min-w-[100px]">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">方向</label>
              <select
                value={filterDirection}
                onChange={(e) => setFilterDirection(e.target.value)}
                className="w-full bg-white border border-slate-200 text-[13px] text-slate-800 font-bold rounded-md px-3 py-2 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 cursor-pointer h-10 transition-all"
              >
                <option value="all">全部方向</option>
                <option value="income">收入</option>
                <option value="expense">支出</option>
              </select>
            </div>

            {/* 6. 成本分类筛选 */}
            <div className="space-y-1.5 flex-1 min-w-[120px]">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">成本分类</label>
              <select
                value={filterCostCategory}
                onChange={(e) => setFilterCostCategory(e.target.value)}
                className="w-full bg-white border border-slate-200 text-[13px] text-slate-800 font-bold rounded-md px-3 py-2 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 cursor-pointer h-10 transition-all"
              >
                <option value="all">全部成本类</option>
                <option value="A">A类 · 款专报销</option>
                <option value="B1">B1类 · 产专报销</option>
                <option value="B2">B2类 · 运维消耗</option>
                <option value="C">C类 · C类对冲</option>
                <option value="D">D类 · 单元公摊</option>
              </select>
            </div>

            {/* 7. 单号搜索 */}
            <div className="space-y-1.5 flex-[1.5] min-w-[160px]">
              <label className="text-[11px] font-bold text-slate-400 uppercase tracking-wider h-4 flex items-center">单号关键词</label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    placeholder="单号模糊匹配..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="w-full bg-white border border-slate-200 text-[13px] font-bold rounded-md pl-8 pr-3 py-2 outline-none focus:border-blue-600 focus:ring-2 focus:ring-blue-600/10 text-slate-800 h-10 transition-all placeholder:text-[#94a3b8]"
                  />
                </div>
                <button
                  onClick={handleClearFilters}
                  className="px-3 bg-white border border-slate-200 text-slate-500 hover:text-blue-600 hover:border-blue-600 rounded-md transition-all cursor-pointer h-10 flex items-center justify-center"
                  title="一键清除筛选"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* 导出与笔数 - 移动到筛条右侧 */}
            <div className="ml-auto flex items-center gap-4 self-end mb-0.5">
              <div className="text-right">
                <div className="text-[9px] font-black text-slate-400 uppercase tracking-widest mb-0.5">筛选笔数</div>
                <div className="text-sm font-black font-mono text-slate-700">{filteredSummary.count}</div>
              </div>
              <div className="h-8 w-px bg-slate-200"></div>
              <button
                onClick={handleExportExcel}
                disabled={!canExport}
                title={getExportButtonTitle(canExport, '导出账单')}
                className={`flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-black uppercase tracking-widest transition-all shadow-sm ${
                  !canExport
                    ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed opacity-60'
                    : 'bg-slate-900 hover:bg-slate-800 text-white cursor-pointer hover:shadow-md'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                导出账单
              </button>
            </div>
          </div>


          {/* 筛选结果汇总展示区 - 银行固定面板样式 */}
          <div className="bg-slate-900 rounded-2xl p-6 text-white flex flex-wrap items-center justify-between gap-6 shadow-xl relative overflow-hidden group">
            <div className="absolute top-0 right-0 w-64 h-64 bg-white/5 rounded-full -mr-20 -mt-20 blur-3xl group-hover:bg-white/10 transition-all duration-1000"></div>
            
            <div className="flex flex-wrap items-center gap-8 md:gap-12 relative z-10">
              <div className="space-y-1">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <div className="w-1 h-1 bg-emerald-400 rounded-full"></div>
                  本期收入合计
                </span>
                <div className="text-xl font-black font-mono text-emerald-400">
                  {formatAmount(filteredSummary.income)}
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <div className="w-1 h-1 bg-rose-400 rounded-full"></div>
                  本期支出/成本合计
                </span>
                <div className="text-xl font-black font-mono text-rose-400">
                  {isCostVisible ? formatAmount(filteredSummary.expense) : '****'}
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <div className="w-1 h-1 bg-blue-400 rounded-full"></div>
                  收产包合计
                </span>
                <div className="text-xl font-black font-mono text-blue-400">
                  {formatAmount(filteredSummary.combinedPkg)}
                </div>
              </div>

              <div className="space-y-1">
                <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1.5">
                  <div className="w-1 h-1 bg-amber-400 rounded-full"></div>
                  期末结余 ({effectiveMonth})
                </span>
                <div className={`text-xl font-black font-mono ${currentBalance === null || currentBalance >= 0 ? 'text-white' : 'text-rose-400'}`}>
                  {isCostVisible ? (currentBalance === null ? '—' : formatAmount(currentBalance)) : '****'}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 流水明细表格：业务日期、提交日期、类型、成本分类、矿山、收产包、状态、单号 */}
        <div className="overflow-x-auto custom-scrollbar border border-slate-100 rounded-2xl">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50/80 border-b border-slate-100 text-[10px] font-black text-slate-500 uppercase tracking-wider">
                <th className="p-4">业务日期</th>
                <th className="p-4">提交日期</th>
                <th className="p-4">类型</th>
                <th className="p-4">成本分类</th>
                <th className="p-4">项目</th>
                <th className="p-4 text-right">收产包</th>
                <th className="p-4 text-center">状态</th>
                <th className="p-4">单号</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredDetailLogs.length > 0 ? (
                filteredDetailLogs.map((l) => (
                  <tr key={l.id} className="hover:bg-slate-50/60 transition-colors">
                    <td className="p-4 font-mono font-bold text-slate-800 whitespace-nowrap">{l.resolvedDate}</td>
                    <td className="p-4 font-mono text-slate-500 whitespace-nowrap">
                      {(() => {
                        const fullStr = formatSubmissionTime(l.timestamp);
                        if (fullStr === '-' || !fullStr) return '-';
                        const parts = fullStr.split(' ');
                        const datePart = parts[0] || '';
                        const timePart = parts[1] || '';
                        return (
                          <>
                            {datePart} {timePart && <span className="text-[10px] text-slate-400">{timePart}</span>}
                          </>
                        );
                      })()}
                    </td>
                    <td className="p-4">
                      <span className={`inline-flex px-2.5 py-1 rounded-lg text-[10px] font-bold ${
                        l.category === RefineCategory.Revenue ? 'bg-blue-50 text-blue-700 border border-blue-200' :
                        'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      }`}>
                        {l.category} ({l.type})
                      </span>
                    </td>
                    <td className="p-4 whitespace-nowrap">
                      {l.resolvedCostCategory ? (
                        <span className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold border ${DYNAMIC_COST_CATEGORY_META[l.resolvedCostCategory].bg} ${DYNAMIC_COST_CATEGORY_META[l.resolvedCostCategory].text} ${DYNAMIC_COST_CATEGORY_META[l.resolvedCostCategory].border}`}>
                          {DYNAMIC_COST_CATEGORY_META[l.resolvedCostCategory].label}
                        </span>
                      ) : (
                        <span className="text-slate-300 font-mono text-[11px]">-</span>
                      )}
                    </td>
                    <td className="p-4 font-bold text-slate-700 max-w-xs truncate" title={l.miningId}>
                      {l.miningId}
                    </td>
                    <td className="p-4 text-right font-mono font-black text-slate-900 whitespace-nowrap">
                      {Math.round(l.calculatedNetValue || 0).toLocaleString()}
                    </td>
                    <td className="p-4 text-center whitespace-nowrap">
                      <span className={`inline-flex px-2.5 py-1 rounded-full text-[10px] font-bold ${
                        l.status === AuditStatus.Confirmed ? 'bg-emerald-100 text-emerald-800' :
                        l.status === AuditStatus.Approved ? 'bg-blue-100 text-blue-800' :
                        l.status === AuditStatus.Rejected ? 'bg-rose-100 text-rose-800' :
                        'bg-amber-100 text-amber-800'
                      }`}>
                        {l.status}
                      </span>
                    </td>
                    <td className="p-4 font-mono text-[11px] text-slate-400 whitespace-nowrap">{l.id}</td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={8} className="px-6 py-20 text-center text-slate-300 font-bold uppercase text-[10px] tracking-widest">{UI_LABELS.EMPTY_DEFAULT}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
};

export default MyAccount;

