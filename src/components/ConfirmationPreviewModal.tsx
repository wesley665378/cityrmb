import React from 'react';
import { AlertTriangle, Loader2, Scale } from 'lucide-react';
import StandardModal from './StandardModal';
import { GUARDIAN_MODAL_TITLE } from '../constants/uiLabels';
import { formatMoney, formatRatio } from '../utils/formatMoney';
import type { ConfirmationPreviewData, ConfirmPreviewScene } from '../api/confirmPreview';

export interface ConfirmationPreviewModalProps {
  isOpen: boolean;
  scene: ConfirmPreviewScene;
  data: ConfirmationPreviewData | null;
  loading?: boolean;
  confirming?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

interface MetricRowConfig {
  key: 'costPackage' | 'historyDebt' | 'b2Weight';
  label: string;
  formatValue: (v: number) => string;
  formatDelta: (absDelta: number) => string;
  epsilon: number;
}

const METRIC_ROWS: MetricRowConfig[] = [
  {
    key: 'costPackage',
    label: '采集人成本包',
    formatValue: (v) => formatMoney(v),
    formatDelta: (abs) => formatMoney(abs),
    epsilon: 0.5,
  },
  {
    key: 'historyDebt',
    label: '历史欠账',
    formatValue: (v) => formatMoney(v),
    formatDelta: (abs) => formatMoney(abs),
    epsilon: 0.5,
  },
  {
    key: 'b2Weight',
    label: 'B2 权重',
    formatValue: (v) => formatRatio(v, 4),
    formatDelta: (abs) => formatRatio(abs, 4),
    epsilon: 0.00005,
  },
];

function isFiniteNumber(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

export const ConfirmationPreviewModal: React.FC<ConfirmationPreviewModalProps> = ({
  isOpen,
  scene,
  data,
  loading = false,
  confirming = false,
  onCancel,
  onConfirm,
}) => {
  const isBusy = loading || confirming;

  const visibleRows = React.useMemo(() => {
    if (!data) return [];
    return METRIC_ROWS.filter((row) => {
      const beforeVal = data.before?.[row.key];
      const afterVal = data.after?.[row.key];
      return isFiniteNumber(beforeVal) || isFiniteNumber(afterVal);
    });
  }, [data]);

  const confirmLabel =
    scene === 'dtcb_submit'
      ? confirming
        ? '提交中...'
        : '确认并提交'
      : confirming
        ? '确权中...'
        : '确认并确权';

  const defaultRiskNotice =
    scene === 'dtcb_submit'
      ? '风险提示：提交后将进入确权流程，预计影响采集人积分包、历史欠账及项目权重，请核对下方试算结果后再确认提交。'
      : '风险提示：确权后将正式生效并影响积分包余额、历史欠账及项目权重，操作不可撤回，请核对下方试算结果后再确认确权。';

  const handleSafeCancel = () => {
    if (isBusy) return;
    onCancel();
  };

  const footerContent = (
    <div className="flex flex-wrap items-center justify-end gap-3 w-full">
      <button
        type="button"
        onClick={handleSafeCancel}
        disabled={isBusy}
        className="inline-flex items-center justify-center min-h-[36px] px-4 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded-xl hover:bg-slate-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
      >
        取消
      </button>
      <button
        type="button"
        onClick={onConfirm}
        disabled={isBusy || !data}
        className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-xl hover:bg-blue-600 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
      >
        {confirming && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
        <span>{confirmLabel}</span>
      </button>
    </div>
  );

  return (
    <StandardModal
      isOpen={isOpen}
      onClose={handleSafeCancel}
      title={GUARDIAN_MODAL_TITLE}
      subtitle="确权影响试算"
      icon={<Scale className="w-5 h-5 text-amber-400 shrink-0" />}
      maxWidthClassName="max-w-2xl"
      zIndexClassName="z-[105]"
      footer={footerContent}
    >
      {loading && !data ? (
        <div className="flex flex-col items-center justify-center py-12 gap-3 text-slate-500">
          <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
          <span className="text-xs font-medium">正在试算确权影响，请稍候...</span>
        </div>
      ) : data ? (
        <div className="flex flex-col gap-4">
          {/* 黄底风险提示 */}
          <div className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <p className="text-xs leading-relaxed font-medium">
              {data.riskNotice || defaultRiskNotice}
            </p>
          </div>

          {/* 摘要横排：单号、分类、申报金额 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 px-4 py-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="flex flex-col gap-1 min-w-0">
              <span className="text-xs text-slate-500 font-medium">单号</span>
              <span
                className="font-mono font-bold text-slate-900 truncate"
                title={data.billNo || '—'}
              >
                {data.billNo ? (data.billNo.startsWith('#') ? data.billNo : `#${data.billNo}`) : '—'}
              </span>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <span className="text-xs text-slate-500 font-medium">分类</span>
              <span
                className="font-semibold text-slate-800 truncate"
                title={data.category || '—'}
              >
                {data.category || '—'}
              </span>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <span className="text-xs text-slate-500 font-medium">申报金额</span>
              <span
                className="font-mono font-bold text-slate-900 tabular-nums truncate"
                title={`${formatMoney(data.amount)} 积分`}
              >
                {formatMoney(data.amount)} 积分
              </span>
            </div>
          </div>

          {/* 四列表格：数据指标 | 当前值 | 确权后 | 变动 */}
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="bg-slate-100/90 border-b border-slate-200 text-slate-600">
                  <th className="px-4 py-2.5 font-semibold whitespace-nowrap">数据指标</th>
                  <th className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">当前值</th>
                  <th className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">确权后</th>
                  <th className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">变动</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white">
                {visibleRows.length > 0 ? (
                  visibleRows.map((row) => {
                    const beforeVal = data.before?.[row.key];
                    const afterVal = data.after?.[row.key];
                    const hasBefore = isFiniteNumber(beforeVal);
                    const hasAfter = isFiniteNumber(afterVal);

                    let deltaNode: React.ReactNode = (
                      <span className="text-slate-400 font-medium">—</span>
                    );

                    if (hasBefore && hasAfter) {
                      const diff =
                        row.key === 'b2Weight'
                          ? afterVal - beforeVal
                          : Math.round(afterVal) - Math.round(beforeVal);

                      if (diff > row.epsilon) {
                        deltaNode = (
                          <span className="inline-flex items-center justify-end gap-1 font-mono font-semibold text-rose-600 tabular-nums">
                            <span aria-hidden="true">🔺</span>
                            <span>+{row.formatDelta(Math.abs(diff))}</span>
                          </span>
                        );
                      } else if (diff < -row.epsilon) {
                        deltaNode = (
                          <span className="inline-flex items-center justify-end gap-1 font-mono font-semibold text-emerald-600 tabular-nums">
                            <span aria-hidden="true">🔻</span>
                            <span>-{row.formatDelta(Math.abs(diff))}</span>
                          </span>
                        );
                      } else {
                        deltaNode = (
                          <span className="font-mono font-medium text-slate-400 tabular-nums">
                            无变动
                          </span>
                        );
                      }
                    }

                    return (
                      <tr key={row.key} className="hover:bg-slate-50/70 transition-colors">
                        <td className="px-4 py-3 font-medium text-slate-800 whitespace-nowrap">
                          {row.label}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-slate-600 tabular-nums whitespace-nowrap">
                          {hasBefore ? row.formatValue(beforeVal) : '—'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                          {hasAfter ? row.formatValue(afterVal) : '—'}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">{deltaNode}</td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td
                      colSpan={4}
                      className="px-4 py-6 text-center text-slate-400 font-medium"
                    >
                      本次操作未涉及可展示的指标变动明细
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </StandardModal>
  );
};

export default ConfirmationPreviewModal;
