import React, { useState, useEffect } from 'react';
import { Card, StatItem } from '@/components/UI';
import { useCostPrivacy } from '@/hooks/useCostPrivacy';
import { fetchCenterRanking } from '@/api';
import { centerMatch } from '@/utils/centerScope';
import { computeUnitSingleMonth } from '@/utils/businessUnitProfitRanking';
import { ValueCreationLog, MiningResource, User, InternalTransaction } from '../../types';
import { formatMoney } from '@/utils/formatMoney';
import { Eye, EyeOff } from 'lucide-react';

interface UnitMonthlyPnLCardProps {
  currentUser: User;
  month: string; // YYYY-MM
  units: string[];
  auditLogs: ValueCreationLog[];
  resources: MiningResource[];
  users: User[];
  transactions: InternalTransaction[];
}

interface UnitPnLDisplayData {
  unitName: string;
  revenuePackage: number;
  row1IncomeValuePackage: number;
  row2IncomeValuePackage: number;
  costPackage: number;
  directCost: number;
  row1MonthlyProfit: number;
  row2MonthlyProfit: number;
  yearlyPnl1: number;
  yearlyPnl2: number;
}

export const UnitMonthlyPnLCard: React.FC<UnitMonthlyPnLCardProps> = ({
  currentUser, month, auditLogs, resources, users, transactions
}) => {
  const [data, setData] = useState<UnitPnLDisplayData | null>(null);
  const [loading, setLoading] = useState(true);
  const [isEstimate, setIsEstimate] = useState(false);
  const { isCostVisible, toggleCostVisible } = useCostPrivacy();

  useEffect(() => {
    let cancelled = false;
    const fetchData = async () => {
      setLoading(true);
      const targetCenter = currentUser.center || '';
      try {
        // 优先直接读取 GET /api/center-ranking?month=YYYY-MM：
        // monthlyProfit / yearlyProfit = 已确权轨（行 1）；monthlyPnL / yearlyPnL = 含待确权联动轨（行 2）
        const rows = await fetchCenterRanking(month);
        if (cancelled) return;

        const matched =
          rows.find(r => centerMatch(r.unitName, targetCenter)) ||
          (rows.length === 1 ? rows[0] : undefined);

        if (matched) {
          const rev = matched.revenuePackage ?? 0;
          const confirmedVal = matched.confirmedValuePackage ?? 0;
          const pendingVal = matched.inTransitValuePackage ?? matched.pendingLinkageValuePackage ?? 0;
          const row1Inc = matched.incomeValuePackage ?? matched.row1IncomeValuePackage ?? (rev + confirmedVal);
          const row2Inc = matched.inTransitIncomePackage ?? matched.row2IncomeValuePackage ?? (row1Inc + pendingVal);
          const costPkg = matched.costPackage ?? matched.totalCost ?? 0;
          const row1M = matched.monthlyProfit ?? matched.row1MonthlyProfit ?? 0;
          const row2M = matched.monthlyPnL ?? matched.inTransitMonthlyProfit ?? matched.row2MonthlyProfit ?? row1M;
          const row1Y = matched.yearlyProfit ?? matched.row1YearlyProfit ?? 0;
          const row2Y = matched.yearlyPnL ?? matched.inTransitYearlyProfit ?? matched.row2YearlyProfit ?? row1Y;

          setData({
            unitName: matched.unitName || targetCenter || '经营单元',
            revenuePackage: rev,
            row1IncomeValuePackage: row1Inc,
            row2IncomeValuePackage: row2Inc,
            costPackage: costPkg,
            directCost: matched.directCost ?? 0,
            row1MonthlyProfit: row1M,
            row2MonthlyProfit: row2M,
            yearlyPnl1: row1Y,
            yearlyPnl2: row2Y,
          });
          setIsEstimate(false);
          return;
        }
        throw new Error('未匹配到当前经营单元的排名数据');
      } catch {
        if (cancelled) return;
        // 仅在接口失败或缺失时退回本地估算并显式标注「估算」，严禁回写服务端
        const metrics = computeUnitSingleMonth(targetCenter, month, users, auditLogs, resources, transactions);
        const [yearStr, monthNumStr] = month.split('-');
        const year = parseInt(yearStr, 10);
        const monthNum = parseInt(monthNumStr, 10);

        let yearlyPnl1 = 0;
        let yearlyPnl2 = 0;
        if (Number.isFinite(year) && Number.isFinite(monthNum)) {
          for (let m = 1; m <= monthNum; m++) {
            const mStr = `${year}-${String(m).padStart(2, '0')}`;
            const mMetrics = computeUnitSingleMonth(targetCenter, mStr, users, auditLogs, resources, transactions);
            yearlyPnl1 += mMetrics.row1MonthlyProfit;
            yearlyPnl2 += mMetrics.row2MonthlyProfit;
          }
        }

        setData({
          unitName: metrics.unitName || targetCenter || '经营单元',
          revenuePackage: metrics.revenuePackage,
          row1IncomeValuePackage: metrics.row1IncomeValuePackage,
          row2IncomeValuePackage: metrics.row2IncomeValuePackage,
          costPackage: metrics.costPackage ?? metrics.totalCost,
          directCost: metrics.directCost,
          row1MonthlyProfit: metrics.row1MonthlyProfit,
          row2MonthlyProfit: metrics.row2MonthlyProfit,
          yearlyPnl1,
          yearlyPnl2,
        });
        setIsEstimate(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    fetchData();
    return () => {
      cancelled = true;
    };
  }, [month, currentUser.center, users, auditLogs, resources, transactions]);

  const formatProfit = (val: number) => {
    const safeVal = Number.isFinite(val) ? val : 0;
    const cls = safeVal >= 0 ? 'text-emerald-600' : 'text-rose-600';
    return <span className={`font-bold font-mono ${cls}`}>{safeVal >= 0 ? '+' : ''}{formatMoney(safeVal)}</span>;
  };

  if (loading && !data) {
    return (
      <Card className="p-4">
        <div className="text-xs text-slate-400">正在加载经营单元盈亏数据…</div>
      </Card>
    );
  }

  if (!data) return null;

  return (
    <Card className="p-4">
      <div className="flex justify-between items-center mb-4 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="font-bold text-slate-800 truncate" title={`${data.unitName} 盈亏看板`}>{data.unitName} 盈亏看板</h3>
          {isEstimate && (
            <span className="px-2 py-0.5 text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 rounded whitespace-nowrap" title="服务端排名接口暂不可用，当前为本地估算值">
              估算
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <button onClick={toggleCostVisible} className="text-slate-500 hover:text-slate-800" title={isCostVisible ? '隐藏成本' : '显示成本'}>
            {isCostVisible ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 text-xs">
        <StatItem label="收款包" value={formatMoney(data.revenuePackage)} />
        <StatItem label="收产包" value={`${formatMoney(data.row1IncomeValuePackage)} / ${formatMoney(data.row2IncomeValuePackage)}`} />
        <StatItem label="成本包" value={isCostVisible ? formatMoney(data.costPackage) : '***'} />
        <StatItem label="直接费用" value={isCostVisible ? formatMoney(data.directCost) : '***'} />
      </div>

      <div className="mt-4 pt-4 border-t border-slate-100 space-y-2 text-xs">
        <div className="flex justify-between">
          <span className="text-slate-500">月损益 (已确权/含待确权联动)</span>
          <span>{formatProfit(data.row1MonthlyProfit)} / {formatProfit(data.row2MonthlyProfit)}</span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">年损益 (已确权/含待确权联动)</span>
          <span>{formatProfit(data.yearlyPnl1)} / {formatProfit(data.yearlyPnl2)}</span>
        </div>
      </div>
    </Card>
  );
};
