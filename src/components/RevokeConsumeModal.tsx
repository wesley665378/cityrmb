import React, { useState, useEffect } from 'react';
import { AlertTriangle, Loader2, RotateCcw } from 'lucide-react';
import StandardModal from './StandardModal';
import { formatMoney } from '../utils/formatMoney';
import { GUARDIAN_MODAL_TITLE } from '../constants/uiLabels';

const MIN_REVOKE_REASON_LENGTH = 3;

export interface RevokeConsumeTarget {
  id: string;
  miningId?: string;
  collectorDisplay?: string;
  amount?: number;
  categoryLabel?: string;
}

export interface RevokeConsumeModalProps {
  isOpen: boolean;
  target: RevokeConsumeTarget | null;
  submitting?: boolean;
  onCancel: () => void;
  onConfirm: (revokeReason: string) => void | Promise<void>;
  onValidationError?: (message: string) => void;
}

export const RevokeConsumeModal: React.FC<RevokeConsumeModalProps> = ({
  isOpen,
  target,
  submitting = false,
  onCancel,
  onConfirm,
  onValidationError,
}) => {
  const [reason, setReason] = useState('');
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setReason('');
      setTouched(false);
    }
  }, [isOpen, target?.id]);

  const trimmedReason = reason.trim();
  const isReasonInvalid = trimmedReason.length < MIN_REVOKE_REASON_LENGTH;
  const showValidationError = touched && isReasonInvalid;

  const handleSafeCancel = () => {
    if (submitting) return;
    onCancel();
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (submitting) return;
    setTouched(true);
    if (isReasonInvalid) {
      onValidationError?.(`撤销原因至少填写 ${MIN_REVOKE_REASON_LENGTH} 个字，请补充后再提交。`);
      return;
    }
    void onConfirm(trimmedReason);
  };

  const safeId = String(target?.id ?? '').trim();
  const displayId = safeId ? (safeId.startsWith('#') ? safeId : `#${safeId}`) : '—';
  const collectorOrMining = String(target?.collectorDisplay ?? '').trim() || String(target?.miningId ?? '').trim() || '—';
  const numericAmount = Number(target?.amount);
  const amountText = Number.isFinite(numericAmount) ? formatMoney(numericAmount) : '0';

  const footerContent = (
    <div className="flex flex-wrap items-center justify-end gap-3 w-full">
      <button
        type="button"
        onClick={handleSafeCancel}
        disabled={submitting}
        className="inline-flex items-center justify-center min-h-[36px] px-4 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded-xl hover:bg-slate-100 transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
      >
        取消
      </button>
      <button
        type="button"
        onClick={() => handleSubmit()}
        disabled={submitting}
        className="inline-flex items-center justify-center gap-1.5 min-h-[36px] px-5 py-2 text-xs font-semibold text-white bg-rose-600 rounded-xl hover:bg-rose-700 transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer"
      >
        {submitting ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
        ) : (
          <RotateCcw className="w-3.5 h-3.5 shrink-0" />
        )}
        <span>{submitting ? '撤销冲销中...' : '确认撤销确权'}</span>
      </button>
    </div>
  );

  return (
    <StandardModal
      isOpen={isOpen}
      onClose={handleSafeCancel}
      title={GUARDIAN_MODAL_TITLE}
      subtitle="撤销确权 · 状态回滚与服务端安全冲销"
      icon={<AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />}
      maxWidthClassName="max-w-lg"
      zIndexClassName="z-[105]"
      footer={footerContent}
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        {/* 红色危险警告语 */}
        <div className="flex items-start gap-2.5 px-4 py-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-900">
          <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <p className="text-xs leading-relaxed font-medium">
            撤销确权后，该单据将退回【待确权】，相关的个人成本包、历史欠产包抵扣及项目 B2 权重等对冲冲销与重算将由服务端事务统一完成（恢复至确权前状态）。操作不可逆，请谨慎确认！
          </p>
        </div>

        {/* 目标单据摘要 */}
        {target && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 px-4 py-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="flex flex-col gap-1 min-w-0">
              <span className="text-xs text-slate-500 font-medium">申报编号</span>
              <span
                className="font-mono font-bold text-slate-900 truncate"
                title={displayId}
              >
                {displayId}
              </span>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <span className="text-xs text-slate-500 font-medium">采集主体 / 项目</span>
              <span
                className="font-semibold text-slate-800 truncate"
                title={collectorOrMining}
              >
                {collectorOrMining}
              </span>
            </div>
            <div className="flex flex-col gap-1 min-w-0">
              <span className="text-xs text-slate-500 font-medium">冲销积分</span>
              <span
                className="font-mono font-bold text-rose-600 tabular-nums truncate"
                title={`${amountText} 积分`}
              >
                {amountText} 积分
              </span>
            </div>
          </div>
        )}

        {/* 必填撤销原因 */}
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="revoke-consume-reason"
            className="text-xs font-bold text-slate-700 flex items-center gap-1"
          >
            <span className="text-rose-600">*</span>
            <span>撤销原因</span>
            <span className="text-slate-400 font-normal">（将写入系统操作审计日志）</span>
          </label>
          <textarea
            id="revoke-consume-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            onBlur={() => setTouched(true)}
            disabled={submitting}
            maxLength={500}
            rows={4}
            placeholder="请填写撤销原因（至少 3 个字），如：发票抬头错误、财务误点等"
            className={`w-full min-h-[96px] max-h-[200px] overflow-y-auto px-3.5 py-2.5 rounded-xl border text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 transition-colors ${
              showValidationError
                ? 'border-rose-400 bg-rose-50/40 focus:ring-rose-200'
                : 'border-slate-300 bg-white focus:border-rose-400 focus:ring-rose-100'
            }`}
          />
          <div className="flex items-center justify-between gap-2 text-xs">
            {showValidationError ? (
              <span className="text-rose-600 font-medium">
                撤销原因至少填写 {MIN_REVOKE_REASON_LENGTH} 个字，请补充后再提交
              </span>
            ) : (
              <span className="text-slate-400">
                原因必填，至少 {MIN_REVOKE_REASON_LENGTH} 个字，最多 500 字
              </span>
            )}
            <span className="font-mono text-slate-400 tabular-nums">{reason.length}/500</span>
          </div>
        </div>
      </form>
    </StandardModal>
  );
};

export default RevokeConsumeModal;
